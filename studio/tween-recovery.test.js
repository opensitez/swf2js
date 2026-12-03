import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { recoverTweens } from './server/tween-recovery.js';
import { poseAt } from './src/model.js';

const base = { type: 'rectangle', x: 0, y: 0, width: 10, height: 10, scaleX: 1, scaleY: 1, rotation: 0, skew: 0, opacity: 1 };
const holds = values => values.map((x, index) => ({ frame: index + 1, ...base, x, tween: 'hold' }));

describe('tween recovery', () => {
  it('merges a per-frame linear motion into one tween', () => {
    const element = { ...base, keyframes: holds([0, 10, 20, 30, 40]) };
    const keys = recoverTweens(element);
    assert.deepEqual(keys.map(key => [key.frame, key.tween]), [[1, 'linear'], [5, 'hold']]);
  });

  it('recognizes eased motion and keeps every frame', () => {
    const values = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(frame => 80 * (1 - (1 - frame / 8) ** 2));
    const element = { ...base, keyframes: holds(values) };
    const keys = recoverTweens(element);
    assert.equal(keys.length, 2);
    assert.equal(keys[0].tween, 'easeOut');
    values.forEach((x, index) => assert.ok(Math.abs(poseAt({ ...element, keyframes: keys }, index + 1).x - x) < 0.05));
  });

  it('keeps irregular steps and blank keys as holds', () => {
    const element = { ...base, keyframes: [...holds([0, 3, 4, 30]), { frame: 5, ...base, x: 30, tween: 'hold', blank: true }] };
    const keys = recoverTweens(element);
    for (let frame = 1; frame <= 5; frame++) assert.deepEqual(poseAt({ ...element, keyframes: keys }, frame), poseAt(element, frame));
    assert.equal(keys.at(-1).blank, true);
  });
});
