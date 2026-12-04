import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from '../parser/swf-parser.js';
import { decode, decodeTag } from '../decoder/tag-decoder.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { TAG } from '../decoder/tag-types.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { buildDisplayList, buildSymbolClasses } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

function defineScalingGrid(id, xMin, xMax, yMin, yMax) {
  const encodedRect = '01011' + [xMin, xMax, yMin, yMax]
    .map(value => (value & 2047).toString(2).padStart(11, '0')).join('');
  const bytes = encodedRect.match(/.{1,8}/g).map(byte => parseInt(byte.padEnd(8, '0'), 2));
  return decodeTag({ code: TAG.DefineScalingGrid, data: Uint8Array.of(id & 255, id >> 8, ...bytes) });
}

function rectangle(w, h) {
  return { type: 'shape', bounds: { x: 0, y: 0, w, h }, draws: [
    { fill: { type: 'solid', color: '#fff' }, path: [['M', 0, 0], ['L', w, 0], ['L', w, h], ['L', 0, h], ['Z']] },
  ] };
}

function renderScalingGrid(matrix) {
  const engine = generateTimelineEngine({
    frames: [{ places: [{ depth: 1, characterId: 3, matrix: { a: 0, b: 2, c: -3, d: 0, tx: 200, ty: 400 } }] }],
    characters: {
      1: rectangle(30, 20),
      2: { type: 'sprite', scalingGrid: { x: 4, y: 3, w: 22, h: 14 }, frames: [{ places: [
        { depth: 1, characterId: 1 }, { depth: 2, characterId: 4 },
      ] }] },
      3: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 2, matrix }] }] },
      4: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 5 }] }] },
      5: rectangle(2, 2),
    },
  }, { frameCount: 1 });
  const clips = [], fills = [], savedTransforms = [];
  let transform, rect;
  const ctx = {
    setTransform(...matrix) { transform = matrix; },
    save() { savedTransforms.push(transform); },
    restore() { transform = savedTransforms.pop(); },
    beginPath() {},
    rect(...points) { rect = points; },
    clip() { clips.push({ rect, transform }); },
    fillRect() {},
    fill() { fills.push(transform); },
  };
  class Path2D { moveTo() {} lineTo() {} closePath() {} }
  new Function('ctx', 'Path2D', `
    var BACKGROUND = '#000', STAGE_WIDTH = 100, STAGE_HEIGHT = 100, loaded = {};
    ${engine}
    timeline.render();
  `)(ctx, Path2D);
  return { clips, fills };
}

describe('DefineScalingGrid', () => {
  it('links a one-twip splitter and ignores zero-width rectangles', () => {
    const tag = defineScalingGrid(7, -20, -19, 30, 50);
    expect(tag).toMatchObject({ characterId: 7, splitter: { xMin: -20, xMax: -19, yMin: 30, yMax: 50 } });
    const symbols = new SymbolTable();
    for (const characterId of [7, 8]) {
      symbols.set(characterId, { type: 'Sprite', characterId, frameCount: 1, tags: [] });
    }
    const { characters } = buildDisplayList([tag, defineScalingGrid(8, 0, 0, 30, 50)], symbols);
    expect(characters[7].scalingGrid).toEqual({ x: -1, y: 1.5, w: 0.05, h: 1 });
    expect(characters[8].scalingGrid).toBeUndefined();
  });

  it('keeps corner sizes in the parent space and scales only the outer sprite artwork', () => {
    const { clips, fills } = renderScalingGrid({ a: 2, b: 0, c: 0, d: 3, tx: 40, ty: 60 });
    expect(clips).toHaveLength(9);
    expect(clips[0]).toEqual({ rect: [0, 0, 4, 3], transform: [0, 2, -3, 0, 1, 24] });
    expect(clips[4].rect).toEqual([4, 3, 22, 14]);
    expect(clips[4].transform[1]).toBeCloseTo(2 * 52 / 22);
    expect(clips[4].transform[2]).toBeCloseTo(-3 * 54 / 14);
    expect(clips[8]).toEqual({ rect: [26, 17, 4, 3], transform: [0, 2, -3, 0, -119, 84] });
    expect(fills).toHaveLength(10);
    expect(fills.at(-1)).toEqual([0, 4, -9, 0, 1, 24]);
  });

  it('uses ordinary scaling for a rotated placement or when its center cannot fit', () => {
    for (const matrix of [
      { a: 1, b: 1, c: -1, d: 1, tx: 0, ty: 0 },
      { a: 0.2, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
    ]) {
      const { clips, fills } = renderScalingGrid(matrix);
      expect(clips).toEqual([]);
      expect(fills).toHaveLength(2);
    }
  });

  it('sizes a script-created Strike Force Heroes 2 slider track through its authored splitter', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/strike-force-heroes-2.swf'));
    const { tags, symbolTable } = decode(doc, diagnostics);
    const symbol = buildSymbolClasses(tags).find(linkage => linkage.name === 'SliderTrack_skin');
    expect(symbol.id).toBe(2437);
    const selected = new SymbolTable();
    for (const id of [2437, 2436]) selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList(tags.filter(tag => tag.type === 'DefineScalingGrid'), selected, diagnostics);
    const engine = generateTimelineEngine({ frames: [{ places: [] }], characters }, { frameCount: 1 });

    let transform = [1, 0, 0, 1, 0, 0];
    const stack = [], slices = [], sliceAlphas = [];
    let rect;
    const gradient = () => ({ addColorStop() {} });
    const ctx = {
      globalAlpha: 1, setTransform(...matrix) { transform = matrix; },
      getTransform() {
        const [a, b, c, d, e, f] = transform;
        return { a, b, c, d, e, f };
      },
      transform(a, b, c, d, e, f) {
        const [u, v, w, x, y, z] = transform;
        transform = [u * a + w * b, v * a + x * b, u * c + w * d, v * c + x * d, u * e + w * f + y, v * e + x * f + z];
      },
      translate(x, y) { this.transform(1, 0, 0, 1, x, y); },
      scale(x, y) { this.transform(x, 0, 0, y, 0, 0); },
      rotate(angle) { this.transform(Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0); },
      save() { stack.push([transform, this.globalAlpha]); },
      restore() { [transform, this.globalAlpha] = stack.pop(); },
      beginPath() {}, fill() {}, stroke() {},
      rect(...points) { rect = points; },
      clip() { slices.push({ rect, transform }); sliceAlphas.push(this.globalAlpha); },
      createLinearGradient: gradient, createRadialGradient: gradient,
    };
    class Path2D { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} }
    const { draw, skin, parent, custom } = new Function('ctx', 'Path2D', 'SYMBOL_CLASSES', `
      ${SWFLIB_SOURCE}
      var STAGE_WIDTH = 500, STAGE_HEIGHT = 500, BACKGROUND = '#000', loaded = [];
      ${engine}
      class SliderTrack_skin extends MovieClip {
        constructor() { super(); globalThis.__swoof_bindAs3SymbolInstance(this); }
      }
      SliderTrack_skin.__swoofQualifiedName = 'SliderTrack_skin';
      class CustomSkin extends SliderTrack_skin {
        get width() { return this._width; }
        set width(value) { this._width = value; }
      }
      CustomSkin.__swoofQualifiedName = 'SliderTrack_skin';
      const parent = new MovieClip();
      const skin = parent.addChild(new SliderTrack_skin());
      parent.transform.matrix = new Matrix(0, 2, -3, 0, 10, 20);
      const custom = new CustomSkin();
      const draw = rotation => {
        skin.rotation = rotation;
        __swoof_swflib.renderDisplayTree(ctx, parent);
      };
      return { draw, skin, parent, custom };
    `)(ctx, Path2D, [symbol]);

    expect(skin.width).toBe(80);
    expect(skin.height).toBe(3);
    skin.x = 5;
    skin.width = 160;
    skin.height = 6;
    expect([skin.scaleX, skin.scaleY]).toEqual([2, 2]);
    expect(skin.getBounds(skin)).toMatchObject({ width: 80, height: 3 });
    expect(skin.getBounds(parent)).toMatchObject({ x: 5, width: 160, height: 6 });
    expect(skin.hitTestPoint(-2, 336)).toBe(true);
    expect(skin.hitTestPoint(-2, 351)).toBe(false);
    expect(skin.x).toBe(5);
    skin.x = 0;

    skin.width = 0;
    expect([skin.width, skin.scaleX, skin.scaleY]).toEqual([0, 0, 2]);
    skin.width = 160;
    expect([skin.width, skin.scaleX, skin.scaleY]).toEqual([160, 2, 2]);
    custom.width = 117;
    expect([custom.width, custom.scaleX]).toEqual([117, 1]);

    skin.getChildAt(0).alpha = 0.5;
    draw(0);
    expect(slices).toHaveLength(9);
    expect(sliceAlphas).toEqual(Array(9).fill(0.5));
    expect(slices[0]).toEqual({ rect: [0, 0, 2.25, 0.05], transform: [0, 2, -3, 0, 10, 20] });
    expect(slices[4].transform[1]).toBeCloseTo(2 * 155.75 / 75.75);
    slices.length = 0;
    draw(10);
    expect(slices).toEqual([]);
  });
});
