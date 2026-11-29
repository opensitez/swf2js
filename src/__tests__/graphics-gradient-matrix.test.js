import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

it.each(['linear', 'radial'])('paints an AS3 %s gradient in its own affine space', type => {
  const parent = [1, 0, 0, 1, 30, 40];
  let transform = parent.slice();
  const stack = [], fills = [];
  const ctx = {
    save() { stack.push(transform); },
    restore() { transform = stack.pop(); },
    transform(a, b, c, d, e, f) {
      const [u, v, w, x, y, z] = transform;
      transform = [u * a + w * b, v * a + x * b, u * c + w * d, v * c + x * d, u * e + w * f + y, v * e + x * f + z];
    },
    createLinearGradient(...coordinates) { return { coordinates, addColorStop() {} }; },
    createRadialGradient(...coordinates) { return { coordinates, addColorStop() {} }; },
    fill(path, rule) { fills.push({ path, rule, transform, style: this.fillStyle }); },
  };
  class Path2D {
    points = [];
    moveTo(x, y) { this.points.push([x, y]); }
    lineTo(x, y) { this.points.push([x, y]); }
    closePath() {}
    addPath(path, m) {
      this.points = path.points.map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
    }
  }
  const box = runInNewContext(`${SWFLIB_SOURCE}
    const { Graphics, Matrix } = __swoof_swflib.builtins;
    const graphics = new Graphics(), box = new Matrix();
    box.createGradientBox(120, 60, 0, 100, 80);
    graphics.beginGradientFill(type, [0xffffcc, 0], [1, 0], [0, 255], box, 'pad');
    graphics.drawPath([1, 2, 2], [100, 80, 220, 80, 100, 140], 'evenOdd');
    graphics.endFill();
    graphics._paint(ctx);
    graphics._paint(ctx, true);
    box;`, { ctx, Path2D, type });

  const [gradient, stencil] = fills;
  expect(gradient.transform).toEqual([box.a, box.b, box.c, box.d, 190, 150]);
  expect(gradient.style.coordinates).toEqual(type === 'linear' ? [-819.2, 0, 819.2, 0] : [0, 0, 0, 0, 0, 819.2]);
  expect(gradient.rule).toBe('evenodd');
  const [a, b, c, d, e, f] = gradient.transform;
  for (const [i, [x, y]] of gradient.path.points.entries()) {
    expect(a * x + c * y + e).toBeCloseTo([130, 250, 130][i]);
    expect(b * x + d * y + f).toBeCloseTo([120, 120, 180][i]);
  }
  expect(stencil.transform).toEqual(parent);
  expect(stencil.style).toBe('#fff');
  expect(stencil.rule).toBe('evenodd');
  expect(transform).toEqual(parent);
});
