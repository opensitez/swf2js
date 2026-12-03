import test from 'node:test';
import assert from 'node:assert/strict';
import { advancePlayhead } from './src/playback.js';

test('a one-shot plays the final frame for its full duration, then holds', () => {
  const scene = { durationFrames: 6, startFrame: 2 };
  assert.deepEqual(advancePlayhead(scene, 5, 1), { frame: 6, finished: false });
  assert.deepEqual(advancePlayhead(scene, 6, 1), { frame: 6, finished: true });
  assert.deepEqual(advancePlayhead(scene, 2, 8), { frame: 6, finished: true });
});

test('loops wrap to the authored start, including skipped frames and one-frame loops', () => {
  const scene = { durationFrames: 6, startFrame: 4, loop: true };
  assert.deepEqual(advancePlayhead(scene, 6, 1), { frame: 4, finished: false });
  assert.deepEqual(advancePlayhead(scene, 5, 8), { frame: 4, finished: false });
  assert.deepEqual(advancePlayhead({ ...scene, startFrame: 6 }, 6, 8), { frame: 6, finished: false });
});
