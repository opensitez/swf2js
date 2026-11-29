import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

describe('DisplayObject displacement', () => {
  it('filters an object-sized scratch surface and blits through the incoming and object transforms', () => {
    const allocations = [];
    class OffscreenCanvas {
      constructor(width, height) {
        allocations.push([width, height]);
        this.width = width;
        this.height = height;
        this.pixels = new Uint8ClampedArray(width * height * 4);
      }
      getContext() {
        const canvas = this;
        const stack = [];
        let matrix = [1, 1, 0, 0];
        return {
          canvas, globalAlpha: 1,
          save() { stack.push([this.globalAlpha, this.globalCompositeOperation, matrix.slice()]); },
          restore() { [this.globalAlpha, this.globalCompositeOperation, matrix] = stack.pop(); },
          setTransform(a, b, c, d, x, y) { matrix = [a, d, x, y]; },
          translate(x, y) { matrix[2] += matrix[0] * x; matrix[3] += matrix[1] * y; },
          scale(x, y) { matrix[0] *= x; matrix[1] *= y; },
          transform(a, b, c, d, x, y) { this.translate(x, y); this.scale(a, d); },
          drawImage(image, x = 0, y = 0) {
            if (this.globalCompositeOperation === 'destination-in') {
              for (let p = 0; p < canvas.pixels.length; p += 4) {
                if (image.pixels[p + 3] === 0) canvas.pixels.fill(0, p, p + 4);
              }
              return;
            }
            const px = Math.round(matrix[2] + matrix[0] * x), py = Math.round(matrix[3] + matrix[1] * y);
            for (let row = 0; row < image.height; row++) {
              const start = row * image.width * 4;
              canvas.pixels.set(image.pixels.subarray(start, start + image.width * 4), ((py + row) * canvas.width + px) * 4);
            }
          },
          getImageData(x, y, width) { return { data: canvas.pixels.slice(x * 4, (x + width) * 4) }; },
          putImageData(image) { canvas.pixels.set(image.data); },
        };
      }
    }
    const library = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', { OffscreenCanvas });
    const { Bitmap, BitmapData, BitmapDataChannel, BevelFilter, BlurFilter, ColorMatrixFilter,
      DisplacementMapFilter, DropShadowFilter, GlowFilter, GradientBevelFilter, GradientGlowFilter, Point } = library.builtins;
    const original = [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255];
    const source = new BitmapData(3, 1, true);
    source._img = { width: 3, height: 1, pixels: Uint8ClampedArray.from(original) };
    const map = new BitmapData(1, 1, false);
    map._ctx = { getImageData: () => ({ data: Uint8ClampedArray.of(0, 0, 0, 255) }) };
    const bitmap = new Bitmap(source);
    bitmap.x = 10; bitmap.y = 3;
    bitmap.scaleX = 3; bitmap.scaleY = 2;
    bitmap.filters = [new DisplacementMapFilter(map, new Point(1, 0), BitmapDataChannel.RED, 0, 2)];
    const calls = [];
    const context = {
      canvas: { width: 800, height: 600 },
      getTransform: () => ({ a: 2, b: 0, c: 0, d: 2, e: 4, f: 5 }),
      save() {}, restore() {},
      setTransform(...matrix) { calls.push(matrix); },
      drawImage(canvas, x, y) { calls.push([x, y, ...canvas.pixels]); },
    };
    library.renderDisplayTree(context, bitmap, 0);
    expect(allocations).toEqual([[3, 1]]);
    expect(calls).toEqual([
      [6, 0, 0, 4, 24, 11],
      [0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255],
    ]);
    expect([...source._img.pixels]).toEqual(original);

    const displacement = new DisplacementMapFilter(map, new Point(0, 0), BitmapDataChannel.RED, 0, 2, 0, 'color', 0x222222, 1);
    const redOffset = new ColorMatrixFilter([
      1, 0, 0, 0, 40,
      0, 1, 0, 0, 0,
      0, 0, 1, 0, 0,
      0, 0, 0, 1, 0,
    ]);
    bitmap.filters = [displacement, redOffset];
    library.renderDisplayTree(context, bitmap, 0);
    expect(calls.at(-1)).toEqual([0, 0, 74, 34, 34, 255, 40, 255, 0, 255, 40, 0, 255, 255]);
    bitmap.filters = [redOffset, displacement];
    library.renderDisplayTree(context, bitmap, 0);
    expect(calls.at(-1)).toEqual([0, 0, 34, 34, 34, 255, 40, 255, 0, 255, 40, 0, 255, 255]);
    expect(allocations).toEqual([[3, 1], [3, 1], [3, 1]]);

    bitmap.filters = [displacement, new GlowFilter(0xff00ff, 1, 3, 1, 1, 1)];
    library.renderDisplayTree(context, bitmap, 0);
    expect(calls.at(-2)).toEqual([6, 0, 0, 4, 24, 11]);
    expect(calls.at(-1)).toEqual([
      -1, 0,
      255, 0, 255, 85,
      34, 34, 34, 255, 0, 255, 0, 255, 0, 0, 255, 255,
      255, 0, 255, 85,
    ]);
    expect(allocations.slice(-2)).toEqual([[3, 1], [5, 1]]);

    bitmap.filters = [displacement, new BlurFilter(3, 1, 1)];
    library.renderDisplayTree(context, bitmap, 0);
    expect(calls.at(-2)).toEqual([6, 0, 0, 4, 24, 11]);
    expect(calls.at(-1).slice(0, 6)).toEqual([-1, 0, 34, 34, 34, 85]);
    expect(calls.at(-1).slice(-4)).toEqual([0, 0, 255, 85]);
    expect(allocations.slice(-2)).toEqual([[3, 1], [5, 1]]);

    bitmap.filters = [displacement, new DropShadowFilter(1, 0, 0xff00ff, 1, 1, 1, 1, 1)];
    library.renderDisplayTree(context, bitmap, 0);
    expect(calls.at(-2)).toEqual([6, 0, 0, 4, 24, 11]);
    expect(calls.at(-1)).toEqual([0, 0, 34, 34, 34, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 0, 255, 255]);
    expect(allocations.slice(-2)).toEqual([[3, 1], [4, 1]]);

    const gradientColors = [0xff0000, 0x00ff00, 0x0000ff];
    const gradientAlphas = [1, 0, 1];
    const ratios = [0, 128, 255];
    for (const contour of [
      new BevelFilter(1, 0, 0xff0000, 1, 0x0000ff, 1, 0, 0, 1, 1, 'outer'),
      new GradientBevelFilter(1, 0, gradientColors, gradientAlphas, ratios, 0, 0, 1, 1, 'outer'),
    ]) {
      bitmap.filters = [displacement, contour];
      library.renderDisplayTree(context, bitmap, 0);
      expect(calls.at(-2)).toEqual([6, 0, 0, 4, 24, 11]);
      expect(calls.at(-1)).toEqual([
        -1, 0, 255, 0, 0, 255, 34, 34, 34, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255,
      ]);
      expect(allocations.slice(-2)).toEqual([[3, 1], [5, 1]]);
    }

    bitmap.filters = [displacement, new GradientGlowFilter(1, 0, [0xff0000, 0x0000ff], [0, 1], [0, 255], 0, 0, 1, 1, 'outer')];
    library.renderDisplayTree(context, bitmap, 0);
    expect(calls.at(-1)).toEqual([0, 0, 34, 34, 34, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255]);
    expect(allocations.slice(-2)).toEqual([[3, 1], [4, 1]]);

    const atLocalOne = new DisplacementMapFilter(map, new Point(1, 0), BitmapDataChannel.RED, 0, 2, 0, 'clamp');
    bitmap.filters = [new BlurFilter(3, 1, 1), atLocalOne];
    library.renderDisplayTree(context, bitmap, 0);
    expect(calls.at(-2)).toEqual([6, 0, 0, 4, 24, 11]);
    expect(calls.at(-1)).toEqual([
      -1, 0,
      255, 0, 0, 85,
      127, 127, 0, 170,
      127, 127, 0, 170,
      0, 127, 127, 170,
      0, 0, 255, 85,
    ]);
    expect(allocations.slice(-2)).toEqual([[3, 1], [5, 1]]);
    expect([...source._img.pixels]).toEqual(original);

    const maskData = new BitmapData(1, 1, true);
    maskData._img = { width: 1, height: 1, pixels: Uint8ClampedArray.of(255, 255, 255, 255) };
    const mask = new Bitmap(maskData);
    mask.x = 13; mask.y = 3; mask.scaleX = 3; mask.scaleY = 2;
    bitmap.mask = mask;
    bitmap.filters = [atLocalOne, new GlowFilter(0xff00ff, 1, 3, 1, 1, 1)];
    library.renderDisplayTree(context, bitmap, 0);
    expect(calls.at(-2)).toEqual([6, 0, 0, 4, 24, 11]);
    expect(calls.at(-1)).toEqual([
      -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(allocations.slice(-3)).toEqual([[3, 1], [5, 1], [5, 1]]);
  });
});
