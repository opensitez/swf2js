// Sample rate and length of WAV and MP3 audio, read from the file's own headers. Scripted Preview
// gives them to the swf2js runtime (Sound.duration, loop counts); SWF export writes them in
// DefineSound.

const MP3_BITRATES = {
  // [version][layer] → kbps by index; version 1 = MPEG-1, 2 = MPEG-2/2.5.
  1: { 1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] },
  2: { 1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] },
};
const MP3_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/** Parse an MP3 frame header at `offset`, or null. */
export function mp3Frame(bytes, offset) {
  if (offset + 4 > bytes.length || bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe0) !== 0xe0) return null;
  const versionBits = (bytes[offset + 1] >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
  const layerBits = (bytes[offset + 1] >> 1) & 3;   // 1 = layer III
  const bitrateIndex = bytes[offset + 2] >> 4;
  const rateIndex = (bytes[offset + 2] >> 2) & 3;
  if (versionBits === 1 || layerBits === 0 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const layer = 4 - layerBits;
  const version = versionBits === 3 ? 1 : 2;
  const sampleRate = MP3_RATES[versionBits][rateIndex];
  const bitrate = MP3_BITRATES[version][layer][bitrateIndex] * 1000;
  const padding = (bytes[offset + 2] >> 1) & 1;
  const samples = layer === 1 ? 384 : layer === 3 && version === 2 ? 576 : 1152;
  const length = layer === 1 ? (Math.floor(12 * bitrate / sampleRate) + padding) * 4 : Math.floor(samples / 8 * bitrate / sampleRate) + padding;
  const channels = (bytes[offset + 3] >> 6) === 3 ? 1 : 2;
  return { sampleRate, samples, length, channels };
}

/** Skip an ID3v2 tag at the start of an MP3 file. */
export function mp3Start(bytes) {
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33 && bytes.length > 10) {
    return 10 + ((bytes[6] & 0x7f) << 21 | (bytes[7] & 0x7f) << 14 | (bytes[8] & 0x7f) << 7 | (bytes[9] & 0x7f));
  }
  return 0;
}

/**
 * `{ format: 'wav'|'mp3', sampleRate, sampleCount, channels, bits?, dataOffset?, dataLength? }`,
 * or null when the bytes are neither.
 */
export function audioInfo(bytes) {
  if (!bytes || bytes.length < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (tag(0) === 'RIFF' && tag(8) === 'WAVE') {
    let offset = 12, format = null;
    while (offset + 8 <= bytes.length) {
      const id = tag(offset), size = view.getUint32(offset + 4, true);
      if (id === 'fmt ' && size >= 16) {
        format = { code: view.getUint16(offset + 8, true), channels: view.getUint16(offset + 10, true),
          sampleRate: view.getUint32(offset + 12, true), bits: view.getUint16(offset + 22, true) };
      } else if (id === 'data' && format) {
        const dataLength = Math.min(size, bytes.length - offset - 8);
        const frameBytes = Math.max(1, format.channels * format.bits / 8);
        return { format: 'wav', pcm: format.code === 1, sampleRate: format.sampleRate, channels: format.channels, bits: format.bits,
          sampleCount: Math.floor(dataLength / frameBytes), dataOffset: offset + 8, dataLength };
      }
      offset += 8 + size + (size & 1);
    }
    return null;
  }
  let offset = mp3Start(bytes);
  let first = null, sampleCount = 0;
  while (offset < bytes.length) {
    const frame = mp3Frame(bytes, offset);
    if (!frame || frame.length < 4) {
      if (!first) { offset++; if (offset > 4096) return null; continue; }
      break;
    }
    first ??= { ...frame, offset };
    sampleCount += frame.samples;
    offset += frame.length;
  }
  if (!first) return null;
  return { format: 'mp3', sampleRate: first.sampleRate, channels: first.channels, sampleCount, dataOffset: first.offset };
}
