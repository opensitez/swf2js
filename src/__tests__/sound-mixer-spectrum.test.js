import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function fixture(audioContext = true, corsMode = null, fullGraph = false) {
  const signals = new Map();
  const routing = [], nodes = [];
  function node(kind) {
    const result = {
      kind, connections: [],
      connect(target, side, input) { this.connections.push({ target, side, input }); },
      disconnect(target) { this.connections = target ? this.connections.filter(wire => wire.target !== target) : []; },
    };
    nodes.push(result);
    return result;
  }
  function signalAt(target, channel, sample) {
    if (target.kind === 'source') {
      const signal = signals.get(target.audio.src);
      return target.audio.paused || !signal ? 0 : signal[channel](sample) * target.audio.volume;
    }
    let result = 0;
    for (const source of nodes) {
      for (const wire of source.connections) {
        if (wire.target !== target || target.kind === 'merger' && wire.input !== channel) continue;
        const from = source.kind === 'splitter' ? wire.side : channel;
        result += signalAt(source, from, sample);
      }
    }
    return result * (target.gain?.value ?? 1);
  }
  function reaches(source, target) {
    return source === target || source.connections.some(wire => reaches(wire.target, target));
  }
  class Audio {
    paused = true;
    readyState = 2;
    constructor(src) { this.src = src; this.crossOrigin = corsMode; }
    cloneNode() { return new Audio(this.src); }
    addEventListener() {}
    play() { this.paused = false; }
    pause() { this.paused = true; }
  }
  class AudioContext {
    state = 'running';
    sampleRate = 44100;
    destination = node('destination');
    createGain() { return Object.assign(node('gain'), { gain: { value: 1 } }); }
    createChannelSplitter() { return node('splitter'); }
    createMediaElementSource(audio) {
      const source = Object.assign(node('source'), { audio });
      routing.push(source);
      return source;
    }
    createAnalyser() {
      const analyser = node('analyser');
      analyser.getFloatTimeDomainData = output => {
        if (fullGraph) {
          for (let i = 0; i < output.length; i++) output[i] = signalAt(analyser, 0, i);
          return;
        }
        const bus = routing.flatMap(source => source.connections.map(wire => wire.target))
          .find(target => target.channelCountMode === 'explicit');
        const split = bus?.connections.find(wire => wire.target.kind === 'splitter')?.target;
        const channel = split?.connections.find(wire => wire.target === analyser)?.side;
        if (channel == null) return;
        for (const source of routing) {
          if (source.audio.paused || !reaches(source, bus)) continue;
          const signal = signals.get(source.audio.src);
          if (!signal) continue;
          for (let i = 0; i < output.length; i++) output[i] += signal[channel](i) * source.audio.volume;
        }
      };
      return analyser;
    }
  }
  if (fullGraph) AudioContext.prototype.createChannelMerger = () => node('merger');
  const sandbox = { Audio, URL, location: { href: 'https://swoof.test/index.html' } };
  if (audioContext) sandbox.AudioContext = AudioContext;
  const lib = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', sandbox);
  return { lib, signals, routing, output: () => {
    const destination = nodes.find(candidate => candidate.kind === 'destination');
    return [signalAt(destination, 0, 0), signalAt(destination, 1, 0)];
  } };
}

describe('SoundMixer.soundTransform', () => {
  it('composes the master matrix and pan after script routes and authored envelopes', () => {
    const { lib, signals, output } = fixture(true, null, true);
    const { Sound, SoundMixer, SoundTransform } = lib.builtins;
    signals.set('script.wav', [() => 0.5, () => 0.125]);
    signals.set('event.wav', [() => 0.5, () => 0.25]);
    const channelTransform = new SoundTransform();
    channelTransform.leftToLeft = 0.5;
    const sound = new Sound();
    sound.url = 'script.wav';
    const channel = sound.play(0, 0, channelTransform);
    const timeline = lib.createTimelineAudio(() => ({ loaded: { 7: { src: 'event.wav' } } }));
    timeline.playSound(7, 1, { envelope: [{ position: 0, leftLevel: 0, rightLevel: 32768 }] });
    expect(output()).toEqual([0.25, 0.375]);
    const master = new SoundTransform();
    master.leftToLeft = master.rightToRight = 0;
    master.leftToRight = master.rightToLeft = 1;
    SoundMixer.soundTransform = master;
    expect(output()).toEqual([0.375, 0.25]);
    const [left, right] = samples(lib);
    expect([left[0], right[0]]).toEqual(output());
    SoundMixer.soundTransform = new SoundTransform(1, 1);
    expect(output()).toEqual([0, 0.375 * Math.sqrt(2)]);
    channel.stop();
    expect(output()).toEqual([0, 0.25 * Math.sqrt(2)]);
    SoundMixer.stopAll();
    expect(output()).toEqual([0, 0]);
  });

  it.each([true, false])('applies master volume to script and timeline playback (Web Audio: %s)', enabled => {
    const { lib, signals } = fixture(enabled);
    const { Sound, SoundMixer, SoundTransform } = lib.builtins;
    signals.set('script.wav', [() => 1, () => 1]);
    signals.set('event.wav', [() => 1, () => 1]);
    const master = new SoundTransform(0.25);
    SoundMixer.soundTransform = master;
    const sound = new Sound();
    sound.url = 'script.wav';
    const channel = sound.play(0, 0, new SoundTransform(0.5));
    const timeline = lib.createTimelineAudio(() => ({ loaded: { 7: { src: 'event.wav' } } }));
    const event = timeline.playSound(7);
    expect([channel._audio.volume, event.volume]).toEqual([0.125, 0.25]);
    if (enabled) expect(samples(lib)[0][0]).toBe(0.375);
    master.volume = 0.9;
    const copy = SoundMixer.soundTransform;
    expect(copy.volume).toBe(0.25);
    copy.volume = 0.5;
    expect(event.volume).toBe(0.25);
    SoundMixer.soundTransform = copy;
    channel.soundTransform.volume = 0.75;
    expect([channel._audio.volume, event.volume]).toEqual([0.375, 0.5]);
    if (enabled) expect(samples(lib)[0][0]).toBe(0.875);
    SoundMixer.stopAll();
  });
});

function samples(lib, fft = false, stretch = 0) {
  const { ByteArray, SoundMixer } = lib.builtins;
  const output = new ByteArray();
  output.endian = 'littleEndian';
  output.length = 3000;
  output.position = 1;
  SoundMixer.computeSpectrum(output, fft, stretch);
  expect(output.length).toBe(2048);
  expect(output.position).toBe(0);
  expect(output.endian).toBe('littleEndian');
  const values = Array.from({ length: 512 }, () => output.readFloat());
  return [values.slice(0, 256), values.slice(256)];
}

describe('SoundMixer.computeSpectrum', () => {
  it('reads summed script and timeline waveform after routing, in left/right Float32 order', () => {
    const { lib, signals } = fixture();
    signals.set('script.wav', [i => i / 1024, () => -0.5]);
    signals.set('event.wav', [() => 0.25, () => 0.125]);
    const script = new lib.builtins.Sound();
    script.url = 'script.wav';
    const channel = script.play();
    const mixer = lib.createTimelineAudio(() => ({ loaded: { 7: { src: 'event.wav' } } }));
    mixer.playSound(7);
    let [left, right] = samples(lib);
    expect(left.slice(0, 3)).toEqual([0.25, 0.25 + 2 / 1024, 0.25 + 4 / 1024]);
    expect(right[0]).toBe(-0.375);
    [left] = samples(lib, false, 3);
    expect(left.slice(0, 4)).toEqual([0.25, 0.25, 0.25 + 1 / 1024, 0.25 + 1 / 1024]);
    channel.stop();
    expect(samples(lib)[0][0]).toBe(0.25);
    mixer.stopAll();
    expect(samples(lib).flat().every(value => value === 0)).toBe(true);
  });

  it('transforms a live media waveform to positive FFT bins at independent stereo frequencies', () => {
    const { lib, signals } = fixture();
    signals.set('tones.wav', [i => Math.sin(i * Math.PI / 8) / 8, i => Math.sin(i * Math.PI / 4) / 16]);
    const tones = new lib.builtins.Sound();
    tones.url = 'tones.wav';
    const channel = tones.play();
    const [left, right] = samples(lib, true);
    expect(left.indexOf(Math.max(...left))).toBe(64);
    expect(right.indexOf(Math.max(...right))).toBe(128);
    expect(left[64]).toBeCloseTo(Math.log(32) / 4);
    expect(right[128]).toBeCloseTo(Math.log(16) / 4);
    expect(samples(lib).flat().some(value => value < 0)).toBe(true);
    channel.stop();
  });

  it('floors weak FFT bins and applies stretch to logarithmic magnitudes', () => {
    const { lib, signals } = fixture();
    signals.set('tones.wav', [i => Math.sin(i * Math.PI / 16) / 16, i => Math.sin(i * Math.PI / 16) / 1024]);
    const sound = new lib.builtins.Sound();
    sound.url = 'tones.wav';
    sound.play();
    const [left, right] = samples(lib, true, 3);
    expect(left[128]).toBeCloseTo(Math.log(16) / 4, 6);
    expect(left[129]).toBe(left[128]);
    expect(right.every(value => value === 0)).toBe(true);
  });

  it('leaves same-origin media playable without Web Audio while returning silence', () => {
    const { lib, routing } = fixture(false);
    const sound = new lib.builtins.Sound();
    sound.url = 'music.mp3';
    const channel = sound.play();
    expect(channel._audio.paused).toBe(false);
    expect(routing).toHaveLength(0);
    expect(lib.builtins.SoundMixer.areSoundsInaccessible()).toBe(false);
    expect(samples(lib, true).flat().every(value => value === 0)).toBe(true);
    channel.stop();
  });

  it('keeps the ByteArray untouched for live cross-origin playback with no CORS mode', () => {
    for (const enabled of [true, false]) {
      const { lib, routing } = fixture(enabled);
      const { SoundMixer, ByteArray } = lib.builtins;
      const sound = new lib.builtins.Sound();
      sound.url = 'https://media.other.test/music.mp3';
      const channel = sound.play();
      const audio = channel._audio;
      expect(audio.paused).toBe(false);
      expect(routing).toHaveLength(0);
      audio.readyState = 1;
      expect(SoundMixer.areSoundsInaccessible()).toBe(false);
      audio.readyState = 2;
      expect(SoundMixer.areSoundsInaccessible()).toBe(true);
      const output = new ByteArray();
      output.writeUTFBytes('unchanged');
      output.position = 3;
      SoundMixer.computeSpectrum(output, true);
      expect(output.position).toBe(3);
      expect(output.length).toBe(9);
      output.position = 0;
      expect(output.readUTFBytes(9)).toBe('unchanged');
      audio.crossOrigin = 'anonymous';
      expect(SoundMixer.areSoundsInaccessible()).toBe(true);
      audio.currentSrc = 'https://swoof.test/selected.mp3';
      expect(SoundMixer.areSoundsInaccessible()).toBe(false);
      audio.currentSrc = audio.src;
      expect(SoundMixer.areSoundsInaccessible()).toBe(true);
      audio.ended = true;
      expect(SoundMixer.areSoundsInaccessible()).toBe(false);
      audio.ended = false;
      channel.stop();
      expect(SoundMixer.areSoundsInaccessible()).toBe(false);
    }
  });

  it('does not classify a CORS-mode playback as a known no-CORS request', () => {
    const { lib } = fixture(false, 'anonymous');
    const sound = new lib.builtins.Sound();
    sound.url = 'https://media.other.test/music.mp3';
    const channel = sound.play();
    expect(lib.builtins.SoundMixer.areSoundsInaccessible()).toBe(false);
    channel.stop();
  });
});
