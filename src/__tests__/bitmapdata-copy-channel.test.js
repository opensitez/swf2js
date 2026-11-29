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

function createRuntime() {
  globalThis.document = { createElement: () => makeCanvas(), getElementById: () => null };
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

function setPixels(bitmap, pixels) { bitmap._canvas.pixels.set(pixels.flat(2)); }
function pixel(bitmap, x, y = 0) {
  const index = (y * bitmap.width + x) * 4;
  return Array.from(bitmap._canvas.pixels.subarray(index, index + 4));
}

describe('BitmapData.copyChannel', () => {
  it('copies one requested channel and preserves other destination channels', () => {
    const { builtins, packages } = createRuntime();
    const { RED, GREEN, BLUE, ALPHA } = builtins.BitmapDataChannel;
    const source = new builtins.BitmapData(2, 1, true);
    setPixels(source, [[[10, 20, 30, 40], [50, 60, 70, 80]]]);
    const dest = new builtins.BitmapData(2, 1, true);
    setPixels(dest, [[[100, 110, 120, 130], [140, 150, 160, 170]]]);

    dest.copyChannel(source, { x: 0, y: 0, width: 2, height: 1 }, { x: 0, y: 0 }, GREEN, BLUE);
    expect(pixel(dest, 0)).toEqual([100, 110, 20, 130]);
    expect(pixel(dest, 1)).toEqual([140, 150, 60, 170]);
    dest.copyChannel(source, { x: 1, y: 0, width: 1, height: 1 }, { x: 0, y: 0 }, ALPHA, RED);
    expect(pixel(dest, 0)).toEqual([80, 110, 20, 130]);
    expect(packages.display.BitmapDataChannel).toBe(builtins.BitmapDataChannel);
    expect(RED).toBe(1);
  });

  it('clips source and destination edges while keeping channels aligned', () => {
    const { builtins } = createRuntime();
    const source = new builtins.BitmapData(3, 1, true);
    setPixels(source, [[[10, 0, 0, 255], [20, 0, 0, 255], [30, 0, 0, 255]]]);
    const dest = new builtins.BitmapData(3, 1, true);
    setPixels(dest, [[[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]]]);

    dest.copyChannel(source, { x: -1, y: 0, width: 4, height: 1 }, { x: 0, y: 0 }, 1, 4);
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [1, 2, 3, 4], [5, 6, 10, 8], [9, 10, 20, 12],
    ]);
    dest.copyChannel(source, { x: 0, y: 0, width: 3, height: 1 }, { x: -1, y: 0 }, 1, 2);
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [1, 20, 3, 4], [5, 30, 10, 8], [9, 10, 20, 12],
    ]);
  });

  it('rejects unknown channel constants', () => {
    const { builtins } = createRuntime();
    const bitmap = new builtins.BitmapData(1, 1, true);
    expect(() => bitmap.copyChannel(bitmap, { x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0 }, 0, 1))
      .toThrow(/Invalid BitmapData channel/);
  });
});
