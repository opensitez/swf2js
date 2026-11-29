import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { SymbolTable } from '../decoder/symbol-table.js';
import { TAG } from '../decoder/tag-types.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

it('places local HasImage linkage data inside a live Bitmap at root and nested depths', () => {
  const bitmapDraws = [];
  function canvas() {
    const result = { width: 0, height: 0 };
    const context = {
      canvas: result,
      globalAlpha: 1,
      save() {}, restore() {}, setTransform() {}, clearRect() {}, fillRect() {},
      drawImage(image) { bitmapDraws.push([result, image]); },
    };
    result.getContext = () => context;
    return result;
  }
  const symbols = new SymbolTable();
  symbols.set(1, { type: 'Bitmap', characterId: 1 });
  symbols.set(2, { type: 'Sprite', characterId: 2, frameCount: 1, tags: [
    { code: TAG.PlaceObject3, data: Uint8Array.of(0x02, 0x10, 1, 0, 1, 0) },
    { code: TAG.ShowFrame, data: new Uint8Array() },
  ] });
  const done = { type: 'ShowFrame' };
  const data = buildDisplayList([
    { type: 'PlaceObject3', depth: 1, characterId: 1, name: 'image', hasImage: true },
    { type: 'PlaceObject2', depth: 2, characterId: 2, name: 'container' }, done,
    { type: 'PlaceObject3', depth: 1, move: true, hasImage: false, matrix: { a: 1, d: 1, tx: 80 } }, done,
    { type: 'PlaceObject2', depth: 1, move: true, characterId: 1 }, done,
  ], symbols);
  const stage = canvas();
  const image = { width: 12, height: 5 };
  const sandbox = {
    ctx: stage.getContext(), loaded: { 1: image },
    SYMBOL_CLASSES: [{ id: 1, name: 'PanelData' }],
    document: { getElementById: () => null, createElement: canvas },
    requestAnimationFrame: () => 1,
    STAGE_WIDTH: 100, STAGE_HEIGHT: 100, BACKGROUND: '#000', FRAME_RATE: 24,
  };
  const { Bitmap, BitmapData, PanelData, root, timeline } = runInNewContext(`${SWFLIB_SOURCE}
    var { Bitmap, BitmapData, MovieClip } = __swoof_swflib.builtins;
    var root = new MovieClip();
    var PanelData = class extends BitmapData {
      constructor() {
        super(12, 5);
        globalThis.__swoof_bindAs3SymbolInstance(this);
      }
    };
    ${generateTimelineEngine(data, {})}
    timeline.enterFrameScripts();
    ({ Bitmap, BitmapData, PanelData, root, timeline });`, sandbox);

  const bitmap = root.image;
  const nested = root.container.getChildAt(0);
  expect(bitmap).toBeInstanceOf(Bitmap);
  expect(nested).toBeInstanceOf(Bitmap);
  expect(bitmap.bitmapData).toBeInstanceOf(PanelData);
  expect(nested.bitmapData).toBeInstanceOf(PanelData);
  expect(nested.bitmapData).not.toBe(bitmap.bitmapData);
  expect(bitmap.parent).toBe(root);
  expect(nested.parent).toBe(root.container);
  expect(bitmap.getBounds(root)).toMatchObject({ width: 12, height: 5 });
  expect(bitmapDraws).toContainEqual([bitmap.bitmapData._getDisplayImage(), image]);
  expect(bitmapDraws).toContainEqual([nested.bitmapData._getDisplayImage(), image]);

  const replacement = new BitmapData(12, 5);
  bitmap.bitmapData = replacement;
  bitmapDraws.length = 0;
  timeline.render();
  expect(bitmapDraws.some(([, source]) => source === replacement._getDisplayImage())).toBe(true);
  expect(bitmapDraws.some(([, source]) => source === nested.bitmapData._getDisplayImage())).toBe(true);

  timeline.gotoAndStop(2);
  timeline.enterFrameScripts();
  expect(root.image).toBe(bitmap);
  expect(root.image.x).toBe(4);
  expect(root.image.bitmapData).toBe(replacement);
  timeline.gotoAndStop(3);
  timeline.enterFrameScripts();
  expect(root.image).toBeInstanceOf(PanelData);
});
