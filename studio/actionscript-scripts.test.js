// Written ActionScript scripts (studiospec/actionscript.md §4.3–4.5): stored as code, compiled
// when the project is built for Preview and export, errors named with their line and column.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileActionScript } from '../swf2js/compiler/index.js';
import { decompileAvm1 } from '../swf2js/decompiler/avm1-decompiler.js';
import { createStudioServer } from './server.js';
import { convertSwf } from './server/swf-import.js';
import { buildProjectMovie } from './server/project-movie.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';

const demos = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../demos');
const noAssets = { readAsset: async () => null };

async function neonGrid() {
  let count = 0;
  const storeMedia = async (data, { name, type }) => ({
    name, type, kind: type.startsWith('audio/') ? 'audio' : 'image', hash: String(++count).padStart(64, '0'), bytes: data.length, src: 'a',
  });
  const { project } = await convertSwf(new Uint8Array(await readFile(path.join(demos, 'neon-grid.swf'))), { name: 'neon-grid', storeMedia, idPrefix: 't' });
  return JSON.parse(JSON.stringify(project));
}

/** The first frame script of the main scene, rewritten as ActionScript with `edit`. */
function editFrameScript(project, edit) {
  const action = project.scenes[0].events.flatMap(event => event.actions).find(entry => entry.type === 'script');
  const script = project.scripts.find(entry => entry.id === action.script);
  const code = edit(decompileAvm1(new Uint8Array(Buffer.from(script.bytecode, 'base64')), { swfVersion: script.swfVersion }));
  Object.assign(script, { language: 'actionscript', code });
  delete script.bytecode;
  delete script.source;
  return script;
}

async function withServer(test) {
  const server = createStudioServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const post = (route, body) => fetch(`http://127.0.0.1:${server.address().port}${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    await test(post);
  } finally {
    server.close();
  }
}

describe('ActionScript scripts', () => {
  it('saves and reopens a written script as code', async () => {
    const project = await neonGrid();
    const script = editFrameScript(project, code => `${code}\ntrace("edited");`);
    const reopened = parseProjectJson(serializeProject(parseProjectJson(JSON.stringify(project))));
    const saved = reopened.scripts.find(entry => entry.id === script.id);
    assert.deepEqual(saved, { id: script.id, language: 'actionscript', swfVersion: script.swfVersion, code: script.code, ...(script.name ? { name: script.name } : {}) });
    assert.throws(() => parseProjectJson(JSON.stringify({ ...project, scripts: [{ ...script, code: 5 }] })), /code must be text/);
  });

  it('compiles written scripts when the movie is built, and keeps imported ones as they were', async () => {
    const project = await neonGrid();
    const untouched = project.scripts.map(entry => entry.bytecode);
    const script = editFrameScript(project, code => `${code}\ntrace("edited");`);
    const movie = await buildProjectMovie(parseProjectJson(JSON.stringify(project)), noAssets);
    const expected = compileActionScript(script.code, { swfVersion: script.swfVersion });
    const frameScripts = movie.tags.filter(tag => tag.type === 'DoAction').map(tag => Buffer.from(tag.bytecode));
    assert.ok(frameScripts.some(bytes => bytes.equals(Buffer.from(expected))), 'the compiled script is the frame script');
    // The other scripts keep their bytecode.
    for (const [index, entry] of project.scripts.entries()) {
      if (entry.language === 'avm1') assert.equal(entry.bytecode, untouched[index]);
    }
  });

  it('stops Preview and export with the error, naming the script', async () => {
    const project = await neonGrid();
    const script = editFrameScript(project, code => `${code}\ntrace(`);
    const line = script.code.split('\n').length;
    await assert.rejects(buildProjectMovie(parseProjectJson(JSON.stringify(project)), noAssets),
      error => error.name === 'ScriptCompileError' && error.scriptId === script.id && error.line === line && /line \d+, column \d+/.test(error.message));
    await withServer(async post => {
      for (const route of ['/api/preview', '/api/export/swf']) {
        const response = await post(route, { project });
        assert.equal(response.status, 422, route);
        const { error } = await response.json();
        assert.equal(error.code, 'script_error');
        assert.equal(error.script, script.id);
        assert.equal(error.line, line);
      }
    });
  });

  it('checks a script while it is edited', async () => {
    await withServer(async post => {
      const good = await (await post('/api/script/check', { code: 'stop();\ntrace(1);', swfVersion: 8 })).json();
      assert.deepEqual(good, { error: null });
      const bad = await (await post('/api/script/check', { code: 'var a = 1;\ntrace(a', swfVersion: 8 })).json();
      assert.deepEqual(bad.error, { message: 'Expected "," or ")" but found end of script', line: 2, column: 8 });
      const scenes = await (await post('/api/script/check', { code: 'gotoAndPlay("Level 2", 1);', scenes: ['Intro', 'Level 2'] })).json();
      assert.equal(scenes.error, null);
    });
  });
});
