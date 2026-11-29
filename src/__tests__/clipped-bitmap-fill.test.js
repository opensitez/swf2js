import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeTag } from '../decoder/tag-decoder.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { TAG } from '../decoder/tag-types.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

const bits = (value, width) => (value & ((1 << width) - 1)).toString(2).padStart(width, '0');
const bytes = string => string.match(/.{1,8}/g).map(byte => parseInt(byte.padEnd(8, '0'), 2));
const red = [255, 0, 0, 255];
const green = [0, 255, 0, 255];
const blue = [0, 0, 255, 255];
const yellow = [255, 255, 0, 128];

function renderBitmapBrush(style, { stroke = false, bitmapScaleX = 20 } = {}) {
  const rect = bounds => bytes('01011' + bounds.map(value => bits(value, 11)).join(''));
  const matrix = bytes('1' + bits(22, 5) + bits(bitmapScaleX * 65536, 22) + bits(20 * 65536, 22)
    + '0' + bits(8, 5) + bits(40, 8) + bits(40, 8));
  const edge = (vertical, delta) => '11' + bits(9, 4) + '0' + Number(vertical) + bits(delta, 11);
  const fillStyle = [style, 1, 0, ...matrix];
  const styles = stroke ? [0, 1, 40, 0, 0x08, 0, ...fillStyle, 0x01] : [1, ...fillStyle, 0, 0x10];
  const shape = decodeTag({ code: TAG.DefineShape4, data: Uint8Array.of(
    2, 0, ...rect(stroke ? [-20, 140, -20, 140] : [0, 120, 0, 120]),
    ...rect([0, 120, 0, 120]), stroke ? 1 : 0, ...styles,
    ...bytes((stroke ? '0010001' : '0001001') + edge(false, 120) + edge(true, 120)
      + edge(false, -120) + edge(true, -120) + '000000'),
  ) });
  const bitmap = decodeTag({
    code: TAG.DefineBitsLossless2,
    data: Buffer.concat([Buffer.of(1, 0, 5, 2, 0, 2, 0), deflateSync(Buffer.of(
      255, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 128, 128, 128, 0,
    ))]),
  });
  const symbols = new SymbolTable();
  symbols.set(1, bitmap);
  symbols.set(2, shape);
  const { characters } = buildDisplayList([], symbols);
  const engine = generateTimelineEngine({
    frames: [{ places: [{ depth: 1, characterId: 2 }] }], characters,
  }, { frameCount: 1 });

  let pattern, strokeBrush, copies = 0;
  const context = {
    save() {}, restore() {}, setTransform() {}, fillRect() {}, fill() {},
    stroke() { strokeBrush = this.strokeStyle; },
    createPattern(image, repeat) {
      pattern = { image, repeat, setTransform(transform) { this.matrix = transform.values; } };
      return pattern;
    },
  };
  class TestPath { moveTo() {} lineTo() {} closePath() {} }
  class TestMatrix { constructor(values) { this.values = values; } }
  class TestCanvas {
    constructor(width, height) {
      copies++;
      this.width = width;
      this.height = height;
      this.components = new Uint8Array(width * height * 4);
    }

    getContext() {
      return { drawImage: (source, sx, sy, sw, sh, dx, dy, dw, dh) => {
        for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
          const srcX = sx + Math.floor(x * sw / dw), srcY = sy + Math.floor(y * sh / dh);
          const from = (srcY * source.width + srcX) * 4;
          const to = ((dy + y) * this.width + dx + x) * 4;
          this.components.set(source.components.subarray(from, from + 4), to);
        }
      } };
    }
  }
  const source = { width: 2, height: 2, components: bitmap.rawData };
  new Function('ctx', 'Path2D', 'DOMMatrix', 'OffscreenCanvas', 'source', `
    var BACKGROUND = '#ff00ff', STAGE_WIDTH = 8, STAGE_HEIGHT = 8, loaded = { 1: source };
    ${engine}
    timeline.render();
    timeline.render();
  `)(context, TestPath, TestMatrix, TestCanvas, source);
  return { pattern, strokeBrush, copies, source };
}

describe('authored bitmap fill edges', () => {
  it('extends clipped edge and corner texels while keeping the original bitmap in position', () => {
    const { pattern, copies } = renderBitmapBrush(0x43);
    expect(copies).toBe(1);
    expect(pattern.repeat).toBe('no-repeat');
    expect(pattern.matrix).toEqual([1, 0, 0, 1, 0, 0]);
    const { image } = pattern;
    expect([image.width, image.height]).toEqual([6, 6]);
    const samples = [[0, 0], [5, 0], [0, 5], [5, 5], [2, 2], [3, 2], [2, 3], [3, 3]]
      .map(([x, y]) => {
        const offset = (y * image.width + x) * 4;
        return [...image.components.subarray(offset, offset + 4)];
      });
    expect(samples).toEqual([red, green, blue, yellow, red, green, blue, yellow]);
  });

  it('leaves tiled fills on the original repeating brush', () => {
    const { pattern, copies, source } = renderBitmapBrush(0x42);
    expect(copies).toBe(0);
    expect(pattern.image).toBe(source);
    expect(pattern.repeat).toBe('repeat');
    expect(pattern.matrix).toEqual([1, 0, 0, 1, 2, 2]);
  });

  it.each([[20, 8], [10, 16]])('extends a LineStyle2 brush at %i twips per bitmap pixel', (bitmapScaleX, width) => {
    const { strokeBrush, copies } = renderBitmapBrush(0x43, { stroke: true, bitmapScaleX });
    expect(copies).toBe(1);
    expect(strokeBrush.repeat).toBe('no-repeat');
    expect(strokeBrush.matrix).toEqual([bitmapScaleX / 20, 0, 0, 1, -1, -1]);
    const { image } = strokeBrush;
    expect([image.width, image.height]).toEqual([width, 8]);
    const corner = (image.width * image.height - 1) * 4;
    expect([...image.components.subarray(0, 4)]).toEqual(red);
    expect([...image.components.subarray(corner, corner + 4)]).toEqual(yellow);
  });
});
