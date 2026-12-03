import test from 'node:test';
import assert from 'node:assert/strict';
import { maskCandidates, maskSources, removeMissingMasks } from './src/masks.js';
import { removeSceneLayer, reorderSceneLayer } from './src/model.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';

const stage = { width: 800, height: 450, frameRate: 24 };
function timeline(elements) {
  return { layers: [{ id: 'paint', name: 'Paint' }, { id: 'masks', name: 'Masks' }],
    elements: elements.map(item => ({ type: 'rectangle', layerId: 'paint', ...item })) };
}
function project(elements) {
  return parseProjectJson(JSON.stringify({ stage, scenes: [timeline(elements)] }));
}
test('shared masks and mask chains survive layer reordering and a JSON round trip', () => {
  const doc = project([{ id: 'a', maskId: 'inner' }, { id: 'inner', maskId: 'outer' },
    { id: 'outer', layerId: 'masks' }, { id: 'b', maskId: 'inner' }, { id: 'line', type: 'line' }]);
  const scene = doc.scenes[0];
  assert.deepEqual([...maskSources(scene)], ['inner', 'outer']);
  assert.deepEqual(maskCandidates(scene, scene.elements[1]).map(item => item.id), ['outer']);
  reorderSceneLayer(scene, 'masks', 'down');
  assert.deepEqual(parseProjectJson(serializeProject(doc)), doc);
  removeSceneLayer(scene, 'masks', 'delete');
  assert.equal(scene.elements[1].maskId, undefined);
  assert.equal(scene.elements[0].maskId, 'inner');
  scene.elements = scene.elements.filter(item => item.id !== 'inner');
  removeMissingMasks(scene);
  assert.equal(maskSources(scene).size, 0);
  assert.deepEqual(parseProjectJson(serializeProject(doc)), doc);
});
test('mask validation rejects cycles, missing sources, open shapes and references across timelines', () => {
  for (const elements of [
    [{ id: 'a', maskId: 'a' }],
    [{ id: 'a', maskId: 'b' }, { id: 'b', maskId: 'c' }, { id: 'c', maskId: 'a' }],
  ]) assert.throws(() => project(elements), /mask cycle/i);
  for (const source of [[], [{ id: 'b', type: 'line' }], [{ id: 'b', type: 'text' }]]) {
    assert.throws(() => project([{ id: 'a', maskId: 'b' }, ...source]), /closed vector in the same timeline/);
  }
  assert.throws(() => parseProjectJson(JSON.stringify({ stage, scenes: [
    timeline([{ id: 'a', maskId: 'b' }]), { elements: [{ id: 'b', type: 'rectangle' }] },
  ] })), /closed vector in the same timeline/);
  assert.throws(() => project([{ id: 'a', maskId: 12 }]), /maskId/);
});
