import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const runtime = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', {});
const { DropShadowFilter, GlowFilter } = runtime.packages.filters;
const clear = [0, 0, 0, 0];
const source = [20, 80, 200, 255];

function render(filter, dots) {
  const width = 7, height = 7;
  let pixels = new Uint8ClampedArray(width * height * 4);
  for (const [x, y, color = source] of dots) pixels.set(color, (y * width + x) * 4);
  runtime.applyDisplayEffects({
    canvas: { width, height },
    getImageData: () => ({ data: pixels.slice() }),
    putImageData: image => { pixels = image.data; },
  }, null, [filter]);
  return (x, y) => [...pixels.slice((y * width + x) * 4, (y * width + x + 1) * 4)];
}

describe('GlowFilter and DropShadowFilter coverage and compositing', () => {
  it('clips an inner glow to the object and keeps the untouched interior with source compositing', () => {
    expect(new GlowFilter().color).toBe(0xff0000);
    const filter = new GlowFilter(0xff0000, 1, 3, 0, 1, 1, true, false);
    const dots = [[2, 3], [3, 3], [4, 3]];
    const pixel = render(filter, dots);
    expect(pixel(1, 3)).toEqual(clear);
    expect(pixel(2, 3)).toEqual([98, 53, 133, 255]);
    expect(pixel(3, 3)).toEqual(source);
    filter.knockout = true;
    const knockout = render(filter, dots);
    expect(knockout(2, 3)).toEqual([255, 0, 0, 85]);
    expect(knockout(3, 3)).toEqual(clear);
  });

  it('blurs outer glow on one axis and preserves the source-shaped knockout hole', () => {
    const filter = new GlowFilter(0x00ff00, 1, 0, 3, 1, 2, false, true);
    const pixel = render(filter, [[3, 3]]);
    expect(pixel(3, 1)).toEqual([0, 255, 0, 28]);
    expect(pixel(3, 2)).toEqual([0, 255, 0, 57]);
    expect(pixel(3, 3)).toEqual(clear);
    expect(pixel(2, 3)).toEqual(clear);
  });

  it('separates a hidden outer source from knockout with a fractional shadow offset', () => {
    const filter = new DropShadowFilter(0.5, 0, 0xff0000, 1, 0, 0, 1, 1, false, false, true);
    let pixel = render(filter, [[3, 3]]);
    expect(pixel(3, 3)).toEqual([255, 0, 0, 128]);
    expect(pixel(4, 3)).toEqual([255, 0, 0, 128]);
    filter.knockout = true;
    pixel = render(filter, [[3, 3]]);
    expect(pixel(3, 3)).toEqual(clear);
    expect(pixel(4, 3)).toEqual([255, 0, 0, 128]);
  });

  it('uses authored radians and RGBA alpha for an inner shadow without its source', () => {
    const authored = {
      type: 'dropShadow', distance: 1, angle: Math.PI / 2, blurX: 0, blurY: 0, passes: 1,
      color: { r: 40, g: 200, b: 25, a: 128 }, strength: 1.5, inner: true, compositeSource: false,
    };
    const pixel = render(authored, [[3, 2], [3, 3], [3, 4]]);
    expect(pixel(3, 1)).toEqual(clear);
    expect(pixel(3, 2)).toEqual([40, 200, 25, 128]);
    expect(pixel(3, 3)).toEqual(clear);
    expect(pixel(3, 5)).toEqual(clear);
  });
});
