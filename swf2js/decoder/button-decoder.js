/**
 * @fileoverview Decode DefineButton and DefineButton2 state records and actions.
 */

import { BitReader } from '../parser/bit-reader.js';
import { decodeFilters, readColorTransform } from './tag-decoder.js';

/**
 * @param {Uint8Array} rawData
 * @param {number} version - 1 or 2
 * @returns {{ characterId: number, trackAsMenu: boolean, actionOffset: number, up?: object, over?: object, down?: object, hit?: object, hitStates: object[], stateRecords: object, states: object[], actions: object[] }}
 */
export function decodeButton(rawData, version = 2, legacyColorTransforms) {
  const r = new BitReader(rawData);
  const characterId = r.readUI16();
  let trackAsMenu = false;
  let actionOffset = 0;
  let actionOffsetPosition = -1;
  if (version >= 2) {
    trackAsMenu = !!(r.readUI8() & 1);
    actionOffsetPosition = r.bytePos;
    actionOffset = r.readUI16(); // relative to the start of this field
  }

  /** @type {{ characterId: number, matrix: object, depth: number }|undefined} */
  let up, over, down, hit;
  const states = [];
  const stateRecords = { up: [], over: [], down: [], hit: [] };
  for (;;) {
    if (r.eof) break;
    const flags = r.readUI8();
    if (flags === 0) break; // end of button records
    const stateUp = !!(flags & 0x01);
    const characterId = r.readUI16();
    const depth = r.readUI16();
    const matrix = r.readMatrix();
    const item = { characterId, matrix, depth, flags };
    if (version >= 2) {
      item.colorTransform = readColorTransform(r, true);
      if (flags & 0x10) item.filters = decodeFilters(r);
      if (flags & 0x20) item.blendMode = r.readUI8();
    }
    // DefineButtonCxform follows the raw record order before filtering by button state.
    if (version === 1 && legacyColorTransforms?.[states.length]) item.colorTransform = legacyColorTransforms[states.length];
    states.push(item);
    if (stateUp) { stateRecords.up.push(item); if (!up) up = item; }
    if (flags & 0x02) { stateRecords.over.push(item); if (!over) over = item; }
    if (flags & 0x04) { stateRecords.down.push(item); if (!down) down = item; }
    if (flags & 0x08) { stateRecords.hit.push(item); if (!hit) hit = item; }
  }
  let actions = [];
  if (version >= 2 && actionOffset) {
    actions = decodeButtonActions(rawData, actionOffsetPosition + actionOffset);
  } else if (version === 1 && !r.eof) {
    // DefineButton stores ACTIONRECORDs immediately after CharacterEndFlag.
    actions = decodeButtonV1Actions(rawData, r.bytePos);
  }
  return {
    characterId,
    trackAsMenu,
    actionOffset,
    up,
    over,
    down,
    hit,
    hitStates: stateRecords.hit,
    stateRecords,
    states,
    actions,
  };
}

function decodeButtonV1Actions(rawData, actionStart) {
  if (rawData[actionStart] === 0) return [];
  let actionEnd = actionStart;
  for (;;) {
    if (actionEnd >= rawData.length) throw new Error('DefineButton action list is missing ActionEnd');
    const opcode = rawData[actionEnd++];
    if (opcode === 0) break;
    if (opcode >= 0x80) {
      if (actionEnd + 2 > rawData.length) throw new Error('Truncated DefineButton action header');
      const length = rawData[actionEnd] | (rawData[actionEnd + 1] << 8);
      actionEnd += 2 + length;
      if (actionEnd > rawData.length) throw new Error('Truncated DefineButton action payload');
    }
  }
  return [{
    size: actionEnd - actionStart,
    conditions: { overDownToOverUp: true },
    bytecodeOffset: actionStart,
    bytecode: rawData.slice(actionStart, actionEnd),
  }];
}

function decodeButtonActions(rawData, actionStart) {
  if (actionStart < 0 || actionStart > rawData.length) {
    throw new Error(`DefineButton2 ActionOffset points outside tag (${actionStart})`);
  }
  const r = new BitReader(rawData);
  r.seek(actionStart);
  const actions = [];
  while (!r.eof) {
    const recordStart = r.bytePos;
    if (recordStart + 4 > rawData.length) throw new Error('Truncated BUTTONCONDACTION header');
    const size = r.readUI16();
    const conditionBits = r.readUB(16);
    r.align();
    const nextRecord = size ? recordStart + size : rawData.length;
    if (nextRecord < r.bytePos + 1 || nextRecord > rawData.length) {
      throw new Error(`Invalid BUTTONCONDACTION size ${size} at ${recordStart}`);
    }
    const bytecodeOffset = r.bytePos;
    const actionBytes = r.readBytes(nextRecord - bytecodeOffset - 1);
    const endFlag = r.readUI8();
    if (endFlag !== 0) throw new Error(`Invalid BUTTONCONDACTION end flag ${endFlag}`);
    actions.push({
      size,
      conditions: {
        idleToOverDown: !!(conditionBits & 0x8000),
        outDownToIdle: !!(conditionBits & 0x4000),
        outDownToOverDown: !!(conditionBits & 0x2000),
        overDownToOutDown: !!(conditionBits & 0x1000),
        overDownToOverUp: !!(conditionBits & 0x0800),
        overUpToOverDown: !!(conditionBits & 0x0400),
        overUpToIdle: !!(conditionBits & 0x0200),
        idleToOverUp: !!(conditionBits & 0x0100),
        keyPress: (conditionBits >> 1) & 0x7f,
        overDownToIdle: !!(conditionBits & 0x0001),
      },
      bytecodeOffset,
      bytecode: actionBytes,
    });
    if (size === 0) break;
    if (nextRecord <= recordStart) throw new Error('BUTTONCONDACTION size does not advance');
    r.seek(nextRecord);
  }
  return actions;
}
