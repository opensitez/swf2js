import { afterEach, describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const oldDocument = globalThis.document;
afterEach(() => {
  if (oldDocument === undefined) delete globalThis.document;
  else globalThis.document = oldDocument;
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

function put(bitmap, x, y, alpha) {
  bitmap._canvas.pixels[(y * bitmap.width + x) * 4 + 3] = alpha;
}

describe('BitmapData.hitTest', () => {
  it('checks points and rectangles against alpha threshold', () => {
    const { builtins } = makeRuntime();
    const bitmap = new builtins.BitmapData(3, 2, true);
    put(bitmap, 1, 0, 128);
    const origin = { x: 10, y: 20 };

    expect(bitmap.hitTest(origin, 128, { x: 11, y: 20 })).toBe(true);
    expect(bitmap.hitTest(origin, 129, { x: 11, y: 20 })).toBe(false);
    expect(bitmap.hitTest(origin, 1, { x: 12, y: 20, width: 1, height: 1 })).toBe(false);
    expect(bitmap.hitTest(origin, 128, { x: 10, y: 20, width: 2, height: 1 })).toBe(true);
  });

  it('compares overlapping bitmap alpha using each threshold and supplied placement points', () => {
    const { builtins } = makeRuntime();
    const first = new builtins.BitmapData(3, 1, true);
    const second = new builtins.BitmapData(2, 1, true);
    put(first, 1, 0, 180);
    put(second, 0, 0, 200);

    expect(first.hitTest({ x: 10, y: 5 }, 170, second, { x: 11, y: 5 }, 190)).toBe(true);
    expect(first.hitTest({ x: 10, y: 5 }, 181, second, { x: 11, y: 5 }, 190)).toBe(false);
    expect(first.hitTest({ x: 10, y: 5 }, 1, second, { x: 12, y: 5 }, 1)).toBe(false);
  });

  it('treats opaque bitmap data as a filled rectangle', () => {
    const { builtins } = makeRuntime();
    const bitmap = new builtins.BitmapData(2, 2, false);
    expect(bitmap.hitTest({ x: 4, y: 7 }, 255, { x: 5, y: 8 })).toBe(true);
    expect(bitmap.hitTest({ x: 4, y: 7 }, 255, { x: 6, y: 8 })).toBe(false);
  });
});
