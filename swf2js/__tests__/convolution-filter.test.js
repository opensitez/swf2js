import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function fixture(rows) {
  const width = rows[0].length;
  const height = rows.length;
  const pixels = Uint8ClampedArray.from(rows.flat(2));
  const context = {
    canvas: { width, height },
    getImageData: () => ({ data: pixels.slice() }),
    putImageData: ({ data }) => pixels.set(data),
  };
  const library = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', {});
  return {
    library,
    apply: (filters) => library.applyDisplayEffects(context, null, filters),
    pixel: (x, y) => [...pixels.slice((y * width + x) * 4, (y * width + x + 1) * 4)],
  };
}

const CLEAR = [0, 0, 0, 0];
const RED = [80, 10, 0, 128];
const BLUE = [10, 50, 200, 220];

describe('ConvolutionFilter', () => {
  it('uses the original pixels for each row-major tap and clamps at the visible rectangle', () => {
    const raster = fixture([[CLEAR, RED, BLUE, CLEAR]]);
    const { ConvolutionFilter, BitmapFilter } = raster.library.packages.filters;
    const filter = new ConvolutionFilter(3, 1, [1, 1, 0], 2, 5);
    expect(filter).toBeInstanceOf(BitmapFilter);
    const clone = filter.clone();
    clone.matrix[0] = 0;
    expect(filter.matrix).toEqual([1, 1, 0]);
    raster.apply([filter]);
    expect(raster.pixel(0, 0)).toEqual(CLEAR);
    expect(raster.pixel(1, 0)).toEqual([85, 15, 5, 128]);
    expect(raster.pixel(2, 0)).toEqual([50, 35, 105, 220]);
    expect(raster.pixel(3, 0)).toEqual(CLEAR);
  });

  it('samples default RGBA off the image and transparent pixels inside the image', () => {
    const raster = fixture([[CLEAR, RED, CLEAR, BLUE, CLEAR]]);
    const filter = new raster.library.packages.filters.ConvolutionFilter(3, 1, [1, 0, 0], 0, 4, false, false, 0x14283c, 1);
    raster.apply([filter]);
    expect(filter.divisor).toBe(1);
    expect(raster.pixel(0, 0)).toEqual(CLEAR);
    expect(raster.pixel(1, 0)).toEqual([24, 44, 64, 255]);
    expect(raster.pixel(2, 0)).toEqual([84, 14, 4, 132]);
    expect(raster.pixel(3, 0)).toEqual([4, 4, 4, 4]);
    expect(raster.pixel(4, 0)).toEqual(CLEAR);
  });

  it('applies authored vertical convolution after earlier filters on a finite raster', () => {
    const raster = fixture([[CLEAR], [RED], [BLUE], [CLEAR]]);
    const authored = {
      type: 'convolution', matrixX: 1, matrixY: 3, matrix: [0, 0, 1],
      divisor: 1, bias: -5, clamp: false, preserveAlpha: false,
      defaultColor: { r: 180, g: 130, b: 3, a: 60 },
    };
    const brightenRed = new raster.library.packages.filters.ColorMatrixFilter([
      1, 0, 0, 0, 20,
      0, 1, 0, 0, 0,
      0, 0, 1, 0, 0,
      0, 0, 0, 1, 0,
    ]);
    raster.apply([brightenRed, authored]);

    expect(raster.pixel(0, 0)).toEqual(CLEAR);
    expect(raster.pixel(0, 1)).toEqual([25, 45, 195, 215]);
    expect(raster.pixel(0, 2)).toEqual([175, 125, 0, 55]);
    expect(raster.pixel(0, 3)).toEqual(CLEAR);
  });
});
