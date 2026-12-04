import assert from 'node:assert/strict';
import test from 'node:test';
import { removeObjects, removeProjectScene, setNumericPoseAtFrame, setStageNumber, setStartFrame } from './src/document-editing.js';
import { resizeScene } from './src/frame-editing.js';
import { parseProjectJson, serializeProject, validateButtonAction } from './src/project-io.js';

const stage = { width: 800, height: 450, frameRate: 24 };
const box = (id, options = {}) => ({ type: 'rectangle', id, ...options });
const scene = (id, elements = [], options = {}) => ({ id, durationFrames: 10, elements, ...options });
const project = (scenes, symbols = []) => parseProjectJson(JSON.stringify({ stage, scenes, symbols }));
const event = (...actions) => ({ trigger: 'frameEnter', frame: 3, actions });

function rejectsUnchanged(doc, edit, message) {
  const before = structuredClone(doc);
  assert.throws(edit, message);
  assert.deepEqual(doc, before);
}

test('invalid numeric inspector edits preserve the base pose and all exposures', () => {
  const doc = project([scene('intro', [box('box', { keyframes: [{ frame: 1 }, { frame: 9, x: 15 }] })])]);
  const element = doc.scenes[0].elements[0];
  for (const [property, value] of [['x', NaN], ['x', -100001], ['y', 100001], ['width', 0], ['height', Infinity],
    ['scaleX', 0], ['scaleY', 101], ['rotation', -36001], ['skew', 86], ['opacity', -0.1], ['opacity', 1.1],
    ['strokeWidth', 3276.8], ['fontSize', 5]]) {
    rejectsUnchanged(doc, () => setNumericPoseAtFrame(element, 5, property, value, stage), /must be/);
  }
  const original = element.x;
  // Positions may lie far off the stage (Flash movies park art there).
  setNumericPoseAtFrame(element, 5, 'x', -3200, stage);
  assert.equal(element.x, original);
  setNumericPoseAtFrame(element, 1, 'x', 0, stage);
  assert.equal(element.x, 0);
  assert.deepEqual(element.keyframes.map(k => [k.frame, k.x]), [[1, 0], [5, -3200], [9, 15]]);
  const saved = serializeProject(doc);
  assert.deepEqual(parseProjectJson(saved), doc);
});

test('timing and stage edits reject invalid numbers and protect dependent frames and positions', () => {
  const doc = project([scene('first'), scene('second', [box('box', { keyframes: [{ frame: 9, x: 3000 }] })])],
    [scene('symbol', [box('child', { y: 610 })])]);
  const [first, second] = doc.scenes;
  const [symbol] = doc.symbols;
  for (const value of [NaN, 0, 10.5, 11]) rejectsUnchanged(doc, () => setStartFrame(first, value), /Start frame/);
  for (const value of [NaN, 0, 9.5, 65536, 8]) rejectsUnchanged(doc, () => resizeScene(second, value, doc), /duration|keyframe/);
  for (const [field, value] of [['width', 159], ['height', 1601], ['frameRate', 0], ['frameRate', 256]]) {
    rejectsUnchanged(doc, () => setStageNumber(doc, first, field, value), /range|between|integer/);
  }
  setStageNumber(doc, first, 'width', 750);
  setStageNumber(doc, symbol, 'width', 160);
  setStageNumber(doc, symbol, 'frameRate', 80.125);
  setStartFrame(first, 10);
  resizeScene(first, 7, doc);
  assert.equal(first.startFrame, 7);
  assert.deepEqual([doc.stage.width, symbol.width, doc.stage.frameRate], [750, 160, 80.125]);
  assert.deepEqual(parseProjectJson(serializeProject(doc)), doc);
});

test('deleting a scene repairs navigation in scenes and symbols and preserves editable button warnings', () => {
  const jump = { type: 'gotoScene', target: 'second' };
  const doc = project([scene('first', [box('go', { buttonAction: jump })], { events: [event(jump)] }),
    scene('second'), scene('third')], [scene('symbol', [], { events: [event({ type: 'stop' }, jump)] })]);
  rejectsUnchanged(doc, () => removeProjectScene(doc, 'missing'), /existing scene/);
  assert.equal(removeProjectScene(doc, 'second').next.id, 'first');
  assert.equal(doc.scenes[0].events, undefined);
  assert.deepEqual(doc.symbols[0].events[0].actions, [{ type: 'stop' }]);
  const button = doc.scenes[0].elements[0];
  assert.equal(button.buttonAction.target, 'second');
  assert.equal(validateButtonAction(button.buttonAction, doc.scenes[0], doc).valid, false);
  assert.deepEqual(parseProjectJson(serializeProject(doc)), doc);
  assert.equal(removeProjectScene(doc, 'first').next.id, 'third');
  rejectsUnchanged(doc, () => removeProjectScene(doc, 'third'), /at least one/);
});

test('deleting objects respects locked layers and cleans only affected group, mask and event references', () => {
  const doc = project([scene('first', [box('mask', { groupId: 'g', layerId: 'art' }),
    box('peer', { groupId: 'g', layerId: 'art', maskId: 'mask' }), box('protected', { layerId: 'locked' })], {
    layers: [{ id: 'art', name: 'Art' }, { id: 'locked', name: 'Locked', locked: true }],
    events: [event({ type: 'hide', target: 'mask' }, { type: 'show', target: 'peer' })],
  }), scene('other', [box('other-box')])]);
  const [first, other] = doc.scenes;
  const unaffected = structuredClone(other);
  rejectsUnchanged(doc, () => removeObjects(first, ['mask', 'protected']), /Unlock/);
  removeObjects(first, ['mask']);
  const peer = first.elements.find(item => item.id === 'peer');
  assert.equal(peer.groupId, undefined);
  assert.equal(peer.maskId, undefined);
  assert.deepEqual(first.events[0].actions, [{ type: 'show', target: 'peer' }]);
  removeObjects(first, ['peer']);
  assert.equal(first.events, undefined);
  assert.deepEqual(other, unaffected);
  assert.deepEqual(parseProjectJson(serializeProject(doc)), doc);
});
