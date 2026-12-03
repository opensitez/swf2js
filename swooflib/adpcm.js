// SWF ADPCM decoding and WAV wrapping. swf2js uses it when converting sounds, and the
// runtime uses it to turn ADPCM assets (kept compressed on disk, about 4× smaller than
// WAV) into playable WAV data when a movie loads.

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
 * Decode an ADPCM audio asset into a WAV file. `audio` is what swf2js writes:
 * `{ rate, stereo, limit?, blocks: [base64 or Uint8Array, …] }`. Each block is one
 * ADPCMSOUNDDATA record; streams have one per SoundStreamBlock.
 * @returns {Uint8Array}
 */
export function decodeAdpcmAudio(audio) {
  const parts = [];
  let length = 0;
  let remaining = Number.isFinite(audio.limit) ? audio.limit : Infinity;
  for (const block of audio.blocks || []) {
    if (remaining <= 0) break;
    const bytes = typeof block === 'string' ? base64Bytes(block) : block;
    const { pcm, sampleCount } = decodeSwfAdpcmStream(bytes, !!audio.stereo, remaining);
    if (Number.isFinite(remaining)) remaining -= sampleCount;
    parts.push(pcm);
    length += pcm.length;
  }
  const pcm = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    pcm.set(part, offset);
    offset += part.length;
  }
  return wrapWav(pcm, audio.rate || 44100, true, !!audio.stereo);
}

function base64Bytes(text) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
