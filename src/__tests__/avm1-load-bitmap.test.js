import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { AVM1_RUNTIME_FACTORY_SOURCE, SWFLIB_SOURCE } from '../runtime/index.js';
import { timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

it('loads bitmap linkage from the current movie into independently writable BitmapData', () => {
  let filterWrites = 0;
  const document = {
    getElementById() { return null; },
    createElement() {
      let pixels = new Uint8ClampedArray(4);
      return { getContext: () => ({
        drawImage(image) { pixels = new Uint8ClampedArray(image.pixels); },
        getImageData() { return { data: pixels.slice() }; },
        putImageData() { filterWrites++; },
        fillRect() {
          const [r, g, b, a] = this.fillStyle.slice(5, -1).split(',').map(Number);
          pixels = new Uint8ClampedArray([r, g, b, a * 255]);
        },
      }) };
    },
  };
  const result = runInNewContext(`
    ${SWFLIB_SOURCE}
    __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
    const createAvm1Runtime = ${AVM1_RUNTIME_FACTORY_SOURCE};
    function boot(pixels) {
      return createAvm1Runtime({
        global: globalThis, document, runtime: __swoof_swflib, swfVersion: 8,
        exportAssets: [{name: 'picture', id: 10}, {name: 'sprite', id: 11}, {name: 'missing', id: 12}],
        characters: {10: {type: 'bitmap', assetId: 20}, 11: {type: 'sprite'}, 12: {type: 'bitmap'}},
        loaded: {20: {naturalWidth: 1, naturalHeight: 1, pixels}},
        displayList: {}, spritePlay: {}, frames: [], frameScripts: [], spriteFrameScripts: {},
      });
    }
    const runtime = boot([1, 2, 3, 255]);
    const flash = runtime.globals.flash;
    const root = flash.display.BitmapData;
    const embedded = boot([4, 5, 6, 255]).globals.flash.display.BitmapData;
    const picture = root.loadBitmap('picture');
    const repeated = root.loadBitmap('picture');
    picture.setPixel32(0, 0, 0xff778899);
    const rectangles = [new root(2, 3), picture.clone(), picture].map(data => {
      const rectangle = runtime._member(data, 'rectangle');
      return [rectangle.width, rectangle.height];
    });
    runtime._setMember(picture, 'rectangle', null);
    const rectangle = runtime._member(picture, 'rectangle');
    runtime._callMethod(picture, 'applyFilter', [
      picture, rectangle, new flash.geom.Point(0, 0), new flash.filters.GlowFilter(0, 1, 0, 0),
    ]);
    const native = new __swoof_swflib.builtins.BitmapData(2, 3);
    ({
      type: picture instanceof root && new root(1, 1) instanceof root,
      separate: picture !== repeated,
      size: [picture.width, picture.height],
      rectangles,
      nativeRectangle: native.rectangle,
      nativeSize: [native.rect.width, native.rect.height],
      edited: picture.getPixel32(0, 0),
      original: repeated.getPixel32(0, 0),
      embedded: embedded.loadBitmap('picture').getPixel32(0, 0),
      missing: ['sprite', 'missing', 'unknown'].map(name => root.loadBitmap(name)),
      sharedStatic: __swoof_swflib.builtins.BitmapData.loadBitmap,
    });
  `, { document });
  expect(result).toEqual({
    type: true, separate: true, size: [1, 1],
    rectangles: [[2, 3], [1, 1], [1, 1]],
    nativeRectangle: undefined, nativeSize: [2, 3],
    edited: 0xff778899, original: 0xff010203, embedded: 0xff040506,
    missing: [undefined, undefined, undefined], sharedStatic: undefined,
  });
  expect(filterWrites).toBe(1);
});
