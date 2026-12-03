import test from 'node:test';
import assert from 'node:assert/strict';
import { groupElements, ungroupElements, reorderElements, groupTransformSources, transformMembers } from './src/groups.js';
import { moveElementToLayer, pointToWorld, poseAt, selectionBounds } from './src/model.js';
import { nextIdSequenceForProject, parseProjectJson, serializeProject } from './src/project-io.js';

const stage = { width: 800, height: 450, frameRate: 24 };
function projectWith(elements) {
  return parseProjectJson(JSON.stringify({
    stage,
    scenes: [{
      layers: [{ id: 'art' }, { id: 'labels' }],
      elements: elements.map(item => ({ type: 'rectangle', layerId: 'art', ...item })),
    }],
  }));
}

test('grouping and reordering keep members together, preserve tracks and respect layer locks', () => {
  const project = projectWith([
    { id: 'a', keyframes: [{ frame: 2 }, { frame: 8, rotation: 45 }] },
    { id: 'b' }, { id: 'label', layerId: 'labels' }, { id: 'c', buttonAction: { type: 'toggleVisibility', target: 'a' } },
    { id: 'd' },
  ]);
  const scene = project.scenes[0];
  const [a, b, label, c, d] = scene.elements;
  const keys = structuredClone(a.keyframes);
  const order = () => scene.elements.filter(item => item.layerId === 'art').map(item => item.id);

  assert.throws(() => groupElements(scene, [a, label], 'g'), /same layer/);
  groupElements(scene, [c, a], 'group-70');
  assert.deepEqual(order(), ['b', 'a', 'c', 'd']);
  assert.equal(reorderElements(scene, [c, a], 1), true);
  assert.deepEqual(order(), ['b', 'd', 'a', 'c']);
  assert.equal(reorderElements(scene, [c, a], 1), false);
  reorderElements(scene, [a], 1);
  assert.deepEqual(order(), ['b', 'd', 'c', 'a']);
  assert.throws(() => reorderElements(scene, [a, d], -1), /complete groups/);
  scene.layers[1].locked = true;
  assert.throws(() => moveElementToLayer(scene, a.id, label.layerId), /Unlock/);
  scene.layers[1].locked = false;
  moveElementToLayer(scene, a.id, label.layerId);
  assert.deepEqual(scene.elements.filter(item => item.layerId === label.layerId), [label, c, a]);
  assert.deepEqual(a.keyframes, keys);
  assert.equal(c.buttonAction.target, a.id);
  assert.equal(nextIdSequenceForProject(project), 70);
  assert.deepEqual(parseProjectJson(serializeProject(project)), project);
  scene.layers[1].locked = true;
  assert.throws(() => ungroupElements(scene, [a]), /Unlock/);
  scene.layers[1].locked = false;
  ungroupElements(scene, [a]);
  assert.equal(a.groupId, undefined);
  assert.equal(c.groupId, undefined);
  assert.deepEqual(order(), [b.id, d.id]);
});

test('group IDs in imported projects are layer-local and occupy contiguous slots', () => {
  assert.throws(() => projectWith([{ groupId: 'g' }, { groupId: 'g', layerId: 'labels' }]), /crosses layers/);
  const project = projectWith([{ id: 'a', groupId: 'g' }, { id: 'b', groupId: 'solo' }, { id: 'c', groupId: 'g' }]);
  assert.deepEqual(project.scenes[0].elements.map(e => [e.id, e.groupId]), [['a', 'g'], ['c', 'g'], ['b', undefined]]);
});

test('group transforms preserve animated world geometry at keys and between them', () => {
  const scene = projectWith([
    { id: 'animated', x: 150, y: 140, skew: 15, rotation: 30, keyframes: [
      { frame: 1, tween: 'easeInOut' }, { frame: 11, x: 255, scaleY: 2, rotation: 65 }, { frame: 18, blank: true },
    ] },
    { id: 'fixed', x: 400, y: 160 },
  ]).scenes[0];
  const members = scene.elements;
  const original = structuredClone(members);
  const sources = groupTransformSources(members);
  const center = selectionBounds(scene, members, 6);
  const offset = { x: 16, y: 24 };
  assert.ok(transformMembers(sources, center, offset, 1.5, Math.PI / 2, stage));
  for (const frame of [1, 6, 11]) {
    for (const [i, item] of members.entries()) {
      const local = { x: 17, y: -11 };
      const before = pointToWorld(local, poseAt(original[i], frame));
      const after = pointToWorld(local, poseAt(item, frame));
      assert.ok(Math.abs(after.x - (center.x + offset.x - 1.5 * (before.y - center.y))) < 1e-8);
      assert.ok(Math.abs(after.y - (center.y + offset.y + 1.5 * (before.x - center.x))) < 1e-8);
    }
  }
  assert.deepEqual(selectionBounds(scene, [members[0]], 18), null);
  const transformed = structuredClone(members);
  assert.equal(transformMembers(sources, center, { x: 3000, y: 0 }, 1, 0, stage), false);
  assert.deepEqual(members, transformed);
});
