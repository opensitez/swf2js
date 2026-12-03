// Sample rate and length read from WAV and MP3 headers (studio/server/audio-info.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { audioInfo } from './server/audio-info.js';

function wav({ rate = 22050, channels = 1, bits = 16, samples = 100 } = {}) {
  const data = samples * channels * bits / 8;
  const bytes = new Uint8Array(44 + data);
  const view = new DataView(bytes.buffer);
  bytes.set(Buffer.from('RIFF'), 0); view.setUint32(4, 36 + data, true); bytes.set(Buffer.from('WAVEfmt '), 8);
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * bits / 8, true);
  view.setUint16(32, channels * bits / 8, true); view.setUint16(34, bits, true);
  bytes.set(Buffer.from('data'), 36); view.setUint32(40, data, true);
  return bytes;
}

/** MPEG-1 layer III frames at 128 kbps, 44.1 kHz, mono: 417 bytes and 1152 samples each. */
function mp3(frames, { id3 = false } = {}) {
  const frame = new Uint8Array(417);
  frame.set([0xff, 0xfb, 0x90, 0xc0]);
  const tag = id3 ? Uint8Array.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 5, 1, 2, 3, 4, 5]) : new Uint8Array();
  const bytes = new Uint8Array(tag.length + frames * frame.length);
  bytes.set(tag);
  for (let i = 0; i < frames; i++) bytes.set(frame, tag.length + i * frame.length);
  return bytes;
}

test('WAV: rate, channels and length come from the fmt and data chunks', () => {
  assert.deepEqual(audioInfo(wav({ rate: 11025, channels: 2, samples: 300 })),
    { format: 'wav', pcm: true, sampleRate: 11025, channels: 2, bits: 16, sampleCount: 300, dataOffset: 44, dataLength: 1200 });
});

test('MP3: frames are counted for the length, after an ID3 tag', () => {
  assert.deepEqual(audioInfo(mp3(10)), { format: 'mp3', sampleRate: 44100, channels: 1, sampleCount: 11520, dataOffset: 0 });
  assert.equal(audioInfo(mp3(3, { id3: true })).sampleCount, 3456);
  assert.equal(audioInfo(mp3(3, { id3: true })).dataOffset, 15);
});

test('other bytes are not audio', () => {
  assert.equal(audioInfo(new Uint8Array(64)), null);
  assert.equal(audioInfo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(audioInfo(null), null);
});
