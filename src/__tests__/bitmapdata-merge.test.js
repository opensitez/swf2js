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
    getImageData(x, y, w, h) {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let row = 0; row < h; row++) for (let col = 0; col < w; col++) {
        const from = ((y + row) * canvas.width + x + col) * 4;
        data.set(canvas.pixels.subarray(from, from + 4), (row * w + col) * 4);
      }
      return { data, width: w, height: h };
    },
    putImageData(image, x, y) {
      for (let row = 0; row < image.height; row++) for (let col = 0; col < image.width; col++) {
        const from = (row * image.width + col) * 4;
        const to = ((y + row) * canvas.width + x + col) * 4;
        canvas.pixels.set(image.data.subarray(from, from + 4), to);
      }
    },
    fillRect() {}, clearRect() {}, drawImage() {},
  });
  return canvas;
}
function makeRuntime() {
  globalThis.document = { createElement: () => makeCanvas(), getElementById: () => null };
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}
function setPixels(bitmap, pixels) { bitmap._canvas.pixels.set(pixels.flat(2)); }
function pixel(bitmap, x, y = 0) {
  const i = (y * bitmap.width + x) * 4;
  return Array.from(bitmap._canvas.pixels.subarray(i, i + 4));
}

describe('BitmapData.merge', () => {
  it('blends each channel independently with 0, 128, and 256 multipliers', () => {
    const { builtins } = makeRuntime();
    const source = new builtins.BitmapData(1, 1, true);
    const dest = new builtins.BitmapData(1, 1, true);
    setPixels(source, [[[200, 100, 50, 128]]]);
    setPixels(dest, [[[20, 60, 100, 64]]]);
    dest.merge(source, { x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0 }, 256, 0, 128, 128);
    expect(pixel(dest, 0)).toEqual([200, 60, 75, 96]);
  });

  it('clips source and destination regions and leaves outside pixels unchanged', () => {
    const { builtins } = makeRuntime();
    const source = new builtins.BitmapData(3, 1, true);
    const dest = new builtins.BitmapData(3, 1, true);
    setPixels(source, [[[10, 20, 30, 40], [50, 60, 70, 80], [90, 100, 110, 120]]]);
    setPixels(dest, [[[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]]]);
    dest.merge(source, { x: -1, y: 0, width: 4, height: 1 }, { x: 0, y: 0 }, 256, 256, 256, 256);
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [1, 2, 3, 4], [10, 20, 30, 40], [50, 60, 70, 80],
    ]);
    dest.merge(source, { x: 0, y: 0, width: 3, height: 1 }, { x: -1, y: 0 }, 256, 256, 256, 256);
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [50, 60, 70, 80], [90, 100, 110, 120], [50, 60, 70, 80],
    ]);
  });

  it('keeps opaque destination alpha opaque', () => {
    const { builtins } = makeRuntime();
    const source = new builtins.BitmapData(1, 1, true);
    const dest = new builtins.BitmapData(1, 1, false);
    setPixels(source, [[[1, 2, 3, 0]]]);
    setPixels(dest, [[[10, 20, 30, 255]]]);
    dest.merge(source, { x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0 }, 0, 0, 0, 0);
    expect(pixel(dest, 0)).toEqual([10, 20, 30, 255]);
  });
});
