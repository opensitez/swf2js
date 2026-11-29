import { afterEach, describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const previousGlobals = {};
for (const key of ['Audio', 'AudioContext', 'webkitAudioContext']) previousGlobals[key] = globalThis[key];
afterEach(() => {
  for (const key of Object.keys(previousGlobals)) {
    if (previousGlobals[key] === undefined) delete globalThis[key];
    else globalThis[key] = previousGlobals[key];
  }
});

function installAudioMocks() {
  const contexts = [];
  class FakeAudio {
    constructor(src = '') {
      this.src = src;
      this.volume = 1;
      this.currentTime = 0;
      this.listeners = Object.create(null);
    }
    cloneNode() { return new FakeAudio(this.src); }
    play() { this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
  }
  function node(extra = {}) {
    return Object.assign({
      connections: [], connect(target, output, input) { this.connections.push({ target, output, input }); },
      disconnect() {},
    }, extra);
  }
  class FakeAudioContext {
    constructor() {
      this.destination = node();
      this.panners = [];
      this.gains = [];
      contexts.push(this);
    }
    createMediaElementSource(audio) { return node({ audio }); }
    createStereoPanner() {
      const p = node({ pan: { value: 0 } }); this.panners.push(p); return p;
    }
    createChannelSplitter() { return node(); }
    createChannelMerger() { return node(); }
    createGain() { const g = node({ gain: { value: 1 } }); this.gains.push(g); return g; }
    createAnalyser() { return node({ fftSize: 0, getFloatTimeDomainData() {} }); }
  }
  globalThis.Audio = FakeAudio;
  globalThis.AudioContext = FakeAudioContext;
  delete globalThis.webkitAudioContext;
  return { contexts };
}

describe('SoundTransform active channel routing', () => {
  it('applies play transforms and updates active volume, pan, and stereo coefficients', () => {
    const { contexts } = installAudioMocks();
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Sound, SoundTransform } = runtime.builtins;
    const sound = new Sound();
    sound.url = 'test.wav';
    const transform = new SoundTransform(0.4, -0.25);
    const channel = sound.play(0, 0, transform);
    const audio = channel._audio;
    const context = contexts[0];
    const channelGains = channel._routeGains;

    expect(channel.soundTransform).toBe(transform);
    expect(audio.volume).toBeCloseTo(0.4);
    expect(context.panners[0].pan.value).toBeCloseTo(-0.25);
    expect(channelGains.map((gain) => gain.gain.value)).toEqual([1, 0, 0, 1]);

    transform.volume = 0.7;
    transform.pan = 0.6;
    transform.leftToLeft = 0.8;
    transform.leftToRight = 0.2;
    transform.rightToLeft = 0.3;
    transform.rightToRight = 0.9;
    expect(audio.volume).toBeCloseTo(0.7);
    expect(context.panners[0].pan.value).toBeCloseTo(0.6);
    expect(channelGains.map((gain) => gain.gain.value)).toEqual([0.8, 0.2, 0.3, 0.9]);

    const replacement = new SoundTransform(0.15, -1);
    channel.soundTransform = replacement;
    expect(audio.volume).toBeCloseTo(0.15);
    expect(context.panners[0].pan.value).toBe(-1);
    transform.volume = 0.1; // The detached transform no longer changes this channel.
    expect(audio.volume).toBeCloseTo(0.15);
    channel.stop();
  });

  it('uses Sound volume when play has no explicit transform', () => {
    installAudioMocks();
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const sound = new runtime.builtins.Sound();
    sound.url = 'test.wav';
    sound.setVolume(35);
    const channel = sound.play();
    expect(channel._audio.volume).toBeCloseTo(0.35);
    expect(channel.soundTransform.volume).toBeCloseTo(0.35);
    sound.setVolume(20);
    expect(channel._audio.volume).toBeCloseTo(0.2);
  });
});
