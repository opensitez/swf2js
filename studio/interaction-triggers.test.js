import assert from 'node:assert/strict';
import test from 'node:test';
import { parseProjectJson, serializeProject } from './src/project-io.js';
import { acceptsPointer, eventKey, matchesRelease } from './src/interaction-triggers.js';

const doc = action => parseProjectJson(JSON.stringify({
  stage: { width: 480, height: 320, frameRate: 24 },
  scenes: [{ elements: [{ type: 'rectangle', buttonAction: { type: 'stop', ...action } }] }],
}));

test('authored key and touch triggers round-trip with their typed action', () => {
  for (const fields of [{ trigger: 'click' }, { trigger: 'keyDown', key: 'A' }, { trigger: 'keyUp', key: 'Space' },
    { trigger: 'touchTap' }, { trigger: 'swipe', direction: 'up' }]) {
    const project = doc(fields);
    assert.deepEqual(project.scenes[0].elements[0].buttonAction, { ...fields, type: 'stop', target: null });
    assert.deepEqual(parseProjectJson(serializeProject(project)), project);
  }
  assert.equal(doc({}).scenes[0].elements[0].buttonAction.trigger, 'click');
  for (const invalid of [{ trigger: 'invalid' }, { trigger: 'keyUp' }, { trigger: 'keyDown', key: 'Tab' },
    { trigger: 'swipe' }, { trigger: 'swipe', direction: 'elsewhere' }]) assert.throws(() => doc(invalid));
});

test('touch taps cancel after a drag and directional swipes require sufficient travel on their axis', () => {
  const press = { x: 100, y: 100, travel: 0, pointerType: 'touch' };
  const release = (trigger, x, y, sameTarget = true, travel = 0) => matchesRelease(trigger, { ...press, travel },
    { clientX: x, clientY: y, pointerType: 'touch' }, sameTarget);
  assert.ok(release({ trigger: 'touchTap' }, 102, 103));
  assert.equal(release({ trigger: 'touchTap' }, 100, 100, true, 16), false);
  assert.equal(release({ trigger: 'touchTap' }, 102, 103, false), false);
  const right = { trigger: 'swipe', direction: 'right' };
  assert.ok(release(right, 142, 101, false));
  for (const [x, y] of [[108, 100], [55, 100], [140, 160]]) assert.equal(release(right, x, y), false);
  assert.equal(acceptsPointer(right, 'mouse'), false);
  assert.equal(acceptsPointer({ trigger: 'keyDown' }, 'touch'), false);
  assert.equal(eventKey({ key: ' ' }), 'Space');
  assert.equal(eventKey({ key: 'q' }), 'Q');
});
