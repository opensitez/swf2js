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
    createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4), width, height }),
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

describe('BitmapData.noise', () => {
  it('matches the reference seed sequence and writes opaque alpha by default', () => {
    const { builtins } = makeRuntime();
    const bitmap = new builtins.BitmapData(2, 2, true);
    const expected = [[167, 241, 217, 255], [42, 130, 200, 255], [216, 254, 67, 255], [77, 152, 85, 255]];
    for (const seed of [1, 0]) {
      bitmap.noise(seed);
      expect([pixel(bitmap, 0, 0), pixel(bitmap, 1, 0), pixel(bitmap, 0, 1), pixel(bitmap, 1, 1)]).toEqual(expected);
    }
    bitmap.noise(-2147483648);
    expect(pixel(bitmap, 0)).toEqual([78, 226, 179, 255]);
    bitmap.noise(2147483647);
    expect(pixel(bitmap, 0)).toEqual([0, 0, 0, 255]);
  });

  it('uses one grayscale sample for all RGB and samples alpha only on transparent bitmaps', () => {
    const { builtins } = makeRuntime();
    const { ALPHA, GREEN } = builtins.BitmapDataChannel;
    const transparent = new builtins.BitmapData(2, 1, true);
    transparent.noise(1, 0, 255, ALPHA, true);
    expect([pixel(transparent, 0), pixel(transparent, 1)]).toEqual([[167, 167, 167, 241], [217, 217, 217, 42]]);
    const opaque = new builtins.BitmapData(2, 1, false);
    opaque.noise(1, 0, 255, GREEN | ALPHA);
    expect([pixel(opaque, 0), pixel(opaque, 1)]).toEqual([[0, 167, 0, 255], [0, 241, 0, 255]]);
    transparent.noise(1, 0, 255, GREEN, true);
    expect([pixel(transparent, 0), pixel(transparent, 1)]).toEqual([[167, 167, 167, 255], [241, 241, 241, 255]]);
  });

  it('uses byte-range coercion, inclusive bounds, and collapses an inverted high value', () => {
    const { builtins } = makeRuntime();
    const bitmap = new builtins.BitmapData(2, 1, true);
    bitmap.noise(1, 258, 259, 1);
    expect([pixel(bitmap, 0), pixel(bitmap, 1)]).toEqual([[3, 0, 0, 255], [3, 0, 0, 255]]);
    bitmap.noise(1, 259, 258, 7);
    expect(pixel(bitmap, 0)).toEqual([3, 3, 3, 255]);
    bitmap.noise(1, 0, 255, null);
    expect(pixel(bitmap, 0)).toEqual([0, 0, 0, 255]);
  });
});

describe('BitmapData.perlinNoise', () => {
  function pixels(bitmap) {
    return Array.from({ length: bitmap.width * bitmap.height }, (_, i) =>
      pixel(bitmap, i % bitmap.width, Math.floor(i / bitmap.width)));
  }

  // Golden bytes from Ruffle's Rust turbulence reference and Flash byte conversion.
  it('matches seeded fractal RGB samples and overwrites the whole bitmap', () => {
    const { BitmapData } = makeRuntime().builtins;
    const bitmap = new BitmapData(4, 2, true);
    const expected = [
      [127, 127, 127, 255], [132, 80, 155, 255], [116, 100, 134, 255], [125, 137, 97, 255],
      [166, 131, 118, 255], [152, 58, 141, 255], [153, 88, 146, 255], [137, 118, 100, 255],
    ];
    bitmap.perlinNoise(2.5, 3.5, 2, 1, false, true);
    expect(pixels(bitmap)).toEqual(expected);
    bitmap.perlinNoise(2.5, 3.5, 0, 1, false, false);
    expect(pixels(bitmap)).toEqual(Array(8).fill([0, 0, 0, 255]));
    bitmap.perlinNoise(2.5, 3.5, 2, 0, false, true);
    expect(pixels(bitmap)).toEqual(expected);
  });

  it('matches stitched turbulence with separate octave offsets and selected channels', () => {
    const { builtins } = makeRuntime();
    const { Point } = builtins;
    const bitmap = new builtins.BitmapData(4, 2, true);
    const { GREEN, ALPHA } = builtins.BitmapDataChannel;
    const offsets = [new Point(0.25, -0.5), new Point(1.25, 0.75)];
    bitmap.perlinNoise(2.5, 3.5, 2, -7, true, false, GREEN | ALPHA, false, offsets);
    expect(pixels(bitmap)).toEqual([
      [0, 83, 0, 74], [0, 7, 0, 51], [0, 60, 0, 54], [0, 44, 0, 83],
      [0, 55, 0, 45], [0, 105, 0, 69], [0, 20, 0, 48], [0, 17, 0, 21],
    ]);
  });

  it('uses the grayscale bank regardless of RGB flags and leaves opaque alpha intact', () => {
    const { BitmapData, BitmapDataChannel } = makeRuntime().builtins;
    const expected = [[127, 127, 127, 127], [132, 132, 132, 80], [116, 116, 116, 100], [125, 125, 125, 137]];
    for (const transparent of [true, false]) {
      const bitmap = new BitmapData(4, 2, transparent);
      bitmap.perlinNoise(2.5, 0, 2, 0, false, true, BitmapDataChannel.ALPHA, true, [{ x: 4, y: 6 }]);
      const row = expected.map(([r, g, b, a]) => [r, g, b, transparent ? a : 255]);
      expect(pixels(bitmap)).toEqual([...row, ...row]);
    }
  });
});

describe('BitmapData getPixels/setPixels', () => {
  it('writes clipped unmultiplied ARGB words in big-endian order and leaves position at end', () => {
    const { builtins, packages } = makeRuntime();
    const bitmap = new builtins.BitmapData(2, 1, true);
    setPixels(bitmap, [[[0x11, 0x22, 0x33, 0x44], [0xaa, 0xbb, 0xcc, 0xdd]]]);
    const bytes = bitmap.getPixels({ x: -1, y: 0, width: 3, height: 1 });
    expect(bytes.length).toBe(8);
    expect(bytes.position).toBe(8);
    expect(bytes.endian).toBe(packages.utils.Endian.BIG_ENDIAN);
    expect(Array.from(bytes._getU8())).toEqual([0x44, 0x11, 0x22, 0x33, 0xdd, 0xaa, 0xbb, 0xcc]);
    expect(bitmap.getPixels({ x: 4, y: 0, width: 1, height: 1 }).length).toBe(0);
  });

  it('reads from the ByteArray current position using its endian setting', () => {
    const { builtins } = makeRuntime();
    const bytes = new builtins.ByteArray();
    bytes.writeUnsignedInt(0xdeadbeef); // skipped prefix
    bytes.writeUnsignedInt(0x11223344);
    bytes.writeUnsignedInt(0xaabbccdd);
    bytes.position = 4;
    const dest = new builtins.BitmapData(2, 1, true);
    dest.setPixels({ x: 0, y: 0, width: 2, height: 1 }, bytes);
    expect(bytes.position).toBe(12);
    expect([pixel(dest, 0), pixel(dest, 1)]).toEqual([[0x22, 0x33, 0x44, 0x11], [0xbb, 0xcc, 0xdd, 0xaa]]);

    const little = new builtins.ByteArray();
    little.endian = 'littleEndian';
    little.writeUnsignedInt(0x80402010);
    little.position = 0;
    dest.setPixels({ x: 1, y: 0, width: 1, height: 1 }, little);
    expect(little.position).toBe(4);
    expect(pixel(dest, 1)).toEqual([0x40, 0x20, 0x10, 0x80]);
  });

  it('round-trips a partially clipped rectangle without touching outside pixels', () => {
    const { builtins } = makeRuntime();
    const source = new builtins.BitmapData(3, 1, true);
    setPixels(source, [[[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]]]);
    const rect = { x: -1, y: 0, width: 3, height: 1 };
    const bytes = source.getPixels(rect);
    expect(bytes.length).toBe(8);
    bytes.position = 0;
    const dest = new builtins.BitmapData(3, 1, true);
    setPixels(dest, [[[100, 101, 102, 103], [104, 105, 106, 107], [108, 109, 110, 111]]]);
    dest.setPixels(rect, bytes);
    expect(bytes.position).toBe(8);
    expect([pixel(dest, 0), pixel(dest, 1), pixel(dest, 2)]).toEqual([
      [1, 2, 3, 4], [5, 6, 7, 8], [108, 109, 110, 111],
    ]);
  });

  it('writes available pixels before reporting an incomplete byte stream', () => {
    const { builtins } = makeRuntime();
    const bytes = new builtins.ByteArray();
    bytes.writeUnsignedInt(0x7f123456);
    bytes.position = 0;
    const dest = new builtins.BitmapData(2, 1, true);
    expect(() => dest.setPixels({ x: 0, y: 0, width: 2, height: 1 }, bytes)).toThrow(/ByteArray ended/);
    expect(pixel(dest, 0)).toEqual([0x12, 0x34, 0x56, 0x7f]);
    expect(bytes.position).toBe(4);
  });
});
