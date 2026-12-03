import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const runtime = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', {});
const { BlurFilter } = runtime.packages.filters;
const width = 7, height = 7;

function render(filter, dots = [[3, 3, 200, 50, 10, 240]]) {
  let pixels = new Uint8ClampedArray(width * height * 4);
  for (const [x, y, ...color] of dots) pixels.set(color, (y * width + x) * 4);
  runtime.applyDisplayEffects({
    canvas: { width, height },
    getImageData: () => ({ data: pixels.slice() }),
    putImageData: image => { pixels = image.data; },
  }, null, [filter]);
  return {
    pixel: (x, y) => [...pixels.slice((y * width + x) * 4, (y * width + x + 1) * 4)],
    alpha: (x, y) => pixels[(y * width + x) * 4 + 3],
  };
}

describe('BlurFilter separable pixel kernel', () => {
  it('blurs independent axes with weighted fractional box edges', () => {
    const output = render(new BlurFilter(3, 2, 1));
    expect(output.pixel(3, 3)).toEqual([200, 50, 10, 40]);
    expect(output.pixel(2, 3)).toEqual([200, 50, 10, 40]);
    expect(output.pixel(2, 2)).toEqual([200, 50, 10, 20]);
    expect(output.alpha(1, 3)).toBe(0);
    expect(output.alpha(3, 1)).toBe(0);
    expect(render(new BlurFilter(0, 3, 1)).alpha(3, 2)).toBe(80);
    expect(render(new BlurFilter(0, 3, 1)).alpha(2, 3)).toBe(0);
  });

  it('repeats each requested quality pass for programmatic and authored filters', () => {
    for (const filter of [new BlurFilter(3, 0, 2), { type: 'blur', blurX: 3, blurY: 0, passes: 2 }]) {
      const output = render(filter);
      expect([1, 2, 3, 4, 5].map(x => output.alpha(x, 3))).toEqual([27, 53, 80, 53, 27]);
    }
    expect(render(new BlurFilter(3, 3, 0)).alpha(3, 3)).toBe(240);
  });

  it('blurs premultiplied pixels and treats samples beyond the canvas as transparent', () => {
    const output = render(new BlurFilter(3, 0, 1), [[0, 3, 255, 0, 0, 240], [1, 3, 0, 0, 255, 120]]);
    expect(output.pixel(0, 3)).toEqual([170, 0, 85, 120]);
    expect(output.pixel(2, 3)).toEqual([0, 0, 255, 40]);
  });
});
