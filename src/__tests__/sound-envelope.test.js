import { afterEach, describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const globalDescriptors = {};
for (const key of ['Audio', 'AudioContext', 'webkitAudioContext', '__swoof']) globalDescriptors[key] = Object.getOwnPropertyDescriptor(globalThis, key);
afterEach(() => {
  for (const key of Object.keys(globalDescriptors)) {
    const descriptor = globalDescriptors[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

class FakeAudio {
  constructor(src = '') { this.src = src; this.volume = 1; this.currentTime = 0; this.duration = 5; this.listeners = {}; }
  cloneNode() { return new FakeAudio(this.src); }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
}

function installTimelineAudio(withWebAudio, sampleRate = 44100) {
  const audioSource = new FakeAudio('sound.wav');
  globalThis.Audio = FakeAudio;
  globalThis.__swoof = { loaded: { 7: audioSource }, assets: [{ id: 7, sampleRate }] };
  let context;
  if (withWebAudio) {
    class FakeAudioContext {
      constructor() { this.currentTime = 10; this.destination = {}; context = this; }
      createMediaElementSource(audio) { return { audio, connect() {}, disconnect() {} }; }
      createStereoPanner() { return { pan: { value: 0 }, connect() {}, disconnect() {} }; }
      createChannelSplitter() { return { connect() {} }; }
      createChannelMerger() { return { connect() {} }; }
      createAnalyser() { return { fftSize: 256, connect() {}, getFloatTimeDomainData() {} }; }
      createGain() {
        const events = [];
        const gain = { value: 1, events,
          cancelScheduledValues(time) { events.push(['cancel', time]); },
          setValueAtTime(value, time) { events.push(['set', value, time]); },
          linearRampToValueAtTime(value, time) { events.push(['ramp', value, time]); },
        };
        return { gain, connect() {}, disconnect() {} };
      }
    }
    globalThis.AudioContext = FakeAudioContext;
    delete globalThis.webkitAudioContext;
  } else {
    delete globalThis.AudioContext;
    delete globalThis.webkitAudioContext;
  }
  return { context: () => context };
}

function makeRuntime() {
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

describe('timeline sound envelope playback', () => {
  it('schedules interpolated left and right envelope gains on Web Audio channels', () => {
    installTimelineAudio(true);
    const runtime = makeRuntime();
    const audio = runtime.playSound(7, 1, {
      inPoint: 22050,
      envelope: [
        { position: 22050, leftLevel: 0, rightLevel: 32768 },
        { position: 66150, leftLevel: 32768, rightLevel: 0 },
      ],
    });
    const gains = audio.__swoofSoundChannel._routeGains;
    expect(audio.currentTime).toBe(0.5);
    expect(gains[0].gain.events).toContainEqual(['set', 0, 10]);
    expect(gains[0].gain.events).toContainEqual(['ramp', 1, 11]);
    expect(gains[3].gain.events).toContainEqual(['set', 1, 10]);
    expect(gains[3].gain.events).toContainEqual(['ramp', 0, 11]);
    expect(audio.volume).toBe(1);
    runtime.stopSound(7);
  });

  it('interpolates to a mono average when Web Audio channel routing is unavailable', () => {
    installTimelineAudio(false);
    const runtime = makeRuntime();
    const audio = runtime.playSound(7, 1, {
      envelope: [
        { position: 0, leftLevel: 0, rightLevel: 32768 },
        { position: 44100, leftLevel: 32768, rightLevel: 0 },
      ],
    });
    audio.currentTime = 0.5;
    audio.listeners.timeupdate();
    expect(audio.volume).toBeCloseTo(0.5);
    runtime.stopSound(7);
  });

  it('uses the SWF 44.1 kHz envelope clock even for a lower-rate asset', () => {
    installTimelineAudio(true, 22050);
    const runtime = makeRuntime();
    const audio = runtime.playSound(7, 1, {
      inPoint: 11025,
      envelope: [
        { position: 22050, leftLevel: 0, rightLevel: 32768 },
        { position: 44100, leftLevel: 32768, rightLevel: 0 },
      ],
    });
    expect(audio.currentTime).toBe(0.5);
    const gains = audio.__swoofSoundChannel._routeGains;
    expect(gains[0].gain.events).toContainEqual(['ramp', 1, 10.5]);
    expect(gains[3].gain.events).toContainEqual(['ramp', 0, 10.5]);
    runtime.stopSound(7);
  });
});
