import test from 'node:test';
import assert from 'node:assert/strict';
import { editSceneFrame, editTrack, keyLayer, resizeScene, startTrack } from './src/frame-editing.js';
import { createHistory } from './src/history.js';
import { orderedSceneElements, poseAt, visibleAt, addLayerToScene, renameSceneLayer, reorderSceneLayer, removeSceneLayer, moveElementToLayer } from './src/model.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';

function fixture() {
  const project = parseProjectJson(JSON.stringify({
    stage: { width: 800, height: 450, frameRate: 24 },
    scenes: [{ name: 'Scene', durationFrames: 40, elements: [{ name: 'Box', type: 'rectangle' }] }],
  }));
  const scene = project.scenes[0];
  return { project, scene, box: scene.elements[0] };
}

test('late creation, blank spans, duplication and removal survive a round trip', () => {
  const { project, scene, box } = fixture();
  startTrack(box, 20);
  assert.equal(visibleAt(box, 19), false);
  assert.equal(visibleAt(box, 20), true);
  assert.equal(editTrack(scene, box, 20, 'duplicate'), 21);
  assert.throws(() => editTrack(scene, box, 20, 'duplicate'), /already/);
  editTrack(scene, box, 21, 'removeKey');
  editTrack(scene, box, 25, 'blank');
  editTrack(scene, box, 30, 'key');
  const restored = parseProjectJson(serializeProject(project)).scenes[0];
  for (const [frame, visible] of [[19,false],[20,true],[24,true],[25,false],[29,false],[30,true]]) {
    assert.equal(orderedSceneElements(restored,{frame}).length, Number(visible));
  }
  // Legacy projects with their first explicit pose at frame 20 were visible before it.
  box.keyframes = box.keyframes.filter(key => key.frame >= 20);
  assert.equal(visibleAt(box, 1), true);
});

test('Hold hits the exact intermediate key and subsequent style interpolation is isolated', () => {
  const { box, scene } = fixture();
  box.keyframes = [
    {frame:1, x:0, fill:'#000000', text:'A', tween:'hold'},
    {frame:5, x:50, fill:'#ffffff', text:'B', tween:'linear'},
    {frame:9, x:90, fill:'#000000', text:'C', tween:'linear'},
  ];
  assert.equal(poseAt(box, 4).x, 0);
  assert.equal(poseAt(box, 5).text, 'B');
  assert.equal(poseAt(box, 5).x, 50);
  assert.equal(poseAt(box, 7).fill, '#808080');
  editTrack(scene, box, 7, 'key');
  box.keyframes.find(key => key.frame === 7).fill = '#ff0000';
  assert.equal(poseAt(box, 5).fill, '#ffffff');
});

test('scene duration changes validate keys and destinations before mutating the scene', () => {
  const { scene, box } = fixture();
  startTrack(box, 20);
  assert.throws(() => resizeScene(scene, 10), /Box has a keyframe at frame 20/);
  box.buttonAction = { type:'gotoFrame', target:35 };
  assert.throws(() => resizeScene(scene, 30), /targets frame 35/);
  assert.equal(scene.durationFrames, 40);
  resizeScene(scene, 35);
  assert.equal(scene.durationFrames, 35);
});

test('inserting and removing scene frames shift keys, start frame and navigation together', () => {
  const { scene, box } = fixture();
  startTrack(box, 20);
  scene.startFrame = 20;
  box.buttonAction = {type:'gotoFrame',target:20};
  editSceneFrame(scene, 15, true);
  assert.deepEqual([scene.startFrame, box.keyframes[1].frame, box.buttonAction.target], [21,21,21]);
  editSceneFrame(scene, 16, false);
  assert.deepEqual([scene.startFrame, box.keyframes[1].frame, box.buttonAction.target], [20,20,20]);
  editSceneFrame(scene, 20, false);
  assert.equal(visibleAt(box, 20), true);
  assert.equal(visibleAt(box, 19), false);
  scene.layers[0].locked = true;
  const before = structuredClone(scene);
  assert.throws(() => editSceneFrame(scene, 3, false), /Unlock/);
  assert.deepEqual(scene, before);
});

test('layer operations keep object identity, poses and order through moves and deletion', () => {
  const { scene, box } = fixture();
  const original = scene.layers[0];
  addLayerToScene(scene, 'top');
  renameSceneLayer(scene, 'top', 'Foreground');
  const oldKeys = box.keyframes;
  moveElementToLayer(scene, box.id, 'top');
  assert.equal(box.keyframes, oldKeys);
  reorderSceneLayer(scene, 'top', 'down');
  assert.equal(scene.layers[0].id, 'top');
  scene.layers[0].visible = false;
  assert.equal(orderedSceneElements(scene, {includeHidden:false}).length, 0);
  keyLayer(scene, scene.layers[0], 10, false);
  keyLayer(scene, scene.layers[0], 20, true);
  assert.equal(visibleAt(box, 19), true);
  assert.equal(visibleAt(box, 20), false);
  assert.throws(() => removeSceneLayer(scene,'top'), /disposition/);
  removeSceneLayer(scene, 'top', {moveToLayerId:original.id});
  assert.equal(scene.elements[0], box);
  assert.equal(box.layerId, original.id);
  assert.throws(() => removeSceneLayer(scene, original.id), /at least one layer/);
});

test('history restores an edit with its selection and drops redo after a new branch', () => {
  const history = createHistory();
  const { project, scene, box } = fixture();
  history.record(project, {playhead:1});
  history.record(project, {playhead:20, selectedElementId:box.id});
  editTrack(scene, box, 20, 'key');
  history.record(project, {playhead:20, selectedElementId:box.id});
  const previous = history.move(-1);
  assert.equal(previous.playhead, 20);
  assert.equal(previous.selectedElementId, box.id);
  assert.equal(previous.project.scenes[0].elements[0].keyframes.length, 1);
  assert.equal(history.move(1).project.scenes[0].elements[0].keyframes.length, 2);
  history.move(-1);
  history.record({ ...previous.project, scenes:[] }, {playhead:1});
  assert.equal(history.canMove(1), false);
});

test('the last key can be cleared and a duplicate can extend the scene', () => {
  const { scene, box } = fixture();
  editTrack(scene, box, 1, 'removeKey');
  assert.equal(visibleAt(box, 1), false);
  editTrack(scene, box, 40, 'key');
  editTrack(scene, box, 40, 'duplicate');
  assert.equal(scene.durationFrames, 41);
  assert.equal(visibleAt(box, 41), true);
});
