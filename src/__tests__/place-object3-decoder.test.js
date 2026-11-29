import { describe, expect, it } from 'vitest';
import { decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';

function place(flags, extensions, ...fields) {
  const data = Uint8Array.from([flags, extensions, 0x34, 0x12, ...fields.flat()]);
  return decodeTag({ code: TAG.PlaceObject3, data }, { header: { version: 11 } });
}

function bytes(value, size) {
  return Array.from({ length: size }, (_, offset) => (value >>> (offset * 8)) & 0xff);
}

function fixed(value) {
  return bytes(value * 65536, 4);
}

function floats(values) {
  const view = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((value, index) => view.setFloat32(index * 4, value, true));
  return Array.from(new Uint8Array(view.buffer));
}

describe('PlaceObject3 decoder', () => {
  it('reads class and placement fields in order before filters and clip actions', () => {
    const color = [10, 20, 30, 40];
    const placement = place(0xff, 0x6f,
      [65, 0], [0x78, 0x56], [0], [0], [14, 0], [66, 0], [22, 0],
      [1, 0], color, fixed(2.5), fixed(3), fixed(-0.5), fixed(4), [0x80, 1, 0xa3],
      [13, 2, 0], color,
      [0, 0, 0, 0, 2, 0], [0, 0, 2, 0], [3, 0, 0, 0], [65, 4, 0], [0, 0, 0, 0],
    );

    expect(placement).toMatchObject({
      type: 'PlaceObject3',
      depth: 0x1234,
      move: true,
      className: 'A',
      characterId: 0x5678,
      matrix: { a: 1, d: 1, tx: 0, ty: 0 },
      ratio: 14,
      name: 'B',
      clipDepth: 22,
      blendMode: 13,
      cacheAsBitmap: true,
      visible: false,
      opaqueBackground: { r: 10, g: 20, b: 30, a: 40 },
      filters: [{
        type: 'dropShadow', color: { r: 10, g: 20, b: 30, a: 40 },
        blurX: 2.5, blurY: 3, angle: -0.5, distance: 4, strength: 1.5,
        inner: true, knockout: false, compositeSource: true, passes: 3,
      }],
      clipActionTagLength: 69,
      clipActions: [{ eventFlags: 0x20000, keyCode: 65, bytecodeOffset: 63, bytecode: Uint8Array.of(4, 0) }],
    });
  });

  it('reads image references by character ID or class and treats background independently', () => {
    // Bitmap placement from Plazma Burst 2 sprite 372.
    expect(place(0x06, 0x10, [0x73, 1, 0])).toMatchObject({
      hasImage: true, className: undefined, characterId: 371, matrix: { a: 1, d: 1 },
    });
    expect(place(0, 0x10, [67, 0])).toMatchObject({ hasImage: true, className: 'C', characterId: undefined });
    expect(place(0, 0x08, [68, 0])).toMatchObject({ className: 'D', characterId: undefined });
    expect(place(1, 0x45, [0, 0, 9, 8, 7, 6])).toMatchObject({
      filters: [], cacheAsBitmap: false, visible: undefined,
      opaqueBackground: { r: 9, g: 8, b: 7, a: 6 },
    });
  });

  it('retains every filter type and reads subsequent fields after variable-length records', () => {
    const black = [0, 0, 0, 255];
    const white = [255, 255, 255, 255];
    const blur = [...fixed(1), ...fixed(2)];
    const lighting = [...blur, ...fixed(0.5), ...fixed(3), 0x40, 1, 0xf4];
    const colorMatrix = Array.from({ length: 20 }, (_, index) => (index - 10) / 2);
    const placement = place(1, 3,
      [7, 1], blur, [0x28],
      [2], black, blur, [0x40, 1, 0x62],
      [3], black, white, lighting,
      [4, 2], black, white, [10, 220], lighting,
      [5, 2, 1], floats([2, -0.5, 0.25, -1.5]), white, [3],
      [6], floats(colorMatrix),
      [7, 1], black, [50], lighting,
      [9],
    );

    expect(placement.blendMode).toBe(9);
    expect(placement.filters).toMatchObject([
      { type: 'blur', blurX: 1, blurY: 2, passes: 5 },
      { type: 'glow', strength: 1.25, passes: 2, inner: false, knockout: true, compositeSource: true },
      { type: 'bevel', shadowColor: { r: 0 }, highlightColor: { r: 255 }, onTop: true, passes: 4 },
      { type: 'gradientGlow', colors: [{ r: 0 }, { r: 255 }], ratios: [10, 220], onTop: true, passes: 4 },
      { type: 'convolution', matrixX: 2, matrixY: 1, divisor: 2, bias: -0.5, matrix: [0.25, -1.5],
        defaultColor: { r: 255 }, clamp: true, preserveAlpha: true },
      { type: 'colorMatrix', matrix: colorMatrix },
      { type: 'gradientBevel', colors: [{ r: 0 }], ratios: [50], angle: 0.5, distance: 3, passes: 4 },
    ]);
  });
});

it('reports SWF 5 PlaceObject2 clip-action body offsets across multiple records', () => {
  const data = Uint8Array.from([
    0x82, 1, 0, 7, 0, // flags, depth, character ID
    0, 0, 3, 0, // reserved and all event flags
    1, 0, ...bytes(2, 4), 6, 0,
    2, 0, ...bytes(2, 4), 7, 0,
    0, 0,
  ]);
  const placement = decodeTag({ code: TAG.PlaceObject2, data }, { header: { version: 5 } });
  expect(placement.clipActionTagLength).toBe(data.length);
  expect(placement.clipActions).toEqual([
    { eventFlags: 1, bytecodeOffset: 15, bytecode: Uint8Array.of(6, 0) },
    { eventFlags: 2, bytecodeOffset: 23, bytecode: Uint8Array.of(7, 0) },
  ]);
});
