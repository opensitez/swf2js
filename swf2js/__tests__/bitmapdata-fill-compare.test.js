import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function fixture() {
  const canvases = [];
  class Canvas {
    width = 0;
    height = 0;
    reads = [];
    writes = [];
    getContext() {
      this.pixels = new Uint8ClampedArray(this.width * this.height * 4);
      return {
        drawImage: (image) => this.pixels.set(image.pixels),
        getImageData: (x, y, width, height) => {
          this.reads.push([x, y, width, height]);
          const data = new Uint8ClampedArray(width * height * 4);
          for (let row = 0; row < height; row++) {
            const start = ((y + row) * this.width + x) * 4;
            data.set(this.pixels.subarray(start, start + width * 4), row * width * 4);
          }
          return { data, width, height };
        },
        putImageData: (image, x, y, left = 0, top = 0, width = image.width, height = image.height) => {
          this.writes.push([left + x, top + y, width, height]);
          for (let row = top; row < top + height; row++) {
            const start = (row * image.width + left) * 4;
            this.pixels.set(image.data.subarray(start, start + width * 4), ((y + row) * this.width + x + left) * 4);
          }
        },
      };
    }
  }
  const document = {
    createElement() { const canvas = new Canvas(); canvases.push(canvas); return canvas; },
    getElementById: () => null,
  };
  const runtime = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', { document });
  const { BitmapData } = runtime.builtins;
  function raster(colors, width, height, transparent = true) {
    const bitmap = new BitmapData(width, height, transparent);
    colors.forEach((color, index) => bitmap._canvas.pixels.set(
      [(color >>> 16) & 255, (color >>> 8) & 255, color & 255, color >>> 24], index * 4,
    ));
    return bitmap;
  }
  return { BitmapData, raster, canvases, runtime };
}

function readAll(bitmap) {
  const values = [];
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < bitmap.width; x++) values.push(bitmap.getPixel32(x, y));
  }
  return values;
}

describe('BitmapData.floodFill', () => {
  it('fills four-connected spans and bounds the dirty write while preserving alpha boundaries', () => {
    const { raster } = fixture();
    const seed = 0xffff0000, wall = 0xff00ff00, near = 0x80ff0000, fill = 0x800000ff;
    const bitmap = raster([
      seed, wall, wall, seed,
      seed, seed, near, wall,
      wall, seed, wall, wall,
      wall, wall, seed, wall,
    ], 4, 4);
    bitmap.floodFill(0, 0, fill);
    expect(bitmap._canvas.reads).toEqual([[0, 0, 4, 4]]);
    expect(bitmap._canvas.writes).toEqual([[0, 0, 2, 3]]);
    expect(readAll(bitmap)).toEqual([
      fill, wall, wall, seed,
      fill, fill, near, wall,
      wall, fill, wall, wall,
      wall, wall, seed, wall,
    ]);
  });

  it('forces opaque replacement alpha, skips non-pixels and avoids rewriting same-color fills', () => {
    const { raster } = fixture();
    const bitmap = raster([0xff0000ff, 0xff0000ff], 2, 1, false);
    bitmap.floodFill(-1, 0, 0x0000ff00);
    bitmap.floodFill(2, 0, 0x0000ff00);
    bitmap.floodFill(0, 0, 0x000000ff);
    expect(bitmap._canvas.writes).toEqual([]);
    bitmap.floodFill(1, 0, 0x0000ff00);
    expect(readAll(bitmap)).toEqual([0xff00ff00, 0xff00ff00]);
  });
});

describe('BitmapData.compare', () => {
  it('returns RGB and alpha differences with byte wrap and leaves equal pixels clear', () => {
    const { raster, BitmapData } = fixture();
    const left = raster([0xff112233, 0x80112233, 0xff112233, 0xff112233], 4, 1);
    const right = raster([0xff112233, 0x40112233, 0x902030ff, 0xff112233], 4, 1);
    const diff = left.compare(right);
    expect(diff).toBeInstanceOf(BitmapData);
    expect(diff.transparent).toBe(true);
    expect(readAll(diff)).toEqual([0, 0x40ffffff, 0xfff1f234, 0]);
    expect(readAll(right.compare(left))).toEqual([0, 0xc0ffffff, 0xff0f0ecc, 0]);
    expect(readAll(left)).toEqual([0xff112233, 0x80112233, 0xff112233, 0xff112233]);
  });

  it('reads equal images in bounded stripes and returns dimension codes before accessing pixels', () => {
    const { BitmapData, canvases } = fixture();
    const left = new BitmapData(1024, 257, false);
    const right = new BitmapData(1024, 257, false);
    expect(left.compare(new BitmapData(5, 30))).toBe(-3);
    expect(left.compare(new BitmapData(1024, 30))).toBe(-4);
    expect(left.compare(left)).toBe(0);
    expect(left._canvas.reads).toEqual([]);
    const count = canvases.length;
    expect(left.compare(right)).toBe(0);
    expect(canvases).toHaveLength(count);
    expect(left._canvas.reads).toEqual([[0, 0, 1024, 256], [0, 256, 1024, 1]]);
    expect(right._canvas.reads).toEqual(left._canvas.reads);
  });

  it('rejects invalid and disposed input for the AS3 API', () => {
    const { BitmapData } = fixture();
    const bitmap = new BitmapData(1, 1);
    expect(() => bitmap.compare(null)).toThrow(/Expected a BitmapData/);
    const other = new BitmapData(1, 1);
    other.dispose();
    expect(() => bitmap.compare(other)).toThrow(expect.objectContaining({ name: 'ArgumentError', errorID: 2015 }));
  });
});

describe('BitmapData.pixelDissolve', () => {
  it('matches the reference permutation and resumes without revisiting the remaining pixels', () => {
    const { raster } = fixture();
    const values = [0xff000001, 0xff000002, 0xff000003, 0xff000004, 0xff000005, 0xff000006];
    const source = raster(values, 3, 2);
    const destination = raster(Array(6).fill(0), 3, 2);
    const rect = { x: 0, y: 0, width: 3, height: 2 }, point = { x: 0, y: 0 };
    // Reference Feistel cursor/pixel pairs for a six-pixel rectangle:
    // (6,2), (9,1), (11,3), (13,5), (0,4), with origin always written.
    expect(destination.pixelDissolve(source, rect, point, 0, 2, 0xffff0000)).toBe(9);
    expect(readAll(destination)).toEqual([values[0], values[1], values[2], 0, 0, 0]);
    expect(destination.pixelDissolve(source, rect, point, 9, 2)).toBe(13);
    expect(readAll(destination)).toEqual([values[0], values[1], values[2], values[3], 0, values[5]]);
    expect(destination.pixelDissolve(source, rect, point, 13, 1)).toBe(0);
    expect(readAll(destination)).toEqual(values);
    const bulk = raster(Array(6).fill(0), 3, 2);
    expect(bulk.pixelDissolve(source, rect, point, 0, 5)).toBe(0);
    expect(readAll(bulk)).toEqual(values);
  });

  it('preserves mapping through negative source and destination clips', () => {
    const { raster } = fixture();
    const source = raster([0xff101001, 0x80101002, 0xff101003, 0xff101004, 0xff101005, 0xff101006], 3, 2);
    const into = raster(Array(6).fill(0), 3, 2);
    into.pixelDissolve(source, { x: 1, y: -1, width: 4, height: 4 }, { x: -1, y: 0 }, 0, 99);
    expect(source._canvas.reads).toEqual([[2, 0, 1, 1]]);
    expect(readAll(into)).toEqual([0, 0, 0, 0xff101003, 0, 0]);
    expect(into.pixelDissolve(source, { x: 0, y: 0, width: 3, height: 2 }, { x: 5, y: 0 }, 12, 1)).toBe(0);
  });

  it('fills its own clipped source rectangle and preserves opaque alpha', () => {
    const { raster } = fixture();
    const original = 0xff101010, fill = 0xff228844;
    const bitmap = raster(Array(6).fill(original), 3, 2, false);
    const rect = { x: 1, y: 0, width: 3, height: 2 };
    bitmap.pixelDissolve(bitmap, rect, { x: 200, y: -50 }, 0, 100, 0x80228844);
    expect(bitmap._canvas.reads).toEqual([[1, 0, 2, 2]]);
    expect(readAll(bitmap)).toEqual([original, fill, fill, original, fill, fill]);
  });

  it('preserves copied alpha on transparent destinations and normalizes opaque destinations', () => {
    const { raster } = fixture();
    const source = raster([0x80446688], 1, 1);
    const rect = { x: 0, y: 0, width: 1, height: 1 }, point = { x: 0, y: 0 };
    for (const transparent of [true, false]) {
      const into = raster([0xff000000], 1, 1, transparent);
      into.pixelDissolve(source, rect, point, -7, 1);
      expect(into.getPixel32(0, 0)).toBe(transparent ? 0x80446688 : 0xff446688);
    }
  });

  it('writes just the clipped origin for zero count and validates AS3 arguments', () => {
    const { raster } = fixture();
    const bitmap = raster(Array(40).fill(0xffddeeff), 40, 1);
    const rect = { x: 1, y: 0, width: 39, height: 1 }, point = { x: 0, y: 0 };
    expect(bitmap.pixelDissolve(bitmap, rect, point, 12)).toBe(12);
    expect(bitmap._canvas.writes).toEqual([[1, 0, 1, 1]]);
    expect(bitmap.getPixel32(1, 0)).toBe(0);
    expect(bitmap.getPixel32(2, 0)).toBe(0xffddeeff);
    expect(() => bitmap.pixelDissolve(bitmap, null, point)).toThrow(/source rectangle/);
    expect(() => bitmap.pixelDissolve(bitmap, rect, point, 12, -1)).toThrow(/nonnegative/);
  });
});

describe('BitmapData.lock and unlock', () => {
  const render = (runtime, bitmaps) => {
    const images = [];
    const ctx = {
      globalAlpha: 1,
      save() {}, restore() {}, translate() {},
      drawImage(image) { images.push(image); },
    };
    for (const bitmap of bitmaps) runtime.renderDisplayTree(ctx, bitmap, 0);
    return images;
  };

  it('holds one display image for every Bitmap and leaves pixel operations live', () => {
    const { runtime, raster, canvases } = fixture();
    const source = raster([0xffff0000, 0xff0000ff], 2, 1);
    const bitmaps = [new runtime.builtins.Bitmap(source), new runtime.builtins.Bitmap(source)];
    expect(render(runtime, bitmaps)).toEqual([source._canvas, source._canvas]);
    source.lock();
    const snapshot = canvases.at(-1);
    expect(snapshot).not.toBe(source._canvas);
    source.floodFill(0, 0, 0xff00ff00);
    source.lock();
    source.floodFill(1, 0, 0xffabcdef);
    expect(canvases).toHaveLength(2);
    expect([...snapshot.pixels]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
    expect(render(runtime, bitmaps)).toEqual([snapshot, snapshot]);
    expect(readAll(source)).toEqual([0xff00ff00, 0xffabcdef]);
    expect(readAll(source.clone())).toEqual([0xff00ff00, 0xffabcdef]);

    source.unlock(new runtime.builtins.Rectangle(0, 0, 1, 1));
    expect(render(runtime, bitmaps)).toEqual([source._canvas, source._canvas]);
    expect([...source._canvas.pixels]).toEqual([0, 255, 0, 255, 171, 205, 239, 255]);
    source.unlock();
    source.lock();
    expect(render(runtime, bitmaps)[0]).not.toBe(snapshot);
  });

  it('discards the retained image when disposed', () => {
    const { raster, runtime } = fixture();
    const source = raster([0xffff0000], 1, 1);
    const bitmap = new runtime.builtins.Bitmap(source);
    source.lock();
    expect(render(runtime, [bitmap])).toHaveLength(1);
    source.dispose();
    source.lock();
    expect(render(runtime, [bitmap])).toEqual([]);
  });
});
