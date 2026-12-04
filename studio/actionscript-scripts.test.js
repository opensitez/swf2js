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
import { exportProjectSwf } from './server/swf-export.js';
import { hasScripts, scriptUseCount } from './src/scripts.js';
import { scriptReferenceWarnings } from './src/script-references.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';

const demos = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../demos');
const noAssets = { readAsset: async () => null };

it('finds referenced instance names in imported push strings, constant pools and written scripts', () => {
  const entry = (id, code, version) => ({ id, name: id, language: 'avm1', swfVersion: version,
    bytecode: Buffer.from(compileActionScript(code, { swfVersion: version })).toString('base64') });
  const scripts = [entry('Button', 'trace("_root.hero");', 8), entry('Legacy', 'function show() { trace(HERO); trace(HERO); }', 6),
    { id: 'Frame', language: 'actionscript', code: '/* hero */ trace(heroic);', swfVersion: 8 },
    entry('Detached', 'trace(hero);', 8)];
  const project = { scripts, scenes: [{ elements: [], events: [{ actions: scripts.slice(0, 3).map(s => ({ type: 'script', script: s.id })) }] }] };
  assert.deepEqual(scriptReferenceWarnings(project, [{ name: 'hero' }]), ['Button refers to hero', 'Legacy refers to hero']);
});

it('exports a class initializer and a separately authored consumer as native AVM1', async () => {
  const scripts = [
    { id: 'class', code: 'class game.Counter { function answer() { return 42; } }' },
    { id: 'use', code: 'import game.Counter; ifFrameLoaded(1) _root.answer = new Counter().answer();' },
  ].map(s => ({ ...s, language: 'actionscript', swfVersion: 8 }));
  const doc = { stage: { width: 320, height: 240, frameRate: 12 }, scripts,
    scenes: [{ id: 'main', durationFrames: 2, elements: [{ id: 'host', type: 'symbol', symbolId: 'classHost' }],
      events: [{ trigger: 'frameEnter', frame: 2, actions: [{ type: 'script', script: 'use' }] }] }],
    symbols: [{ id: 'classHost', elements: [], initScript: 'class', initAt: { scene: 'main', frame: 1 } }] };
  const { bytes } = await exportProjectSwf(doc);
  const { project } = await convertSwf(bytes, { idPrefix: 'classes' });
  const sourceBytes = id => project.scripts.find(s => s.id === id).bytecode;
  const classHost = project.symbols.find(symbol => symbol.initScript);
  assert.equal(sourceBytes(classHost.initScript), Buffer.from(compileActionScript(scripts[0].code)).toString('base64'));
  const consumer = project.scenes[0].events.find(event => event.frame === 2).actions[0];
  assert.equal(sourceBytes(consumer.script), Buffer.from(compileActionScript(scripts[1].code)).toString('base64'));
});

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

  it('keeps artwork, clip, button definition and initializer scripts at their SWF attachment points', async () => {
    const script = id => ({ language: 'actionscript', swfVersion: 8, id, code: `_root.${id} = 1;` });
    const art = { id: 'art', type: 'star', buttonAction: { trigger: 'click', type: 'script', script: 'clicked' } };
    const shape = { id: 'skin', type: 'rectangle' };
    const doc = { stage: { width: 300, height: 200, frameRate: 12 },
      scripts: ['clicked', 'loaded', 'keyed', 'initialized'].map(script),
      scenes: [{ id: 'scene', durationFrames: 2, elements: [art,
        { id: 'panelInstance', type: 'symbol', symbolId: 'panel', scriptEvents: [{ on: ['load'], script: 'loaded' }] },
        { id: 'btnInstance', type: 'symbol', symbolId: 'btn' }] }],
      symbols: [{ id: 'panel', initScript: 'initialized', initAt: { scene: 'scene', frame: 2 }, elements: [shape] },
        { id: 'btn', button: true, elements: [{ ...shape, id: 'buttonSkin' }], scriptEvents: [{ on: ['release', 'keyPress'], key: 32, script: 'keyed' }] }] };
    const project = parseProjectJson(JSON.stringify(doc));
    assert.equal(hasScripts(project), true);
    assert.equal(scriptUseCount(project, 'clicked'), 1);
    assert.deepEqual(parseProjectJson(serializeProject(project)).scenes[0].elements[0].buttonAction, art.buttonAction);
    const bad = { ...doc, scripts: doc.scripts.slice(1) };
    assert.throws(() => parseProjectJson(JSON.stringify(bad)), /Missing script "clicked"/);
    const { bytes } = await exportProjectSwf(doc);
    const { project: imported } = await convertSwf(bytes, { name: 'Script handlers', idPrefix: 't' });
    const bytesOf = id => imported.scripts.find(script => script.id === id)?.bytecode;
    const expected = (id, button = false) => {
      const bytes = compileActionScript(script(id).code, { swfVersion: 8 });
      // The button decoder returns the body without its ActionEnd record.
      return Buffer.from(button ? bytes.subarray(0, -1) : bytes).toString('base64');
    };
    const handlers = imported.symbols.flatMap(symbol => symbol.scriptEvents ?? []);
    assert.ok(handlers.some(handler => handler.on.includes('release') && bytesOf(handler.script) === expected('clicked', true)));
    assert.ok(handlers.some(handler => handler.on.includes('release') && handler.key === 32 && bytesOf(handler.script) === expected('keyed', true)));
    assert.ok(imported.scenes[0].elements.flatMap(element => element.scriptEvents ?? [])
      .some(handler => handler.on.includes('load') && bytesOf(handler.script) === expected('loaded')));
    assert.ok(imported.symbols.some(symbol => symbol.initAt?.frame === 2 && bytesOf(symbol.initScript) === expected('initialized')));
  });

  it('stops Preview and export with the error, naming the script', async () => {
    const project = await neonGrid();
    const script = editFrameScript(project, code => `${code}\ntrace(`);
    const line = script.code.split('\n').length;
    await assert.rejects(buildProjectMovie(parseProjectJson(JSON.stringify(project)), noAssets),
      error => error.name === 'ScriptCompileError' && error.scriptId === script.id && error.line === line && /line \d+, column \d+/.test(error.message));
    await withServer(async post => {
      for (const route of ['/api/preview', '/api/export/swf', '/api/export/html']) {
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
