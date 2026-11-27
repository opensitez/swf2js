/**
 * @fileoverview Decode DefineButton / DefineButton2 → up-state character ref.
 */

import { BitReader } from '../parser/bit-reader.js';

/**
 * @param {Uint8Array} rawData
 * @param {number} version - 1 or 2
 * @returns {{ up?: object, over?: object, down?: object, hit?: object, states: object[] }}
 */
export function decodeButton(rawData, version = 2) {
  const r = new BitReader(rawData);
  r.readUI16(); // characterId
  if (version >= 2) {
    r.readUI8(); // flags (trackAsMenu)
    r.readUI16(); // actionOffset (0 = no actions)
  }

  /** @type {{ characterId: number, matrix: object, depth: number }|undefined} */
  let up, over, down, hit;
  const states = [];
  for (;;) {
    if (r.eof) break;
    const flags = r.readUI8();
    if (flags === 0) break; // end of button records
    const stateUp = !!(flags & 0x01);
    const characterId = r.readUI16();
    const depth = r.readUI16();
    const matrix = r.readMatrix();
    if (version >= 2) {
      skipColorTransform(r, true);
      if (flags & 0x10) skipFilterList(r);
      if (flags & 0x20) r.readUI8(); // blend mode
    } else {
      // DefineButton1 has no cxform in records
    }
    const item = { characterId, matrix, depth, flags };
    states.push(item);
    if (stateUp && !up) up = item;
    if ((flags & 0x02) && !over) over = item;
    if ((flags & 0x04) && !down) down = item;
    if ((flags & 0x08) && !hit) hit = item;
  }
  return { up, over, down, hit, states };
}

function skipFilterList(r) {
  const count = r.readUI8();
  for (let i = 0; i < count; i++) {
    const type = r.readUI8();
    if (type === 0) { // DropShadow
      r.readRGBA(); r.readUI32(); r.readUI32(); r.readUI32(); r.readUI32(); r.readUI16(); r.readUI8();
    } else if (type === 1) { // Blur
      r.readUI32(); r.readUI32(); r.readUI8();
    } else if (type === 2) { // Glow
      r.readRGBA(); r.readUI32(); r.readUI32(); r.readUI16(); r.readUI8();
    } else if (type === 3) { // Bevel
      r.readRGBA(); r.readRGBA(); r.readUI32(); r.readUI32(); r.readUI32(); r.readUI32(); r.readUI16(); r.readUI8();
    } else if (type === 4 || type === 7) { // GradientGlow / GradientBevel
      const n = r.readUI8();
      for (let j = 0; j < n; j++) r.readRGBA();
      for (let j = 0; j < n; j++) r.readUI8();
      r.readUI32(); r.readUI32(); r.readUI32(); r.readUI32(); r.readUI16(); r.readUI8();
    } else if (type === 5) { // Convolution
      const x = r.readUI8(), y = r.readUI8();
      r.readBytes(8 + x * y * 4 + 4 + 1);
    } else if (type === 6) { // ColorMatrix
      r.readBytes(80);
    } else {
      throw new Error(`Unknown button filter ${type}`);
    }
  }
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
