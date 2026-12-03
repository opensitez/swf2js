// Write side of parser/bit-reader.js: SWF bit fields, little-endian integers, and the RECT,
// MATRIX, CXFORM and color structures. Bit fields are written MSB first; byte writes align.

/** Bits needed to store every value as a signed field (SB). */
export function signedBits(...values) {
  let bits = 1;
  for (const value of values) {
    const v = Math.round(value);
    while (v < -(2 ** (bits - 1)) || v >= 2 ** (bits - 1)) bits++;
  }
  return bits;
}

/** Bits needed to store every value as an unsigned field (UB). */
export function unsignedBits(...values) {
  let bits = 0;
  for (const value of values) while (Math.round(value) >= 2 ** bits) bits++;
  return bits;
}

export class BitWriter {
  constructor() {
    this.chunks = [];
    this.buffer = new Uint8Array(256);
    this.length = 0;
    this.bitByte = 0;
    this.bitCount = 0;
  }

  #push(byte) {
    if (this.length === this.buffer.length) {
      const grown = new Uint8Array(this.buffer.length * 2);
      grown.set(this.buffer);
      this.buffer = grown;
    }
    this.buffer[this.length++] = byte & 0xff;
  }

  /** Unsigned bit field. Values may use up to 32 bits. */
  writeUB(value, bits) {
    const v = Math.round(value);
    if (bits < 32 && (v < 0 || v >= 2 ** bits)) throw new RangeError(`${value} does not fit in ${bits} unsigned bits`);
    for (let bit = bits - 1; bit >= 0; bit--) {
      this.bitByte = (this.bitByte << 1) | (Math.floor(v / 2 ** bit) & 1);
      if (++this.bitCount === 8) {
        this.#push(this.bitByte);
        this.bitByte = 0;
        this.bitCount = 0;
      }
    }
  }

  /** Signed bit field (two's complement). */
  writeSB(value, bits) {
    const v = Math.round(value);
    if (v < -(2 ** (bits - 1)) || v >= 2 ** (bits - 1)) throw new RangeError(`${value} does not fit in ${bits} signed bits`);
    this.writeUB(v < 0 ? v + 2 ** bits : v, bits);
  }

  /** Signed 16.16 fixed-point bit field. */
  writeFB(value, bits) {
    this.writeSB(Math.round(value * 65536), bits);
  }

  /** Finish a partly written byte with zero bits. */
  align() {
    if (!this.bitCount) return;
    this.#push(this.bitByte << (8 - this.bitCount));
    this.bitByte = 0;
    this.bitCount = 0;
  }

  writeUI8(value) { this.align(); this.#push(value); }
  writeUI16(value) { this.align(); this.#push(value); this.#push(value >> 8); }
  writeSI16(value) { this.writeUI16(value < 0 ? value + 0x10000 : value); }
  writeUI32(value) {
    this.align();
    for (let shift = 0; shift < 32; shift += 8) this.#push(Math.floor(value / 2 ** shift));
  }
  /** 8.8 fixed point, as frame rates and focal points are stored. */
  writeFixed8(value) { this.writeSI16(Math.round(value * 256)); }

  writeBytes(bytes) {
    this.align();
    for (const byte of bytes) this.#push(byte);
  }

  /** Null-terminated UTF-8 string (SWF 6 and later). */
  writeString(text) {
    this.writeBytes(new TextEncoder().encode(String(text ?? '')));
    this.#push(0);
  }

  /** RECT in twips: `{ xMin, xMax, yMin, yMax }`. */
  writeRect({ xMin, xMax, yMin, yMax }) {
    const bits = signedBits(xMin, xMax, yMin, yMax);
    this.writeUB(bits, 5);
    for (const value of [xMin, xMax, yMin, yMax]) this.writeSB(value, bits);
    this.align();
  }

  /** MATRIX: scale and rotate-skew terms as numbers, translation in twips. */
  writeMatrix({ a = 1, b = 0, c = 0, d = 1, tx = 0, ty = 0 } = {}) {
    const fixed = value => Math.round(value * 65536);
    const hasScale = fixed(a) !== 65536 || fixed(d) !== 65536;
    this.writeUB(hasScale ? 1 : 0, 1);
    if (hasScale) {
      const bits = signedBits(fixed(a), fixed(d));
      this.writeUB(bits, 5);
      this.writeFB(a, bits);
      this.writeFB(d, bits);
    }
    const hasRotate = fixed(b) !== 0 || fixed(c) !== 0;
    this.writeUB(hasRotate ? 1 : 0, 1);
    if (hasRotate) {
      const bits = signedBits(fixed(b), fixed(c));
      this.writeUB(bits, 5);
      this.writeFB(b, bits);
      this.writeFB(c, bits);
    }
    const x = Math.round(tx), y = Math.round(ty);
    const bits = x || y ? signedBits(x, y) : 0;
    this.writeUB(bits, 5);
    if (bits) {
      this.writeSB(x, bits);
      this.writeSB(y, bits);
    }
    this.align();
  }

  /** CXFORM or CXFORMWITHALPHA: multipliers in 1/256, offsets in color units. */
  writeColorTransform(ct = {}, withAlpha = true) {
    const mult = [ct.rMult ?? 256, ct.gMult ?? 256, ct.bMult ?? 256, ...(withAlpha ? [ct.aMult ?? 256] : [])].map(Math.round);
    const add = [ct.rAdd ?? 0, ct.gAdd ?? 0, ct.bAdd ?? 0, ...(withAlpha ? [ct.aAdd ?? 0] : [])].map(Math.round);
    const hasMult = mult.some(value => value !== 256);
    const hasAdd = add.some(value => value !== 0);
    const bits = signedBits(...(hasMult ? mult : []), ...(hasAdd ? add : []), 0);
    this.writeUB(hasAdd ? 1 : 0, 1);
    this.writeUB(hasMult ? 1 : 0, 1);
    this.writeUB(bits, 4);
    if (hasMult) for (const value of mult) this.writeSB(value, bits);
    if (hasAdd) for (const value of add) this.writeSB(value, bits);
    this.align();
  }

  writeRGB({ r, g, b }) { this.writeUI8(r); this.writeUI8(g); this.writeUI8(b); }
  writeRGBA({ r, g, b, a = 255 }) { this.writeRGB({ r, g, b }); this.writeUI8(a); }

  toBytes() {
    this.align();
    return this.buffer.slice(0, this.length);
  }
}

/**
 * Parse a color as the display list stores it: `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`
 * (alpha 0–1), or a 0xRRGGBB number. Returns `{ r, g, b, a }` with a in 0–255.
 */
export function parseColor(color, alpha = 1) {
  if (typeof color === 'number') {
    return { r: (color >> 16) & 255, g: (color >> 8) & 255, b: color & 255, a: Math.round(alpha * 255) };
  }
  const text = String(color ?? '').trim();
  let match = /^#([0-9a-f]{3})$/i.exec(text);
  if (match) {
    const [r, g, b] = [...match[1]].map(digit => parseInt(digit + digit, 16));
    return { r, g, b, a: Math.round(alpha * 255) };
  }
  match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(text);
  if (match) {
    const value = parseInt(match[1], 16);
    const a = match[2] ? parseInt(match[2], 16) * alpha : alpha * 255;
    return { r: value >> 16, g: (value >> 8) & 255, b: value & 255, a: Math.round(a) };
  }
  match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(text);
  if (match) {
    const channel = value => Math.max(0, Math.min(255, Math.round(Number(value))));
    const a = match[4] === undefined ? 1 : Number(match[4]);
    return { r: channel(match[1]), g: channel(match[2]), b: channel(match[3]), a: Math.round(Math.max(0, Math.min(1, a * alpha)) * 255) };
  }
  return { r: 0, g: 0, b: 0, a: Math.round(alpha * 255) };
}
