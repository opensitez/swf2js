import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function fixture(readyState) {
  const instances = [], entries = [];
  class Audio {
    duration = 5;
    paused = true;
    listeners = new Map();
    constructor(src = '') { this.src = src; this.readyState = readyState; instances.push(this); }
    cloneNode() { return new Audio(this.src); }
    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(listener);
    }
    removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
    emit(type) { for (const listener of this.listeners.get(type) || []) listener(); }
    setBuffer(...ranges) {
      this.buffered = { length: ranges.length, start: i => ranges[i][0], end: i => ranges[i][1] };
      this.emit('progress');
    }
    play() { this.paused = false; this.emit('playing'); }
    pause() { this.paused = true; }
    load() {}
    removeAttribute(name) { if (name === 'src') this.src = ''; }
  }
  const { Sound, SoundLoaderContext, Security } = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib.builtins;', {
    Audio, setTimeout, clearTimeout,
    performance: { now: () => 100, getEntriesByName: () => entries },
  });
  const sound = new Sound(), events = [];
  for (const type of ['open', 'progress', 'complete', 'ioError']) {
    sound.addEventListener(type, event => events.push([type, event.bytesLoaded, event.bytesTotal, event.text]));
  }
  return { Audio, Sound, SoundLoaderContext, Security, sound, instances, entries, events };
}

describe('Sound.load', () => {
  it('releases only the failed script channel on a native playback error', () => {
    const { Audio, sound } = fixture(3);
    sound._audio = new Audio('embedded.wav');
    const channel = sound.play(1000, 2), other = sound.play();
    const audio = channel._audio;
    const complete = vi.fn();
    channel.addEventListener('soundComplete', complete);
    audio.currentTime = 1.25;
    audio.emit('error');
    audio.emit('ended');
    expect(channel.position).toBe(1250);
    expect(sound._channels.has(channel)).toBe(false);
    expect(audio.listeners.get('error').size).toBe(0);
    expect(audio.paused).toBe(true);
    expect(other._audio.paused).toBe(false);
    expect(complete).not.toHaveBeenCalled();
  });

  it('restarts every pass at the requested offset and completes only after the last pass', () => {
    const { sound, SoundLoaderContext } = fixture(3);
    sound.load('track.mp3', new SoundLoaderContext(500));
    const channel = sound.play(1500, 3);
    const audio = channel._audio, transform = channel.soundTransform;
    transform.volume = 0.4;
    const complete = vi.fn(() => channel.position);
    channel.addEventListener('soundComplete', complete);
    audio.setBuffer([0, 5]);
    expect(audio.paused).toBe(false);
    expect(channel.position).toBe(1500);
    for (let pass = 1; pass <= 2; pass++) {
      audio.currentTime = audio.duration;
      audio.paused = true;
      audio.emit('ended');
      expect(channel.position).toBe(1500);
      expect(channel.soundTransform).toBe(transform);
      expect(audio.volume).toBe(0.4);
      expect(audio.paused).toBe(false);
      expect(complete).not.toHaveBeenCalled();
    }
    audio.currentTime = audio.duration;
    audio.emit('ended');
    audio.emit('ended');
    expect(channel.position).toBe(5000);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveReturnedWith(5000);
  });

  it('waits for a contiguous requested buffer at the seek and reports rebuffering', () => {
    const { sound, SoundLoaderContext } = fixture(0);
    expect(new SoundLoaderContext().bufferTime).toBe(1000);
    sound.load('track.mp3', new SoundLoaderContext(1500));
    const channel = sound.play(2000);
    const audio = channel._audio;
    expect(audio.currentTime).toBe(2);
    expect(sound.isBuffering).toBe(true);
    audio.setBuffer([0, 5]);
    expect(audio.paused).toBe(true);
    audio.readyState = 3;
    audio.setBuffer([0, 2.75], [3, 5]);
    expect(audio.paused).toBe(true);
    audio.seeking = true;
    audio.setBuffer([1, 3.5]);
    expect(audio.paused).toBe(true);
    audio.seeking = false;
    audio.emit('seeked');
    expect(audio.paused).toBe(false);
    expect(sound.isBuffering).toBe(false);
    audio.emit('waiting');
    expect(sound.isBuffering).toBe(true);
    audio.emit('playing');
    expect(sound.isBuffering).toBe(false);
  });

  it('clips the target buffer at the media end and cancels a waiting channel on close', () => {
    const { sound, SoundLoaderContext } = fixture(2);
    sound.load('track.mp3', new SoundLoaderContext(3000));
    const ending = sound.play(4500)._audio;
    ending.setBuffer([4.5, 5]);
    expect(ending.paused).toBe(false);
    const waiting = sound.play(), audio = waiting._audio;
    expect(sound.isBuffering).toBe(true);
    sound.close();
    audio.setBuffer([0, 5]);
    expect(waiting._stopped).toBe(true);
    expect(audio.paused).toBe(true);
    expect(sound.isBuffering).toBe(false);
  });

  it('starts a zero-buffer stream when current data becomes playable', () => {
    const { sound, SoundLoaderContext } = fixture(1);
    sound.load('track.mp3', new SoundLoaderContext(0));
    const audio = sound.play()._audio;
    expect(audio.paused).toBe(true);
    audio.readyState = 2;
    audio.emit('loadeddata');
    expect(audio.paused).toBe(false);
  });
  it('reports real progress and completes once the acknowledged bytes are playable', () => {
    const { sound, instances, events } = fixture();
    sound.load({ url: 'track.mp3' });
    const [audio] = instances;
    audio.onloadstart();
    audio.onprogress({ loaded: 120, total: 600, lengthComputable: true });
    audio.onprogress({ loaded: 90, total: 600, lengthComputable: true });
    audio.oncanplaythrough();
    const progress = audio.onprogress;
    progress({ loaded: 600, total: 600, lengthComputable: true });
    progress({ loaded: 610 });
    expect(events).toEqual([
      ['open', undefined, undefined, undefined], ['progress', 120, 600, undefined],
      ['progress', 600, 600, undefined], ['complete', undefined, undefined, undefined],
    ]);
    expect([sound.bytesLoaded, sound.bytesTotal, sound.length]).toEqual([600, 600, 5000]);
  });

  it('uses fresh full audio response metadata and ignores stale, ranged and opaque responses', () => {
    const { sound, instances, entries, events } = fixture();
    sound.load('track.mp3');
    const [audio] = instances;
    const entry = { startTime: 110, initiatorType: 'audio', decodedBodySize: 1234 };
    entries.push(
      { ...entry, responseStatus: 200, startTime: 10 },
      { ...entry, responseStatus: 206 },
      { ...entry, responseStatus: 0 },
      { ...entry, responseStatus: 200, initiatorType: 'fetch' },
    );
    audio.oncanplaythrough();
    expect([sound.bytesLoaded, sound.bytesTotal]).toEqual([0, 0]);
    expect(events.map(([type]) => type)).toEqual(['open']);
    entries.push({ ...entry, responseStatus: 200 });
    audio.onsuspend();
    expect(events.map(event => event.slice(0, 3))).toEqual([
      ['open', undefined, undefined], ['progress', 1234, 1234], ['complete', undefined, undefined],
    ]);
  });

  it('keeps byte counts unknown for fully buffered media without byte metadata and surfaces immediate decoder errors', () => {
    const { sound, instances, events } = fixture();
    sound.load('track.mp3');
    const [first] = instances;
    first.buffered = { length: 1, start: () => 0, end: () => 5 };
    first.oncanplaythrough();
    expect([sound.bytesLoaded, sound.bytesTotal]).toEqual([0, 0]);
    sound.load('broken.mp3');
    const second = instances[1];
    const { onerror, oncanplaythrough } = second;
    second.error = { message: 'Unable to read audio stream' };
    onerror();
    onerror();
    oncanplaythrough();
    expect(events.map(([type]) => type)).toEqual(['open', 'complete', 'ioError']);
    expect(events[2][3]).toBe('Unable to read audio stream');
  });

  it('cancels all of its own media immediately on close and ignores callbacks from replaced loads', () => {
    const { Sound, sound, instances, events } = fixture();
    sound.load('one.mp3');
    const first = instances[0];
    const stale = first.onerror;
    const firstChannel = sound.play(), secondChannel = sound.play();
    const unrelatedChannel = new Sound('other.mp3').play();
    const playing = [firstChannel._audio, secondChannel._audio];
    sound.close();
    stale();
    expect(playing.map(audio => [audio.paused, audio.src])).toEqual([[true, ''], [true, '']]);
    expect(unrelatedChannel._audio.paused).toBe(false);
    expect(first.src).toBe('');
    expect(first.onprogress).toBeNull();
    expect(sound.play()._audio).toBeNull();
    expect(events).toEqual([]);
    sound.load('fresh.mp3');
    expect(sound.play()._audio.src).toBe('fresh.mp3');
  });

  it('keeps an already playing fully buffered URL copy after close', () => {
    const { Sound, sound, instances, events } = fixture(3);
    sound.load('track.mp3');
    const preload = instances[0];
    const pending = sound.play();
    const partial = sound.play();
    partial._audio.setBuffer([0, 2]);
    expect(partial._audio.paused).toBe(false);
    const buffered = sound.play();
    const audio = buffered._audio;
    audio.setBuffer([0, 5]);
    audio.currentTime = 2;
    const unrelated = new Sound('other.mp3').play();
    unrelated._audio.setBuffer([0, 2]);
    let completed = 0;
    buffered.addEventListener('soundComplete', () => completed++);

    sound.close();
    expect(preload.src).toBe('');
    expect(pending._stopped).toBe(true);
    expect(partial._stopped).toBe(true);
    expect(audio.src).toBe('track.mp3');
    expect(audio.paused).toBe(false);
    expect(sound.position).toBe(2000);
    expect(unrelated._audio.paused).toBe(false);
    expect(events).toEqual([]);
    audio.emit('ended');
    expect(completed).toBe(1);
    expect(buffered._stopped).toBe(true);
  });

  it('cancels a load while the policy check is still pending', async () => {
    const { sound, Security, instances, events } = fixture();
    let finish;
    Security._checkPolicyFiles = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    sound.load('pending.mp3', { checkPolicyFile: true });
    const channel = sound.play();
    sound.close();
    finish(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(channel._stopped).toBe(true);
    expect(instances).toEqual([]);
    expect(events).toEqual([]);
  });
});
