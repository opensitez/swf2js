import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

it.each([
  { smooth: undefined, initial: true, expected: false },
  { smooth: true, initial: false, expected: true },
  { smooth: false, initial: true, expected: false },
])('uses Graphics.beginBitmapFill smoothing $smooth for paths and UV triangles', ({ smooth, initial, expected }) => {
  const samples = [], stack = [];
  const ctx = {
    imageSmoothingEnabled: initial,
    save() { stack.push(this.imageSmoothingEnabled); },
    restore() { this.imageSmoothingEnabled = stack.pop(); },
    createPattern() { return {}; },
    fill() { samples.push(['path', this.imageSmoothingEnabled]); },
    clip() {}, transform() {},
    drawImage() { samples.push(['triangle', this.imageSmoothingEnabled]); },
  };
  class Path2D { moveTo() {} lineTo() {} closePath() {} }
  runInNewContext(`${SWFLIB_SOURCE}
    const graphics = new __swoof_swflib.builtins.Graphics();
    graphics.beginBitmapFill(bitmap, null, true, smooth);
    graphics.drawRect(0, 0, 24, 24);
    graphics.beginBitmapFill(bitmap, null, true, smooth);
    graphics.drawTriangles([0, 0, 24, 0, 0, 24], null, [0, 0, 1, 0, 0, 1]);
    graphics._paint(ctx);
  `, { document: { getElementById: () => null }, Path2D, ctx, bitmap: { width: 2, height: 2 }, smooth });

  expect(samples).toEqual([['path', expected], ['triangle', expected]]);
  expect(ctx.imageSmoothingEnabled).toBe(initial);
});
