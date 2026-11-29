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

describe('BitmapData.threshold', () => {
  it.each([
    ['<', [0, 1]], ['<=', [0, 1, 2]], ['>', [3, 4, 5]],
    ['>=', [2, 3, 4, 5]], ['==', [2]], ['!=', [0, 1, 3, 4, 5]],
  ])('supports the %s comparison operator', (operation, matches) => {
    const { builtins } = makeRuntime();
    const source = new builtins.BitmapData(6, 1, true);
    setPixels(source, [[10, 20, 30, 40, 50, 60].map((v) => [v, v, v, 255])]);
    const dest = new builtins.BitmapData(6, 1, true);
    const count = dest.threshold(source, { x: 0, y: 0, width: 6, height: 1 }, { x: 0, y: 0 },
      operation, 30, 0xffff0000, 0xff, false);
    expect(count).toBe(matches.length);
    for (let x = 0; x < 6; x++) {
      expect(pixel(dest, x)).toEqual(matches.includes(x) ? [255, 0, 0, 255] : [0, 0, 0, 0]);
    }
  });

  it('applies threshold mask/color and copies nonmatches when requested', () => {
    const { builtins } = makeRuntime();
    const source = new builtins.BitmapData(3, 1, true);
    setPixels(source, [[[0x0a, 1, 2, 255], [0x09, 3, 4, 255], [0x0b, 5, 6, 255]]]);
    const dest = new builtins.BitmapData(3, 1, true);
    const count = dest.threshold(source, { x: 0, y: 0, width: 3, height: 1 }, { x: 0, y: 0 },
      '>=', 0x000a0000, 0xff00ff00, 0x00ff0000, true);
    expect(count).toBe(3);
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [0, 255, 0, 255], [9, 3, 4, 255], [0, 255, 0, 255],
    ]);
  });

  it('clips source/destination edges and rejects invalid operations', () => {
    const { builtins } = makeRuntime();
    const source = new builtins.BitmapData(3, 1, true);
    setPixels(source, [[[11, 0, 0, 255], [22, 0, 0, 255], [33, 0, 0, 255]]]);
    const dest = new builtins.BitmapData(3, 1, true);
    setPixels(dest, [[[1, 2, 3, 255], [4, 5, 6, 255], [7, 8, 9, 255]]]);
    const sourceRect = { x: -1, y: 0, width: 4, height: 1 };
    expect(dest.threshold(source, sourceRect, { x: 0, y: 0 }, '<', 0, 0, 0xff, true)).toBe(2);
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [1, 2, 3, 255], [11, 0, 0, 255], [22, 0, 0, 255],
    ]);
    dest.threshold(source, { x: 0, y: 0, width: 3, height: 1 }, { x: -1, y: 0 }, '<', 0, 0, 0xff, true);
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [22, 0, 0, 255], [33, 0, 0, 255], [22, 0, 0, 255],
    ]);
    expect(() => dest.threshold(source, { x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0 }, '===', 0))
      .toThrow(/Invalid threshold operation/);
  });
});
