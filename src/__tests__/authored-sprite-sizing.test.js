import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { parse } from '../parser/swf-parser.js';
import { decodeTag } from '../decoder/tag-decoder.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { TAG } from '../decoder/tag-types.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { buildDisplayList, buildFramesFromTags, buildSymbolClasses } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

it('seeds native superclass dimensions before laying out the original Raze 3 pause radio', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/Swf/raze-3.swf'));
  const radioId = 1450, artworkIds = [radioId, 1384, 1383], hudId = 3292;
  const definitions = [TAG.DefineSprite, TAG.DefineShape, TAG.DefineShape2, TAG.DefineShape3, TAG.DefineShape4];
  const symbols = new SymbolTable();
  let hud;
  for (const raw of doc.tags) {
    const id = raw.data[0] | (raw.data[1] << 8);
    if (!definitions.includes(raw.code)) continue;
    if (id === hudId) hud = decodeTag(raw, doc, diagnostics);
    if (artworkIds.includes(id)) symbols.set(id, decodeTag(raw, doc, diagnostics));
  }
  const placement = hud.tags.filter(raw => raw.code === TAG.PlaceObject2 || raw.code === TAG.PlaceObject3)
    .map(raw => decodeTag(raw, doc, diagnostics))
    .find(place => place.name === 'rd_qualM' && place.characterId === radioId);
  const symbolClasses = buildSymbolClasses(doc.tags.filter(raw => raw.code === TAG.SymbolClass)
    .map(raw => decodeTag(raw, doc, diagnostics))).filter(symbol => symbol.id === radioId);
  expect(symbolClasses[0]?.name).toBe('fl.controls.RadioButton');
  const { characters } = buildDisplayList([], symbols, diagnostics);
  const movedMatrix = { ...placement.matrix, a: 0.5, tx: placement.matrix.tx + 80 };
  const engine = generateTimelineEngine({
    characters, frames: buildFramesFromTags([
      placement, { type: 'ShowFrame' },
      { type: 'PlaceObject2', move: true, depth: placement.depth, matrix: movedMatrix }, { type: 'ShowFrame' },
    ]),
  }, { frameCount: 2 });
  const sandbox = { loaded: {}, ctx: null, SYMBOL_CLASSES: symbolClasses, FRAME_RATE: 24, requestAnimationFrame: () => 1 };
  sandbox.window = sandbox;
  const { root, timeline } = runInNewContext(`
    ${SWFLIB_SOURCE}
    var root = __swoof_swflib.stage.addChild(new MovieClip());
    ${engine}
    // The authored UIComponent base reads its native superclass dimensions
    // before applying custom width and scale to the placement.
    class Component extends Sprite {
      constructor() {
        super();
        __swoof_bindAs3SymbolInstance(this);
        this.baseWidth = this.width = super.width;
        this.baseHeight = this.height = super.height;
        this.placeholder = this.numChildren ? this.removeChildAt(0) : null;
      }
      get width() { return this.layoutWidth; }
      set width(value) { this.layoutWidth = value; }
      get height() { return this.layoutHeight; }
      set height(value) { this.layoutHeight = value; }
      get scaleX() { return this.width / this.baseWidth; }
      set scaleX(value) { this.width = this.baseWidth * value; }
      get scaleY() { return this.height / this.baseHeight; }
      set scaleY(value) { this.height = this.baseHeight * value; }
    }
    globalThis.RadioButton = class RadioButton extends Component {};
    window.__swoof = { root, timeline };
    timeline.enter();
    ({ root, timeline });
  `, sandbox);

  const radio = root.rd_qualM;
  expect([radio.baseWidth, radio.baseHeight]).toEqual([100, 22]);
  expect(radio.placeholder?._swoofCharacterId).toBe(1384);
  expect(radio.placeholder.parent).toBeNull();
  expect(radio.placeholder._children).toHaveLength(0);
  expect(radio.width).toBeCloseTo(100 * placement.matrix.a);
  expect(radio.height).toBeCloseTo(22 * placement.matrix.d);
  expect(radio.scaleX).toBeCloseTo(placement.matrix.a);
  expect(radio.scaleY).toBeCloseTo(placement.matrix.d);
  expect(radio.transform.matrix).toMatchObject({ a: 1, d: 1 });
  timeline.gotoAndStop(2);
  expect(root.rd_qualM).toBe(radio);
  expect(radio.numChildren).toBe(0);
  expect(radio.x).toBeCloseTo(movedMatrix.tx / 20);
  expect(radio.width).toBeCloseTo(50);
  expect(radio.transform.matrix).toMatchObject({ a: 1, d: 1 });
  radio.width = 80;
  expect(radio.scaleX).toBe(0.8);
});

it.each([
  {
    file: 'archive/Swf/strike-force-heroes-2.swf', owner: 1595, id: 1591, artwork: [1585],
    frame: 3, name: 'rarity', expected: [117.4, 14.2],
  },
  {
    file: 'archive/Swf/plazma-burst-2.swf', id: 1482, artwork: [1480, 1481],
    linkage: 'pb2_re34_fla.new_active_94', frame: 6, name: 'new_active', expected: [32, 24],
  },
])('sizes $file $name after its initially blank frames', async ({ file, owner, id, artwork, linkage, frame, name, expected }) => {
  const { doc, diagnostics } = await parse(readFileSync(file));
  const definitionCodes = [TAG.DefineSprite, TAG.DefineShape, TAG.DefineShape2, TAG.DefineShape3, TAG.DefineShape4];
  const symbols = new SymbolTable();
  for (const raw of doc.tags) {
    const characterId = raw.data[0] | (raw.data[1] << 8);
    if (definitionCodes.includes(raw.code) && [id, owner, ...artwork].includes(characterId)) {
      symbols.set(characterId, decodeTag(raw, doc, diagnostics));
    }
  }
  const placement = (owner ? symbols.get(owner).tags : doc.tags)
    .filter(raw => raw.code === TAG.PlaceObject2 || raw.code === TAG.PlaceObject3)
    .map(raw => decodeTag(raw, doc, diagnostics))
    .find(place => place.characterId === id && place.name === name);
  const symbolClasses = buildSymbolClasses(doc.tags.filter(raw => raw.code === TAG.SymbolClass)
    .map(raw => decodeTag(raw, doc, diagnostics))).filter(symbol => symbol.id === id);
  expect(symbolClasses[0]?.name).toBe(linkage);
  const { characters } = buildDisplayList([], symbols, diagnostics);
  const engine = generateTimelineEngine({
    characters, frames: buildFramesFromTags([placement, { type: 'ShowFrame' }]),
  }, { frameCount: 1 });
  const context = { loaded: {}, ctx: null, SYMBOL_CLASSES: symbolClasses, requestAnimationFrame: () => 1 };
  context.window = context;
  const { clip, root, CustomLayout, sizesOnEntry } = runInNewContext(`
    ${SWFLIB_SOURCE}
    var root = __swoof_swflib.stage.addChild(new MovieClip());
    ${engine}
    var CustomLayout;
    ${linkage ? `
      class LinkedSprite extends MovieClip {
        constructor() { super(); __swoof_bindAs3SymbolInstance(this); }
      }
      globalThis[${JSON.stringify(linkage.split('.').at(-1))}] = LinkedSprite;
      CustomLayout = class extends LinkedSprite {
        get width() { return this.layoutWidth; }
        set width(value) { this.layoutWidth = value; }
      };
    ` : ''}
    window.__swoof = { root, timeline };
    timeline.enter();
    var clip = root[${JSON.stringify(name)}], sizesOnEntry = [];
    clip.addFrameScript(${frame - 1}, function () { sizesOnEntry.push([this.width, this.height]); });
    ({ clip, root, CustomLayout, sizesOnEntry });
  `, context);

  expect([clip.width, clip.height]).toEqual([0, 0]);
  clip.gotoAndStop(frame);
  expect(clip.width).toBeCloseTo(expected[0]);
  expect(clip.height).toBeCloseTo(expected[1]);
  expect(sizesOnEntry[0][0]).toBeCloseTo(expected[0]);
  expect(sizesOnEntry[0][1]).toBeCloseTo(expected[1]);
  clip.width = expected[0] * 2;
  expect(clip.scaleX).toBeCloseTo(2);
  expect(clip.getBounds(root).width).toBeCloseTo(expected[0] * 2);
  clip.gotoAndStop(1);
  expect([clip.width, clip.height]).toEqual([0, 0]);
  clip.gotoAndStop(frame);
  expect(clip.width).toBeCloseTo(expected[0] * 2);

  if (CustomLayout) {
    const custom = new CustomLayout();
    custom.width = 77;
    custom.gotoAndStop(frame);
    expect(custom.width).toBe(77);
    expect(custom.scaleX).toBe(1);
  }
});
