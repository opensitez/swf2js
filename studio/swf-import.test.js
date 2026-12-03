import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStudioServer } from './server.js';
import { convertSwf } from './server/swf-import.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';
import { gradientPlacement } from './src/vector-style.js';
import { hasScripts, referencedScripts } from './src/scripts.js';

const demos = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../demos');
const GAMES = ['lane-relay', 'neon-grid', 'relic-match', 'signal-sequence', 'target-circuit', 'vesper-patrol'];
let counter = 0;
const storeMedia = async (data, { name, type }) => ({
  name, type, kind: type.startsWith('audio/') ? 'audio' : 'image', hash: String(++counter).padStart(64, '0'), bytes: data.length,
});
const convert = async name => convertSwf(new Uint8Array(await readFile(path.join(demos, `${name}.swf`))), { name, storeMedia, idPrefix: 't' });

describe('SWF import keeps ActionScript', () => {
  for (const name of GAMES) {
    it(`${name}: frame scripts are kept at their frame and nothing is dropped`, async () => {
      const { project, report } = await convert(name);
      assert.deepEqual(report.entries.filter(entry => entry.severity === 'dropped'), []);
      const parsed = parseProjectJson(JSON.stringify(project));
      assert.ok(hasScripts(parsed));
      const actions = parsed.scenes[0].events.find(event => event.frame === 1).actions;
      assert.ok(actions.length >= 1 && actions.every(action => action.type === 'script'));
      for (const script of parsed.scripts) {
        assert.equal(script.language, 'avm1');
        assert.ok(Buffer.from(script.bytecode, 'base64').length > 0);
        assert.ok(script.source.length > 0);
      }
      // Objects the scripts drive keep their instance names.
      assert.ok(parsed.scenes[0].elements.some(element => /\d$/.test(element.name)));
    });
  }

  it('Neon Grid keeps its scripted objects and multi-frame clips', async () => {
    const { project } = await convert('neon-grid');
    const names = project.scenes[0].elements.map(element => element.name);
    for (const name of ['cell0', 'cell8', 'winBeam']) assert.ok(names.includes(name), name);
    assert.ok(project.symbols.some(symbol => symbol.durationFrames === 6));
    assert.match(project.scripts[0].source, /winBeam/);
  });

  it('timeline-only movies keep typed navigation and no scripts', async () => {
    const { project } = await convert('swoof-intro');
    assert.equal(project.scripts, undefined);
    assert.ok(project.scenes[0].events.every(event => event.actions.every(action => action.type !== 'script')));
  });

  it('round-trips scripts and drops ones nothing refers to', async () => {
    const { project } = await convert('neon-grid');
    const parsed = parseProjectJson(JSON.stringify(project));
    const again = JSON.parse(serializeProject(parsed));
    assert.deepEqual(again.scripts, project.scripts);
    parsed.scenes[0].events = parsed.scenes[0].events.filter(event => event.frame !== 1);
    const pruned = JSON.parse(serializeProject(parsed));
    assert.equal(pruned.scripts, undefined);
    assert.equal(referencedScripts(parseProjectJson(JSON.stringify(pruned))).size, 0);
  });

  it('rejects a script action whose script is missing', async () => {
    const { project } = await convert('neon-grid');
    delete project.scripts;
    assert.throws(() => parseProjectJson(JSON.stringify(project)), /script/i);
  });

  it('validates clip and button script events', async () => {
    const { project } = await convert('neon-grid');
    const element = project.scenes[0].elements.find(item => item.type === 'symbol');
    element.scriptEvents = [{ on: ['enterFrame'], script: project.scripts[0].id }];
    assert.deepEqual(parseProjectJson(JSON.stringify(project)).scenes[0].elements.find(item => item.id === element.id).scriptEvents,
      element.scriptEvents);
    element.scriptEvents = [{ on: ['teleport'], script: project.scripts[0].id }];
    assert.throws(() => parseProjectJson(JSON.stringify(project)), /unsupported clip event/);
    element.scriptEvents = [{ on: ['enterFrame'], script: 'nope' }];
    assert.throws(() => parseProjectJson(JSON.stringify(project)), /Missing script/);
  });
});

describe('SWF projects on the server', () => {
  let dir, server, base;
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'studio-swf-'));
    server = createStudioServer({ projectsDir: dir });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('opens a game SWF and stores its scripts as parts', async () => {
    const bytes = await readFile(path.join(demos, 'neon-grid.swf'));
    const opened = await fetch(`${base}/api/swf/open`, { method: 'POST', body: bytes, headers: { 'X-File-Name': 'neon-grid.swf' } });
    assert.equal(opened.status, 201);
    const { id, report } = await opened.json();
    assert.ok(!report.entries.some(entry => entry.severity === 'dropped'));
    const loaded = await (await fetch(`${base}/api/projects/${id}`)).json();
    assert.equal(loaded.project.scripts.length, 2);
    assert.deepEqual(Object.keys(loaded.parts.scripts).sort(), loaded.project.scripts.map(script => script.id).sort());
    assert.equal((await readdir(path.join(dir, id, 'scripts'))).length, 2);
    assert.ok(hasScripts(parseProjectJson(JSON.stringify(loaded.project))));
  });

  const breakdown = path.resolve(demos, '../archive/flasharchive/PC Breakdown.swf');
  it('opens PC Breakdown and preserves the gradient on its subpixel artwork', { skip: !existsSync(breakdown) }, async () => {
    const opened = await fetch(`${base}/api/swf/open`, { method: 'POST', body: await readFile(breakdown),
      headers: { 'X-File-Name': 'PC Breakdown.swf' } });
    const result = await opened.json();
    assert.equal(opened.status, 201, result.error?.message);
    const loaded = await (await fetch(`${base}/api/projects/${result.id}`)).json();
    const project = parseProjectJson(JSON.stringify(loaded.project));
    // The 0.05 × 0.35 px contour has an identity SWF gradient, offset from its center.
    const part = project.symbols.find(symbol => symbol.name === 'Shape 234').elements[26];
    assert.deepEqual([part.width, part.height], [1, 1]);
    assert.deepEqual(gradientPlacement(part), { a: 1, b: 0, c: 0, d: 1, tx: -32.375, ty: -3.625 });
  });
});
