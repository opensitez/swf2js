import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function runtime(fetch) {
  const media = [];
  class Audio {
    duration = 2;
    constructor(src = '') { this.src = src; media.push(this); }
    cloneNode() { return new Audio(this.src); }
    play() {}
    pause() {}
    load() {}
    addEventListener() {}
    removeEventListener() {}
    removeAttribute() { this.src = ''; }
  }
  return { media, ...runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', {
    Audio, btoa, atob, setTimeout, clearTimeout, TextDecoder, fetch, AbortController, URL,
    location: { href: 'https://example.test/game/index.html' },
  }) };
}

function syncsafe(size) {
  return Buffer.from([size >> 21 & 127, size >> 14 & 127, size >> 7 & 127, size & 127]);
}

function frame(version, id, payload, flags = 0) {
  const header = Buffer.alloc(version === 2 ? 6 : 10);
  header.write(id);
  if (version === 2) header.writeUIntBE(payload.length, 3, 3);
  else if (version === 4) syncsafe(payload.length).copy(header, 4);
  else header.writeUInt32BE(payload.length, 4);
  if (version !== 2) header[9] = flags;
  return Buffer.concat([header, payload]);
}

function mp3(version, frames, flags = 0) {
  const tag = Buffer.concat(frames);
  return Buffer.concat([Buffer.from([73, 68, 51, version, 0, flags]), syncsafe(tag.length), tag, Buffer.from([255, 251, 144, 100])]);
}

function footer({ title = 'Legacy song', artist = 'Björk', comment = 'A legacy comment', track, genre = 17 } = {}) {
  const tag = Buffer.alloc(128);
  tag.write('TAG');
  tag.write(title, 3, 30, 'latin1');
  tag.write(artist, 33, 30, 'latin1');
  tag.write('Legacy album', 63, 30, 'latin1');
  tag.write('1999', 93, 4);
  tag.write(comment, 97, track == null ? 30 : 28, 'latin1');
  if (track != null) tag[126] = track;
  tag[127] = genre;
  return tag;
}

function byteArray(builtins, raw, begin = 0) {
  const bytes = new builtins.ByteArray();
  bytes.writeBytes(raw);
  bytes.position = begin;
  return bytes;
}

describe('Sound ID3 metadata', () => {
  it('reads v2.3 text and comments from the requested ByteArray window and dispatches ID3 synchronously', () => {
    const { builtins, packages, media } = runtime();
    const raw = mp3(3, [
      frame(3, 'TIT2', Buffer.from([1, 255, 254, ...Buffer.from('Música', 'utf16le')])),
      frame(3, 'TPE1', Buffer.from([0, ...Buffer.from('Björk', 'latin1')])),
      frame(3, 'COMM', Buffer.from([0, ...Buffer.from('engdescription\0A comment')])),
      frame(3, 'TIME', Buffer.from([0, ...Buffer.from('1755')])),
    ]);
    const bytes = byteArray(builtins, Buffer.concat([Buffer.from('xx'), raw, Buffer.from('yy')]), 2);
    const sound = new builtins.Sound();
    const metadata = [];
    expect(builtins.Event.ID3).toBe('id3');
    sound.addEventListener(builtins.Event.ID3, event => metadata.push([event.target, sound.id3, bytes.position]));
    sound.loadCompressedDataFromByteArray(bytes, raw.length);
    expect(sound.id3).toBeInstanceOf(packages.media.ID3Info);
    expect(sound.id3).toMatchObject({ songName: 'Música', artist: 'Björk', comment: 'A comment', TIME: '1755', track: null });
    expect(metadata).toEqual([[sound, sound.id3, raw.length + 2]]);
    expect([sound.bytesLoaded, sound.bytesTotal]).toEqual([raw.length, raw.length]);
    expect(Buffer.from(media[0].src.split(',')[1], 'base64')).toEqual(raw);
    expect(sound.play()._audio.src).toBe(media[0].src);
  });

  it('parses v2.4 syncsafe frames over 127 bytes and skips encrypted and truncated frames', () => {
    const { builtins } = runtime();
    const title = '漢'.repeat(60);
    const raw = mp3(4, [
      frame(4, 'TIT2', Buffer.from([3, ...Buffer.from(title)])),
      frame(4, 'TDRC', Buffer.from([3, ...Buffer.from('2026-03-10')])),
      frame(4, 'TALB', Buffer.from([0, 65]), 4),
      Buffer.from([84, 82, 67, 75, 0, 0, 0, 42, 0, 0]),
    ]);
    const bytes = byteArray(builtins, raw);
    const sound = new builtins.Sound();
    sound.loadCompressedDataFromByteArray(bytes, bytes.length);
    expect(sound.id3).toMatchObject({ songName: title, year: '2026-03-10', album: null, track: null });
  });

  it('rejects overreads without advancing position and clears old tags on replacement', () => {
    const { builtins } = runtime();
    const raw = mp3(3, [frame(3, 'TRCK', Buffer.from([0, 53]))]);
    const bytes = byteArray(builtins, raw);
    const sound = new builtins.Sound();
    expect(() => sound.loadCompressedDataFromByteArray(bytes, raw.length + 1)).toThrow(/Not enough bytes/);
    expect(bytes.position).toBe(0);
    sound.loadCompressedDataFromByteArray(bytes, raw.length);
    expect(sound.id3.track).toBe('5');
    sound.load('file.mp3');
    expect(sound.id3).toBeNull();
  });

  it('reads the full 30-byte ID3v1 comment and the version 1.1 track marker', () => {
    const { builtins, packages } = runtime();
    const sound = new builtins.Sound();
    const events = [];
    sound.addEventListener('id3', () => events.push(sound.id3));
    const comment = '123456789012345678901234567890';
    for (const tag of [footer({ comment }), footer({ track: 201, genre: 125 })]) {
      const bytes = byteArray(builtins, Buffer.concat([Buffer.from([255, 251, 144, 100]), tag]));
      sound.loadCompressedDataFromByteArray(bytes, bytes.length);
    }
    expect(events).toHaveLength(2);
    expect(events[0]).toBeInstanceOf(packages.media.ID3Info);
    expect(events[0]).toMatchObject({ songName: 'Legacy song', artist: 'Björk', year: '1999', comment, track: null, genre: 'Rock' });
    expect(events[1]).toMatchObject({ track: '201', comment: 'A legacy comment', genre: 'Dance Hall' });
  });

  it('decodes v2.2 short frames and unsynchronization with selective v1 fallback', () => {
    const { builtins } = runtime();
    const title = Buffer.from([1, 255, 254, ...Buffer.from('Générique', 'utf16le')]);
    const record = frame(2, 'TT2', title);
    // The frame size remains the size before applying tag-level unsynchronization.
    const synced = Buffer.concat([record.subarray(0, 8), Buffer.from([0]), record.subarray(8)]);
    const tagged = mp3(2, [
      synced,
      frame(2, 'TP1', Buffer.from([0, ...Buffer.from('Modern artist')])),
      frame(2, 'COM', Buffer.from([0, ...Buffer.from('eng\0Short comment')])),
      frame(2, 'TRK', Buffer.from([0, 51])),
    ], 0x80);
    const bytes = byteArray(builtins, Buffer.concat([tagged, footer({ track: 9 })]));
    const sound = new builtins.Sound();
    let events = 0;
    sound.addEventListener('id3', () => events++);
    sound.loadCompressedDataFromByteArray(bytes, bytes.length);
    expect(events).toBe(1);
    expect(sound.id3).toMatchObject({
      songName: 'Générique', TT2: 'Générique', artist: 'Modern artist',
      comment: 'Short comment', album: 'Legacy album', track: '3',
    });
  });

  it('preserves existing v2.4 metadata when v1 also supplies those fields', () => {
    const { builtins } = runtime();
    const tagged = mp3(4, [
      frame(4, 'TIT2', Buffer.from([3, ...Buffer.from('Preferred title')])),
      frame(4, 'TCON', Buffer.from([3, ...Buffer.from('Pop')])),
    ]);
    const bytes = byteArray(builtins, Buffer.concat([tagged, footer({ track: 8 })]));
    const sound = new builtins.Sound();
    sound.loadCompressedDataFromByteArray(bytes, bytes.length);
    expect(sound.id3).toMatchObject({ songName: 'Preferred title', genre: 'Pop', artist: 'Björk', track: '8' });
  });
});

it('probes a readable MP3 prefix while the native element streams the original URL', async () => {
  const raw = mp3(3, [frame(3, 'TIT2', Buffer.from('\0URL song'))]);
  const requests = [];
  const { builtins, media } = runtime(async (url, options) => {
    requests.push([url, options.headers.Range]);
    return new Response(raw, {
      status: 206,
      headers: { 'Content-Range': `bytes 0-${raw.length - 1}/80000` },
    });
  });
  const sound = new builtins.Sound(), events = [];
  sound.addEventListener('open', () => events.push('open'));
  sound.addEventListener('id3', () => events.push(sound.id3.songName));
  sound.load('audio.mp3?version=2');
  media[0].onloadstart();
  media[0].onloadedmetadata();
  await new Promise(setImmediate);
  expect(requests).toEqual([['https://example.test/game/audio.mp3?version=2', 'bytes=0-65535']]);
  expect(media[0].src).toBe('audio.mp3?version=2');
  expect(events).toEqual(['open', 'URL song']);
  expect(sound.id3).toBeInstanceOf(builtins.ID3Info);
});

it('uses the footer only for a whole response and cancels an oversized ignored range', async () => {
  const v2 = mp3(3, [frame(3, 'TIT2', Buffer.from('\0Prefix'))]);
  let canceled = false;
  const huge = Buffer.concat([v2, Buffer.alloc(65536 - v2.length - 128), footer()]);
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(huge); },
    cancel() { canceled = true; },
  }));
  const { builtins, media } = runtime(async url => url.endsWith('huge.mp3')
    ? response : new Response(footer({ title: 'Whole file' })));
  const sound = new builtins.Sound();
  sound.load('huge.mp3');
  media[0].onloadstart();
  await new Promise(setImmediate);
  expect(canceled).toBe(true);
  expect(sound.id3).toMatchObject({ songName: 'Prefix', artist: null });
  sound.load('small.mp3');
  media[1].onloadstart();
  await new Promise(setImmediate);
  expect(sound.id3).toMatchObject({ songName: 'Whole file', artist: 'Björk' });
});

it('ignores an aborted metadata response and leaves native media errors independent of CORS', async () => {
  let resolve, signal;
  const { builtins, media } = runtime(async (url, options) => {
    if (url.endsWith('opaque.mp3')) throw new TypeError('CORS');
    signal = options.signal;
    return new Promise(done => { resolve = done; });
  });
  const sound = new builtins.Sound(), events = [];
  for (const name of ['id3', 'ioError']) sound.addEventListener(name, () => events.push(name));
  sound.load('stale.mp3');
  media[0].onloadstart();
  sound.load('https://elsewhere.test/opaque.mp3');
  media[1].onloadstart();
  expect(signal.aborted).toBe(true);
  resolve(new Response(footer()));
  await new Promise(setImmediate);
  expect(sound.id3).toBeNull();
  expect(events).toEqual([]);
  expect(media[1].src).toBe('https://elsewhere.test/opaque.mp3');
});

it('reads an ID3v1 suffix from a large URL with no ID3v2 and emits once', async () => {
  const requests = [];
  const { builtins, media } = runtime(async (_url, { headers }) => {
    requests.push(headers.Range);
    if (headers.Range === 'bytes=-128') {
      return new Response(footer({ title: 'Suffix track' }), {
        status: 206, headers: { 'Content-Range': 'bytes 99872-99999/100000' },
      });
    }
    return new Response(Uint8Array.of(255, 251, 144), {
      status: 206, headers: { 'Content-Range': 'bytes 0-2/100000' },
    });
  });
  const sound = new builtins.Sound(), titles = [];
  sound.addEventListener('id3', () => titles.push(sound.id3.songName));
  sound.load('large.mp3');
  media[0].onloadstart();
  await new Promise(setImmediate);
  expect(requests).toEqual(['bytes=0-65535', 'bytes=-128']);
  expect(titles).toEqual(['Suffix track']);
  expect(media[0].src).toBe('large.mp3');
});

it('cancels an ignored suffix response before reading it and suppresses obsolete footer results', async () => {
  let canceled = false, suffix, staleSignal;
  const { builtins, media } = runtime(async (url, options) => {
    if (options.headers.Range !== 'bytes=-128') {
      return new Response(Uint8Array.of(255, 251, 144), { status: 206 });
    }
    if (url.endsWith('stale.mp3')) {
      staleSignal = options.signal;
      return new Promise(resolve => { suffix = resolve; });
    }
    return new Response(new ReadableStream({ cancel() { canceled = true; } }));
  });
  const sound = new builtins.Sound(), events = [];
  for (const name of ['id3', 'ioError']) sound.addEventListener(name, () => events.push(name));
  sound.load('stale.mp3');
  media[0].onloadstart();
  await new Promise(setImmediate);
  sound.load('ignored.mp3');
  media[1].onloadstart();
  expect(staleSignal.aborted).toBe(true);
  suffix(new Response(footer(), {
    status: 206, headers: { 'Content-Range': 'bytes 99872-99999/100000' },
  }));
  await new Promise(setImmediate);
  expect(canceled).toBe(true);
  expect(sound.id3).toBeNull();
  expect(events).toEqual([]);
});
