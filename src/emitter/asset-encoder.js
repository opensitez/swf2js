/**
 * @fileoverview Asset encoding helpers — JPEG cleanup, PNG from RGBA, sound dumps,
 * base64 / data-URI helpers for the Bundle_Emitter.
 */

import { deflateSync, inflateSync } from 'zlib';
import { spawnSync } from 'node:child_process';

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
  const padding = dataSize & 1;
  const out = new Uint8Array(44 + dataSize + padding);
  const view = new DataView(out.buffer);
  const writeStr = (offset, s) => {
    for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i);
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize + padding, true);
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

const SWF_ADPCM_STEP_TABLE = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31,
  34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143,
  157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658,
  724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024,
  3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
  15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const SWF_ADPCM_INDEX_TABLES = [
  [-1, 2], [-1, -1, 2, 4], [-1, -1, -1, -1, 2, 4, 6, 8],
  [-1, -1, -1, -1, -1, -1, -1, -1, 1, 2, 4, 6, 8, 10, 13, 16],
];

/** Decode one ADPCMSOUNDDATA record, optionally stopping at its declared frame count. */
export function decodeSwfAdpcmStream(data, stereo = false, sampleLimit) {
  const bytes = data || new Uint8Array(0);
  const bitLength = bytes.length * 8;
  let bit = 0;
  function readBits(width) {
    let value = 0;
    for (let i = 0; i < width; i++, bit++) value = (value << 1) | ((bytes[Math.floor(bit / 8)] >> (7 - (bit & 7))) & 1);
    return value;
  }
  if (!bytes.length) return { pcm: new Uint8Array(0), sampleCount: 0 };

  // The code size applies to the entire record, not to individual packets.
  const codeSize = readBits(2);
  const codeBits = codeSize + 2;
  const signMask = 1 << (codeBits - 1);
  const magnitudeMask = signMask - 1;
  const indexTable = SWF_ADPCM_INDEX_TABLES[codeSize];
  const channels = stereo ? 2 : 1;
  const headerBits = channels * 22;
  const frameBits = channels * codeBits;
  const availableFrames = Math.floor((bitLength - bit) / frameBits);
  const maxFrames = Number.isFinite(sampleLimit)
    ? Math.min(availableFrames, Math.max(0, Math.trunc(sampleLimit)))
    : availableFrames;
  const pcm = new Uint8Array(maxFrames * channels * 2);
  const view = new DataView(pcm.buffer);
  const predictors = new Int16Array(channels);
  const indexes = new Uint8Array(channels);
  let sampleCount = 0;

  while (sampleCount < maxFrames && bit + headerBits <= bitLength) {
    for (let channel = 0; channel < channels; channel++) {
      predictors[channel] = readBits(16);
      indexes[channel] = readBits(6);
      view.setInt16((sampleCount * channels + channel) * 2, predictors[channel], true);
    }
    sampleCount++;

    for (let frame = 1; frame < 4096 && sampleCount < maxFrames && bit + frameBits <= bitLength; frame++) {
      for (let channel = 0; channel < channels; channel++) {
        const code = readBits(codeBits);
        const magnitude = code & magnitudeMask;
        const step = SWF_ADPCM_STEP_TABLE[indexes[channel]];
        let diff = step >> (codeBits - 1);
        for (let magnitudeBit = 0; magnitudeBit < codeBits - 1; magnitudeBit++) {
          if (magnitude & (1 << magnitudeBit)) diff += step >> (codeBits - 2 - magnitudeBit);
        }
        predictors[channel] = Math.max(-32768, Math.min(32767,
          predictors[channel] + ((code & signMask) ? -diff : diff)));
        indexes[channel] = Math.max(0, Math.min(88, indexes[channel] + indexTable[magnitude]));
        view.setInt16((sampleCount * channels + channel) * 2, predictors[channel], true);
      }
      sampleCount++;
    }
  }
  const byteCount = sampleCount * channels * 2;
  return { pcm: byteCount < pcm.length ? pcm.slice(0, byteCount) : pcm, sampleCount };
}

/**
 * Encode a decoded Bitmap character to a file-ready buffer.
 * @param {object} bitmap - BitmapCharacter
 * @param {Uint8Array|null} [jpegTables]
 * @param {boolean} [includeMaskCoverage]
 * @returns {{ mimeType: string, ext: string, data: Uint8Array, alphaMimeType?: string, alphaExt?: string, alphaData?: Uint8Array, width?: number, height?: number, maskCoverage?: string }}
 */
export function encodeBitmap(bitmap, jpegTables = null, includeMaskCoverage = false) {
  const fmt = bitmap.format;

  if (fmt === 'lossless1' || fmt === 'lossless2') {
    const width = bitmap.width || 0;
    const height = bitmap.height || 0;
    const data = encodePng(bitmap.rawData || new Uint8Array(0), width, height);
    const maskCoverage = includeMaskCoverage && fmt === 'lossless2'
      ? encodeBitmapMaskCoverage(bitmap.rawData, width * height, 3, 4) : undefined;
    return { mimeType: 'image/png', ext: 'png', data, maskCoverage };
  }

  const bytes = bitmap.rawData;
  if ((fmt === 'jpeg2' || fmt === 'jpeg3' || fmt === 'jpeg4') && bytes?.length >= 10) {
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // JPEG2–4 can contain PNG or GIF89a data with their own transparency.
    if (bytes.length >= 24 && header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a) {
      return { mimeType: 'image/png', ext: 'png', data: bytes,
        width: header.getUint32(16), height: header.getUint32(20) };
    }
    if (header.getUint32(0) === 0x47494638 && header.getUint16(4) === 0x3961) {
      return { mimeType: 'image/gif', ext: 'gif', data: bytes,
        width: header.getUint16(6, true), height: header.getUint16(8, true) };
    }
  }

  let jpegBytes;
  if (fmt === 'jpeg1') {
    jpegBytes = buildJpegFromTables(jpegTables, bitmap.rawData || new Uint8Array(0));
  } else {
    jpegBytes = fixJpegData(bitmap.rawData || new Uint8Array(0));
  }

  if ((fmt === 'jpeg3' || fmt === 'jpeg4') && bitmap.alphaData?.length) {
    const { width, height } = jpegDimensions(jpegBytes);
    if (!width || !height) throw new Error('JPEG3/4 alpha image has no JPEG dimensions');
    const alpha = new Uint8Array(inflateSync(Buffer.from(bitmap.alphaData)));
    if (alpha.length < width * height) {
      throw new Error(`JPEG3/4 alpha plane is truncated (${alpha.length} < ${width * height})`);
    }
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const p = i * 4;
      rgba[p] = rgba[p + 1] = rgba[p + 2] = 255;
      rgba[p + 3] = alpha[i];
    }
    return {
      mimeType: 'image/jpeg', ext: 'jpg', data: jpegBytes,
      alphaMimeType: 'image/png', alphaExt: 'png', alphaData: encodePng(rgba, width, height),
      width, height,
      maskCoverage: includeMaskCoverage ? encodeBitmapMaskCoverage(alpha, width * height, 0, 1) : undefined,
    };
  }

  return { mimeType: 'image/jpeg', ext: 'jpg', data: jpegBytes };
}

function encodeBitmapMaskCoverage(alpha, pixels, offset, stride) {
  if (!alpha || !pixels || alpha.length <= offset + (pixels - 1) * stride) return undefined;
  const first = alpha[offset] > 0;
  let index = 1;
  while (index < pixels && (alpha[offset + index * stride] > 0) === first) index++;
  // Missing metadata means ordinary rectangular coverage. An empty bitset
  // represents an explicitly transparent image without allocating anything.
  if (index === pixels) return first ? undefined : '';
  if (pixels > 4 * 1024 * 1024) return undefined;
  const bits = Buffer.alloc(Math.ceil(pixels / 8));
  for (let i = 0; i < pixels; i++) {
    if (alpha[offset + i * stride] > 0) bits[i >> 3] |= 1 << (i & 7);
  }
  return bits.toString('base64');
}

/** Read dimensions from a JPEG Start Of Frame segment. */
function jpegDimensions(data) {
  let i = 2;
  while (i + 3 < data.length) {
    if (data[i] !== 0xff) { i++; continue; }
    while (data[i] === 0xff) i++;
    const marker = data[i++];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
    if (i + 1 >= data.length) break;
    const length = (data[i] << 8) | data[i + 1];
    if (length < 2 || i + length > data.length) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (length < 7) break;
      return { height: (data[i + 3] << 8) | data[i + 4], width: (data[i + 5] << 8) | data[i + 6] };
    }
    i += length;
  }
  return { width: 0, height: 0 };
}

function isNellymoser(codec) { return codec === 4 || codec === 5 || codec === 6; }

function compressedSampleRate(codec, rate) {
  if (codec === 5) return 8000;
  return codec === 4 || codec === 11 ? 16000 : rate;
}

function speexFrames(data, aligned) {
  // Mode lengths include the corresponding narrowband/wideband header bits.
  const narrowBits = [5, 43, 119, 160, 220, 300, 364, 492, 79];
  const wideBits = [4, 36, 112, 192, 352];
  const length = data.length * 8;
  function read(at, bits) {
    let value = 0;
    for (let i = at; i < at + bits; i++) value = (value << 1) | ((data[i >> 3] >> (7 - (i & 7))) & 1);
    return value;
  }
  function padding(at, end) {
    if (at === end) return true;
    if (read(at, 1)) return false;
    const width = end - at - 1;
    const value = read(at + 1, width);
    return value === 0 || value === (1 << width) - 1;
  }
  const frames = [];
  let start = 0;
  while (start < length) {
    if (length - start < 8 && padding(start, length)) return frames;
    const base = narrowBits[read(start, 5)];
    if (!base) return null;
    let end = start + base;
    if (end < length && read(end, 1)) {
      if (end + 4 > length) return null;
      const extension = wideBits[read(end + 1, 3)];
      if (!extension) return null;
      end += extension;
    }
    if (end > length) return null;
    const bytes = Math.ceil((end - start) / 8);
    const frame = Buffer.alloc(bytes);
    for (let bit = 0; bit < end - start; bit++) {
      frame[bit >> 3] |= read(start + bit, 1) << (7 - (bit & 7));
    }
    // A zero followed by ones terminates the packet without adding a frame.
    const unused = bytes * 8 - (end - start);
    if (unused) frame[bytes - 1] |= (1 << (unused - 1)) - 1;
    frames.push(frame);
    const next = aligned ? Math.ceil(end / 8) * 8 : end;
    if (aligned && !padding(end, next)) return null;
    start = next;
  }
  return frames;
}

function splitCompressedPackets(data, codec) {
  if (codec === 11) {
    const packets = speexFrames(data, true) || speexFrames(data, false);
    if (!packets?.length) return { warning: 'Speex data is empty, truncated, or uses an unsupported frame mode' };
    return { packets };
  }
  if (!data.length || data.length % 64) {
    return { warning: 'Nellymoser data is empty or ends in a truncated 64-byte packet' };
  }
  const packets = [];
  for (let i = 0; i < data.length; i += 64) packets.push(data.subarray(i, i + 64));
  return { packets };
}

function decodeFlvAudio(packets, codec, sampleRate) {
  const samplesPerPacket = codec === 11 ? 320 : 256;
  const name = codec === 11 ? 'Speex' : 'Nellymoser';
  // SWF and FLV use the same codec IDs and payloads. Decode all packets
  // together so the decoder keeps its overlap/prediction between frames.
  const flv = Buffer.alloc(13 + packets.reduce((size, packet) => size + 16 + packet.length, 0));
  flv.set([0x46, 0x4c, 0x56, 1, 4, 0, 0, 0, 9]);
  const rateFlag = Math.max(0, [5512, 11025, 22050, 44100].indexOf(sampleRate));
  let offset = 13;
  for (let i = 0; i < packets.length; i++) {
    const packet = packets[i], tagSize = 16 + packet.length;
    const millis = Math.round(i * samplesPerPacket * 1000 / sampleRate);
    flv[offset] = 8;
    flv.writeUIntBE(packet.length + 1, offset + 1, 3);
    flv.writeUIntBE(millis & 0xffffff, offset + 4, 3);
    flv[offset + 7] = millis >>> 24;
    flv[offset + 11] = (codec << 4) | (rateFlag << 2) | 2;
    flv.set(packet, offset + 12);
    flv.writeUInt32BE(tagSize - 4, offset + tagSize - 4);
    offset += tagSize;
  }
  const decoded = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-f', 'flv', '-i', 'pipe:0',
    '-map', '0:a:0', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1'], {
    input: flv, maxBuffer: packets.length * samplesPerPacket * 2 + 65536, timeout: 120000,
  });
  if (decoded.error?.code === 'ENOENT') return { warning: `${name} decoding requires FFmpeg on PATH` };
  if (decoded.error || decoded.status !== 0 || decoded.stdout.length !== packets.length * samplesPerPacket * 2) {
    const detail = decoded.error?.message || decoded.stderr?.toString().trim().split('\n')[0];
    return { warning: `FFmpeg could not decode the ${name} packets${detail ? ': ' + detail : ''}` };
  }
  return { pcm: decoded.stdout };
}

/** Encode a decoded Sound character to a file-ready buffer. */
export function encodeSound(sound) {
  const raw = sound.rawData || new Uint8Array(0);

  if (isNellymoser(sound.codecId) || sound.codecId === 11) {
    const sampleRate = compressedSampleRate(sound.codecId, sound.sampleRate || 44100);
    const split = splitCompressedPackets(raw, sound.codecId);
    const { pcm, warning } = split.packets ? decodeFlvAudio(split.packets, sound.codecId, sampleRate) : split;
    if (!pcm) return { mimeType: 'application/octet-stream', ext: 'bin', data: raw, warning: `Sound ${sound.characterId}: ${warning}` };
    const sampleCount = Number.isFinite(sound.sampleCount)
      ? Math.min(pcm.length / 2, Math.max(0, Math.trunc(sound.sampleCount))) : pcm.length / 2;
    return { mimeType: 'audio/wav', ext: 'wav', data: wrapWav(pcm.subarray(0, sampleCount * 2), sampleRate, true, false), sampleRate, sampleCount };
  }

  if (sound.codecId === 2) {
    // MP3: first SI16 is SeekSamples, then MP3 frames
    const mp3 = raw.length >= 2 ? raw.slice(2) : raw;
    return { mimeType: 'audio/mpeg', ext: 'mp3', data: mp3 };
  }

  if (sound.codecId === 0 || sound.codecId === 1 || sound.codecId === 3) {
    const stereo = !!sound.isStereo;
    const is16bit = sound.codecId === 1 || !!sound.is16bit;
    let pcm = raw;
    if (sound.codecId === 1) {
      pcm = decodeSwfAdpcmStream(raw, stereo, sound.sampleCount).pcm;
    } else if (sound.codecId === 3) {
      const bytesPerFrame = (stereo ? 2 : 1) * (is16bit ? 2 : 1);
      const available = Math.floor(raw.length / bytesPerFrame);
      const frames = Number.isFinite(sound.sampleCount)
        ? Math.min(available, Math.max(0, Math.trunc(sound.sampleCount)))
        : available;
      pcm = raw.subarray(0, frames * bytesPerFrame);
    }
    return { mimeType: 'audio/wav', ext: 'wav', data: wrapWav(pcm, sound.sampleRate || 44100, is16bit, stereo) };
  }

  const label = `codec${sound.codecId}`;
  return {
    mimeType: 'application/octet-stream',
    ext: 'bin',
    data: raw,
    warning: `Sound ${sound.characterId}: ${label} not playable in v1 — dumped raw bytes`,
  };
}

/**
 * Combine stream blocks into a browser-playable MP3 or PCM WAV asset.
 * MP3 bytes remain compressed; PCM, ADPCM, Nellymoser, and Speex emit PCM WAV.
 * @param {object[]} tags
 * @returns {{ mimeType: string, ext: string, data: Uint8Array, warning?: string }|null}
 */
export function encodeSoundStream(tags) {
  let head = null;
  const blocks = [];
  const seekMap = [];
  let frameIndex = 0;
  let sampleCursor = 0;
  for (const tag of tags || []) {
    if (!tag) continue;
    if (tag.type === 'ShowFrame') { frameIndex++; continue; }
    if (tag.type === 'SoundStreamHead') {
      head = tag;
      continue;
    }
    if (tag.type !== 'SoundStreamBlock' || !head) continue;
    blocks.push({ tag, frame: frameIndex });
  }
  if (!head || !blocks.some(({ tag }) => tag.rawData?.length)) return null;
  const codec = head.streamCompression | 0;
  const rateTable = [5512, 11025, 22050, 44100];
  const sampleRate = rateTable[head.streamRate | 0] || 44100;
  if (isNellymoser(codec) || codec === 11) {
    const rate = compressedSampleRate(codec, sampleRate);
    const packets = [];
    for (const { tag, frame } of blocks) {
      const raw = tag.rawData;
      if (!raw?.length) continue;
      const split = splitCompressedPackets(raw, codec);
      if (!split.packets) return { mimeType: 'application/octet-stream', ext: 'bin', data: new Uint8Array(0), warning: split.warning };
      const sampleCount = split.packets.length * (codec === 11 ? 320 : 256);
      seekMap.push({ frame, sampleCount, seekSamples: 0, audioSampleStart: sampleCursor });
      sampleCursor += sampleCount;
      for (const packet of split.packets) packets.push(packet);
    }
    const { pcm, warning } = decodeFlvAudio(packets, codec, rate);
    if (!pcm) return { mimeType: 'application/octet-stream', ext: 'bin', data: new Uint8Array(0), warning };
    return { mimeType: 'audio/wav', ext: 'wav', data: wrapWav(pcm, rate, true, false),
      streamSync: { codec, sampleRate: rate, latencySeek: 0, seekMap } };
  }
  if (codec !== 0 && codec !== 1 && codec !== 2 && codec !== 3) {
    return {
      mimeType: 'application/octet-stream', ext: 'bin', data: new Uint8Array(0),
      warning: `SoundStream codec ${codec} is not playable in browser v1`,
    };
  }

  if (codec === 2) {
    const chunks = [];
    for (const { tag, frame } of blocks) {
      const raw = tag.rawData || new Uint8Array(0);
      const sampleCount = tag.sampleCount == null ? raw[0] | (raw[1] << 8) : tag.sampleCount | 0;
      let seekSamples = tag.seekSamples;
      if (seekSamples == null) {
        seekSamples = raw[2] | (raw[3] << 8);
        if (seekSamples & 0x8000) seekSamples -= 0x10000;
      }
      // An empty MP3 packet carries no media position. Keeping it as a
      // seek anchor would jump past samples still playing from the prior packet.
      if (raw.length <= 4) continue;
      seekMap.push({ frame, sampleCount, seekSamples, audioSampleStart: sampleCursor });
      sampleCursor += Math.max(0, sampleCount);
      chunks.push(tag.mp3Data || raw.subarray(4));
    }
    const length = chunks.reduce((n, chunk) => n + chunk.length, 0);
    if (!length) return null;
    const data = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    return {
      mimeType: 'audio/mpeg', ext: 'mp3', data,
      streamSync: { codec, sampleRate, latencySeek: head.latencySeek | 0, seekMap },
    };
  }

  const channels = head.streamStereo ? 2 : 1;
  const pcmParts = [];
  for (const { tag, frame } of blocks) {
    const raw = tag.rawData || new Uint8Array(0);
    let pcm, sampleCount;
    if (codec === 1) {
      const decoded = decodeSwfAdpcmStream(raw, channels === 2);
      pcm = decoded.pcm;
      sampleCount = decoded.sampleCount;
    } else {
      const bytesPerSample = head.stream16bit ? 2 : 1;
      const blockAlign = channels * bytesPerSample;
      const usableBytes = raw.length - (raw.length % blockAlign);
      pcm = raw.slice(0, usableBytes);
      sampleCount = usableBytes / blockAlign;
      // Format 0 is native-endian (big-endian in SWF); format 3 is explicit LE.
      if (codec === 0 && bytesPerSample === 2) {
        pcm = pcm.slice();
        for (let i = 0; i + 1 < pcm.length; i += 2) { const byte = pcm[i]; pcm[i] = pcm[i + 1]; pcm[i + 1] = byte; }
      }
    }
    if (sampleCount === 0 && pcmParts.length === 0) continue;
    pcmParts.push(pcm);
    seekMap.push({ frame, sampleCount, seekSamples: 0, audioSampleStart: sampleCursor });
    sampleCursor += sampleCount;
  }
  const pcmLength = pcmParts.reduce((n, part) => n + part.length, 0);
  if (!pcmLength) return null;
  const pcm = new Uint8Array(pcmLength);
  let pcmOffset = 0;
  for (const part of pcmParts) { pcm.set(part, pcmOffset); pcmOffset += part.length; }
  const outputIs16Bit = codec === 1 || !!head.stream16bit;
  return {
    mimeType: 'audio/wav', ext: 'wav',
    data: wrapWav(pcm, sampleRate, outputIs16Bit, channels === 2),
    streamSync: { codec, sampleRate, latencySeek: 0, seekMap },
  };
}

/** Encode each declared stream independently, keeping its SWF frame interval. */
export function encodeSoundStreamSegments(tags) {
  const segments = [];
  let frame = 0;
  let segment = null;
  let packetFrame = -1;
  for (const tag of tags || []) {
    if (tag?.type === 'SoundStreamHead') {
      // A frame can contain a single stream packet. If a header follows it,
      // the packet keeps its preceding header and plays through this frame.
      const boundary = packetFrame === frame ? frame + 1 : frame;
      if (segment) segment.end = boundary;
      segment = { start: boundary, tagFrame: frame, end: null, tags: [tag] };
      segments.push(segment);
    } else if (tag?.type === 'ShowFrame') {
      frame++;
      if (segment) segment.tags.push(tag);
    } else if (tag?.type === 'SoundStreamBlock' && segment && packetFrame !== frame) {
      segment.tags.push(tag);
      packetFrame = frame;
    }
  }
  return segments.map(({ start, tagFrame, end, tags }) => {
    const encoded = encodeSoundStream(tags);
    if (encoded?.streamSync) {
      for (const block of encoded.streamSync.seekMap) block.frame += tagFrame;
    }
    return { start, end, encoded };
  });
}

function spriteSoundStreamTags(frames) {
  const tags = [];
  let head = null;
  for (const frame of frames || []) {
    if (frame?.streamHead && frame.streamHead !== head) {
      head = frame.streamHead;
      tags.push(head);
    }
    if (head && frame?.streamBlocks?.length) tags.push(...frame.streamBlocks);
    tags.push({ type: 'ShowFrame' });
  }
  return tags;
}

export function encodeSpriteSoundStream(frames) {
  return encodeSoundStream(spriteSoundStreamTags(frames));
}
