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

describe('BitmapData getVector/setVector', () => {
  it('returns row-major unsigned ARGB pixels from a clipped rectangle', () => {
    const { builtins } = makeRuntime();
    const bitmap = new builtins.BitmapData(2, 2, true);
    setPixels(bitmap, [
      [[1, 2, 3, 4], [5, 6, 7, 8]],
      [[9, 10, 11, 12], [13, 14, 15, 16]],
    ]);
    const values = bitmap.getVector({ x: -1, y: 0, width: 2, height: 2 });
    expect(Array.from(values)).toEqual([0x04010203, 0x0c090a0b]);
    expect(values.fixed).toBe(false);
    expect(Array.from(bitmap.getVector({ x: 5, y: 0, width: 1, height: 1 }))).toEqual([]);
  });

  it('writes vector pixels into the clipped area and leaves other pixels unchanged', () => {
    const { builtins } = makeRuntime();
    const bitmap = new builtins.BitmapData(3, 1, true);
    setPixels(bitmap, [[[1, 1, 1, 1], [2, 2, 2, 2], [3, 3, 3, 3]]]);
    bitmap.setVector({ x: -1, y: 0, width: 3, height: 1 }, [0xff112233, 0x80445566]);
    expect([pixel(bitmap, 0), pixel(bitmap, 1), pixel(bitmap, 2)]).toEqual([
      [0x11, 0x22, 0x33, 0xff], [0x44, 0x55, 0x66, 0x80], [3, 3, 3, 3],
    ]);
    bitmap.setVector({ x: 0, y: 0, width: 1, height: 1 }, [0xffaabbcc]);
    expect(pixel(bitmap, 0)).toEqual([0xaa, 0xbb, 0xcc, 0xff]);
  });

  it('throws after applying available values when the input vector is short', () => {
    const { builtins } = makeRuntime();
    const bitmap = new builtins.BitmapData(2, 1, true);
    expect(() => bitmap.setVector({ x: 0, y: 0, width: 2, height: 1 }, [0xff123456]))
      .toThrow(/inputVector does not contain enough pixels/);
    expect(pixel(bitmap, 0)).toEqual([0x12, 0x34, 0x56, 0xff]);
    expect(pixel(bitmap, 1)).toEqual([0, 0, 0, 0]);
  });
});
