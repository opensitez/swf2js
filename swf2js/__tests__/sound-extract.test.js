import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function fixture(fetch) {
  const loads = [], media = [], contexts = [];
  class Audio {
    duration = 1;
    constructor() { media.push(this); }
    pause() {}
    load() {}
    removeAttribute() { this.src = ''; }
  }
  class OfflineAudioContext {
    constructor(...options) { contexts.push(options); }
    decodeAudioData(bytes) {
      return new Promise((resolve, reject) => loads.push({ bytes, resolve, reject }));
    }
  }
  const API = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib.builtins;', {
    Audio, OfflineAudioContext, btoa, setTimeout, clearTimeout, fetch, AbortController, URL,
    location: { href: 'https://example.test/' },
  });
  function source(sound = new API.Sound()) {
    const bytes = new API.ByteArray();
    bytes.writeBytes(Uint8Array.of(10, 20, 30, 40));
    bytes.position = 1;
    sound.loadCompressedDataFromByteArray(bytes, 2);
    return sound;
  }
  function output(little = false) {
    const bytes = new API.ByteArray();
    if (little) bytes.endian = 'littleEndian';
    return bytes;
  }
  return { Sound: API.Sound, source, output, loads, media, contexts };
}

function pcm(...channels) {
  return {
    sampleRate: 44100,
    length: channels[0].length,
    numberOfChannels: channels.length,
    getChannelData: index => Float32Array.from(channels[index]),
  };
}

async function flush() {
  await new Promise(resolve => setImmediate(resolve));
}

function floats(bytes, from = 0) {
  bytes.position = from;
  const values = [];
  while (bytes.bytesAvailable >= 4) values.push(bytes.readFloat());
  return values;
}

describe('Sound.extract', () => {
  it('makes PCM available in COMPLETE and writes stereo floats at the target position', async () => {
    const { source, output, loads, media, contexts } = fixture();
    const sound = source(), target = output(true);
    target.writeByte(99);
    const written = [];
    sound.addEventListener('complete', () => written.push(sound.extract(target, 2)));
    media[0].oncanplaythrough();
    expect(sound.extract(target, 2)).toBe(0);
    expect(target.position).toBe(1);
    expect(written).toEqual([]);
    expect(contexts).toEqual([[2, 1, 44100]]);
    expect([...new Uint8Array(loads[0].bytes)]).toEqual([20, 30]);
    loads[0].resolve(pcm([0.25, 0.5, 0.75], [-0.25, -0.5, -0.75]));
    await flush();
    expect(written).toEqual([2]);
    expect(target.position).toBe(17);
    expect([...target._getU8().slice(0, 5)]).toEqual([99, 0, 0, 128, 62]);
    expect(floats(target, 1)).toEqual([0.25, -0.25, 0.5, -0.5]);
    const tail = output();
    expect(sound.extract(tail, 10)).toBe(1);
    expect(sound.extract(tail, 1)).toBe(0);
    expect(floats(tail)).toEqual([0.75, -0.75]);
  });

  it('duplicates mono, supports explicit seeks and keeps independent cursors', async () => {
    const { source, output, loads, contexts } = fixture();
    const one = source(), two = source();
    loads[0].resolve(pcm([0.125, 0.25, 0.5]));
    loads[1].resolve(pcm([-0.125, -0.25, -0.5]));
    await flush();
    const target = output();
    expect(one.extract(target, 1, 1)).toBe(1);
    expect(two.extract(target, 1)).toBe(1);
    expect(one.extract(target, 1, -1)).toBe(1);
    expect(one.extract(target, 1, 0)).toBe(1);
    expect(two.extract(target, 1)).toBe(1);
    expect(floats(target)).toEqual([0.25, 0.25, -0.125, -0.125, 0.5, 0.5, 0.125, 0.125, -0.25, -0.25]);
    expect(contexts).toHaveLength(1);
  });

  it('retains playable media on decode errors and discards obsolete PCM after replacement or close', async () => {
    const { source, output, loads, media } = fixture();
    const sound = source(), target = output();
    let complete = 0;
    sound.addEventListener('complete', () => complete++);
    source(sound);
    loads[0].resolve(pcm([0.5]));
    await flush();
    expect(sound.extract(target, 1)).toBe(0);
    media[1].oncanplaythrough();
    loads[1].reject(new Error('Decoder failed'));
    await flush();
    expect(complete).toBe(1);
    expect(sound.extract(target, 1)).toBe(0);
    source(sound);
    sound.close();
    loads[2].resolve(pcm([0.25]));
    await flush();
    expect(sound.extract(target, 1)).toBe(0);
    expect(complete).toBe(1);
  });
});

it.each([200, 206])('decodes the whole MP3 from the same prefix request (%i) without delaying native COMPLETE', async status => {
  const requests = [];
  const raw = Uint8Array.of(32, 64, 128);
  const { Sound, output, loads, media } = fixture(async (url, options) => {
    requests.push([url, options.headers.Range]);
    return new Response(raw, {
      status,
      headers: status === 206 ? { 'Content-Range': 'bytes 0-2/3' } : undefined,
    });
  });
  const sound = new Sound(), target = output(), observed = [];
  sound.addEventListener('complete', () => observed.push(sound.extract(target, 1)));
  sound.load('track.mp3');
  media[0].buffered = { length: 1, start: () => 0, end: () => 1 };
  media[0].oncanplaythrough();
  await flush();
  expect(observed).toEqual([0]);
  expect(media[0].src).toBe('track.mp3');
  expect(requests).toEqual([['https://example.test/track.mp3', 'bytes=0-65535']]);
  expect([...new Uint8Array(loads[0].bytes)]).toEqual([...raw]);
  loads[0].resolve(pcm([0.5]));
  await flush();
  expect(sound.extract(target, 1)).toBe(1);
  expect(floats(target)).toEqual([0.5, 0.5]);
  expect(observed).toEqual([0]);
});

it('skips incomplete URL responses and discards a late decode after cancellation', async () => {
  const { Sound, output, loads, media } = fixture(async url => new Response(Uint8Array.of(0, 1, 2), {
    status: 206,
    headers: { 'Content-Range': url.endsWith('partial.mp3') ? 'bytes 0-2/4' : 'bytes 0-2/3' },
  }));
  const sound = new Sound();
  sound.load('partial.mp3');
  media[0].onloadstart();
  await flush();
  expect(loads).toHaveLength(0);
  sound.load('whole.mp3');
  media[1].onloadstart();
  await flush();
  expect(loads).toHaveLength(1);
  sound.close();
  loads[0].resolve(pcm([0.5]));
  await flush();
  expect(sound.extract(output(), 1)).toBe(0);
});
