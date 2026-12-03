import { describe, expect, it } from 'vitest';
import { decodeTag } from '../decoder/tag-decoder.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { TAG } from '../decoder/tag-types.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';

function legacyTransforms(buttonId) {
  // Two byte-aligned RGB CXFORM records: three signed 4-bit additives,
  // followed by three signed 10-bit multipliers (8.8 fixed point).
  return {
    code: TAG.DefineButtonCxform,
    data: Uint8Array.of(buttonId, 0, 0x90, 0x7e, 0x40, 0x69, 0, 0x20, 0, 0),
  };
}

describe('DefineButtonCxform', () => {
  it('reads the button ID and all byte-aligned RGB transforms', () => {
    expect(decodeTag(legacyTransforms(7))).toEqual({
      type: 'ButtonColorTransforms', buttonId: 7,
      colorTransforms: [
        { rMult: 256, gMult: 256, bMult: 256, aMult: 256, rAdd: 1, gAdd: -1, bAdd: -7, aAdd: 0 },
        { rMult: 256, gMult: 128, bMult: 0, aMult: 256, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 },
      ],
    });
  });

  it('matches file order before visual depth sorting and ignores DefineButton2', () => {
    const symbols = new SymbolTable();
    const records = [
      3, 9, 0, 5, 0, 0, // up + over, character 9 at depth 5
      1, 9, 0, 1, 0, 0, // up, the same character at depth 1
      6, 8, 0, 3, 0, 0, // over + down, no supplementary transform
    ];
    symbols.set(7, { type: 'Button', characterId: 7, version: 1,
      rawData: Uint8Array.of(7, 0, ...records, 0) });
    symbols.set(8, { type: 'Button', characterId: 8, version: 2,
      rawData: Uint8Array.of(8, 0, 0, 0, 0, 1, 9, 0, 1, 0, 0, 0, 0) });
    symbols.set(20, { type: 'Sprite', characterId: 20, frameCount: 1, tags: [legacyTransforms(7)] });
    const { characters } = buildDisplayList([decodeTag(legacyTransforms(8)), { type: 'ShowFrame' }], symbols);
    const { up, over, down } = characters[7].buttonStates;
    expect(up.map(({ depth, colorTransform }) => [depth, colorTransform.gMult, colorTransform.rAdd]))
      .toEqual([[1, 128, 0], [5, 256, 1]]);
    expect(over[0].colorTransform).toBeUndefined();
    expect(over[1].colorTransform).toBe(up[1].colorTransform);
    expect(down[0].colorTransform).toBeUndefined();
    expect(characters[8].buttonStates.up[0].colorTransform.rAdd).toBe(0);
  });
});
