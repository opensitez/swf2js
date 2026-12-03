import assert from 'node:assert/strict';
import test from 'node:test';
import { ensureKeyframe, poseAt } from './src/model.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';

function projectWith(element) {
  return parseProjectJson(JSON.stringify({ stage: { width: 800, height: 450, frameRate: 24 },
    scenes: [{ durationFrames: 11, elements: [{ type: 'rectangle', ...element }] }] }));
}

test('vector styles inherit base values and round-trip explicit resets', () => {
  const project = projectWith({ gradient: { type: 'radial', focus: -0.25 },
    effect: { type: 'shadow' }, keyframes: [{ frame: 1 }, { frame: 11, gradient: null, effect: null }] });
  const el = project.scenes[0].elements[0];
  assert.deepEqual(poseAt(el, 5).gradient, { type: 'radial', focus: -0.25, endColor: '#ffffff' });
  assert.equal(poseAt(el, 5).effect.angle, 45);
  assert.equal(poseAt(el, 11).gradient, null);
  assert.equal(poseAt(el, 11).effect, null);
  assert.equal(serializeProject(parseProjectJson(serializeProject(project))), serializeProject(project));
  assert.doesNotMatch(serializeProject(projectWith({})), /"gradient"|"effect"/);
});

test('compatible style parameters tween with easing and newly captured keys own their values', () => {
  const el = projectWith({ keyframes: [
    { frame: 1, tween: 'easeIn', gradient: { type: 'linear', endColor: '#000000', angle: 0 },
      effect: { type: 'glow', blurX: 4 } },
    { frame: 9, gradient: { type: 'linear', endColor: '#ffffff', angle: 80 },
      effect: { type: 'glow', blurX: 20 } },
    { frame: 11, gradient: { type: 'radial' }, effect: { type: 'blur' } },
  ] }).scenes[0].elements[0];
  assert.deepEqual(poseAt(el, 5).gradient, { type: 'linear', endColor: '#404040', angle: 20 });
  assert.equal(poseAt(el, 5).effect.blurX, 8);
  assert.equal(poseAt(el, 10).gradient.type, 'linear');
  assert.equal(poseAt(el, 10).effect.type, 'glow');
  el.keyframes[0].tween = 'hold';
  const middle = ensureKeyframe(el, 5);
  assert.equal(middle.gradient.angle, 0);
  middle.effect.blurX = 42;
  assert.equal(el.keyframes[0].effect.blurX, 4);
});

test('vector style validation covers base objects, frame overrides and supported targets', () => {
  for (const [style, message] of [
    [{ gradient: { type: 'conical' } }, /gradient.*type/],
    [{ gradient: { type: 'linear', endColor: 'white' } }, /gradient.endColor/],
    [{ gradient: { type: 'radial', focus: -1.1 } }, /gradient.focus/],
    [{ effect: { type: 'shadow', alpha: 2 } }, /effect.alpha/],
    [{ effect: { type: 'blur', blurX: '2' } }, /effect.blurX/],
  ]) {
    assert.throws(() => projectWith(style), message);
    assert.throws(() => projectWith({ keyframes: [{ frame: 1, ...style }] }), message);
  }
  assert.throws(() => projectWith({ type: 'line', gradient: { type: 'linear' } }), /unsupported/);
  assert.throws(() => projectWith({ type: 'text', effect: { type: 'glow' } }), /unsupported/);
  assert.equal(projectWith({ type: 'line', effect: { type: 'blur' } }).scenes[0].elements[0].effect.blurX, 8);
});
