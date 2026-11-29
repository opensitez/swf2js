import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const library = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;');
const { BitmapData, Point, Rectangle, BlurFilter, ColorMatrixFilter, ConvolutionFilter,
  GlowFilter, DropShadowFilter, BevelFilter, GradientBevelFilter, GradientGlowFilter,
  DisplacementMapFilter, DisplacementMapFilterMode, BitmapDataChannel } = library.builtins;
const dark = [0, 0, 0, 255], clear = [0, 0, 0, 0];

function bitmap(rows, transparent = true) {
  const raster = new BitmapData(rows[0].length, rows.length, transparent);
  const { width, height } = raster;
  const pixels = Uint8ClampedArray.from(rows.flat(2));
  const samples = [];
  raster._ctx = {
    getImageData(x, y, readWidth, readHeight) {
      samples.push([x, y, readWidth, readHeight]);
      const data = new Uint8ClampedArray(readWidth * readHeight * 4);
      for (let row = 0; row < readHeight; row++) {
        for (let col = 0; col < readWidth; col++) {
          if (x + col < 0 || x + col >= width || y + row < 0 || y + row >= height) continue;
          const offset = ((y + row) * width + x + col) * 4;
          data.set(pixels.subarray(offset, offset + 4), (row * readWidth + col) * 4);
        }
      }
      return { data, width: readWidth, height: readHeight };
    },
    putImageData(image, x, y, left, top, writeWidth, writeHeight) {
      for (let row = top; row < top + writeHeight; row++) {
        for (let col = left; col < left + writeWidth; col++) {
          const offset = (row * image.width + col) * 4;
          pixels.set(image.data.subarray(offset, offset + 4), ((y + row) * width + x + col) * 4);
        }
      }
    },
  };
  return { raster, samples, row: () => Array.from({ length: width }, (_, col) => [...pixels.subarray(col * 4, col * 4 + 4)]) };
}

describe('BitmapData filter rectangles and pixels', () => {
  it('returns enlarged anisotropic blur bounds and unchanged matrix filter bounds', () => {
    const { raster } = bitmap([[dark]]);
    const source = new Rectangle(10, 10, 40, 10);
    expect(raster.generateFilterRect(source, new BlurFilter())).toMatchObject({ x: 8, y: 8, width: 44, height: 14 });
    expect(raster.generateFilterRect(source, new BlurFilter(3, 0, 2))).toMatchObject({ x: 8, y: 10, width: 44, height: 10 });
    expect(raster.generateFilterRect(source, new ColorMatrixFilter())).toEqual(source);
    expect(raster.generateFilterRect(source, new ConvolutionFilter())).toEqual(source);
    expect(source).toMatchObject({ x: 10, y: 10, width: 40, height: 10 });
    expect(() => raster.generateFilterRect(null, new BlurFilter())).toThrow();
  });

  it('maps the original source origin, clips both ends and overwrites only destination pixels in range', () => {
    const from = bitmap([[clear, [10, 40, 20, 128], [255, 0, 0, 255]]]);
    const into = bitmap([[dark, dark, dark]], false);
    const recolor = new ColorMatrixFilter([
      0, 1, 0, 0, 7,
      1, 0, 0, 0, 9,
      0, 0, 1, 0, 0,
      0, 0, 0, 0.5, 35,
    ]);
    into.raster.applyFilter(from.raster, new Rectangle(-1, 0, 4, 1), new Point(0, 0), recolor);
    expect(into.row()).toEqual([dark, [7, 9, 0, 255], [47, 19, 20, 255]]);
    expect(from.samples).toEqual([[0, 0, 2, 1]]);
    expect(from.row()[1]).toEqual([10, 40, 20, 128]);

    const self = bitmap([[[200, 0, 0, 255], [50, 0, 0, 255], dark]]);
    self.raster.applyFilter(self.raster, new Rectangle(0, 0, 2, 1), new Point(1, 0), new ColorMatrixFilter());
    expect(self.row()).toEqual([[200, 0, 0, 255], [200, 0, 0, 255], [50, 0, 0, 255]]);
  });

  it('samples blur neighbors outside the interior selection and writes the expanded destination', () => {
    const from = bitmap([[[255, 0, 0, 240], clear, [0, 0, 255, 120], clear]]);
    const into = bitmap([[dark, dark, dark, dark, dark]]);
    into.raster.applyFilter(from.raster, new Rectangle(1, 0, 1, 1), new Point(2, 0), new BlurFilter(3, 0));
    expect(into.row()).toEqual([dark, [255, 0, 0, 80], [170, 0, 85, 120], [0, 0, 255, 40], dark]);
    expect(from.samples).toEqual([[-1, 0, 5, 1]]);
  });

  it('convolves through transparent source bounds and uses default color only beyond the bitmap', () => {
    const from = bitmap([[clear, [100, 0, 0, 255], [50, 0, 0, 255]]]);
    const into = bitmap([[dark, dark, dark, dark]]);
    const filter = new ConvolutionFilter(3, 1, [1, 0, 0], 1, 0, false, false, 0x001400, 1);
    into.raster.applyFilter(from.raster, new Rectangle(0, 0, 3, 1), new Point(1, 0), filter);
    expect(into.row()).toEqual([dark, [0, 20, 0, 255], clear, [100, 0, 0, 255]]);
    expect(from.samples).toEqual([[0, 0, 3, 1]]);
  });

  it('adds an outer glow or a knockout halo using samples beside the source rectangle', () => {
    const blue = [0, 0, 255, 255], glow = [255, 0, 0, 85];
    const from = bitmap([[blue, clear, clear]]);
    const into = bitmap([[dark, dark, dark, dark, dark]]);
    const sourceRect = new Rectangle(1, 0, 1, 1);
    const filter = new GlowFilter(0xff0000, 1, 3, 0, 1, 1);
    expect(from.raster.generateFilterRect(sourceRect, filter)).toMatchObject({ x: 0, y: 0, width: 3, height: 1 });
    into.raster.applyFilter(from.raster, sourceRect, new Point(2, 0), filter);
    expect(into.row()).toEqual([dark, blue, glow, clear, dark]);
    filter.knockout = true;
    into.raster.applyFilter(from.raster, sourceRect, new Point(2, 0), filter);
    expect(into.row()).toEqual([dark, clear, glow, clear, dark]);
  });

  it('offsets outer shadows and restricts inner shadows to the source selection', () => {
    const blue = [0, 0, 255, 255], red = [255, 0, 0, 255];
    const source = bitmap([[clear, blue, blue, clear, dark]]);
    const into = bitmap([[dark, dark, dark, dark, dark]]);
    const rect = new Rectangle(1, 0, 2, 1);
    const shadow = new DropShadowFilter(1, 180, 0xff0000, 1, 0, 0, 1, 1);
    expect(source.raster.generateFilterRect(rect, shadow)).toMatchObject({ x: 0, y: 0, width: 3, height: 1 });
    into.raster.applyFilter(source.raster, rect, new Point(2, 0), shadow);
    expect(into.row()).toEqual([dark, red, blue, blue, dark]);
    shadow.inner = true;
    expect(source.raster.generateFilterRect(rect, shadow)).toEqual(rect);
    expect(source.raster.generateFilterRect(new Rectangle(-1, 0, 3, 1), shadow))
      .toMatchObject({ x: 0, y: 0, width: 2, height: 1 });
    into.raster.applyFilter(source.raster, rect, new Point(2, 0), shadow);
    expect(into.row()).toEqual([dark, red, blue, red, dark]);
    shadow.knockout = true;
    into.raster.applyFilter(source.raster, rect, new Point(2, 0), shadow);
    expect(into.row()).toEqual([dark, red, clear, red, dark]);
  });

  it('keeps a hidden-source shadow bounded when filtering in place across a large offset', () => {
    const blue = [0, 0, 255, 255], red = [255, 0, 0, 255];
    const source = bitmap([[blue, clear]]);
    const shadow = new DropShadowFilter(4000, 0, 0xff0000, 1, 0, 0, 1, 1, false, false, true);
    source.raster.applyFilter(source.raster, new Rectangle(0, 0, 1, 1), new Point(-3999, 0), shadow);
    expect(source.row()).toEqual([clear, red]);
    expect(source.samples).toEqual([[3999, 0, 2, 1], [-1, 0, 2, 1]]);
  });

  it('uses opposing bevel offsets for both solid and gradient colors', () => {
    const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255];
    const rect = new Rectangle(1, 0, 1, 1);
    const solid = new BevelFilter(1, 0, 0xff0000, 1, 0x00ff00, 1, 0, 0, 1, 1, 'full');
    const gradient = new GradientBevelFilter(1, 0, [0xff0000, 0, 0x00ff00], [1, 0, 1], [0, 128, 255],
      0, 0, 1, 1, 'full');
    for (const filter of [solid, gradient]) {
      const from = bitmap([[clear, blue, clear]]);
      const into = bitmap([[dark, dark, dark, dark, dark]]);
      expect(from.raster.generateFilterRect(rect, filter)).toMatchObject({ x: 0, y: 0, width: 3, height: 1 });
      into.raster.applyFilter(from.raster, rect, new Point(2, 0), filter);
      expect(into.row()).toEqual([dark, red, blue, green, dark]);
      filter.type = 'inner';
      filter.knockout = true;
      into.raster.applyFilter(from.raster, rect, new Point(2, 0), filter);
      expect(into.row()).toEqual([dark, red, clear, green, dark]);
      expect(from.raster.generateFilterRect(rect, filter)).toEqual(rect);
    }
  });

  it('uses one shifted alpha window for gradient glow and skips entirely empty contours', () => {
    const red = [255, 0, 0, 255], blue = [0, 0, 255, 255];
    const from = bitmap([[blue, clear, clear]]);
    const into = bitmap([[dark, dark, dark, dark]]);
    const rect = new Rectangle(0, 0, 1, 1);
    const filter = new GradientGlowFilter(2, 0, [0, 0xff0000], [0, 1], [0, 255], 0, 0, 1, 1, 'outer', true);
    expect(from.raster.generateFilterRect(rect, filter)).toMatchObject({ x: 0, y: 0, width: 3, height: 1 });
    into.raster.applyFilter(from.raster, rect, new Point(1, 0), filter);
    expect(into.row()).toEqual([dark, clear, clear, red]);
    expect(from.samples).toEqual([[0, 0, 3, 1], [-2, 0, 3, 1]]);
    filter.alphas = [1, 1];
    into.raster.applyFilter(bitmap([[clear]]).raster, rect, new Point(1, 0), filter);
    expect(into.row()).toEqual([dark, clear, clear, clear]);
  });

  it('bounds opposing alpha snapshots for a distant in-place bevel', () => {
    const source = bitmap([[[0, 0, 255, 255], clear]]);
    const bevel = new BevelFilter(4000, 0, 0xff0000, 1, 0x00ff00, 1, 0, 0, 1, 1, 'outer', true);
    source.raster.applyFilter(source.raster, new Rectangle(0, 0, 1, 1), new Point(-3999, 0), bevel);
    expect(source.row()).toEqual([clear, [0, 255, 0, 255]]);
    expect(source.samples).toEqual([[3999, 0, 2, 1], [-1, 0, 2, 1], [7999, 0, 2, 1]]);
  });

  it('applies each displacement edge mode and keeps unchanged filter bounds', () => {
    const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255];
    const map = bitmap([[dark, dark, dark]]);
    const source = bitmap([[red, green, blue]]);
    const modes = DisplacementMapFilterMode;
    const filter = new DisplacementMapFilter(map.raster, new Point(), BitmapDataChannel.RED, 0, 4);
    const rect = new Rectangle(0, 0, 3, 1);
    expect(source.raster.generateFilterRect(rect, filter)).toEqual(rect);
    expect(library.packages.filters.DisplacementMapFilter).toBe(DisplacementMapFilter);
    expect(library.packages.filters.DisplacementMapFilterMode).toBe(modes);
    for (const [mode, expected] of [
      [modes.WRAP, [green, blue, red]], [modes.CLAMP, [red, red, red]],
      [modes.IGNORE, [red, green, red]], [modes.COLOR, [[32, 64, 128, 128], [32, 64, 128, 128], red]],
    ]) {
      const into = bitmap([[clear, clear, clear]]);
      filter.mode = mode;
      filter.color = 0x204080;
      filter.alpha = 0.5;
      into.raster.applyFilter(source.raster, rect, new Point(), filter);
      expect(into.row()).toEqual(expected);
    }
  });

  it('offsets the map in source coordinates and selects independent RGBA channels', () => {
    const cyan = [0, 255, 255, 255], blue = [0, 0, 255, 255];
    const source = bitmap([[dark, dark, blue, dark], [dark, dark, cyan, dark]]);
    const map = bitmap([[[128, 0, 255, 255]]]);
    const point = new Point(1, 0);
    const filter = new DisplacementMapFilter(map.raster, point, BitmapDataChannel.ALPHA, BitmapDataChannel.GREEN,
      256 / 127, -2, DisplacementMapFilterMode.CLAMP);
    const clone = filter.clone();
    point.x = 8;
    clone.mapPoint.x = 9;
    expect(clone.mapPoint.x).toBe(1);
    expect(clone.mapBitmap).toBe(map.raster);
    expect(() => { clone.mode = 'unknown'; }).toThrow(/Invalid displacement map mode/);
    expect(() => { clone.mapBitmap = null; }).toThrow();
    const into = bitmap([[dark, dark, dark]]);
    into.raster.applyFilter(source.raster, new Rectangle(1, 0, 2, 1), new Point(1, 0), filter);
    expect(into.row()).toEqual([dark, cyan, blue]);
    expect(map.samples).toEqual([[0, 0, 1, 1]]);
  });

  it('interpolates premultiplied pixels and snapshots aliased bitmap and map data', () => {
    const red = [255, 0, 0, 255];
    const source = bitmap([[red, clear]]);
    const map = bitmap([[[192, 0, 0, 255]]]);
    const smooth = new DisplacementMapFilter(map.raster, null, BitmapDataChannel.RED, 0, 2);
    source.raster.applyFilter(source.raster, new Rectangle(0, 0, 1, 1), new Point(0, 0), smooth);
    expect(source.row()).toEqual([[255, 0, 0, 128], clear]);
    const aliased = bitmap([[[0, 10, 0, 255], [0, 20, 0, 255], [0, 30, 0, 255]]]);
    const offset = new DisplacementMapFilter(aliased.raster, null, BitmapDataChannel.RED, 0, 2);
    aliased.raster.applyFilter(aliased.raster, new Rectangle(0, 0, 3, 1), new Point(), offset);
    expect(aliased.row()).toEqual([[0, 30, 0, 255], [0, 10, 0, 255], [0, 20, 0, 255]]);
    expect(() => bitmap([[dark]], false).raster.applyFilter(aliased.raster, new Rectangle(0, 0, 1, 1),
      new Point(), offset)).toThrow(/matching bitmap transparency/);
  });
});
