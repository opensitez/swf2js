import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProjectJson, serializeProject } from './src/project-io.js';
import { readTransition, transitionProgress } from './src/scene-transition.js';

const stage = { width: 800, height: 450, frameRate: 24 };
const scene = { id: 'intro', elements: [] };
const settings = { type: 'crossfade', durationFrames: 12, easing: 'easeIn' };
const parse = doc => parseProjectJson(JSON.stringify(doc));

test('legacy scenes cut immediately and typed entry transitions survive a project round trip', () => {
  const doc = parse({ stage, scenes: [scene, { ...scene, id: 'end', transition: settings }] });
  assert.equal(doc.scenes[0].transition, undefined);
  assert.deepEqual(doc.scenes[1].transition, settings);
  assert.deepEqual(parseProjectJson(serializeProject(doc)), doc);
  assert.deepEqual(readTransition({ ...settings, type: 'wipe' }), { ...settings, type: 'wipe' });
});

test('entry transitions reject unsupported effects, invalid timing and symbol attachments', () => {
  for (const transition of [null, '', {}, { ...settings, type: 'spin' }, { ...settings, easing: 'hold' },
    ...[undefined, 1.5, -1, 0, 601, '12'].map(durationFrames => ({ ...settings, durationFrames }))]) {
    assert.throws(() => parse({ stage, scenes: [{ ...scene, transition }] }));
  }
  assert.throws(() => parse({ stage, scenes: [scene], symbols: [{ id: 'symbol', elements: [], transition: settings }] }), /Only movie scenes/);
});

test('transition easing advances on authored frame boundaries and ends exactly at duration', () => {
  assert.equal(transitionProgress(settings, -1, 24), 0);
  assert.equal(transitionProgress(settings, 249, 24), (5 / 12) ** 2);
  assert.equal(transitionProgress(settings, 250, 24), 0.25);
  assert.equal(transitionProgress(settings, 5000, 24), 1);
});
