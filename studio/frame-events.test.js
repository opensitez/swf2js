import assert from 'node:assert/strict';
import test from 'node:test';
import { createEventDispatcher, normalizeEvents } from './src/frame-events.js';
import { removeObjects, removeProjectScene } from './src/document-editing.js';
import { editSceneFrame, resizeScene } from './src/frame-editing.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';

const stage = { width: 800, height: 450, frameRate: 24 };
const enter = (frame, ...actions) => ({ trigger: 'frameEnter', frame, actions });
const start = (...actions) => ({ trigger: 'timelineStart', actions });
const stop = { type: 'stop' };
function project(events) {
  return parseProjectJson(JSON.stringify({ stage, scenes: [
    { id: 'scene', durationFrames: 10, elements: [{ id: 'box', type: 'rectangle' }], events },
  ] }));
}
test('ordered timeline events and jump targets round-trip and follow frame edits', () => {
  const doc = project([enter(7, stop), enter(2, { type: 'hide', target: 'box' }, { type: 'gotoFrame', target: 7 }), start({ type: 'play' })]);
  const scene = doc.scenes[0];
  assert.deepEqual(parseProjectJson(serializeProject(doc)), doc);
  assert.throws(() => resizeScene(scene, 6, doc), /event|destination/);
  editSceneFrame(scene, 1, true, doc);
  assert.deepEqual(scene.events.map(e => e.frame), [undefined, 3, 8]);
  assert.equal(scene.events[1].actions[1].target, 8);
  editSceneFrame(scene, 8, false, doc);
  assert.equal(scene.events.length, 2);
  assert.equal(scene.events[1].actions[1].target, 8);
  assert.doesNotMatch(serializeProject(project([])), /"events"/);
});
test('control actions belong to their source instance and survive frame edits', () => {
  const doc = parseProjectJson(JSON.stringify({ stage, scenes: [{ id: 'scene', durationFrames: 8,
    elements: [{ id: 'a', type: 'control', control: 'CheckBox' }, { id: 'b', type: 'control', control: 'Button' }],
    events: ['a', 'b'].map(source => ({ source, trigger: 'click', actions: [{ type: 'gotoFrame', target: 5 }] })) }] }));
  const scene = doc.scenes[0];
  editSceneFrame(scene, 2, true, doc);
  assert.deepEqual(scene.events.map(item => [item.source, item.actions[0].target]), [['a', 6], ['b', 6]]);
  assert.throws(() => normalizeEvents([{ ...scene.events[0], trigger: 'scroll' }], scene, doc), /control event/);
  removeObjects(scene, ['a']);
  assert.deepEqual(parseProjectJson(serializeProject(doc)).scenes[0].events.map(item => item.source), ['b']);
});

test('component initialization stays anchored to edited scenes', () => {
  const doc = parseProjectJson(JSON.stringify({ stage, scenes: [{ id: 'a', elements: [] }, { id: 'b', durationFrames: 8, elements: [] }],
    symbols: [{ id: 's', width: 200, height: 160, elements: [], initScript: 'init', initAt: { scene: 'b', frame: 3 } }],
    scripts: [{ id: 'init', name: 'Initialize', swfVersion: 7, language: 'avm1', bytecode: 'AA==' }] }));
  const scene = doc.scenes[1], symbol = doc.symbols[0];
  editSceneFrame(scene, 1, true, doc);
  assert.equal(symbol.initAt.frame, 4);
  resizeScene(scene, 3, doc);
  assert.equal(symbol.initAt.frame, 3);
  removeProjectScene(doc, 'b');
  assert.equal(symbol.initAt, undefined);
  assert.deepEqual(parseProjectJson(serializeProject(doc)).symbols[0].initScript, 'init');
});

test('unrecognized triggers, instructions, invalid targets and unreachable actions fail validation', () => {
  for (const events of [
    [{ trigger: 'script', actions: [stop] }], [enter(1, { type: 'javascript' })],
    [enter(1, { type: 'gotoFrame', target: 11 })], [enter(1, { type: 'gotoScene', target: 'other' })],
    [enter(0, stop)], [start(stop), start(stop)], [enter(2, { type: 'show', target: 'missing' })],
    [enter(2, { type: 'gotoFrame', target: 3 }, stop)], [enter(1)], [enter(1, stop), enter(1, stop)],
  ]) assert.throws(() => project(events));
  assert.throws(() => normalizeEvents(null, {}, {}));
});
test('start precedes frame entry, scopes fire independently and redraws do not replay actions', () => {
  const runtime = createEventDispatcher();
  const timeline = { id: 'symbol', events: [start({ type: 'play' }), enter(1, stop)] };
  const read = () => ['a', 'b'].map(id => ({ scope: [id], timeline, frame: 1 }));
  const ran = [];
  const settle = () => runtime.settle(read, (action, ctx) => ran.push([ctx.scope[0], action.type]), () => {});
  settle(); settle();
  assert.deepEqual(ran, [['a', 'play'], ['a', 'stop'], ['b', 'play'], ['b', 'stop']]);
  runtime.reenter(['a']);
  settle();
  assert.deepEqual(ran.slice(4), [['a', 'stop']]);
});
test('a jump dispatches the destination immediately and a synchronous cycle pauses', () => {
  const runtime = createEventDispatcher();
  const timeline = { id: 's', name: 'Intro', events: [enter(1, { type: 'gotoFrame', target: 3 }), enter(3, { type: 'gotoFrame', target: 1 })] };
  let frame = 1;
  const visited = [];
  assert.throws(() => runtime.settle(() => [{ timeline, scope: [], frame }], action => {
    visited.push(frame);
    frame = action.target;
    runtime.reenter([]);
  }, () => {}), /circular frame actions/);
  assert.deepEqual(visited, [1, 3]);
});

test('a held instance runs its start handler once across a one-frame parent loop', () => {
  const runtime = createEventDispatcher();
  const parent = { id: 'parent' };
  const child = { id: 'child', events: [start({ type: 'play' }), enter(1, stop)] };
  const contexts = [{ timeline: parent, scope: [], frame: 1 },
    { timeline: child, scope: ['held'], frame: 1, repeatOnTick: false },
    { timeline: child, scope: ['looping'], frame: 1, repeatOnTick: true }];
  const ran = [];
  const settle = () => runtime.settle(() => contexts, (action, ctx) => ran.push([ctx.scope[0], action.type]), () => {});
  settle();
  runtime.reenter([]);
  runtime.tick(contexts);
  settle();
  assert.deepEqual(ran.slice(4), [['looping', 'stop']]);
});

test('jumping across a blank span starts the newly placed instance at the same local frame', () => {
  const runtime = createEventDispatcher();
  const timeline = { id: 'badge', events: [start({ type: 'show', target: 'label' }), enter(1, stop)] };
  let exposure = '/1';
  const actions = [];
  const settle = () => runtime.settle(() => [{ timeline, scope: ['badge1'], exposure, frame: 1 }],
    action => actions.push(action.type), () => {});
  settle();
  exposure = '/8';
  settle();
  assert.deepEqual(actions, ['show', 'stop', 'show', 'stop']);
});
