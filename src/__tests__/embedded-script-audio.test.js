import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { createEmbeddedMovieRuntime } from '../runtime/embedded-movie-runtime.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function defer() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function audioFixture() {
  const instances = [];
  class Audio {
    paused = true;
    listeners = {};
    constructor(url) { this.src = url || ''; instances.push(this); }
    cloneNode() { return new Audio(this.src); }
    play() { this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; }
    load() {}
    removeAttribute(name) { if (name === 'src') this.src = ''; }
    addEventListener(type, callback) { this.listeners[type] = callback; }
    removeEventListener(type) { delete this.listeners[type]; }
  }
  const context = createContext({ Audio, atob, setTimeout, clearTimeout, setInterval, clearInterval, document: {
    getElementById: () => null,
    createElement: () => ({ getContext: () => null }),
  } });
  const runtime = runInContext(SWFLIB_SOURCE + '\n__swoof_swflib;', context);
  const bytes = (id) => runInContext('Uint8Array.of(70,87,83,10,8,0,0,' + id + ')', context);
  const assets = { stageW: 10, stageH: 10, frameRate: 24, assets: [], symbolClasses: [], linkedBinaryData: [] };
  function register(id, onCreate) {
    const file = bytes(id);
    runtime.registerEmbeddedSwf(file, (environment) =>
      createEmbeddedMovieRuntime(runtime, context, environment, assets, () => Promise.resolve(),
        () => null, (movie) => {
          const timeline = {
            enter() {}, stop() {}, setStreamPlaybackSuspended: vi.fn(),
          };
          const setup = movie.bindTimeline(timeline, {}, {}, [], 1);
          const root = setup.boot(null, () => null);
          return onCreate({ root, timeline, movie });
        }));
    return file;
  }
  function load(loader, file) {
    const complete = new Promise((resolve, reject) => {
      loader.contentLoaderInfo.addEventListener('complete', resolve);
      loader.contentLoaderInfo.addEventListener('ioError', (event) => reject(new Error(event.text)));
    });
    loader.loadBytes(file);
    return complete;
  }
  return { runtime, register, instances, load };
}

describe('embedded script-created Sound lifecycle', () => {
  it('cancels pending media policy across a descendant and leaves the parent channel alone', async () => {
    const { runtime, register, instances, load } = audioFixture();
    const { Sound, Loader, Security } = runtime.builtins;
    const policy = defer();
    Security._checkPolicyFiles = (url) => url === 'pending.mp3' ? policy.promise : null;
    const nested = new Loader();
    const child = new Loader();
    const parentChannel = new Sound('parent.mp3').play();
    let pendingChannel, loading, media, createdMovie, nestedTimeline;
    const complete = vi.fn();
    const outerBytes = register(1, ({ root }) => { root.addChild(nested); return root; });
    const innerBytes = register(2, ({ root, movie, timeline }) => {
      createdMovie = movie;
      nestedTimeline = timeline;
      const MovieSound = movie.runtime.packages.media.Sound;
      expect(movie.runtime.packages.utils.getDefinitionByName('flash.media::Sound')).toBe(MovieSound);
      expect(new MovieSound()).toBeInstanceOf(Sound);
      expect(new Sound()).toBeInstanceOf(MovieSound);
      const waiting = new movie.global.Sound('pending.mp3', { checkPolicyFile: true });
      pendingChannel = waiting.play();
      loading = new MovieSound('loading.mp3');
      media = instances.find(audio => audio.src === 'loading.mp3');
      loading.addEventListener('complete', complete);
      return root;
    });
    await load(child, outerBytes);
    await load(nested, innerBytes);
    const staleComplete = media.oncanplaythrough;
    expect(pendingChannel._audio).toBeNull();
    child.unloadAndStop();
    expect(pendingChannel._stopped).toBe(true);
    expect(nestedTimeline.setStreamPlaybackSuspended).toHaveBeenCalledWith(true);
    expect(parentChannel._audio.paused).toBe(false);
    expect(media.src).toBe('');
    expect(media.oncanplaythrough).toBeNull();

    staleComplete();
    policy.resolve(true);
    await new Promise(resolve => setImmediate(resolve));
    expect(complete).not.toHaveBeenCalled();
    expect(instances.some(audio => audio.src === 'pending.mp3')).toBe(false);
    expect(new createdMovie.global.Sound('stale.mp3').play()._audio).toBeNull();
    expect(instances.some(audio => audio.src === 'stale.mp3')).toBe(false);
  });

  it('cancels audio immediately when its compiled factory has not yet returned the child', async () => {
    const { runtime, register } = audioFixture();
    const loader = new runtime.builtins.Loader();
    const started = defer(), finish = defer();
    let earlyChannel, earlyMedia, earlyTimer;
    const file = register(3, ({ root, movie }) => {
      earlyChannel = new movie.runtime.builtins.Sound('early.mp3').play();
      earlyMedia = earlyChannel._audio;
      earlyTimer = new movie.runtime.builtins.Timer(1000);
      earlyTimer.start();
      started.resolve();
      return finish.promise.then(() => root);
    });
    const failed = new Promise((_, reject) => loader.contentLoaderInfo.addEventListener('ioError', (event) => reject(new Error(event.text))));
    loader.loadBytes(file);
    await Promise.race([started.promise, failed]);
    expect(loader.content).toBeNull();
    expect(earlyMedia.paused).toBe(false);
    expect(earlyTimer.running).toBe(true);
    loader.unloadAndStop();
    expect(earlyMedia.paused).toBe(true);
    expect(earlyTimer.running).toBe(false);
    finish.resolve();
    await new Promise(resolve => setImmediate(resolve));
    expect(loader.content).toBeNull();
    expect(earlyChannel._audio).toBeNull();
  });
});
