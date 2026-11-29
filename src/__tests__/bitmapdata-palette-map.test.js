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
function table(value) { const result = new Array(256).fill(0); result[value.index] = value.color >>> 0; return result; }

describe('BitmapData.paletteMap', () => {
  it('combines the four lookup table contributions into the mapped ARGB pixel', () => {
    const { builtins } = makeRuntime();
    const source = new builtins.BitmapData(1, 1, true);
    setPixels(source, [[[10, 20, 30, 40]]]);
    const dest = new builtins.BitmapData(1, 1, true);
    dest.paletteMap(source, { x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0 },
      table({ index: 10, color: 0x00010000 }), table({ index: 20, color: 0x00000200 }),
      table({ index: 30, color: 0x00000003 }), table({ index: 40, color: 0x04000000 }));
    expect(pixel(dest, 0)).toEqual([1, 2, 3, 4]);
  });

  it('uses identity contributions for null tables and maps only supplied channels', () => {
    const { builtins } = makeRuntime();
    const source = new builtins.BitmapData(2, 1, true);
    setPixels(source, [[[10, 20, 30, 40], [50, 60, 70, 80]]]);
    const dest = new builtins.BitmapData(2, 1, true);
    dest.paletteMap(source, { x: 0, y: 0, width: 2, height: 1 }, { x: 0, y: 0 });
    expect([pixel(dest, 0), pixel(dest, 1)]).toEqual([[10, 20, 30, 40], [50, 60, 70, 80]]);

    const redMap = table({ index: 10, color: 0x00110000 });
    dest.paletteMap(source, { x: 0, y: 0, width: 1, height: 1 }, { x: 1, y: 0 }, redMap);
    expect(pixel(dest, 1)).toEqual([17, 20, 30, 40]);
  });

  it('clips source and destination while preserving pixels outside the copied area', () => {
    const { builtins } = makeRuntime();
    const source = new builtins.BitmapData(3, 1, true);
    setPixels(source, [[[10, 1, 2, 255], [20, 3, 4, 255], [30, 5, 6, 255]]]);
    const dest = new builtins.BitmapData(3, 1, true);
    setPixels(dest, [[[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]]]);
    const redMap = new Array(256).fill(0);
    redMap[10] = 0x00aa0000; redMap[20] = 0x00bb0000; redMap[30] = 0x00cc0000;
    dest.paletteMap(source, { x: -1, y: 0, width: 4, height: 1 }, { x: 0, y: 0 }, redMap);
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [1, 2, 3, 4], [0xaa, 1, 2, 255], [0xbb, 3, 4, 255],
    ]);
    dest.paletteMap(source, { x: 0, y: 0, width: 3, height: 1 }, { x: -1, y: 0 }, redMap);
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [0xbb, 3, 4, 255], [0xcc, 5, 6, 255], [0xbb, 3, 4, 255],
    ]);
  });
});
