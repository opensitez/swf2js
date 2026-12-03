import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProjectJson, serializeProject, nextIdSequenceForProject } from './src/project-io.js';
import { symbolFrame, referencesSymbol, scopedId } from './src/symbols.js';
import { editSceneFrame, resizeScene } from './src/frame-editing.js';

const instance = (symbolId, extra) => ({ type: 'symbol', symbolId, ...extra });
const symbol = (id, elements = []) => ({ id, elements, width: 640, height: 360 });
function projectWith(symbols, elements) {
  return parseProjectJson(JSON.stringify({
    stage: { width: 800, height: 450, frameRate: 24 }, symbols, scenes: [{ elements }],
  }));
}

test('nested definitions and independently keyed instances survive export and import', () => {
  const project = projectWith([
    symbol('outer', [instance('inner')]), symbol('inner', [{ type: 'rectangle', id: 'art-92' }]),
  ], [instance('outer', { rotation: 45 }), instance('outer', { x: 330 })]);
  const restored = parseProjectJson(serializeProject(project));
  assert.deepEqual(restored, project);
  assert.equal(nextIdSequenceForProject(restored), 92);
  assert.notEqual(restored.scenes[0].elements[0].rotation, restored.scenes[0].elements[1].rotation);
  const [outer, inner] = restored.symbols;
  const library = new Map(restored.symbols.map(def => [def.id, def]));
  assert.equal(referencesSymbol(library, outer, inner.id), true);
  assert.equal(referencesSymbol(library, inner, outer.id), false);
  assert.notEqual(scopedId(['a/b'], 'c'), scopedId(['a', 'b'], 'c'));
  assert.notEqual(scopedId([], '["a","c"]'), scopedId(['a'], 'c'));
});

test('unresolved references, duplicate timelines, and recursive definitions are rejected', () => {
  assert.throws(() => projectWith([], [instance('missing')]), /Unknown symbol/);
  assert.throws(() => projectWith([symbol('a', [instance('missing')])], []), /Unknown symbol/);
  assert.throws(() => projectWith([symbol('a'), symbol('a')], []), /Duplicate/);
  assert.throws(() => projectWith([symbol('a', [instance('a')])], []), /contain itself/);
  assert.throws(() => projectWith([symbol('a', [instance('b')]), symbol('b', [instance('a')])], []), /contain itself/);
});

test('nested clocks follow placement, start frame, loop, hold and blank exposures', () => {
  const element = { keyframes: [{ frame: 1, blank: true }, { frame: 4 }, { frame: 6 },
    { frame: 14, blank: true }, { frame: 18 }] };
  const def = { startFrame: 2, durationFrames: 5, loop: true };
  assert.deepEqual([4, 5, 6, 7, 8, 12, 18, 19].map(f => symbolFrame(element, def, f)), [2, 3, 4, 5, 2, 2, 2, 3]);
  def.loop = false;
  assert.deepEqual([4, 7, 12, 18].map(f => symbolFrame(element, def, f)), [2, 5, 5, 2]);
});

test('instance playback overrides and frame references survive shared timeline edits', () => {
  const def = { ...symbol('shared'), durationFrames: 5, startFrame: 1, loop: true };
  const project = projectWith([def], ['single', 'once', 'loop'].map(symbolMode =>
    instance('shared', { firstFrame: 3, symbolMode })));
  const shared = project.symbols[0];
  const scene = project.scenes[0];
  const framesAt = frame => scene.elements.map(item => symbolFrame(item, shared, frame));
  assert.deepEqual(framesAt(3), [3, 5, 5]);
  assert.deepEqual(framesAt(4), [3, 5, 3]);
  assert.throws(() => resizeScene(shared, 2, project), /starts at frame 3/);
  scene.layers[0].locked = true;
  assert.throws(() => editSceneFrame(shared, 1, true, project), /Unlock/);
  assert.equal(shared.durationFrames, 5);
  scene.layers[0].locked = false;
  editSceneFrame(shared, 1, true, project);
  assert.deepEqual(framesAt(1), [4, 4, 4]);
  editSceneFrame(shared, 1, false, project);
  assert.deepEqual(framesAt(1), [3, 3, 3]);
  assert.deepEqual(parseProjectJson(serializeProject(project)), project);
  assert.throws(() => projectWith([def], [instance('shared', { firstFrame: 6 })]), /beyond the duration/);
});
