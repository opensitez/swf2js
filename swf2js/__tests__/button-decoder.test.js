import { describe, expect, it } from 'vitest';
import { decodeButton } from '../decoder/button-decoder.js';

function pushUI16(bytes, value) {
  bytes.push(value & 0xff, (value >> 8) & 0xff);
}

function buttonRecord(flags, characterId, depth) {
  return [flags, characterId & 0xff, characterId >> 8, depth & 0xff, depth >> 8, 0, 0];
}

function buttonRecordV1(flags, characterId, depth) {
  return [flags, characterId & 0xff, characterId >> 8, depth & 0xff, depth >> 8, 0];
}

function condAction(size, conditions, bytecode) {
  return [size & 0xff, (size >> 8) & 0xff, (conditions >> 8) & 0xff, conditions & 0xff, ...bytecode, 0];
}

function defineButton2(records, actions = [], trackAsMenu = false) {
  const bytes = [];
  pushUI16(bytes, 0x1234);
  bytes.push(trackAsMenu ? 1 : 0);
  pushUI16(bytes, 0); // ActionOffset patched below
  bytes.push(...records, 0); // CharacterEndFlag
  const target = bytes.length;
  for (const action of actions) bytes.push(...action);
  const offset = target - 3; // relative to the ActionOffset UI16 itself
  bytes[3] = offset & 0xff;
  bytes[4] = (offset >> 8) & 0xff;
  return Uint8Array.from(bytes);
}

describe('decodeButton', () => {
  it('retains every hit-state record and exposes first records by state', () => {
    const data = defineButton2([
      ...buttonRecord(0x08, 20, 1), // hit only
      ...buttonRecord(0x01, 21, 2), // up only
      ...buttonRecord(0x0a, 22, 3), // over + hit
    ], [], true);

    const decoded = decodeButton(data, 2);
    expect(decoded.characterId).toBe(0x1234);
    expect(decoded.trackAsMenu).toBe(true);
    expect(decoded.hit.characterId).toBe(20);
    expect(decoded.hitStates.map((record) => record.characterId)).toEqual([20, 22]);
    expect(decoded.stateRecords.up.map((record) => record.characterId)).toEqual([21]);
    expect(decoded.stateRecords.over.map((record) => record.characterId)).toEqual([22]);
  });

  it('decodes BUTTONCONDACTION transition flags, key press, and action bytes', () => {
    const firstBytecode = [0x04, 0x00]; // Play, ActionEnd
    const secondBytecode = [0x06, 0x00]; // Stop, ActionEnd
    const first = condAction(2 + 2 + firstBytecode.length + 1, 0x8082, firstBytecode);
    const last = condAction(0, 0x4001, secondBytecode);
    const decoded = decodeButton(defineButton2(buttonRecord(0x0f, 7, 4), [first, last]), 2);

    expect(decoded.actionOffset).toBeGreaterThan(0);
    expect(decoded.actions).toHaveLength(2);
    expect(decoded.actions.map(action => action.bytecodeOffset)).toEqual([17, 24]);
    expect(decoded.actions[0].conditions).toMatchObject({
      idleToOverDown: true,
      keyPress: 65,
      outDownToIdle: false,
      overDownToIdle: false,
    });
    expect([...decoded.actions[0].bytecode]).toEqual(firstBytecode);
    expect(decoded.actions[1].conditions).toMatchObject({
      outDownToIdle: true,
      overDownToIdle: true,
      idleToOverDown: false,
    });
    expect([...decoded.actions[1].bytecode]).toEqual(secondBytecode);
  });

  it('retains DefineButton2 record color transforms, filters, and blend modes', () => {
    const record = buttonRecord(0x31, 7, 4).slice(0, -1);
    // HasAddTerms, five-bit signed channels, and red offset of 5.
    const colorTransform = [0x94, 0xa0, 0, 0];
    const blur = [1, 1, 0, 0, 2, 0, 0, 0, 3, 0, 8];
    const decoded = decodeButton(defineButton2([...record, ...colorTransform, ...blur, 3]), 2);
    expect(decoded.up.colorTransform).toMatchObject({ rAdd: 5, gAdd: 0, bAdd: 0, aAdd: 0 });
    expect(decoded.up.filters).toEqual([{ type: 'blur', blurX: 2, blurY: 3, passes: 1 }]);
    expect(decoded.up.blendMode).toBe(3);
  });

  it('keeps DefineButton version 1 compatible without action records', () => {
    const data = [1, 0, ...buttonRecordV1(0x01, 9, 1), 0, 0]; // CharacterEndFlag, ActionEndFlag
    const decoded = decodeButton(Uint8Array.from(data), 1);
    expect(decoded.up.characterId).toBe(9);
    expect(decoded.actionOffset).toBe(0);
    expect(decoded.actions).toEqual([]);
  });

  it('decodes DefineButton v1 actions as release-over scripts', () => {
    const bytecode = [0x96, 3, 0, 0, 65, 0, 0x17, 0x07, 0]; // Push "A", Pop, Stop, ActionEnd
    const data = [1, 0, ...buttonRecordV1(0x0f, 9, 1), 0, ...bytecode];

    const decoded = decodeButton(Uint8Array.from(data), 1);
    expect(decoded.actionOffset).toBe(0);
    expect(decoded.actions).toHaveLength(1);
    expect(decoded.actions[0].bytecodeOffset).toBe(9);
    expect(decoded.actions[0].conditions).toEqual({ overDownToOverUp: true });
    expect([...decoded.actions[0].bytecode]).toEqual(bytecode);
  });
});
