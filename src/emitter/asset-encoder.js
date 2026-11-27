/**
 * @fileoverview Asset encoding helpers — JPEG cleanup, PNG from RGBA, sound dumps,
 * base64 / data-URI helpers for the Bundle_Emitter.
 */

import { deflateSync } from 'zlib';

/**
 * @param {Uint8Array} data
 * @returns {string}
 */
export function toBase64(data) {
  return Buffer.from(data).toString('base64');
}

/**
 * @param {string} mimeType
 * @param {Uint8Array} data
 * @returns {string}
 */
export function toDataUri(mimeType, data) {
  return `data:${mimeType};base64,${toBase64(data)}`;
}

/**
 * Strip Flash's erroneous FFD9FFD8 (EOI+SOI) marker pairs and normalise SOI/EOI.
 * @param {Uint8Array} data
 * @returns {Uint8Array}
 */
export function fixJpegData(data) {
  if (!data || data.length === 0) return new Uint8Array(0);

  // Remove FFD9 FFD8 sequences that Flash inserts between tables and image data
  const cleaned = [];
  for (let i = 0; i < data.length; i++) {
    if (
      i + 3 < data.length &&
      data[i] === 0xff && data[i + 1] === 0xd9 &&
      data[i + 2] === 0xff && data[i + 3] === 0xd8
    ) {
      i += 3; // with for-loop i++, skips all 4 bytes
      continue;
    }
    cleaned.push(data[i]);
  }

  let out = Uint8Array.from(cleaned);

  // Drop a leading lone EOI
  if (out.length >= 2 && out[0] === 0xff && out[1] === 0xd9) {
    out = out.slice(2);
  }

  // Ensure SOI
  if (out.length < 2 || out[0] !== 0xff || out[1] !== 0xd8) {
    const withSoi = new Uint8Array(out.length + 2);
    withSoi[0] = 0xff;
    withSoi[1] = 0xd8;
    withSoi.set(out, 2);
    out = withSoi;
  }

  // Ensure EOI
  if (out.length < 2 || out[out.length - 2] !== 0xff || out[out.length - 1] !== 0xd9) {
    const withEoi = new Uint8Array(out.length + 2);
    withEoi.set(out, 0);
    withEoi[withEoi.length - 2] = 0xff;
    withEoi[withEoi.length - 1] = 0xd9;
    out = withEoi;
  }

  return out;
}

/**
 * Join JPEGTables + DefineBits image data into a standalone JPEG.
 * @param {Uint8Array|null|undefined} jpegTables
 * @param {Uint8Array} imageData
 * @returns {Uint8Array}
 */
export function buildJpegFromTables(jpegTables, imageData) {
  if (!jpegTables || jpegTables.length === 0) {
    return fixJpegData(imageData);
  }
  const combined = new Uint8Array(jpegTables.length + imageData.length);
  combined.set(jpegTables, 0);
  combined.set(imageData, jpegTables.length);
  return fixJpegData(combined);
}

/**
 * Encode an RGBA buffer as a PNG file (zlib-compressed IDAT).
 * @param {Uint8Array} rgba - width*height*4 bytes
 * @param {number} width
 * @param {number} height
 * @returns {Uint8Array}
 */
export function encodePng(rgba, width, height) {
  const rowSize = 1 + width * 4; // filter byte + RGBA
  const raw = new Uint8Array(rowSize * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0; // none filter
    const src = y * width * 4;
    raw.set(rgba.subarray(src, src + width * 4), rowStart + 1);
  }

  const compressed = deflateSync(Buffer.from(raw));

  const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const chunks = [
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', new Uint8Array(compressed)),
    pngChunk('IEND', new Uint8Array(0)),
  ];

  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * @param {string} type - 4-char chunk type
 * @param {Uint8Array} data
 * @returns {Uint8Array}
 */
function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc >>> 0);
  return out;
}

/** @type {Uint32Array|null} */
let crcTable = null;

function makeCrcTable() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
}

/**
 * @param {Uint8Array} buf
 * @returns {number}
 */
function crc32(buf) {
  if (!crcTable) crcTable = makeCrcTable();
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Wrap raw PCM samples in a minimal WAV (RIFF) header.
 * @param {Uint8Array} pcm
 * @param {number} sampleRate
 * @param {boolean} is16bit
 * @param {boolean} isStereo
 * @returns {Uint8Array}
 */
export function wrapWav(pcm, sampleRate, is16bit, isStereo) {
  const channels = isStereo ? 2 : 1;
  const bitsPerSample = is16bit ? 16 : 8;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const dataSize = pcm.length;
  const out = new Uint8Array(44 + dataSize);
  const view = new DataView(out.buffer);
  const writeStr = (offset, s) => {
    for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i);
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true);  // PCM format
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  out.set(pcm, 44);
  return out;
}

/**
 * Encode a decoded Bitmap character to a file-ready buffer.
 * @param {object} bitmap - BitmapCharacter
 * @param {Uint8Array|null} [jpegTables]
 * @returns {{ mimeType: string, ext: string, data: Uint8Array }}
 */
export function encodeBitmap(bitmap, jpegTables = null) {
  const fmt = bitmap.format;

  if (fmt === 'lossless1' || fmt === 'lossless2') {
    const width = bitmap.width || 0;
    const height = bitmap.height || 0;
    const data = encodePng(bitmap.rawData || new Uint8Array(0), width, height);
    return { mimeType: 'image/png', ext: 'png', data };
  }

  let jpegBytes;
  if (fmt === 'jpeg1') {
    jpegBytes = buildJpegFromTables(jpegTables, bitmap.rawData || new Uint8Array(0));
  } else {
    jpegBytes = fixJpegData(bitmap.rawData || new Uint8Array(0));
  }

  return { mimeType: 'image/jpeg', ext: 'jpg', data: jpegBytes };
}

/**
 * Encode a decoded Sound character to a file-ready buffer.
 * codecId: 0=PCM, 1=ADPCM, 2=MP3, 3=Native (unused), 6=Nellymoser, 11=Speex
 * @param {object} sound - SoundCharacter
 * @returns {{ mimeType: string, ext: string, data: Uint8Array, warning?: string }}
 */
export function encodeSound(sound) {
  const raw = sound.rawData || new Uint8Array(0);

  if (sound.codecId === 2) {
    // MP3: first SI16 is SeekSamples, then MP3 frames
    const mp3 = raw.length >= 2 ? raw.slice(2) : raw;
    return { mimeType: 'audio/mpeg', ext: 'mp3', data: mp3 };
  }

  if (sound.codecId === 0) {
    const wav = wrapWav(raw, sound.sampleRate || 44100, !!sound.is16bit, !!sound.isStereo);
    return { mimeType: 'audio/wav', ext: 'wav', data: wav };
  }

  const names = {
    1: 'ADPCM',
    6: 'Nellymoser',
    11: 'Speex',
  };
  const label = names[sound.codecId] || `codec${sound.codecId}`;
  return {
    mimeType: 'application/octet-stream',
    ext: 'bin',
    data: raw,
    warning: `Sound ${sound.characterId}: ${label} not playable in v1 — dumped raw bytes`,
  };
}
