// Minimal PNG decoder for SWF export: DefineBitsLossless2 needs raw pixels. Handles every
// standard color type and bit depth, and interlaced (Adam7) images. Returns straight-alpha RGBA.
import { inflateSync } from 'node:zlib';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

export function isPng(bytes) {
  return bytes?.length > 8 && SIGNATURE.every((value, index) => bytes[index] === value);
}

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Undo the per-row filters of one (sub)image in place; returns the raw scanlines. */
function unfilter(data, offset, width, height, bitsPerPixel) {
  const stride = Math.ceil(width * bitsPerPixel / 8);
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const out = new Uint8Array(stride * height);
  let at = offset;
  for (let y = 0; y < height; y++) {
    const filter = data[at++];
    const row = y * stride, prior = row - stride;
    for (let x = 0; x < stride; x++) {
      const raw = data[at++];
      const left = x >= bpp ? out[row + x - bpp] : 0;
      const up = y ? out[prior + x] : 0;
      const corner = y && x >= bpp ? out[prior + x - bpp] : 0;
      out[row + x] = (raw + (filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth(left, up, corner) : 0)) & 255;
    }
  }
  return { rows: out, stride, end: at };
}

/** Decode a PNG to `{ width, height, pixels }` (RGBA, straight alpha). Throws on bad data. */
export function decodePng(bytes) {
  if (!isPng(bytes)) throw new Error('Not a PNG image');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8, width = 0, height = 0, depth = 8, colorType = 6, interlace = 0, palette = null, transparency = null;
  const idat = [];
  while (at + 8 <= bytes.length) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      depth = body[8]; colorType = body[9]; interlace = body[12];
    } else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') transparency = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (!width || !height || !(colorType in CHANNELS)) throw new Error('Unsupported PNG layout');
  const data = inflateSync(Buffer.concat(idat.map(chunk => Buffer.from(chunk))));
  const bitsPerPixel = CHANNELS[colorType] * depth;
  const pixels = new Uint8Array(width * height * 4);
  const max = (1 << depth) - 1;
  // Transparent color for gray and RGB images without alpha.
  const key = transparency && (colorType === 0 || colorType === 2)
    ? Array.from({ length: colorType === 0 ? 1 : 3 }, (_, i) => (transparency[i * 2] << 8) | transparency[i * 2 + 1]) : null;

  const sample = (rows, stride, x, y, channel) => {
    if (depth === 16) return (rows[y * stride + (x * CHANNELS[colorType] + channel) * 2] << 8) | rows[y * stride + (x * CHANNELS[colorType] + channel) * 2 + 1];
    if (depth === 8) return rows[y * stride + x * CHANNELS[colorType] + channel];
    const bit = x * depth;
    return (rows[y * stride + (bit >> 3)] >> (8 - depth - (bit & 7))) & max;
  };
  const to8 = value => depth === 16 ? value >> 8 : depth === 8 ? value : Math.round(value * 255 / max);

  const place = (rows, stride, w, h, x0, y0, dx, dy) => {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const out = ((y0 + y * dy) * width + x0 + x * dx) * 4;
        let r, g, b, a = 255;
        if (colorType === 3) {
          const index = sample(rows, stride, x, y, 0);
          r = palette?.[index * 3] ?? 0; g = palette?.[index * 3 + 1] ?? 0; b = palette?.[index * 3 + 2] ?? 0;
          a = transparency && index < transparency.length ? transparency[index] : 255;
        } else if (colorType === 0 || colorType === 4) {
          const gray = sample(rows, stride, x, y, 0);
          r = g = b = to8(gray);
          if (colorType === 4) a = to8(sample(rows, stride, x, y, 1));
          else if (key && gray === key[0]) a = 0;
        } else {
          const raw = [0, 1, 2].map(channel => sample(rows, stride, x, y, channel));
          [r, g, b] = raw.map(to8);
          if (colorType === 6) a = to8(sample(rows, stride, x, y, 3));
          else if (key && raw.every((value, i) => value === key[i])) a = 0;
        }
        pixels[out] = r; pixels[out + 1] = g; pixels[out + 2] = b; pixels[out + 3] = a;
      }
    }
  };

  if (!interlace) {
    const { rows, stride } = unfilter(data, 0, width, height, bitsPerPixel);
    place(rows, stride, width, height, 0, 0, 1, 1);
  } else {
    let offset = 0;
    for (const [x0, y0, dx, dy] of ADAM7) {
      const w = Math.ceil((width - x0) / dx), h = Math.ceil((height - y0) / dy);
      if (w <= 0 || h <= 0) continue;
      const { rows, stride, end } = unfilter(data, offset, w, h, bitsPerPixel);
      place(rows, stride, w, h, x0, y0, dx, dy);
      offset = end;
    }
  }
  return { width, height, pixels };
}
