import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const CLEAR = [0, 0, 0, 0];
const SOURCE = [30, 70, 110, 255];
const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];
const library = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', {});
const { BevelFilter, BitmapFilter, BitmapFilterType, BitmapFilterQuality,
  GradientBevelFilter, GradientGlowFilter } = library.packages.filters;

function render(rows, filter) {
  const width = rows[0].length, height = rows.length;
  const pixels = Uint8ClampedArray.from(rows.flat(2));
  const context = {
    canvas: { width, height },
    getImageData: () => ({ data: pixels.slice() }),
    putImageData: ({ data }) => pixels.set(data),
  };
  library.applyDisplayEffects(context, null, [filter]);
  return rows.map((row, y) => row.map((_, x) => [...pixels.slice((y * width + x) * 4, (y * width + x + 1) * 4)]));
}

function bevel(type, knockout = false) {
  return new BevelFilter(1, 0, 0xff0000, 1, 0x0000ff, 1, 0, 0, 1, BitmapFilterQuality.LOW, type, knockout);
}

describe('BevelFilter', () => {
  const row = [CLEAR, CLEAR, SOURCE, SOURCE, SOURCE, CLEAR, CLEAR];

  it('draws opposing highlight and shadow with inner, outer and full clipping', () => {
    const filter = bevel(BitmapFilterType.INNER);
    expect(filter).toBeInstanceOf(BitmapFilter);
    expect(filter.clone()).toEqual(filter);
    expect(render([row], filter)[0]).toEqual([CLEAR, CLEAR, RED, SOURCE, BLUE, CLEAR, CLEAR]);
    expect(render([row], bevel(BitmapFilterType.OUTER))[0]).toEqual([CLEAR, RED, SOURCE, SOURCE, SOURCE, BLUE, CLEAR]);
    expect(render([row], bevel(BitmapFilterType.FULL))[0]).toEqual([CLEAR, RED, RED, SOURCE, BLUE, BLUE, CLEAR]);
    filter.angle = 180;
    expect(render([row], filter)[0]).toEqual([CLEAR, CLEAR, BLUE, SOURCE, RED, CLEAR, CLEAR]);
  });

  it('preserves antialiased inner coverage and omits source fill on knockout', () => {
    const filter = bevel(BitmapFilterType.INNER, true);
    filter.strength = 0.5;
    filter.highlightAlpha = 0.5;
    expect(render([row], filter)[0]).toEqual([
      CLEAR, CLEAR, [255, 0, 0, 64], CLEAR, [0, 0, 255, 128], CLEAR, CLEAR,
    ]);
    filter.knockout = false;
    expect(render([[CLEAR, [30, 70, 110, 128], SOURCE, SOURCE, CLEAR]], filter)[0][1]).toEqual([86, 52, 82, 128]);
  });

  it('reads authored radians, RGBA and onTop, and honors compositeSource', () => {
    const filter = {
      type: 'bevel', angle: Math.PI / 2, distance: 1, blurX: 0, blurY: 0, strength: 1, passes: 0,
      highlightColor: { r: 255, g: 0, b: 0, a: 255 }, shadowColor: { r: 0, g: 0, b: 255, a: 255 },
      inner: true, onTop: true, knockout: false, compositeSource: false,
    };
    expect(render(row.map(pixel => [pixel]), filter).flat()).toEqual([CLEAR, RED, RED, CLEAR, BLUE, BLUE, CLEAR]);
  });

  it('spreads fractional offsets and separate blur axes over repeated passes', () => {
    const filter = bevel(BitmapFilterType.OUTER);
    filter.distance = 0.5;
    expect(render([row], filter)[0][1]).toEqual([255, 0, 0, 128]);
    filter.distance = 1;
    filter.blurX = 2;
    expect(render([row], filter)[0][0]).toEqual([255, 0, 0, 85]);
    filter.quality = BitmapFilterQuality.MEDIUM;
    expect(render([row], filter)[0][0]).toEqual([255, 0, 0, 85]);
    expect(render([row], filter)[0][1]).toEqual([255, 0, 0, 142]);
    filter.blurX = 0;
    filter.blurY = 2;
    filter.quality = 1;
    const transparent = row.map(() => CLEAR);
    expect(render([transparent, row, transparent], filter)[0][1]).toEqual([255, 0, 0, 85]);
  });
});

describe('gradient filters', () => {
  const colors = [0xff0000, 0x00ff00, 0x0000ff];
  const ratios = [0, 128, 255];
  const row = [CLEAR, CLEAR, SOURCE, SOURCE, SOURCE, CLEAR, CLEAR];

  it('maps highlight, base fill and shadow to separate gradient bevel stops', () => {
    const filter = new GradientBevelFilter(1, 0, colors, [1, 0.5, 1], ratios, 0, 0, 1, 1, 'full', true);
    expect(filter).toBeInstanceOf(BitmapFilter);
    expect(render([row], filter)[0]).toEqual([CLEAR, RED, RED, [0, 255, 0, 128], BLUE, BLUE, CLEAR]);
    const cloned = filter.clone();
    const mutableStops = cloned.colors;
    mutableStops[0] = 0;
    expect(cloned.colors).toEqual(colors);
    cloned.colors = mutableStops;
    expect(filter.colors).toEqual(colors);
    expect(render([row], cloned)[0][1]).toEqual([0, 0, 0, 255]);
  });

  it('shifts glow in its authored direction and interpolates across coverage', () => {
    const filter = new GradientGlowFilter(0.5, 0, [0xff0000, 0x0000ff], [0, 1], [0, 255], 0, 0, 1, 1, 'outer', true);
    expect(render([row], filter)[0]).toEqual([CLEAR, CLEAR, CLEAR, CLEAR, CLEAR, [127, 0, 128, 128], CLEAR]);
    const authored = {
      type: 'gradientGlow', distance: 1, angle: Math.PI / 2, strength: 1, inner: false, onTop: true,
      colors: [{ r: 255, g: 0, b: 0, a: 0 }, { r: 0, g: 0, b: 255, a: 255 }],
      ratios: [0, 255], passes: 0, compositeSource: false,
    };
    expect(render(row.map(pixel => [pixel]), authored).flat()).toEqual([CLEAR, CLEAR, CLEAR, BLUE, BLUE, BLUE, CLEAR]);
  });

  it('uses stop alpha for an inner glow and skips a zero-strength gradient', () => {
    const filter = new GradientGlowFilter(0, 0, colors, [0, 0.5, 0.25], ratios, 0, 0, 1, 1, 'inner');
    expect(render([row], filter)[0][2]).toEqual([22, 52, 146, 255]);
    filter.strength = 0;
    expect(render([row], filter)[0]).toEqual(row);
  });
});
