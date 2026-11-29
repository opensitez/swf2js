/**
 * @fileoverview BitReader — bit-level and byte-level reading over a Uint8Array.
 * Handles the SWF format's variable-width bit fields (RECT, Matrix, etc.)
 */

const utf8Decoder = new TextDecoder('utf-8', { ignoreBOM: true });

export class BitReader {
  /**
   * @param {Uint8Array} bytes
   */
  constructor(bytes) {
    this._bytes = bytes;
    this._bytePos = 0;
    this._bitBuf = 0;   // current byte being read bit-by-bit
    this._bitsLeft = 0; // how many bits remain in _bitBuf
  }

  /** @returns {number} current byte position */
  get bytePos() { return this._bytePos; }

  /** @returns {number} total byte length */
  get length() { return this._bytes.length; }

  /** @returns {boolean} */
  get eof() { return this._bytePos >= this._bytes.length && this._bitsLeft === 0; }

  /**
   * Align to the next byte boundary (discard remaining bits in current byte).
   */
  align() {
    this._bitBuf = 0;
    this._bitsLeft = 0;
  }

  /**
   * Read n unsigned bits (UB[n]).
   * @param {number} n
   * @returns {number}
   */
  readUB(n) {
    let result = 0;
    for (let i = 0; i < n; i++) {
      if (this._bitsLeft === 0) {
        if (this._bytePos >= this._bytes.length) throw new Error('BitReader: unexpected end of data');
        this._bitBuf = this._bytes[this._bytePos++];
        this._bitsLeft = 8;
      }
      result = (result << 1) | ((this._bitBuf >> (this._bitsLeft - 1)) & 1);
      this._bitsLeft--;
    }
    return result >>> 0;
  }

  /**
   * Read n signed bits (SB[n]).
   * @param {number} n
   * @returns {number}
   */
  readSB(n) {
    const val = this.readUB(n);
    // sign-extend
    if (n > 0 && (val & (1 << (n - 1)))) {
      return val - (1 << n);
    }
    return val;
  }

  /**
   * Read n signed fixed-point 16.16 bits (FB[n]).
   * @param {number} n
   * @returns {number}
   */
  readFB(n) {
    return this.readSB(n) / 65536;
  }

  /**
   * Read 1 unsigned byte (UI8).
   * @returns {number}
   */
  readUI8() {
    this.align();
    if (this._bytePos >= this._bytes.length) throw new Error('BitReader: unexpected end of data');
    return this._bytes[this._bytePos++];
  }

  /**
   * Read 2 bytes little-endian unsigned (UI16).
   * @returns {number}
   */
  readUI16() {
    this.align();
    if (this._bytePos + 2 > this._bytes.length) throw new Error('BitReader: unexpected end of data');
    const val = this._bytes[this._bytePos] | (this._bytes[this._bytePos + 1] << 8);
    this._bytePos += 2;
    return val >>> 0;
  }

  /**
   * Read 2 bytes little-endian signed (SI16).
   * @returns {number}
   */
  readSI16() {
    const val = this.readUI16();
    return val >= 0x8000 ? val - 0x10000 : val;
  }

  /**
   * Read 4 bytes little-endian unsigned (UI32).
   * @returns {number}
   */
  readUI32() {
    this.align();
    if (this._bytePos + 4 > this._bytes.length) throw new Error('BitReader: unexpected end of data');
    const val = (this._bytes[this._bytePos]
      | (this._bytes[this._bytePos + 1] << 8)
      | (this._bytes[this._bytePos + 2] << 16)
      | (this._bytes[this._bytePos + 3] << 24)) >>> 0;
    this._bytePos += 4;
    return val;
  }

  /**
   * Read n raw bytes and return them as a new Uint8Array.
   * @param {number} n
   * @returns {Uint8Array}
   */
  readBytes(n) {
    this.align();
    if (this._bytePos + n > this._bytes.length) throw new Error('BitReader: unexpected end of data');
    const slice = this._bytes.slice(this._bytePos, this._bytePos + n);
    this._bytePos += n;
    return slice;
  }

  /**
   * Read a null-terminated string (STRING).
   * @param {boolean} [utf8=false] - Decode as UTF-8 for SWF 6 or later.
   * @returns {string}
   */
  readString(utf8 = false) {
    this.align();
    if (utf8) {
      const start = this._bytePos;
      const terminator = this._bytes.indexOf(0, start);
      const end = terminator < 0 ? this._bytes.length : terminator;
      this._bytePos = terminator < 0 ? end : end + 1;
      return utf8Decoder.decode(this._bytes.subarray(start, end));
    }
    let str = '';
    while (this._bytePos < this._bytes.length) {
      const ch = this._bytes[this._bytePos++];
      if (ch === 0) break;
      str += String.fromCharCode(ch);
    }
    return str;
  }

  /**
   * Seek to an absolute byte position (clears bit buffer).
   * @param {number} pos
   */
  seek(pos) {
    this._bytePos = pos;
    this._bitBuf = 0;
    this._bitsLeft = 0;
  }

  /**
   * Read a SWF RECT structure.
   * @returns {import('../model/swf-document.js').Rect}
   */
  readRect() {
    const nbits = this.readUB(5);
    return {
      xMin: this.readSB(nbits),
      xMax: this.readSB(nbits),
      yMin: this.readSB(nbits),
      yMax: this.readSB(nbits),
    };
  }

  /**
   * Read a SWF MATRIX structure.
   * @returns {import('../model/swf-document.js').Matrix}
   */
  readMatrix() {
    let a = 1, d = 1, b = 0, c = 0, tx = 0, ty = 0;

    const hasScale = this.readUB(1);
    if (hasScale) {
      const nbits = this.readUB(5);
      a = this.readFB(nbits);
      d = this.readFB(nbits);
    }

    const hasRotate = this.readUB(1);
    if (hasRotate) {
      const nbits = this.readUB(5);
      b = this.readFB(nbits);
      c = this.readFB(nbits);
    }

    const nTranslateBits = this.readUB(5);
    tx = this.readSB(nTranslateBits);
    ty = this.readSB(nTranslateBits);

    this.align();
    return { a, b, c, d, tx, ty };
  }

  /**
   * Read a SWF RGBA color (4 bytes).
   * @returns {{ r: number, g: number, b: number, a: number }}
   */
  readRGBA() {
    return {
      r: this.readUI8(),
      g: this.readUI8(),
      b: this.readUI8(),
      a: this.readUI8(),
    };
  }

  /**
   * Read a SWF RGB color (3 bytes).
   * @returns {{ r: number, g: number, b: number }}
   */
  readRGB() {
    return {
      r: this.readUI8(),
      g: this.readUI8(),
      b: this.readUI8(),
    };
  }
}
