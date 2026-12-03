import { afterEach, describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const previousDocument = globalThis.document;
afterEach(() => {
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
});

function makeCanvas() {
  let width = 0, height = 0;
  const canvas = { pixels: new Uint8ClampedArray(0) };
  Object.defineProperties(canvas, {
    width: { get: () => width, set: (value) => { width = value; canvas.pixels = new Uint8ClampedArray(width * height * 4); } },
    height: { get: () => height, set: (value) => { height = value; canvas.pixels = new Uint8ClampedArray(width * height * 4); } },
  });
  canvas.getContext = () => ({
    canvas,
    getImageData(x, y, width, height) {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
          const from = ((y + row) * canvas.width + x + col) * 4;
          const to = (row * width + col) * 4;
          data.set(canvas.pixels.subarray(from, from + 4), to);
        }
      }
      return { data, width, height };
    },
    putImageData(image, x, y) {
      for (let row = 0; row < image.height; row++) {
        for (let col = 0; col < image.width; col++) {
          const from = (row * image.width + col) * 4;
          const to = ((y + row) * canvas.width + x + col) * 4;
          canvas.pixels.set(image.data.subarray(from, from + 4), to);
        }
      }
    },
    fillRect() {}, clearRect() {}, drawImage() {},
  });
  return canvas;
}

function createRuntime() {
  globalThis.document = { createElement: () => makeCanvas(), getElementById: () => null };
  const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
  return runtime;
}

function putPixels(bitmap, rows) {
  bitmap._canvas.pixels.set(rows.flat(2));
}

function pixel(bitmap, x, y = 0) {
  const offset = (y * bitmap.width + x) * 4;
  return Array.from(bitmap._canvas.pixels.subarray(offset, offset + 4));
}

describe('BitmapData.copyPixels', () => {
  it('clips source and destination rectangles while preserving pixel alignment', () => {
    const { builtins } = createRuntime();
    const source = new builtins.BitmapData(3, 1, true);
    putPixels(source, [[[10, 0, 0, 255], [20, 0, 0, 255], [30, 0, 0, 255]]]);
    const dest = new builtins.BitmapData(3, 1, true);
    putPixels(dest, [[[0, 0, 0, 255], [0, 0, 0, 255], [0, 0, 0, 255]]]);

    dest.copyPixels(source, { x: -1, y: 0, width: 4, height: 1 }, { x: 0, y: 0 });
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [0, 0, 0, 255], [10, 0, 0, 255], [20, 0, 0, 255],
    ]);

    dest.copyPixels(source, { x: 0, y: 0, width: 3, height: 1 }, { x: -1, y: 0 });
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [20, 0, 0, 255], [30, 0, 0, 255], [20, 0, 0, 255],
    ]);
  });

  it('multiplies source alpha by the offset alpha bitmap mask', () => {
    const { builtins } = createRuntime();
    const source = new builtins.BitmapData(2, 1, true);
    putPixels(source, [[[255, 0, 0, 255], [0, 0, 255, 128]]]);
    const mask = new builtins.BitmapData(3, 1, true);
    putPixels(mask, [[[0, 0, 0, 0], [0, 0, 0, 128], [0, 0, 0, 255]]]);
    const dest = new builtins.BitmapData(2, 1, true);
    dest.copyPixels(source, { x: 0, y: 0, width: 2, height: 1 }, { x: 0, y: 0 }, mask, { x: 1, y: 0 }, true);
    expect(pixel(dest, 0)).toEqual([255, 0, 0, 128]);
    expect(pixel(dest, 1)).toEqual([0, 0, 255, 128]);

    putPixels(dest, [[[0, 255, 0, 255], [0, 255, 0, 255]]]);
    dest.copyPixels(source, { x: 0, y: 0, width: 2, height: 1 }, { x: 0, y: 0 }, mask, { x: 2, y: 0 }, true);
    expect(pixel(dest, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(dest, 1)).toEqual([0, 255, 0, 255]); // outside alpha bitmap intersection
  });

  it('merges source alpha over destination only when mergeAlpha is true', () => {
    const { builtins } = createRuntime();
    const source = new builtins.BitmapData(1, 1, true);
    putPixels(source, [[[255, 0, 0, 128]]]);
    const dest = new builtins.BitmapData(1, 1, true);
    putPixels(dest, [[[0, 0, 255, 255]]]);

    dest.copyPixels(source, { x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0 }, null, null, false);
    expect(pixel(dest, 0)).toEqual([255, 0, 0, 128]);
    putPixels(dest, [[[0, 0, 255, 255]]]);
    dest.copyPixels(source, { x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0 }, null, null, true);
    expect(pixel(dest, 0)).toEqual([128, 0, 127, 255]);
  });

  it('preserves source and mask alpha on direct copies into transparent bitmaps', () => {
    const { builtins } = createRuntime();
    const source = new builtins.BitmapData(2, 1, true);
    putPixels(source, [[[240, 10, 20, 128], [20, 40, 220, 255]]]);
    const mask = new builtins.BitmapData(2, 1, true);
    putPixels(mask, [[[0, 0, 0, 128], [0, 0, 0, 64]]]);
    const dest = new builtins.BitmapData(2, 1, true);

    dest.copyPixels(source, { x: 0, y: 0, width: 2, height: 1 }, { x: 0, y: 0 });
    expect([pixel(dest, 0), pixel(dest, 1)]).toEqual([
      [240, 10, 20, 128], [20, 40, 220, 255],
    ]);

    dest.copyPixels(source, { x: 0, y: 0, width: 2, height: 1 }, { x: 0, y: 0 }, mask, { x: 0, y: 0 });
    expect([pixel(dest, 0), pixel(dest, 1)]).toEqual([
      [240, 10, 20, 64], [20, 40, 220, 64],
    ]);
  });

  it('keeps direct copies opaque when the destination bitmap is opaque', () => {
    const { builtins } = createRuntime();
    const source = new builtins.BitmapData(1, 1, true);
    putPixels(source, [[[240, 10, 20, 64]]]);
    const dest = new builtins.BitmapData(1, 1, false);
    dest.copyPixels(source, { x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0 });
    expect(pixel(dest, 0)).toEqual([240, 10, 20, 255]);
  });
});
