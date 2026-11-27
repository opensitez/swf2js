/**
 * @fileoverview Decode DefineButton / DefineButton2 → up-state character ref.
 */

import { BitReader } from '../parser/bit-reader.js';

/**
 * @param {Uint8Array} rawData
 * @param {number} version - 1 or 2
 * @returns {{ up?: { characterId: number, matrix: object, depth: number } }}
 */
export function decodeButton(rawData, version = 2) {
  const r = new BitReader(rawData);
  r.readUI16(); // characterId
  if (version >= 2) {
    r.readUI8(); // flags (trackAsMenu)
    r.readUI16(); // actionOffset (0 = no actions)
  }

  /** @type {{ characterId: number, matrix: object, depth: number }|undefined} */
  let up;
  for (;;) {
    if (r.eof) break;
    const flags = r.readUI8();
    if (flags === 0) break; // end of button records
    const stateUp = !!(flags & 0x01);
    const characterId = r.readUI16();
    const depth = r.readUI16();
    const matrix = r.readMatrix();
    if (version >= 2) {
      // CXFORMWITHALPHA — skip
      skipColorTransform(r, true);
    } else {
      // DefineButton1 has no cxform in records
    }
    if (stateUp && !up) {
      up = { characterId, matrix, depth };
    }
  }
  return { up };
}

/**
 * @param {BitReader} r
 * @param {boolean} withAlpha
 */
function skipColorTransform(r, withAlpha) {
  const hasAdd = r.readUB(1);
  const hasMult = r.readUB(1);
  const nbits = r.readUB(4);
  const channels = withAlpha ? 4 : 3;
  if (hasMult) for (let i = 0; i < channels; i++) r.readSB(nbits);
  if (hasAdd) for (let i = 0; i < channels; i++) r.readSB(nbits);
  r.align();
}
