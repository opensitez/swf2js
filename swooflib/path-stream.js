// Compact encoding for shape geometry. swf2js encodes draw-list paths with it at build time,
// and the runtime decodes each path the first time it is read.
//
// A path is a varint command count followed by commands. Coordinates are zigzag varints in
// twips, each relative to the previous coordinate written. The op (0 M, 1 L, 2 Q, 3 Z) is
// folded into the command's first varint: `zigzag(dx) * 4 + op`, or just `3` for Z. The encoding is exact: paths are encoded only when every
// coordinate is a whole number of twips (true for everything the shape decoder produces
// except morph-shape interpolation points).

const OPS = ['M', 'L', 'Q', 'Z'];
const OP_CODES = { M: 0, L: 1, Q: 2, Z: 3 };
const ARITY = [2, 2, 4, 0];

/** True when `path` can be encoded without changing any coordinate. */
export function isEncodablePath(path) {
  if (!Array.isArray(path)) return false;
  for (const command of path) {
    const code = OP_CODES[command?.[0]];
    if (code === undefined || command.length !== ARITY[code] + 1) return false;
    for (let i = 1; i < command.length; i++) {
      const value = command[i];
      if (typeof value !== 'number' || Math.round(value * 20) / 20 !== value || Math.abs(value) > 1e8) return false;
    }
  }
  return true;
}

/** Growable byte buffer for encoding. */
export class PathWriter {
  constructor(capacity = 1 << 16) {
    this.bytes = new Uint8Array(capacity);
    this.length = 0;
  }

  reserve(count) {
    if (this.length + count <= this.bytes.length) return;
    const grown = new Uint8Array(Math.max(this.bytes.length * 2, this.length + count));
    grown.set(this.bytes.subarray(0, this.length));
    this.bytes = grown;
  }

  varint(value) {
    this.reserve(10);
    while (value >= 0x80) {
      this.bytes[this.length++] = (value % 0x80) | 0x80;
      value = Math.floor(value / 0x80);
    }
    this.bytes[this.length++] = value;
  }

  signed(value) {
    this.varint(value >= 0 ? value * 2 : -value * 2 - 1);
  }

  /** Append one path; returns its byte offset. */
  path(path) {
    const offset = this.length;
    this.varint(path.length);
    let x = 0, y = 0;
    for (const command of path) {
      const code = OP_CODES[command[0]];
      if (!ARITY[code]) {
        this.varint(code);
        continue;
      }
      for (let i = 1; i < command.length; i += 2) {
        const nx = Math.round(command[i] * 20), ny = Math.round(command[i + 1] * 20);
        const dx = nx - x;
        if (i === 1) this.varint((dx >= 0 ? dx * 2 : -dx * 2 - 1) * 4 + code);
        else this.signed(dx);
        this.signed(ny - y);
        x = nx;
        y = ny;
      }
    }
    return offset;
  }

  take() {
    const bytes = this.bytes.subarray(0, this.length);
    this.bytes = new Uint8Array(1 << 16);
    this.length = 0;
    return bytes;
  }
}

/** Decode the path at `offset` into draw-list commands in pixels. */
export function decodePath(bytes, offset) {
  let position = offset;
  function varint() {
    let result = 0, scale = 1, byte;
    do {
      byte = bytes[position++];
      result += (byte & 0x7f) * scale;
      scale *= 0x80;
    } while (byte & 0x80);
    return result;
  }
  const unzigzag = value => (value % 2 ? -(value + 1) / 2 : value / 2);
  const signed = () => unzigzag(varint());
  const count = varint();
  const path = new Array(count);
  let x = 0, y = 0;
  for (let i = 0; i < count; i++) {
    const head = varint();
    const code = head % 4;
    const command = [OPS[code]];
    for (let j = 0; j < ARITY[code]; j += 2) {
      x += j === 0 ? unzigzag(Math.floor(head / 4)) : signed();
      y += signed();
      command.push(x / 20, y / 20);
    }
    path[i] = command;
  }
  return path;
}

function decodeBase64(text) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Geometry pieces stay base64 strings until a path in them is first read.
function lazyPath() {
  const reference = this.p;
  const value = decodePath(reference.source.bytes(), reference.offset);
  Object.defineProperty(this, 'path', { value, writable: true, enumerable: true, configurable: true });
  return value;
}

function assignPath(value) {
  Object.defineProperty(this, 'path', { value, writable: true, enumerable: true, configurable: true });
}

/**
 * Give encoded shape draws a lazily decoded `path`. `data.geometry` holds pieces (base64
 * strings or bytes) and each encoded draw has `p: [piece, offset]`. Mutates
 * `data.characters` in place.
 */
export function hydrateTimelineGeometry(data) {
  const pieces = data?.geometry;
  if (!Array.isArray(pieces) || !pieces.length) return;
  const sources = pieces.map((encoded, index) => {
    let decoded = null;
    return {
      bytes() {
        if (!decoded) {
          decoded = typeof pieces[index] === 'string' ? decodeBase64(pieces[index]) : pieces[index];
          pieces[index] = null;
        }
        return decoded;
      },
    };
  });
  for (const id in data.characters) {
    const draws = data.characters[id]?.draws;
    if (!Array.isArray(draws)) continue;
    for (const draw of draws) {
      const reference = draw?.p;
      if (!Array.isArray(reference)) continue;
      draw.p = { source: sources[reference[0]], offset: reference[1] };
      Object.defineProperty(draw, 'path', { get: lazyPath, set: assignPath, enumerable: true, configurable: true });
    }
  }
  data.geometry = null;
}
