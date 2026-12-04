import { allowMovieRequest, needsMovieAssetCors } from './movie-network.js';
import { ByteArray } from './bytearray.js';
import { Event, EventDispatcher, IOErrorEvent, ProgressEvent } from './events.js';
import { global } from './host.js';
import { Security } from './system.js';

// ---- media / filters / ui / system ----
export class SoundTransform {
  constructor(vol, pan) {
    this._volume = vol == null ? 1 : +vol;
    this._pan = pan == null ? 0 : +pan;
    this._leftToLeft = 1;
    this._leftToRight = 0;
    this._rightToLeft = 0;
    this._rightToRight = 1;
    this._channels = [];
  }
}
export function soundTransformProperty(name) {
  return {
    enumerable: true, configurable: true,
    get: function () { return this['_' + name]; },
    set: function (value) {
      this['_' + name] = +value || 0;
      var channels = this._channels || [];
      for (var i = 0; i < channels.length; i++) channels[i]._applyTransform();
    },
  };
}
Object.defineProperties(SoundTransform.prototype, {
  volume: soundTransformProperty('volume'), pan: soundTransformProperty('pan'),
  leftToLeft: soundTransformProperty('leftToLeft'), leftToRight: soundTransformProperty('leftToRight'),
  rightToLeft: soundTransformProperty('rightToLeft'), rightToRight: soundTransformProperty('rightToRight'),
});
export var activeMixerSounds = new Map();
export var mixerTransform = new SoundTransform();
export function applyMixerVolume(audio, volume) {
  if (!audio) return;
  try { audio.volume = Math.max(0, Math.min(1, (+volume || 0) * mixerTransform.volume)); } catch (_) {}
}
export function registerMixerSound(stop, media, updateVolume) {
  updateVolume = updateVolume || function () { applyMixerVolume(media(), 1); };
  activeMixerSounds.set(stop, { media: media, updateVolume: updateVolume });
  updateVolume();
  return function () { activeMixerSounds.delete(stop); };
}
export function SoundMixer() {}
export function copyMixerTransform(source) {
  var copy = new SoundTransform(source.volume, source.pan);
  copy.leftToLeft = source.leftToLeft;
  copy.leftToRight = source.leftToRight;
  copy.rightToLeft = source.rightToLeft;
  copy.rightToRight = source.rightToRight;
  return copy;
}
Object.defineProperty(SoundMixer, 'soundTransform', {
  get: function () { return copyMixerTransform(mixerTransform); },
  set: function (value) {
    if (value == null) throw new TypeError('Parameter sndTransform must be non-null.');
    mixerTransform = copyMixerTransform(value);
    if (mixerGraph) applyMixerStereo(mixerGraph);
    for (var sound of activeMixerSounds.values()) sound.updateVolume();
  },
});
SoundMixer.stopAll = function () {
  for (var stop of Array.from(activeMixerSounds.keys())) stop();
};

export var mixerGraph = null;
export var mixerInputCount = 0;
export var mixerMediaNodes = new WeakMap();
export var mixerMediaCorsModes = new WeakMap();
export function rememberMixerMedia(audio) {
  // Changing the attribute later does not establish access to the current response.
  if (!mixerMediaCorsModes.has(audio)) mixerMediaCorsModes.set(audio, audio.crossOrigin != null);
}
export function soundAudioContext() {
  var AudioContextClass = typeof AudioContext !== 'undefined' ? AudioContext
    : typeof webkitAudioContext !== 'undefined' ? webkitAudioContext : null;
  if (!AudioContextClass) return null;
  return SoundChannel._audioContext || (SoundChannel._audioContext = new AudioContextClass());
}
export function soundMixerGraph(context) {
  if (mixerGraph && mixerGraph.context === context) return mixerGraph;
  if (!context.createGain || !context.createChannelSplitter || !context.createAnalyser) return null;
  var input = context.createGain(), split = context.createChannelSplitter(2);
  var left = context.createAnalyser(), right = context.createAnalyser();
  if (!left.getFloatTimeDomainData || !right.getFloatTimeDomainData) return null;
  input.channelCount = 2;
  input.channelCountMode = 'explicit';
  var output = input, matrix = null;
  if (context.createChannelMerger) {
    var stereo = context.createChannelSplitter(2);
    output = context.createChannelMerger(2);
    input.connect(stereo);
    matrix = [];
    for (var route = 0; route < 4; route++) {
      var gain = context.createGain();
      stereo.connect(gain, route >> 1);
      gain.connect(output, 0, route & 1);
      matrix.push(gain);
    }
  }
  output.connect(context.destination);
  output.connect(split);
  split.connect(left, 0);
  split.connect(right, 1);
  mixerGraph = { context: context, input: input, left: left, right: right, matrix: matrix };
  applyMixerStereo(mixerGraph);
  return mixerGraph;
}
export function applyMixerStereo(graph) {
  if (!graph.matrix) return;
  var pan = Math.max(-1, Math.min(1, mixerTransform.pan || 0));
  var left = Math.sqrt(1 - pan), right = Math.sqrt(1 + pan);
  var routes = [mixerTransform.leftToLeft, mixerTransform.leftToRight,
    mixerTransform.rightToLeft, mixerTransform.rightToRight];
  for (var route = 0; route < routes.length; route++) {
    graph.matrix[route].gain.value = Number.isFinite(routes[route]) ? routes[route] * (route & 1 ? right : left) : 0;
  }
}
export function mediaOrigin(audio) {
  var src = audio.currentSrc || audio.src, page = global.location?.href;
  if (!src || !page) return null;
  try {
    var base = new URL(page), url = new URL(src, global.document?.baseURI || base);
    return { sameOrigin: url.origin === base.origin, protocol: url.protocol };
  } catch (_) { return false; }
}
export function analyzableMedia(audio) {
  var origin = mediaOrigin(audio);
  return origin === null || !!(origin && (origin.protocol === 'data:' ||
    (origin.sameOrigin && origin.protocol !== 'file:') || mixerMediaCorsModes.get(audio)));
}
SoundMixer.areSoundsInaccessible = function () {
  for (var sound of activeMixerSounds.values()) {
    var audio = sound.media();
    if (!audio || audio.paused !== false || audio.ended || audio.error || mixerMediaCorsModes.get(audio) !== false ||
        !(audio.readyState >= 2)) continue;
    var origin = mediaOrigin(audio);
    if (origin && !origin.sameOrigin && (origin.protocol === 'https:' || origin.protocol === 'http:')) return true;
  }
  return false;
};
export function resumeSoundContext(context) {
  if (context.state === 'suspended' && context.resume) {
    var resume = context.resume();
    if (resume && resume.catch) resume.catch(function () {});
  }
}
export function routeMixerMedia(audio) {
  try {
    rememberMixerMedia(audio);
    if (!analyzableMedia(audio)) return null;
    var context = soundAudioContext();
    // Do not divert already permitted HTML playback into a locked graph.
    if (context && context.state === 'suspended' && !global.navigator?.userActivation?.isActive) return null;
    var graph = context && soundMixerGraph(context);
    if (!graph) return null;
    var source = mixerMediaNodes.get(audio);
    if (!source) {
      source = context.createMediaElementSource(audio);
      mixerMediaNodes.set(audio, source);
    }
    resumeSoundContext(context);
    source.connect(graph.input);
    mixerInputCount++;
    return function () {
      mixerInputCount--;
      try { source.disconnect(graph.input); } catch (_) {}
    };
  } catch (_) { return null; }
}
export function mixerWaveform(analyser, rate) {
  var ratio = rate / 44100;
  var available = Math.ceil(511 * ratio) + 1;
  analyser.fftSize = Math.max(32, Math.pow(2, Math.ceil(Math.log2(available))));
  var buffer = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(buffer);
  var wave = new Float32Array(512), first = buffer.length - available;
  for (var i = 0; i < wave.length; i++) {
    var offset = first + i * ratio, before = Math.floor(offset);
    wave[i] = buffer[before] + (buffer[Math.min(before + 1, buffer.length - 1)] - buffer[before]) * (offset - before);
  }
  return wave;
}
export function mixerFFT(wave) {
  // Flash-compatible spectrum spacing uses 512 captured samples padded to 2048.
  var size = 2048, real = new Float64Array(size), imaginary = new Float64Array(size);
  real.set(wave);
  for (var i = 1, reversed = 0; i < size; i++) {
    var bit = size >> 1;
    while (reversed & bit) { reversed ^= bit; bit >>= 1; }
    reversed ^= bit;
    if (i < reversed) { var swap = real[i]; real[i] = real[reversed]; real[reversed] = swap; }
  }
  for (var span = 2; span <= size; span <<= 1) {
    var half = span >> 1;
    for (var j = 0; j < half; j++) {
      var angle = -2 * Math.PI * j / span, cos = Math.cos(angle), sin = Math.sin(angle);
      for (var i = j; i < size; i += span) {
        var paired = i + half;
        var r = cos * real[paired] - sin * imaginary[paired];
        var m = sin * real[paired] + cos * imaginary[paired];
        real[paired] = real[i] - r; imaginary[paired] = imaginary[i] - m;
        real[i] += r; imaginary[i] += m;
      }
    }
  }
  return real.subarray(0, 512).map(function (value, k) {
    // Flash's spectrum uses the log of the raw FFT magnitude and floors quiet bins.
    return Math.log(Math.max(1, Math.hypot(value, imaginary[k]))) / 4;
  });
}
SoundMixer.computeSpectrum = function (output, fft, stretchFactor) {
  if (!(output instanceof ByteArray)) throw new TypeError('computeSpectrum requires a ByteArray');
  if (SoundMixer.areSoundsInaccessible()) return;
  var rate = mixerGraph && mixerGraph.context.sampleRate || 44100;
  var stretch = Math.max(0, stretchFactor | 0);
  output.length = 2048;
  output.position = 0;
  for (var side of ['left', 'right']) {
    var samples = null;
    if (mixerInputCount && mixerGraph && mixerGraph.context.state !== 'suspended') {
      try { samples = mixerWaveform(mixerGraph[side], rate); } catch (_) {}
    }
    if (fft && samples) samples = mixerFFT(samples);
    for (var i = 0; i < 256; i++) {
      var index = stretch ? Math.floor(i / Math.max(1, stretch - 1)) : i * 2;
      var value = samples ? samples[index] : 0;
      output.writeFloat(Math.min(1, Math.max(-1, value || 0)));
    }
  }
  output.position = 0;
};

export class SoundChannel extends EventDispatcher {
  constructor() {
    super();
    this._position = 0;
    this._soundTransform = null;
    this._audio = null;
    this._audioContext = null;
    this._panner = null;
    this._sourceNode = null;
    this._splitter = null;
    this._merger = null;
    this._routeGains = null;
    this._leftAnalyser = null;
    this._rightAnalyser = null;
    this.soundTransform = new SoundTransform();
  }

  stop() {
  this._stopped = true;
  if (this._releaseStreamEvents) this._releaseStreamEvents();
  if (this._mixerRouted) { mixerInputCount--; this._mixerRouted = false; }
  if (this._releaseMixerSound) { this._releaseMixerSound(); this._releaseMixerSound = null; }
  if (this._swoofSoundScope) {
    this._swoofSoundScope.channels.delete(this);
    this._swoofSoundScope = null;
  }
  if (this._audio) {
    if (this._mediaError) {
      try { this._audio.removeEventListener('error', this._mediaError); } catch (_) {}
      this._mediaError = null;
    }
    if (this._ended) {
      try { this._audio.removeEventListener('ended', this._ended); } catch (_) {}
      this._ended = null;
    }
    try { if (this._sourceNode) this._sourceNode.disconnect(); } catch (_) {}
    try { if (this._panner) this._panner.disconnect(); } catch (_) {}
    try { if (this._splitter) this._splitter.disconnect(); } catch (_) {}
    try { if (this._merger) this._merger.disconnect(); } catch (_) {}
    if (this._routeGains) for (var i = 0; i < this._routeGains.length; i++) {
      try { this._routeGains[i].disconnect(); } catch (_) {}
    }
    this._position = (this._audio.currentTime || 0) * 1000;
    try { this._audio.pause(); this._audio.currentTime = 0; } catch (_) {}
    this._audio = null;
    this._audioContext = null;
    this._sourceNode = this._panner = this._splitter = this._merger = this._routeGains = null;
    this._leftAnalyser = this._rightAnalyser = null;
  }
  var transform = this._soundTransform;
  if (transform && transform._channels) {
    var index = transform._channels.indexOf(this);
    if (index >= 0) transform._channels.splice(index, 1);
  }
  }
  _applyTransform() {
  var audio = this._audio, transform = this.soundTransform;
  if (!audio || !transform) return;
  applyMixerVolume(audio, transform.volume);
  try {
    if (!this._sourceNode && analyzableMedia(audio)) {
      var context = soundAudioContext();
      if (!context) return;
      var graph = soundMixerGraph(context);
      var destination = graph ? graph.input : context.destination;
      resumeSoundContext(context);
      this._audioContext = context;
      this._sourceNode = context.createMediaElementSource(audio);
      this._panner = context.createStereoPanner ? context.createStereoPanner() : null;
      if (context.createChannelSplitter && context.createAnalyser) {
        this._splitter = context.createChannelSplitter(2);
        this._leftAnalyser = context.createAnalyser();
        this._rightAnalyser = context.createAnalyser();
        this._leftAnalyser.fftSize = this._rightAnalyser.fftSize = 256;
        this._sourceNode.connect(this._splitter);
        this._splitter.connect(this._leftAnalyser, 0);
        this._splitter.connect(this._rightAnalyser, 1);
      }
      if (this._splitter && context.createChannelMerger && context.createGain) {
        this._merger = context.createChannelMerger(2);
        this._routeGains = [context.createGain(), context.createGain(), context.createGain(), context.createGain()];
        this._splitter.connect(this._routeGains[0], 0); this._routeGains[0].connect(this._merger, 0, 0);
        this._splitter.connect(this._routeGains[1], 0); this._routeGains[1].connect(this._merger, 0, 1);
        this._splitter.connect(this._routeGains[2], 1); this._routeGains[2].connect(this._merger, 0, 0);
        this._splitter.connect(this._routeGains[3], 1); this._routeGains[3].connect(this._merger, 0, 1);
        if (this._panner) { this._merger.connect(this._panner); this._panner.connect(destination); }
        else this._merger.connect(destination);
      } else if (this._panner) {
        this._sourceNode.connect(this._panner);
        this._panner.connect(destination);
      } else this._sourceNode.connect(destination);
      if (graph) { this._mixerRouted = true; mixerInputCount++; }
    }
    if (this._routeGains) {
      var coeffs = [transform.leftToLeft, transform.leftToRight, transform.rightToLeft, transform.rightToRight];
      for (var gi = 0; gi < this._routeGains.length; gi++) this._routeGains[gi].gain.value = isFinite(+coeffs[gi]) ? +coeffs[gi] : 0;
    }
    if (this._panner) this._panner.pan.value = Math.max(-1, Math.min(1, +transform.pan || 0));
  } catch (_) {}
  }
}

Object.defineProperty(SoundChannel.prototype, 'soundTransform', {
  get: function () { return this._soundTransform || (this._soundTransform = new SoundTransform()); },
  set: function (value) {
    var old = this._soundTransform;
    if (old && old._channels) {
      var oldIndex = old._channels.indexOf(this);
      if (oldIndex >= 0) old._channels.splice(oldIndex, 1);
    }
    this._soundTransform = value || new SoundTransform();
    if (this._soundTransform._channels && this._soundTransform._channels.indexOf(this) < 0) this._soundTransform._channels.push(this);
    this._applyTransform();
  },
  configurable: true,
});
Object.defineProperty(SoundChannel.prototype, 'position', {
  get: function () { return this._audio ? (this._audio.currentTime || 0) * 1000 : this._position; },
  configurable: true,
});
export function channelPeak(analyser) {
  if (!analyser || !analyser.getFloatTimeDomainData) return 0;
  var samples = new Float32Array(analyser.fftSize || 256);
  try { analyser.getFloatTimeDomainData(samples); } catch (_) { return 0; }
  var peak = 0;
  for (var i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  return peak;
}
Object.defineProperty(SoundChannel.prototype, 'leftPeak', { get: function () { return channelPeak(this._leftAnalyser); } });
Object.defineProperty(SoundChannel.prototype, 'rightPeak', { get: function () { return channelPeak(this._rightAnalyser); } });

export function createMovieSoundScope(getHost) {
  var scope = { channels: new Set(), loads: new Set(), stopped: false };
  class MovieSound extends Sound {
    constructor(request, context) {
      // Defer load until scope/host are set (Sound.constructor loads when request != null).
      super(undefined, undefined);
      this._swoofSoundScope = scope;
      this._swoofSoundHost = getHost;
      if (request != null) this.load(request, context);
    }
  }
  Object.defineProperty(MovieSound, Symbol.hasInstance, { value: function (value) {
    return Function.prototype[Symbol.hasInstance].call(this === MovieSound ? Sound : this, value);
  } });
  MovieSound.__swoofQualifiedName = 'flash.media.Sound';
  return { Sound: MovieSound, stopAll: function () {
    scope.stopped = true;
    for (var channel of scope.channels) channel.stop();
    for (var sound of scope.loads) sound._cancelSoundLoad();
  } };
}

export function soundHost(sound) {
  var host = sound._swoofSoundHost;
  return typeof host === 'function' ? host() : host || global.__swoof;
}

export class ID3Info {
  constructor() {
    this.album = this.artist = this.comment = this.genre =
      this.songName = this.track = this.year = null;
  }
}

export function id3Latin1(bytes) {
  var chunks = [];
  for (var i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
  }
  return chunks.join('');
}

export function id3Size(bytes, start, shift, width) {
  var size = 0;
  for (var i = start; i < start + (width || 4); i++) {
    if (shift === 7 && bytes[i] >= 128) return -1;
    size = size * (1 << shift) + bytes[i];
  }
  return size;
}

export function id3Unsync(bytes) {
  var result = new Uint8Array(bytes.length);
  var end = 0;
  for (var i = 0; i < bytes.length; i++) {
    result[end++] = bytes[i];
    if (bytes[i] === 255 && bytes[i + 1] === 0) i++;
  }
  return result.subarray(0, end);
}

export function id3Text(bytes, encoding) {
  if (encoding === 0) return id3Latin1(bytes).split(String.fromCharCode(0))[0];
  var label = encoding === 3 ? 'utf-8' : encoding === 2 || bytes[0] === 254 ? 'utf-16be' : 'utf-16le';
  return new TextDecoder(label).decode(bytes).split(String.fromCharCode(0))[0];
}

export var id3Fields = {
  TALB: 'album', TPE1: 'artist', COMM: 'comment', TCON: 'genre',
  TIT2: 'songName', TRCK: 'track', TYER: 'year', TDRC: 'year',
  TAL: 'album', TP1: 'artist', COM: 'comment', TCO: 'genre',
  TT2: 'songName', TRK: 'track', TYE: 'year',
};
// ID3v2.3 Appendix A lists the original ID3v1 genres and Winamp extensions.
export var id3Genres = ('Blues|Classic Rock|Country|Dance|Disco|Funk|Grunge|Hip-Hop|Jazz|Metal|' +
  'New Age|Oldies|Other|Pop|R&B|Rap|Reggae|Rock|Techno|Industrial|' +
  'Alternative|Ska|Death Metal|Pranks|Soundtrack|Euro-Techno|Ambient|Trip-Hop|Vocal|Jazz+Funk|' +
  'Fusion|Trance|Classical|Instrumental|Acid|House|Game|Sound Clip|Gospel|Noise|' +
  'AlternRock|Bass|Soul|Punk|Space|Meditative|Instrumental Pop|Instrumental Rock|Ethnic|Gothic|' +
  'Darkwave|Techno-Industrial|Electronic|Pop-Folk|Eurodance|Dream|Southern Rock|Comedy|Cult|Gangsta|' +
  'Top 40|Christian Rap|Pop/Funk|Jungle|Native American|Cabaret|New Wave|Psychadelic|Rave|Showtunes|' +
  'Trailer|Lo-Fi|Tribal|Acid Punk|Acid Jazz|Polka|Retro|Musical|Rock & Roll|Hard Rock|' +
  'Folk|Folk-Rock|National Folk|Swing|Fast Fusion|Bebob|Latin|Revival|Celtic|Bluegrass|' +
  'Avantgarde|Gothic Rock|Progressive Rock|Psychedelic Rock|Symphonic Rock|Slow Rock|Big Band|Chorus|Easy Listening|Acoustic|' +
  'Humour|Speech|Chanson|Opera|Chamber Music|Sonata|Symphony|Booty Bass|Primus|Porn Groove|' +
  'Satire|Slow Jam|Club|Tango|Samba|Folklore|Ballad|Power Ballad|Rhythmic Soul|Freestyle|' +
  'Duet|Punk Rock|Drum Solo|A cappella|Euro-House|Dance Hall').split('|');

export function readSoundId3v2(bytes) {
  if (bytes.length < 10 || bytes[0] !== 73 || bytes[1] !== 68 || bytes[2] !== 51) return null;
  var version = bytes[3];
  if (version < 2 || version > 4) return null;
  var flags = bytes[5], size = id3Size(bytes, 6, 7);
  if (size <= 0 || size > bytes.length - 10) return null;
  var shortFrames = version === 2;
  if (shortFrames && (flags & 64)) return null; // ID3v2.2 tag compression was never specified.
  var tag = bytes.subarray(10, 10 + size);
  if (version < 4 && (flags & 128)) tag = id3Unsync(tag);
  var start = 0;
  if (flags & 64) {
    if (tag.length < 4) return null;
    var extendedSize = id3Size(tag, 0, version === 4 ? 7 : 8);
    if (extendedSize < 6) return null;
    start = extendedSize + (version === 3 ? 4 : 0);
  }
  var info = null;
  var idWidth = shortFrames ? 3 : 4;
  var headerWidth = shortFrames ? 6 : 10;
  while (start + headerWidth <= tag.length) {
    var id = id3Latin1(tag.subarray(start, start + idWidth));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    var length = id3Size(tag, start + idWidth, version === 4 ? 7 : 8, idWidth);
    var format = shortFrames ? 0 : tag[start + 9];
    start += headerWidth;
    if (length < 0 || start + length > tag.length) break;
    var data = tag.subarray(start, start + length);
    start += length;
    if ((version === 3 && (format & 0xe0)) || (version === 4 && (format & 0x4c))) continue;
    if (version === 4 && ((flags & 128) || (format & 2))) data = id3Unsync(data);
    if (version === 4 && (format & 1)) data = data.subarray(4);
    var comment = id === 'COM' || id === 'COMM';
    if (!data.length || data[0] > (shortFrames ? 1 : 3) ||
        (!comment && (id[0] !== 'T' || id === 'TXX' || id === 'TXXX'))) continue;
    var encoding = data[0], textStart = 1;
    if (comment) {
      var stride = encoding === 1 || encoding === 2 ? 2 : 1;
      textStart = 4;
      while (textStart + stride <= data.length) {
        var terminator = data[textStart] === 0 && (stride === 1 || data[textStart + 1] === 0);
        textStart += stride;
        if (terminator) break;
      }
    }
    if (textStart >= data.length) continue;
    var value = id3Text(data.subarray(textStart), encoding);
    if (!value) continue;
    if (!info) info = new ID3Info();
    if (info[id] == null) info[id] = value;
    var property = id3Fields[id];
    if (property && info[property] == null) info[property] = value;
  }
  return info;
}

export function readSoundId3(bytes) {
  var info = readSoundId3v2(bytes);
  if (bytes.length < 128) return info;
  var tail = bytes.subarray(bytes.length - 128);
  if (tail[0] !== 84 || tail[1] !== 65 || tail[2] !== 71) return info;
  var hasTrack = tail[125] === 0 && tail[126] !== 0;
  var fields = [
    ['songName', 3, 33], ['artist', 33, 63], ['album', 63, 93],
    ['year', 93, 97], ['comment', 97, hasTrack ? 125 : 127],
  ];
  for (var [name, start, end] of fields) {
    var value = id3Text(tail.subarray(start, end), 0).trimEnd();
    if (!value) continue;
    if (!info) info = new ID3Info();
    if (info[name] == null) info[name] = value;
  }
  var genre = id3Genres[tail[127]];
  if (hasTrack || genre) {
    if (!info) info = new ID3Info();
    if (hasTrack && info.track == null) info.track = String(tail[126]);
    if (genre && info.genre == null) info.genre = genre;
  }
  return info;
}

export var soundUrlPrefixLimit = 65536;
export async function readUrlSoundPrefix(url, signal) {
  var response = await global.fetch(url, {
    headers: { Range: 'bytes=0-' + (soundUrlPrefixLimit - 1) },
    signal: signal,
  });
  if (!response.body) return null;
  var reader = response.body.getReader();
  var length = 0, ended = false;
  try {
    if (signal.aborted || (response.status !== 200 && response.status !== 206)) return null;
    var range = /^bytes 0-(\d+)\/(\d+|\*)$/.exec(response.headers.get('Content-Range') || '');
    // A CORS response may hide Content-Range. The request starts at zero,
    // but without its total we cannot treat a partial response as the file.
    if (response.status === 206 && response.headers.has('Content-Range') && !range) return null;
    var buffer = new Uint8Array(soundUrlPrefixLimit);
    while (length < buffer.length) {
      var chunk = await reader.read();
      if (chunk.done) { ended = true; break; }
      var bytes = chunk.value.subarray(0, buffer.length - length);
      buffer.set(bytes, length);
      length += bytes.length;
    }
    var prefix = buffer.subarray(0, length);
    var whole = response.status === 200 ? ended : range && Number(range[1]) + 1 === length && Number(range[2]) === length;
    return { bytes: prefix, whole: Boolean(whole) };
  } finally {
    if (!ended) reader.cancel().catch(function () {});
    reader.releaseLock();
  }
}

export async function readUrlSoundId3Footer(url, signal) {
  var response = await global.fetch(url, { headers: { Range: 'bytes=-128' }, signal: signal });
  if (!response.body) return null;
  var reader = response.body.getReader();
  var ended = false;
  try {
    // A 200 response means the server ignored the range. Cancel before reading.
    var range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') || '');
    if (signal.aborted || response.status !== 206 || !range) return null;
    var start = Number(range[1]), end = Number(range[2]), total = Number(range[3]);
    if (!Number.isSafeInteger(total) || total < 128 || start !== total - 128 || end !== total - 1) return null;
    var footer = new Uint8Array(128), length = 0;
    while (true) {
      var chunk = await reader.read();
      if (chunk.done) { ended = true; break; }
      if (chunk.value.length > footer.length - length) return null;
      footer.set(chunk.value, length);
      length += chunk.value.length;
    }
    return length === footer.length ? readSoundId3(footer) : null;
  } finally {
    if (!ended) reader.cancel().catch(function () {});
    reader.releaseLock();
  }
}

export var extractionAudioContext;
export function decodeSoundForExtraction(bytes) {
  var Context = global.OfflineAudioContext || global.webkitOfflineAudioContext;
  if (!Context || !bytes.length) return null;
  try {
    if (!extractionAudioContext) extractionAudioContext = new Context(2, 1, 44100);
    // Web Audio takes ownership of this ArrayBuffer.
    return Promise.resolve(extractionAudioContext.decodeAudioData(new Uint8Array(bytes).buffer))
      .catch(function () { return null; });
  } catch (_) {
    return null;
  }
}

export class SoundLoaderContext {
  constructor(bufferTime, checkPolicyFile) {
    this.bufferTime = bufferTime === undefined ? 1000 : Number(bufferTime);
    this.checkPolicyFile = !!checkPolicyFile;
  }
}

/** Seed Sound fields onto an existing object (AS2 subclass super() cannot call ES class ctors). */
export function installSoundInstance(sound) {
  if (!sound || typeof sound !== 'object') return sound;
  if (!sound._listeners) sound._listeners = Object.create(null);
  sound.length = sound.length || 0;
  if (sound.url === undefined) sound.url = null;
  sound.bytesLoaded = sound.bytesLoaded || 0;
  sound.bytesTotal = sound.bytesTotal || 0;
  if (sound.isStreaming == null) sound.isStreaming = false;
  if (sound._id === undefined) sound._id = null;
  if (sound._channel === undefined) sound._channel = null;
  if (!(sound._channels instanceof Set)) sound._channels = new Set();
  if (sound._audio === undefined) sound._audio = null;
  if (sound._id3 === undefined) sound._id3 = null;
  if (sound._extractionPcm === undefined) sound._extractionPcm = null;
  sound._extractionPosition = sound._extractionPosition || 0;
  return sound;
}

export class Sound extends EventDispatcher {
  constructor(request, context) {
    super();
    installSoundInstance(this);
    if (request != null) this.load(request, context);
  }

  setVolume(value) {
  this._volume = Math.max(0, Math.min(100, +value || 0));
  if (this._channel) this._channel.soundTransform.volume = this._volume / 100;
  }
  getVolume() { return this._volume == null ? 100 : this._volume; }
  load(req, context) {
  var self = this;
  var scope = this._swoofSoundScope;
  if (scope && scope.stopped) return;
  this._cancelSoundLoad();
  var generation = this._loadGeneration;
  this._closedSound = false;
  this._loadingSound = true;
  this._streamBufferTime = Math.max(0, Number(context?.bufferTime ?? 1000) || 0) / 1000;
  this.length = this.bytesLoaded = this.bytesTotal = 0;
  this._id3 = null;
  if (scope) scope.loads.add(this);
  var url = String(req && (req.url || req) || this.url || '');
  this._offlineSound = !!url && !allowMovieRequest(url, 'sound');
  if (this._offlineSound) {
    this.url = null;
    setTimeout(function () {
      if (!self._finishSoundLoad(generation)) return;
      self.dispatchEvent(new Event(Event.OPEN));
      if (self._loadGeneration === generation) self.dispatchEvent(new Event(Event.COMPLETE));
    }, 0);
    return;
  }
  if (!url || typeof Audio === 'undefined') {
    setTimeout(function () {
      if (!self._finishSoundLoad(generation)) return;
      try { self.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, 'No audio source available')); } catch (_) {}
    }, 0);
    return;
  }
  this.url = url;
  var policy = context && context.checkPolicyFile && Security._checkPolicyFiles(url);
  if (policy) {
    this._loadPolicy = policy.then(function () {
      if (self._loadGeneration !== generation) return;
      self._loadPolicy = null;
      self._loadAudio(url, generation);
    });
  } else this._loadAudio(url, generation);
  }
  loadCompressedDataFromByteArray(bytes, bytesLength) {
  var scope = this._swoofSoundScope;
  if (scope && scope.stopped) return;
  if (!(bytes instanceof ByteArray)) throw new TypeError('Expected a ByteArray');
  var length = bytesLength >>> 0;
  if (length > bytes.bytesAvailable) throw new RangeError('Not enough bytes to read the MP3 data');
  var begin = bytes.position;
  this._offlineSound = false;
  var raw = bytes._getU8().subarray(begin, begin + length);
  var url = 'data:audio/mpeg;base64,' + btoa(id3Latin1(raw));
  var info = readSoundId3(raw);
  bytes.position = begin + length;
  this._cancelSoundLoad();
  var generation = this._loadGeneration;
  this._closedSound = false;
  this._loadingSound = true;
  if (scope) scope.loads.add(this);
  this.url = null;
  this.length = 0;
  this.bytesLoaded = this.bytesTotal = length;
  this._id3 = info;
  this._loadAudio(url, generation, decodeSoundForExtraction(raw));
  if (info && this._loadGeneration === generation) {
    this.dispatchEvent(new Event(Event.ID3));
  }
  }
  extract(target, length, startPosition) {
  if (!(target instanceof ByteArray)) throw new TypeError('Expected a ByteArray target');
  var pcm = this._extractionPcm;
  if (!pcm || !Number.isFinite(+length) || length <= 0) return 0;
  var position = startPosition === undefined || +startPosition === -1
    ? this._extractionPosition : Math.trunc(+startPosition);
  if (!Number.isFinite(position) || position < 0) return 0;
  position = Math.min(position, pcm.length);
  var count = Math.min(Math.floor(+length), pcm.length - position);
  if (!count) return 0;
  var left = pcm.getChannelData(0);
  var right = pcm.numberOfChannels === 1 ? left : pcm.getChannelData(1);
  var end = position + count;
  for (var i = position; i < end; i++) {
    target.writeFloat(left[i]);
    target.writeFloat(right[i]);
  }
  this._extractionPosition = end;
  return count;
  }
  _probeSoundBytes(url, generation) {
  if (typeof global.fetch !== 'function' || typeof global.AbortController !== 'function') return;
  try {
    var resolved = new URL(url, global.location?.href);
    if (!/^https?:$/.test(resolved.protocol) || !/\.mp3$/i.test(resolved.pathname)) return;
  } catch (_) { return; }
  var controller = new global.AbortController();
  var self = this;
  this._soundByteProbe = controller;
  function active() {
    return !controller.signal.aborted && self._loadGeneration === generation;
  }
  readUrlSoundPrefix(resolved.href, controller.signal).then(async function (result) {
    if (!result || !active()) return;
    var info = result.whole ? readSoundId3(result.bytes) : readSoundId3v2(result.bytes);
    var bytes = result.bytes;
    var hasV2Header = bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51;
    if (!result.whole && bytes.length >= 3 && !hasV2Header) {
      info = await readUrlSoundId3Footer(resolved.href, controller.signal);
      if (!active()) return;
    }
    if (info) {
      self._id3 = info;
      self.dispatchEvent(new Event(Event.ID3));
    }
    if (!result.whole || !active()) return;
    var pcm = await decodeSoundForExtraction(result.bytes);
    if (active() && pcm?.numberOfChannels > 0 && pcm.sampleRate === 44100) self._extractionPcm = pcm;
  }).catch(function () {}).finally(function () {
    if (self._soundByteProbe !== controller) return;
    self._soundByteProbe = null;
    if (!self._loadingSound) self._swoofSoundScope?.loads.delete(self);
  });
  }
  _finishSoundLoad(generation) {
  if (this._loadGeneration !== generation || !this._loadingSound) return false;
  this._loadingSound = false;
  if (!this._soundByteProbe) this._swoofSoundScope?.loads.delete(this);
  if (this._audio) {
    this._audio.oncanplaythrough = this._audio.onerror = this._audio.onloadstart =
      this._audio.onloadedmetadata = this._audio.onprogress = this._audio.onsuspend = null;
  }
  return true;
  }
  _cancelSoundLoad() {
  this._loadGeneration = (this._loadGeneration || 0) + 1;
  this._loadPolicy = null;
  this._soundByteProbe?.abort();
  this._soundByteProbe = null;
  this._swoofSoundScope?.loads.delete(this);
  this._streamBufferTime = null;
  this._extractionPcm = null;
  this._extractionPosition = 0;
  this._finishSoundLoad(this._loadGeneration);
  if (!this._audio) return;
  try {
    this._audio.pause();
    this._audio.removeAttribute?.('src');
    this._audio.load?.();
  } catch (_) {}
  this._audio = null;
  }
  _loadAudio(url, generation, extractionDecode) {
  var self = this;
  try {
    var audio = new Audio();
    if (needsMovieAssetCors(url)) audio.crossOrigin = 'anonymous';
    audio.preload = 'auto';
    this._audio = audio;
    var started = global.performance?.now?.();
    var opened = false, playable = false, hasNativeTotal = this.bytesTotal > 0;
    var extractionPending = !!extractionDecode;
    function active() { return self._loadingSound && self._loadGeneration === generation; }
    function open() {
      if (!active() || opened) return;
      opened = true;
      try { self.dispatchEvent(new Event(Event.OPEN)); } catch (_) {}
      if (active() && self.url) self._probeSoundBytes(url, generation);
    }
    function update(event) {
      if (!active()) return;
      open();
      if (!active()) return;
      var duration = audio.duration;
      if (Number.isFinite(duration)) self.length = duration * 1000;
      var loaded = self.bytesLoaded, total = self.bytesTotal;
      if (Number.isSafeInteger(event?.loaded) && event.loaded > loaded) loaded = event.loaded;
      if (event?.lengthComputable && Number.isSafeInteger(event.total) && event.total > 0) {
        hasNativeTotal = true;
        total = Math.max(total, event.total);
      }
      if (started != null) {
        var entries = global.performance.getEntriesByName?.(audio.currentSrc || audio.src, 'resource') || [];
        for (var entry of entries) {
          if (entry.initiatorType === 'audio' && entry.startTime >= started &&
              entry.responseStatus === 200 && entry.decodedBodySize > 0) {
            loaded = Math.max(loaded, entry.decodedBodySize);
            total = Math.max(total, entry.decodedBodySize);
            hasNativeTotal = true;
          }
        }
      }
      if (total) total = Math.max(loaded, total);
      if (loaded !== self.bytesLoaded || total !== self.bytesTotal) {
        self.bytesLoaded = loaded;
        self.bytesTotal = total;
        try { self.dispatchEvent(new ProgressEvent(ProgressEvent.PROGRESS, false, false, loaded, total)); } catch (_) {}
      }
      if (!active() || !playable || extractionPending) return;
      // Media readiness alone does not establish that download is complete.
      if (!(hasNativeTotal && loaded >= total) && !soundMediaFullyBuffered(audio)) return;
      if (self._finishSoundLoad(generation)) {
        try { self.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
      }
    }
    audio.onloadstart = open;
    audio.onprogress = audio.onsuspend = audio.onloadedmetadata = update;
    audio.oncanplaythrough = function () { playable = true; update(); };
    audio.onerror = function () {
      if (!self._finishSoundLoad(generation)) return;
      self._soundByteProbe?.abort();
      var message = audio.error?.message || 'Could not load audio: ' + url;
      try { self.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, message)); } catch (_) {}
  }
    if (extractionDecode) {
      function settleExtraction(pcm) {
        if (!active()) return;
        extractionPending = false;
        if (pcm?.numberOfChannels > 0 && pcm.sampleRate === 44100) self._extractionPcm = pcm;
        // Native media remains authoritative for whether playback is ready.
        if (playable) update();
      }
      extractionDecode.then(settleExtraction);
    }
    audio.src = url;
  } catch (error) {
    setTimeout(function () {
      if (!self._finishSoundLoad(generation)) return;
      try { self.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, error.message)); } catch (_) {}
    }, 0);
  }
  }
/** AS2: attachSound(id) then start(). id is library linkage / character id. */
  attachSound(id) {
  this._offlineSound = false;
  var host = soundHost(this);
  var symbol = host?.exportAssets?.find(function (symbol) { return symbol.name === id; });
  this._id = symbol ? symbol.id : id;
  var asset = host?.assets?.find(function (asset) { return asset.id === this._id; }, this);
  if (asset?.sampleRate) this.length = asset.sampleCount / asset.sampleRate * 1000;
  else this.length = 0;
  }
  start(secondsOffset, loops) {
  return this.play((Number(secondsOffset) || 0) * 1000, loops);
  }
  play(startTime, loops, sndTransform) {
  var self = this, ch = new SoundChannel();
  installSoundInstance(this);
  var scope = this._swoofSoundScope;
  if (scope && scope.stopped) { ch.stop(); return ch; }
  if (scope) { scope.channels.add(ch); ch._swoofSoundScope = scope; }
  this._channels.add(ch);
  var release = registerMixerSound(function () { ch.stop(); }, function () { return ch._audio; },
    function () { applyMixerVolume(ch._audio, ch.soundTransform.volume); });
  ch._releaseMixerSound = function () { self._channels.delete(ch); release(); };
  ch.soundTransform = sndTransform || new SoundTransform(this.getVolume() / 100, 0);
  this._channel = ch;
  var policy = this._loadPolicy;
  if (policy) {
    var generation = this._loadGeneration;
    policy.then(function () {
      if (ch._stopped) return;
      if (self._loadGeneration === generation) self._playAudio(ch, startTime, loops);
      else ch.stop();
    });
  } else this._playAudio(ch, startTime, loops);
  return ch;
  }
  _playAudio(ch, startTime, loops) {
  if (this._offlineSound) {
    setTimeout(function () {
      if (ch._stopped) return;
      ch.stop();
      ch.dispatchEvent(new Event(Event.SOUND_COMPLETE));
      if (this._channel === ch && typeof this.onSoundComplete === 'function') this.onSoundComplete();
    }.bind(this), 0);
    return;
  }
  var id = this._id;
  var loaded = soundHost(this)?.loaded;
  var src = this._audio;
  var urlPlayback = !!src && this._streamBufferTime != null;
  if (!src && loaded && id != null && loaded[id]) src = loaded[id];
  if (!src && this.url && !this._closedSound && typeof Audio !== 'undefined' && allowMovieRequest(this.url, 'sound')) {
    try { src = new Audio(this.url); urlPlayback = true; } catch (_) { src = null; }
  }
  if (!src || typeof Audio === 'undefined') { ch.stop(); return; }
  try {
    var a = src.cloneNode ? src.cloneNode(true) : new Audio(src.src || src);
    var repeatCount = Math.max(0, loops | 0);
    var repeatsLeft = repeatCount;
    var startSeconds = (+startTime || 0) / 1000;
    a.loop = false;
    if (startSeconds) a.currentTime = startSeconds;
    ch._audio = a;
    ch._urlSoundPlayback = urlPlayback;
    rememberMixerMedia(a);
    ch._applyTransform();
    var self = this;
    function startPlayback() {
      var play = a.play();
      if (play && play.catch) play.catch(function () { if (ch._audio === a) ch.stop(); });
    }
    ch._ended = function () {
      if (ch._stopped || ch._audio !== a) return;
      if (repeatsLeft > 1) {
        repeatsLeft--;
        try { a.currentTime = startSeconds; startPlayback(); } catch (_) { ch.stop(); }
        return;
      }
      ch.stop();
      try { ch.dispatchEvent(new Event(Event.SOUND_COMPLETE)); } catch (_) {}
      if (self._channel === ch && typeof self.onSoundComplete === 'function') self.onSoundComplete();
  }
    a.addEventListener('ended', ch._ended);
    ch._mediaError = function () { if (ch._audio === a) ch.stop(); };
    a.addEventListener('error', ch._mediaError);
    if (this._streamBufferTime == null || typeof a.readyState !== 'number') startPlayback();
    else startBufferedSound(ch, a, this._streamBufferTime, startPlayback);
  } catch (_) { ch.stop(); }
  }

  stop() {
    if (this._channel) this._channel.stop();
    this._channel = null;
  }

  close() {
    this._closedSound = true;
    this._cancelSoundLoad();
    for (var channel of this._channels) {
      var audio = channel._audio;
      if (channel._urlSoundPlayback && audio && !audio.paused && !audio.seeking &&
          !channel._streamBuffering && soundMediaFullyBuffered(audio)) continue;
      channel.stop();
      try { audio?.removeAttribute?.('src'); audio?.load?.(); } catch (_) {}
    }
    if (this._channel?._stopped) this._channel = null;
  }
}

Object.defineProperties(Sound.prototype, {
  duration: { get: function () { return this.length; } },
  position: { get: function () { return this._channel ? this._channel.position : 0; } },
  id3: { get: function () { return this._id3; } },
  isBuffering: { get: function () {
    for (var channel of this._channels) {
      if (channel._streamBuffering) return true;
    }
    return false;
  } },
});

export function soundMediaFullyBuffered(audio) {
  var duration = audio?.duration, buffered = audio?.buffered;
  return Number.isFinite(duration) && duration > 0 && buffered?.length === 1 &&
    buffered.start(0) <= 0.001 && buffered.end(0) >= duration - 0.001;
}

export function startBufferedSound(channel, audio, seconds, play) {
  var readinessEvents = ['loadeddata', 'canplay', 'canplaythrough', 'progress', 'seeked'];
  function clearReadiness() {
    for (var type of readinessEvents) audio.removeEventListener(type, check);
  }
  function waiting() { channel._streamBuffering = true; }
  function playing() { channel._streamBuffering = false; }
  function check() {
    if (channel._stopped || audio.seeking || audio.readyState < 2) return;
    var position = audio.currentTime || 0;
    var requiredEnd = Math.min(Number.isFinite(audio.duration) ? audio.duration : Infinity, position + seconds);
    var buffered = audio.buffered;
    var ready = seconds === 0 || requiredEnd <= position;
    for (var i = 0; !ready && i < buffered?.length; i++) {
      ready = buffered.start(i) <= position + 0.001 && buffered.end(i) >= requiredEnd - 0.001;
    }
    if (!ready) return;
    clearReadiness();
    try { play(); } catch (_) { channel.stop(); }
  }
  channel._releaseStreamEvents = function () {
    clearReadiness();
    audio.removeEventListener('waiting', waiting);
    audio.removeEventListener('playing', playing);
    channel._streamBuffering = false;
    channel._releaseStreamEvents = null;
  };
  for (var type of readinessEvents) audio.addEventListener(type, check);
  audio.addEventListener('waiting', waiting);
  audio.addEventListener('playing', playing);
  waiting();
  check();
}

export function createTimelineAudio(getMovie) {
  var activeTimelineSounds = Object.create(null);
  function pauseSound(audio) {
    try {
      if (audio.__swoofSoundChannel) audio.__swoofSoundChannel.stop();
      else { audio.pause(); audio.currentTime = 0; }
    } catch (_) {}
  }
  function stopTimelineSound(id) {
    var list = activeTimelineSounds[id] || [];
    delete activeTimelineSounds[id];
    for (var audio of list.slice()) audio.__swoofStopTimelineSound();
  }
  function stopAllTimelineSounds() {
    var ids = Object.keys(activeTimelineSounds);
    for (var i = 0; i < ids.length; i++) stopTimelineSound(ids[i]);
  }

  /** Play a loaded audio asset by character id (timeline StartSound / AS2). */
  function playTimelineSound(id, loops, soundInfo) {
    soundInfo = soundInfo || {};
    if (soundInfo.syncStop) { stopTimelineSound(id); return null; }
    var movie = getMovie();
    var loaded = movie && movie.loaded;
    if (!loaded || loaded[id] == null) return null;
    var active = activeTimelineSounds[id] || (activeTimelineSounds[id] = []);
    if (soundInfo.syncNoMultiple && active.length) return active[0];
    var src = loaded[id];
    try {
      var a = src.cloneNode ? src.cloneNode(true) : new Audio(src.src);
      rememberMixerMedia(a);
      var assets = movie.assets || [];
      var sampleRate = 44100;
      for (var mi = 0; mi < assets.length; mi++) if (assets[mi].id === (id | 0)) { sampleRate = assets[mi].sampleRate || sampleRate; break; }
      var startTime = soundInfo.inPoint == null ? 0 : soundInfo.inPoint / sampleRate;
      var endTime = soundInfo.outPoint == null ? (a.duration || Infinity) : soundInfo.outPoint / sampleRate;
      var repeats = Math.max(0, soundInfo.loopCount == null ? (loops | 0) - 1 : soundInfo.loopCount | 0);
      var envelope = Array.isArray(soundInfo.envelope) ? soundInfo.envelope.slice().sort(function (x, y) { return x.position - y.position; }) : [];
      a.loop = false;
      if (startTime) a.currentTime = startTime;
      var envelopeChannel = null, envelopeScheduled = false;
      if (envelope.length) {
        envelopeChannel = new SoundChannel();
        envelopeChannel._audio = a;
        envelopeChannel._applyTransform();
        a.__swoofSoundChannel = envelopeChannel;
      }
      function envelopeLevelsAt(position) {
        if (!envelope.length) return [32768, 32768];
        var next = 0;
        while (next < envelope.length && envelope[next].position < position) next++;
        var before = envelope[Math.max(0, next - 1)] || envelope[0];
        var after = envelope[Math.min(envelope.length - 1, next)] || before;
        if (position <= envelope[0].position) return [envelope[0].leftLevel, envelope[0].rightLevel];
        var span = after.position - before.position;
        var t = span > 0 ? Math.max(0, Math.min(1, (position - before.position) / span)) : 1;
        return [
          before.leftLevel + (after.leftLevel - before.leftLevel) * t,
          before.rightLevel + (after.rightLevel - before.rightLevel) * t,
        ];
      }
      function normalizedLevel(value) { return Math.max(0, Math.min(1, (+value || 0) / 32768)); }
      function applyEnvelope() {
        if (!envelope.length) return;
        var position = (a.currentTime || 0) * 44100;
        var levels = envelopeLevelsAt(position), left = normalizedLevel(levels[0]), right = normalizedLevel(levels[1]);
        if (envelopeChannel && envelopeChannel._routeGains) {
          var values = [left, 0, 0, right];
          for (var gi = 0; gi < 4; gi++) envelopeChannel._routeGains[gi].gain.value = values[gi];
          applyMixerVolume(a, 1);
        } else {
          applyMixerVolume(a, (left + right) / 2);
        }
      }
      function scheduleEnvelope() {
        envelopeScheduled = false;
        var gains = envelopeChannel && envelopeChannel._routeGains;
        var context = envelopeChannel && envelopeChannel._audioContext;
        if (!envelope.length || !gains || !context || typeof context.currentTime !== 'number' || !gains[0].gain.setValueAtTime || !gains[0].gain.linearRampToValueAtTime) {
          applyEnvelope();
          return;
        }
        var now = context.currentTime, samplePosition = (a.currentTime || 0) * 44100;
        var levels = envelopeLevelsAt(samplePosition);
        var initialValues = [normalizedLevel(levels[0]), 0, 0, normalizedLevel(levels[1])];
        for (var gi = 0; gi < 4; gi++) {
          var param = gains[gi].gain;
          try {
            param.cancelScheduledValues(now);
            param.setValueAtTime(initialValues[gi], now);
          } catch (_) { return applyEnvelope(); }
        }
        for (var ei = 0; ei < envelope.length; ei++) {
          var point = envelope[ei];
          if (point.position <= samplePosition) continue;
          var at = now + (point.position - samplePosition) / 44100;
          try {
            gains[0].gain.linearRampToValueAtTime(normalizedLevel(point.leftLevel), at);
            gains[3].gain.linearRampToValueAtTime(normalizedLevel(point.rightLevel), at);
          } catch (_) { return applyEnvelope(); }
        }
        envelopeScheduled = true;
        applyMixerVolume(a, 1);
      }
      function release() {
        var at = active.indexOf(a);
        if (at < 0) return;
        active.splice(at, 1);
        unregister();
        if (unroute) unroute();
        if (!active.length && activeTimelineSounds[id] === active) delete activeTimelineSounds[id];
        pauseSound(a);
      }
      function startPlayback() {
        try {
          var promise = a.play();
          if (promise && promise.catch) promise.catch(release);
          scheduleEnvelope();
        } catch (_) { release(); }
      }
      function finishOrRepeat() {
        if (activeTimelineSounds[id] !== active || active.indexOf(a) < 0) return;
        if (repeats > 0) {
          repeats--;
          try { a.currentTime = startTime; } catch (_) { release(); return; }
          startPlayback();
        } else release();
      }
      a.addEventListener('timeupdate', function () {
        if (activeTimelineSounds[id] !== active || active.indexOf(a) < 0) return;
        if (!envelopeScheduled) applyEnvelope();
        if (a.currentTime >= endTime) {
          try { a.pause(); } catch (_) {}
          finishOrRepeat();
        }
      });
      a.addEventListener('ended', finishOrRepeat);
      var unregister = registerMixerSound(release, function () { return a; }, function () {
        if (!envelope.length || envelopeScheduled) applyMixerVolume(a, 1);
        else applyEnvelope();
      });
      var unroute = envelopeChannel && envelopeChannel._sourceNode ? null : routeMixerMedia(a);
      a.__swoofStopTimelineSound = release;
      active.push(a);
      startPlayback();
      return a;
    } catch (_) {
      return null;
    }
  }

  return { playSound: playTimelineSound, stopSound: stopTimelineSound, stopAll: stopAllTimelineSounds };
}

