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
  });
  return canvas;
}

function makeRuntime() {
  globalThis.document = { createElement: () => makeCanvas(), getElementById: () => null };
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

function put(bitmap, x, y, rgba) {
  bitmap._canvas.pixels.set(rgba, (y * bitmap.width + x) * 4);
}

describe('BitmapData.getColorBoundsRect', () => {
  it('bounds matching masked colors across the bitmap', () => {
    const { builtins } = makeRuntime();
    const bitmap = new builtins.BitmapData(4, 3, true);
    put(bitmap, 1, 0, [0x11, 0x20, 0x30, 0xff]);
    put(bitmap, 3, 2, [0x11, 0x99, 0x88, 0xff]);

    const bounds = bitmap.getColorBoundsRect(0x00ff0000, 0x00110000);
    expect([bounds.x, bounds.y, bounds.width, bounds.height]).toEqual([1, 0, 3, 3]);
  });

  it('finds nontransparent pixels when searching for nonmatching alpha values', () => {
    const { builtins } = makeRuntime();
    const bitmap = new builtins.BitmapData(3, 2, true);
    put(bitmap, 1, 0, [10, 20, 30, 0x80]);
    put(bitmap, 2, 1, [40, 50, 60, 0xff]);

    const bounds = bitmap.getColorBoundsRect(0xff000000, 0, false);
    expect([bounds.x, bounds.y, bounds.width, bounds.height]).toEqual([1, 0, 2, 2]);
  });

  it('returns an empty rectangle when no pixels satisfy the search', () => {
    const { builtins } = makeRuntime();
    const bitmap = new builtins.BitmapData(2, 1, true);
    put(bitmap, 0, 0, [1, 2, 3, 0xff]);
    put(bitmap, 1, 0, [4, 5, 6, 0xff]);

    const bounds = bitmap.getColorBoundsRect(0xffffffff, 0xffffffff);
    expect([bounds.x, bounds.y, bounds.width, bounds.height]).toEqual([0, 0, 0, 0]);
  });
});
