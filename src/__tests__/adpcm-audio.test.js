import { describe, expect, it } from 'vitest';
import { decodeAdpcmAudio, decodeSwfAdpcmStream, wrapWav } from '../../swooflib/adpcm.js';
import { encodeSound, encodeSoundStream } from '../emitter/asset-encoder.js';

// A deterministic ADPCM record: 2-bit code size header, then a packet header and codes.
function adpcmRecord(seed, bytes = 900) {
  const data = new Uint8Array(bytes);
  let value = seed;
  for (let i = 0; i < bytes; i++) {
    value = (value * 1103515245 + 12345) >>> 0;
    data[i] = value >>> 24;
  }
  return data;
}

describe('ADPCM audio assets', () => {
  it('decodes an event sound to the same WAV the converter writes', () => {
    for (const stereo of [false, true]) {
      const sound = { characterId: 4, codecId: 1, isStereo: stereo, sampleRate: 22050, sampleCount: 1500, rawData: adpcmRecord(stereo ? 7 : 3) };
      const encoded = encodeSound(sound);
      expect(encoded.adpcm.limit).toBe(1500);
      expect(decodeAdpcmAudio(encoded.adpcm)).toEqual(encoded.data);
      const base64 = { ...encoded.adpcm, blocks: encoded.adpcm.blocks.map(block => Buffer.from(block).toString('base64')) };
      expect(decodeAdpcmAudio(base64)).toEqual(encoded.data);
    }
  });

  it('decodes stream blocks to the same WAV the converter writes', () => {
    const tags = [
      { type: 'SoundStreamHead', streamCompression: 1, streamRate: 2, streamStereo: false, stream16bit: true },
      { type: 'SoundStreamBlock', rawData: adpcmRecord(11, 400) }, { type: 'ShowFrame' },
      { type: 'SoundStreamBlock', rawData: adpcmRecord(12, 400) }, { type: 'ShowFrame' },
    ];
    const encoded = encodeSoundStream(tags);
    expect(encoded.adpcm.blocks).toHaveLength(2);
    expect(decodeAdpcmAudio(encoded.adpcm)).toEqual(encoded.data);
  });

  it('keeps the existing decoder and WAV exports', () => {
    const { pcm } = decodeSwfAdpcmStream(adpcmRecord(5), false);
    expect(wrapWav(pcm, 11025, true, false).length).toBe(44 + pcm.length + (pcm.length & 1));
  });
});
