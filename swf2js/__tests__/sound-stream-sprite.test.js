import { describe, expect, it } from 'vitest';
import { decodeSwfAdpcmStream, encodeSound, encodeSoundStream, encodeSpriteSoundStream } from '../emitter/asset-encoder.js';
import { buildFramesFromTags } from '../transpiler/timeline/display-list.js';
import { collectActiveSpriteStreams, generateTimelineEngine, resolveStreamAudioTime, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';
import { decode, decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { parse } from '../parser/swf-parser.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { emit } from '../emitter/bundle-emitter.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { AVM1_RUNTIME_STUB, SWFLIB_SOURCE } from '../runtime/index.js';

function packBits(fields) {
  const bytes = new Uint8Array(Math.ceil(fields.reduce((sum, field) => sum + field[1], 0) / 8));
  let cursor = 0;
  for (const [value, width] of fields) for (let bit = width - 1; bit >= 0; bit--, cursor++) {
    if ((value >> bit) & 1) bytes[cursor >> 3] |= 1 << (7 - (cursor & 7));
  }
  return bytes;
}

describe('nested sprite SoundStream MP3', () => {
  it('decodes advisory playback flags separately from the stream format and signed MP3 latency', () => {
    const mp3 = decodeTag({ code: TAG.SoundStreamHead2, data: Uint8Array.of(0x0f, 0x2a, 0x80, 0x04, 0x60, 0xff) });
    expect(mp3).toMatchObject({ playbackRate: 3, playback16bit: true, playbackStereo: true,
      streamCompression: 2, streamRate: 2, stream16bit: true, streamStereo: false, sampleCount: 1152, latencySeek: -160 });
    const adpcm = decodeTag({ code: TAG.SoundStreamHead, data: Uint8Array.of(0x02, 0x1d, 0x20, 0x00) });
    expect(adpcm).toMatchObject({ playbackRate: 0, streamCompression: 1, streamRate: 3, latencySeek: null });
    expect(encodeSoundStream([adpcm, { type: 'ShowFrame' }])).toBeNull();
  });

  it('extracts the delayed MP3 stream from the authored Impossible Quiz SWF', async () => {
    const diagnostics = new DiagnosticsCollector();
    const { doc } = await parse(readFileSync('archive/Swf/dagobah_The_Impossible_Quiz.swf'), diagnostics);
    const relevant = new Set([TAG.SoundStreamHead, TAG.SoundStreamHead2, TAG.SoundStreamBlock, TAG.ShowFrame]);
    const stream = encodeSoundStream(doc.tags.filter(tag => relevant.has(tag.code)).map(tag => decodeTag(tag)));
    expect(stream.ext).toBe('mp3');
    expect(stream.data).toHaveLength(34840);
    expect(stream.streamSync).toMatchObject({ codec: 2, sampleRate: 22050, latencySeek: 1633 });
    expect(stream.streamSync.seekMap[0]).toMatchObject({ frame: 11, sampleCount: 2304, seekSamples: 1633, audioSampleStart: 0 });
  });

  it('keeps stream head and per-frame blocks on decoded sprite frames and encodes their MP3 payloads', () => {
    const head = { type: 'SoundStreamHead', streamCompression: 2, streamRate: 1, latencySeek: 0 };
    const first = decodeTag({ code: 19, data: Uint8Array.of(0x40, 0x02, 0, 0, 0x11, 0x22) });
    const second = decodeTag({ code: 19, data: Uint8Array.of(0x80, 0x04, 0x57, 0x01, 0x33) });
    const frames = buildFramesFromTags([head, first, { type: 'ShowFrame' }, second, { type: 'ShowFrame' }]);

    expect(frames[0].streamHead.streamCompression).toBe(2);
    expect(frames[0].streamBlocks[0].sampleCount).toBe(576);
    expect(frames[0].streamBlocks[0].seekSamples).toBe(0);
    expect(frames[1].streamBlocks[0].sampleCount).toBe(1152);
    expect(frames[1].streamBlocks[0].seekSamples).toBe(343);
    const encoded = encodeSpriteSoundStream(frames);
    expect(encoded.data).toEqual(Uint8Array.of(0x11, 0x22, 0x33));
    expect(encoded.streamSync).toEqual({
      codec: 2, sampleRate: 11025, latencySeek: 0,
      seekMap: [
        { frame: 0, sampleCount: 576, seekSamples: 0, audioSampleStart: 0 },
        { frame: 1, sampleCount: 1152, seekSamples: 343, audioSampleStart: 576 },
      ],
    });
    const rootEncoded = encodeSoundStream([
      head, first, { type: 'ShowFrame' }, second, { type: 'ShowFrame' },
    ]);
    expect(rootEncoded.streamSync.seekMap).toEqual(encoded.streamSync.seekMap);
    expect(resolveStreamAudioTime(rootEncoded.streamSync, 1, 12)).toBeCloseTo(919 / 11025, 8);
  });

  it('finds streams nested in the current frames of displayed sprites', () => {
    const characters = {
      10: { type: 'sprite', hasStream: true, frames: [{ places: [{ depth: 1, characterId: 11 }] }] },
      11: { type: 'sprite', hasStream: true, frames: [{ places: [{ depth: 1, characterId: 12 }] }] },
      12: { type: 'shape', frames: [] },
      20: { type: 'sprite', hasStream: true, frames: [{ places: [] }] },
    };
    const active = collectActiveSpriteStreams(characters, { 1: { characterId: 10 } }, {});
    expect(Object.keys(active).sort()).toEqual(['10', '11']);
  });

  it('emits nested stream synchronization and strips compressed block data from runtime tables', () => {
    const source = generateTimelineEngine({
      frames: [{ frameIndex: 0, places: [], removes: [], streamBlocks: [{ rawData: [1, 2, 3] }] }],
      characters: { 10: { type: 'sprite', hasStream: true, frames: [{ streamBlocks: [{ rawData: [1, 2, 3] }], places: [] }] } },
    }, { frameRate: 24, frameCount: 1, stageW: 100, stageH: 100 });
    expect(source).toContain('resolveStreamAudioTime(manifest[i].streamSync, frame, FRAME_RATE)');
    expect(source).not.toContain('"rawData":[1,2,3]');
  });

  it('seeks and pauses repeated nested clips independently and retires removed placements', () => {
    const characters = {
      10: { type: 'sprite', frames: [
        { places: [{ characterId: 11, depth: 1 }, { characterId: 11, depth: 2 }] },
        { removes: [1] },
        { places: [{ characterId: 11, depth: 1 }] },
      ] },
      11: { type: 'sprite', hasStream: true, frames: Array.from({ length: 8 }, () => ({})) },
    };
    const engine = generateTimelineEngine({
      frames: [{ places: [{ characterId: 10, depth: 1 }] }],
      characters,
    }, { embedded: true, frameRate: 25, frameCount: 1 });
    const helpers = new Function(`return ${timelineHelpersSource()};`)();
    const media = [];
    class FakeAudio {
      currentTime = 0;
      paused = true;
      constructor() { media.push(this); }
      cloneNode() { return new FakeAudio(); }
      play() { this.paused = false; return Promise.resolve(); }
      pause() { this.paused = true; }
    }
    const source = new FakeAudio();
    const manifest = [{ id: -1000011, streamSync: {
      sampleRate: 1000, seekMap: [
        { frame: 0, audioSampleStart: 0 },
        { frame: 3, audioSampleStart: 100 },
        { frame: 7, audioSampleStart: 400 },
      ],
    } }];
    const { timeline, displayList } = new Function('loaded', 'ASSETS', 'sharedTimelineHelpers', `
      var FRAME_RATE = 25;
      ${engine}
      return { timeline, displayList };
    `)({ '-1000011': source }, manifest, helpers);
    const first = { frame: 3, playing: true };
    const second = { frame: 7, playing: true };
    const owner = displayList[1]._clip = {
      _swoofTimelinePlayhead: { frame: 0, playing: true },
      _swoofSpriteChildren: {
        '10:1': { _swoofTimelinePlayhead: first },
        '10:2': { _swoofTimelinePlayhead: second },
      },
    };

    timeline.setStreamPlaybackSuspended(true);
    expect(media).toHaveLength(1);
    expect(source.paused).toBe(true);
    timeline.setStreamPlaybackSuspended(false);
    expect(media).toHaveLength(2);
    expect(media.map(audio => [audio.currentTime, audio.paused])).toEqual([[0.1, false], [0.4, false]]);

    first.playing = false;
    timeline.setStreamPlaybackSuspended(false);
    expect(media.map(audio => audio.paused)).toEqual([true, false]);
    first.playing = true;
    timeline.setStreamPlaybackSuspended(false);
    expect(source.paused).toBe(false);
    first.frame = 0; // A discontinuous seek should override clock-drift tolerance.
    timeline.setStreamPlaybackSuspended(false);
    expect(source.currentTime).toBe(0);

    timeline.setStreamPlaybackSuspended(true);
    expect(media.map(audio => audio.paused)).toEqual([true, true]);
    second.frame = 3;
    timeline.setStreamPlaybackSuspended(false);
    expect(media.map(audio => [audio.currentTime, audio.paused])).toEqual([[0, false], [0.1, false]]);

    owner._swoofTimelinePlayhead.frame = 1;
    timeline.setStreamPlaybackSuspended(false);
    expect(media.map(audio => audio.paused)).toEqual([true, false]);
    owner._swoofTimelinePlayhead.frame = 2;
    first.frame = 7;
    timeline.setStreamPlaybackSuspended(false);
    expect(media).toHaveLength(2);
    expect(media.map(audio => [audio.currentTime, audio.paused])).toEqual([[0.4, false], [0.1, false]]);
  });

  it('seeks to the MP3 sample offsets specified by SWF seek samples and initial latency', () => {
    const sync = {
      sampleRate: 11025, latencySeek: 940,
      seekMap: [
        { frame: 0, sampleCount: 1728, seekSamples: 940, audioSampleStart: 0 },
        { frame: 1, sampleCount: 576, seekSamples: 131, audioSampleStart: 1728 },
      ],
    };
    expect(resolveStreamAudioTime(sync, 0, 12)).toBeCloseTo(940 / 11025, 8);
    expect(resolveStreamAudioTime(sync, 1, 12)).toBeCloseTo((1728 + 940 + 131) / 11025, 8);
  });

  it('leaves the media paused before a delayed first packet and counts latency once when playback begins', () => {
    const head = decodeTag({ code: TAG.SoundStreamHead2, data: Uint8Array.of(0x2e, 0x2a, 0x80, 0x04, 0x61, 0x06) });
    const show = { type: 'ShowFrame' };
    const block = (bytes) => ({ type: 'SoundStreamBlock', rawData: Uint8Array.from(bytes) });
    const stream = encodeSoundStream([
      head, block([0, 0, 0, 0]), show, show, block([0x00, 0x09, 0x61, 0x06, 0xff]),
      show, block([0x80, 0x04, 0x1f, 0x03, 0xff]), show,
    ]);
    expect(stream.streamSync.seekMap.map(record => record.frame)).toEqual([2, 3]);
    const helpers = new Function('return ' + timelineHelpersSource())();
    const engine = generateTimelineEngine({ frames: [{}, {}, {}, {}], characters: {} }, { embedded: true, frameRate: 30 });
    let playCalls = 0;
    const audio = {
      paused: true, currentTime: 0, duration: 0.15,
      play() { this.paused = false; playCalls++; },
      pause() { this.paused = true; },
    };
    const manifest = [{ id: -1, streamSync: stream.streamSync }];
    const timeline = new Function('loaded', 'ASSETS', 'sharedTimelineHelpers', 'FRAME_RATE', 'requestAnimationFrame', 'ctx',
      engine + '\nreturn timeline;')({ '-1': audio }, manifest, helpers, 30, () => 1, null);
    timeline.setStreamPlaybackSuspended(false);
    timeline.gotoAndPlay(2);
    expect(playCalls).toBe(0);
    timeline.gotoAndPlay(3);
    expect(playCalls).toBe(1);
    expect(audio.currentTime).toBeCloseTo(1633 / 22050);
    expect(resolveStreamAudioTime(stream.streamSync, 3, 30)).toBeCloseTo((2304 + 1633 + 799) / 22050);
    timeline.gotoAndPlay(4);
    expect(audio.paused).toBe(true);
    expect(playCalls).toBe(1);
    timeline.gotoAndPlay(1);
    expect(audio.paused).toBe(true);
    timeline.gotoAndPlay(3);
    expect(playCalls).toBe(2);
  });

  it('applies master volume and pauses root and nested streams until their playheads move', () => {
    const runtime = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', {});
    const helpers = new Function('return ' + timelineHelpersSource())();
    const engine = generateTimelineEngine({ frames: [{ places: [{ characterId: 1, depth: 1 }] }, {}],
      characters: { 1: { type: 'sprite', hasStream: true, frames: [{}, {}] } },
    }, { embedded: true, frameRate: 20 });
    const makeAudio = () => ({ paused: true, currentTime: 0, play() { this.paused = false; }, pause() { this.paused = true; } });
    const root = makeAudio(), child = makeAudio();
    const movie = new Function('loaded', 'sharedTimelineHelpers', '__swoof_swflib', 'FRAME_RATE',
      engine + '\nreturn { timeline, displayList };')({ '-1': root, '-1000001': child }, helpers, runtime, 20);
    const head = { frame: 0, playing: true };
    movie.displayList[1]._clip = { _swoofTimelinePlayhead: head };
    const { SoundMixer, SoundTransform } = runtime.packages.media;
    SoundMixer.soundTransform = new SoundTransform(0.25);
    movie.timeline.setStreamPlaybackSuspended(false);
    expect([root.paused, child.paused]).toEqual([false, false]);
    expect([root.volume, child.volume]).toEqual([0.25, 0.25]);
    SoundMixer.soundTransform = new SoundTransform(0.5);
    expect([root.volume, child.volume]).toEqual([0.5, 0.5]);
    SoundMixer.stopAll();
    expect([root.paused, child.paused]).toEqual([true, true]);
    expect(movie.timeline.playing).toBe(true);
    movie.timeline.setStreamPlaybackSuspended(false);
    expect([root.paused, child.paused]).toEqual([true, true]);
    movie.timeline.frame = head.frame = 1;
    movie.timeline.setStreamPlaybackSuspended(false);
    expect([root.paused, child.paused]).toEqual([false, false]);
  });

  it('emits nested stream seek metadata with its audio asset', () => {
    const output = mkdtempSync(join(tmpdir(), 'swoof-stream-meta-'));
    try {
      const symbolTable = new SymbolTable();
      symbolTable.set(10, {
        type: 'Sprite', characterId: 10, frameCount: 1,
        tags: [
          { code: 18, data: Uint8Array.of(0x0e, 0x2a, 0x80, 0x04, 0, 0) },
          { code: 19, data: Uint8Array.of(0x80, 0x04, 0x57, 0x01, 0xff, 0xfb, 0x90, 0x64) },
          { code: 1, data: new Uint8Array(0) },
        ],
      });
      const diagnostics = new DiagnosticsCollector();
      const result = emit({
        header: { version: 10, frameSize: { xMin: 0, xMax: 2000, yMin: 0, yMax: 1000 }, frameRate: 12, frameCount: 1 },
        tags: [{ type: 'ShowFrame' }], symbolTable,
        actionScript: { needsSwflib: false, fullJs: '', avm1Scripts: [], avm2Blocks: [] },
      }, 'nested-stream.swf', output, diagnostics);
      const bundle = readFileSync(result.jsPath, 'utf8');
      expect(bundle).toContain('"spriteStream": 10');
      expect(bundle).toContain('"latencySeek": 0');
      expect(bundle).toContain('"seekSamples": 343');
      expect(bundle).toContain('"sampleRate": 22050');
      expect(readFileSync(join(result.bundleDir, 'assets/sound_stream_sprite_10.mp3'))).toEqual(Buffer.from([0xff, 0xfb, 0x90, 0x64]));
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });

  it('wraps uncompressed little-endian 16-bit stream samples in a playable WAV', () => {
    const head = { type: 'SoundStreamHead', streamCompression: 3, streamRate: 1, stream16bit: true, streamStereo: false };
    const encoded = encodeSoundStream([
      head,
      { type: 'SoundStreamBlock', rawData: Uint8Array.of(0x34, 0x12, 0xfe, 0xff) },
      { type: 'ShowFrame' },
    ]);
    expect(encoded.mimeType).toBe('audio/wav');
    expect(encoded.ext).toBe('wav');
    expect([...encoded.data.slice(0, 4)]).toEqual([0x52, 0x49, 0x46, 0x46]);
    expect([...encoded.data.slice(44)]).toEqual([0x34, 0x12, 0xfe, 0xff]);
    expect(encoded.streamSync).toEqual({ codec: 3, sampleRate: 11025, latencySeek: 0,
      seekMap: [{ frame: 0, sampleCount: 2, seekSamples: 0, audioSampleStart: 0 }] });

    const nativeEndian = encodeSoundStream([
      { type: 'SoundStreamHead', streamCompression: 0, streamRate: 0, stream16bit: true, streamStereo: false },
      { type: 'SoundStreamBlock', rawData: Uint8Array.of(0x12, 0x34) },
    ]);
    expect([...nativeEndian.data.slice(44)]).toEqual([0x34, 0x12]);
    expect(new DataView(nativeEndian.data.buffer).getUint32(24, true)).toBe(5512);
  });

  it('decodes SWF ADPCM mono and interleaved stereo blocks to signed PCM', () => {
    const mono = Uint8Array.of(0x00, 0x00, 0x00, 0x1b); // 2-bit, initial 0/index 0, codes 0,1,2,3
    const decodedMono = decodeSwfAdpcmStream(mono, false);
    const monoView = new DataView(decodedMono.pcm.buffer);
    expect(decodedMono.sampleCount).toBe(5);
    expect(Array.from({ length: 5 }, (_, i) => monoView.getInt16(i * 2, true))).toEqual([0, 3, 13, 9, -3]);

    // header, initial L=100/index0, R=-100/index0, then L0,R1,L2,R3
    const stereo = packBits([[0, 2], [100, 16], [0, 6], [0xff9c, 16], [0, 6], [0, 2], [1, 2], [2, 2], [3, 2]]);
    const decodedStereo = decodeSwfAdpcmStream(stereo, true);
    const stereoView = new DataView(decodedStereo.pcm.buffer);
    expect(decodedStereo.sampleCount).toBe(3);
    expect(Array.from({ length: 6 }, (_, i) => stereoView.getInt16(i * 2, true))).toEqual([100, -100, 103, -90, 100, -103]);
  });

  it('emits decoded ADPCM stream blocks as WAV while retaining sample-clock metadata', () => {
    const encoded = encodeSoundStream([
      { type: 'SoundStreamHead', streamCompression: 1, streamRate: 0, stream16bit: true, streamStereo: false, sampleCount: 5 },
      { type: 'SoundStreamBlock', rawData: Uint8Array.of(0x00, 0x00, 0x00, 0x1b) },
      { type: 'ShowFrame' },
    ]);
    expect(encoded.mimeType).toBe('audio/wav');
    expect(encoded.data.length).toBe(54);
    expect(encoded.streamSync.seekMap[0].sampleCount).toBe(5);
    expect(encoded.streamSync.sampleRate).toBe(5512);
  });

  it('emits nested ADPCM stream data as a WAV asset', () => {
    const output = mkdtempSync(join(tmpdir(), 'swoof-adpcm-stream-'));
    try {
      const symbolTable = new SymbolTable();
      symbolTable.set(4, {
        type: 'Sprite', characterId: 4, frameCount: 1,
        tags: [
          { code: 18, data: Uint8Array.of(0x0e, 0x16, 5, 0) },
          { code: 19, data: Uint8Array.of(0, 0, 0, 0x1b) },
          { code: 1, data: new Uint8Array(0) },
        ],
      });
      const result = emit({
        header: { version: 10, frameSize: { xMin: 0, xMax: 2000, yMin: 0, yMax: 1000 }, frameRate: 24, frameCount: 1 },
        tags: [{ type: 'ShowFrame' }], symbolTable,
        actionScript: { needsSwflib: false, fullJs: '', avm1Scripts: [], avm2Blocks: [] },
      }, 'adpcm-stream.swf', output, new DiagnosticsCollector());
      const audio = readFileSync(join(result.bundleDir, 'assets/sound_stream_sprite_4.wav'));
      expect(audio.subarray(0, 4).toString()).toBe('RIFF');
      const bundle = readFileSync(result.jsPath, 'utf8');
      expect(bundle).toContain('"spriteStream": 4');
      expect(bundle).toContain('"codec": 1');
      expect(bundle).toContain('"sampleCount": 5');
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });
});


describe('DefineSound event PCM and ADPCM assets', () => {
  function decodeSound(flags, sampleCount, data) {
    const header = [
      7, 0, flags, sampleCount & 255, (sampleCount >>> 8) & 255,
      (sampleCount >>> 16) & 255, sampleCount >>> 24,
    ];
    return decodeTag({ code: 14, data: Uint8Array.from([...header, ...data]) });
  }

  it('starts the next mono packet with its predictor and trims padding to the declared frame count', () => {
    const adpcm = packBits([
      [0, 2], [0, 16], [0, 6], ...Array(4095).fill([0, 2]),
      [-1000, 16], [0, 6], [1, 2],
    ]);
    const stream = decodeSwfAdpcmStream(adpcm);
    expect(stream.sampleCount).toBe(4099); // without an exact count, padding has one full code
    const sound = decodeSound(0x14, 4098, adpcm); // ADPCM, 11025 Hz, mono
    const encoded = encodeSound(sound);
    expect(encoded).toMatchObject({ ext: 'wav', mimeType: 'audio/wav' });
    const wav = new DataView(encoded.data.buffer);
    expect(wav.getUint16(22, true)).toBe(1);
    expect(wav.getUint16(34, true)).toBe(16);
    expect(wav.getUint32(24, true)).toBe(11025);
    expect(wav.getUint32(40, true)).toBe(4098 * 2);
    expect(wav.getInt16(44 + 4095 * 2, true)).toBe(12285);
    expect(wav.getInt16(44 + 4096 * 2, true)).toBe(-1000);
    expect(wav.getInt16(44 + 4097 * 2, true)).toBe(-990);
  });

  it('resets both stereo predictors at the second packet without reading a new code size', () => {
    const adpcm = packBits([
      [1, 2], [100, 16], [0, 6], [-100, 16], [0, 6], ...Array(8190).fill([0, 3]),
      [1200, 16], [0, 6], [-1200, 16], [0, 6], [7, 3], [3, 3],
    ]);
    const sound = decodeSound(0x1d, 4098, adpcm); // ADPCM, 44100 Hz, stereo
    const { data } = encodeSound(sound);
    const wav = new DataView(data.buffer);
    const readStereoFrame = i => [wav.getInt16(44 + i * 4, true), wav.getInt16(46 + i * 4, true)];
    expect(wav.getUint16(22, true)).toBe(2);
    expect(wav.getUint32(40, true)).toBe(4098 * 4);
    expect(readStereoFrame(0)).toEqual([100, -100]);
    expect(readStereoFrame(4096)).toEqual([1200, -1200]);
    expect(readStereoFrame(4097)).toEqual([1189, -1189]);
  });

  it('preserves codec 3 little-endian stereo samples and trims surplus frames', () => {
    const pcm = Uint8Array.of(0x34, 0x12, 0xfe, 0xff, 0x11, 0x22, 0x33, 0x44);
    const sound = decodeSound(0x3b, 1, pcm); // 22050 Hz, stereo, 16-bit
    const encoded = encodeSound(sound);
    expect(encoded).toMatchObject({ ext: 'wav', mimeType: 'audio/wav' });
    const wav = new DataView(encoded.data.buffer);
    expect(wav.getUint16(22, true)).toBe(2);
    expect(wav.getUint32(24, true)).toBe(22050);
    expect(wav.getUint32(40, true)).toBe(4);
    expect(encoded.data.subarray(44)).toEqual(pcm.subarray(0, 4));
  });

  it('pads odd-sized PCM RIFF chunks without counting the pad as an audio sample', () => {
    const { data } = encodeSound(decodeSound(0x30, 3, Uint8Array.of(0, 128, 255)));
    const wav = new DataView(data.buffer);
    expect(wav.getUint16(34, true)).toBe(8);
    expect(wav.getUint32(40, true)).toBe(3);
    expect(wav.getUint32(4, true)).toBe(data.length - 8);
    expect(data.subarray(44)).toEqual(Uint8Array.of(0, 128, 255, 0));
  });
});

it('realigns the stream after explicit short seeks and backward sparse sample discontinuities', () => {
  const show = { type: 'ShowFrame' };
  const pcmBlock = { type: 'SoundStreamBlock', rawData: new Uint8Array(220) };
  const stream = encodeSoundStream([
    { type: 'SoundStreamHead', streamCompression: 3, streamRate: 1, stream16bit: true },
    pcmBlock, show, show, pcmBlock, show, show,
  ]);
  expect(stream.streamSync.seekMap.map(block => [block.frame, block.audioSampleStart])).toEqual([[0, 0], [2, 110]]);
  const helpers = new Function('return ' + timelineHelpersSource())();
  const engine = generateTimelineEngine({ frames: [{}, {}, {}, {}], characters: {} }, { embedded: true, frameRate: 20 });
  const audio = { paused: true, currentTime: 0, duration: 1,
    play() { this.paused = false; }, pause() { this.paused = true; },
  };
  const timeline = new Function('loaded', 'ASSETS', 'sharedTimelineHelpers', 'FRAME_RATE', 'requestAnimationFrame', 'ctx',
    engine + '\nreturn timeline;')({ '-1': audio }, [{ id: -1, streamSync: stream.streamSync }], helpers, 20, () => 1, null);
  timeline.setStreamPlaybackSuspended(false);
  timeline.gotoAndPlay(2);
  expect(audio.currentTime).toBeCloseTo(551 / 11025);
  audio.currentTime = 0.08;
  timeline.gotoAndPlay(2);
  expect(audio.currentTime).toBeCloseTo(551 / 11025);
  timeline.tick();
  expect(audio.currentTime).toBeCloseTo(110 / 11025);
  audio.currentTime = 0.04;
  timeline.tick();
  expect(audio.currentTime).toBe(0.04); // consecutive playback still tolerates small drift
  timeline.tick();
  expect(audio.currentTime).toBe(0); // loop back to the first mapped sample
});

it.each([false, true])('preserves same-frame stream tag order in binary SWFs (nested %s)', async nested => {
  const output = mkdtempSync(join(tmpdir(), 'swoof-segmented-stream-'));
  function rawTag(code, data = Buffer.alloc(0)) {
    const long = data.length >= 63;
    const header = Buffer.alloc(long ? 6 : 2);
    header.writeUInt16LE((code << 6) | (long ? 63 : data.length));
    if (long) header.writeUInt32LE(data.length, 2);
    return Buffer.concat([header, data]);
  }
  function head(rate) {
    return rawTag(TAG.SoundStreamHead2, Buffer.from([0x0e, 0x32 | rate << 2, 0, 0]));
  }
  const show = rawTag(TAG.ShowFrame);
  const firstBlock = rawTag(TAG.SoundStreamBlock, Buffer.alloc(220));
  const secondBlock = rawTag(TAG.SoundStreamBlock, Buffer.alloc(440));
  const audioTags = Buffer.concat([
    head(1), firstBlock, show, firstBlock, head(3), head(2), show, show, secondBlock, show, secondBlock, show,
  ]);
  const bytes = Buffer.concat([
    Buffer.from([70, 87, 83, 10, 0, 0, 0, 0, 8, 0, 0, 20, nested ? 1 : 5, 0]),
    nested ? rawTag(TAG.DefineSprite, Buffer.concat([Buffer.from([10, 0, 5, 0]), audioTags, rawTag(TAG.End)])) : audioTags,
    ...(nested ? [show] : []), rawTag(TAG.End),
  ]);
  bytes.writeUInt32LE(bytes.length, 4);
  try {
    const diagnostics = new DiagnosticsCollector();
    const { doc } = await parse(bytes, diagnostics);
    const { tags, symbolTable } = decode(doc, diagnostics);
    const bundle = emit({ header: doc.header, tags, symbolTable, actionScript: { fullJs: '' } },
      'segmented.swf', output, diagnostics);
    expect(diagnostics.errors()).toEqual([]);
    const prefix = nested ? 'sound_stream_sprite_10' : 'sound_stream';
    const first = readFileSync(join(bundle.bundleDir, `assets/${prefix}.wav`));
    const second = readFileSync(join(bundle.bundleDir, `assets/${prefix}_2.wav`));
    expect(first.readUInt32LE(24)).toBe(11025);
    expect(first.readUInt32LE(40)).toBe(440);
    expect(second.readUInt32LE(24)).toBe(22050);
    expect(second.readUInt32LE(40)).toBe(880);
    if (nested) {
      const generated = readFileSync(bundle.jsPath, 'utf8');
      expect(generated).toContain('"streamEnd": 2');
      expect(generated).toContain('"streamStart": 2');
      return;
    }
    const media = [], transitions = [];
    class Audio {
      currentTime = 0;
      paused = true;
      duration = 1;
      constructor() { media.push(this); }
      addEventListener() {}
      play() { transitions.push(['play', this.src]); this.paused = false; }
      pause() { transitions.push(['pause', this.src]); this.paused = true; }
    }
    const context = {
      Audio, setTimeout, clearTimeout, requestAnimationFrame: () => 1, addEventListener() {},
      document: { readyState: 'complete', getElementById: () => null },
    };
    context.window = context;
    runInNewContext(readFileSync(bundle.swflibPath, 'utf8'), context);
    runInNewContext(readFileSync(bundle.jsPath, 'utf8'), context);
    await new Promise(setImmediate);
    const timeline = context.__swoof.timeline;
    expect(media.map(audio => audio.paused)).toEqual([false, true]);
    timeline.gotoAndPlay(2);
    expect(media[0].currentTime).toBeCloseTo(110 / 11025);
    timeline.tick();
    expect(media.map(audio => audio.paused)).toEqual([true, true]); // new header, no block yet
    timeline.tick();
    expect(media.map(audio => audio.paused)).toEqual([true, false]);
    expect(media[1].currentTime).toBe(0);
    timeline.gotoAndPlay(5);
    expect(media[1].currentTime).toBeCloseTo(220 / 22050);
    timeline.tick();
    expect(media.map(audio => audio.paused)).toEqual([false, true]);
    expect(media[0].currentTime).toBe(0);
    expect(transitions.map(([action]) => action)).toEqual(['play', 'pause', 'play', 'pause', 'play']);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

it('does not treat an empty MP3 block as a fresh anchor when seeking', () => {
  const show = { type: 'ShowFrame' };
  const block = (...bytes) => ({ type: 'SoundStreamBlock', rawData: Uint8Array.of(...bytes) });
  const stream = encodeSoundStream([
    { type: 'SoundStreamHead', streamCompression: 2, streamRate: 1, latencySeek: 100 },
    block(0, 0, 0, 0), show,
    block(64, 2, 100, 0, 0xff), show,
    block(0, 0, 0, 0), show,
    block(64, 2, 159, 0, 0xfe), show,
  ]);
  expect(stream.data).toEqual(Uint8Array.of(0xff, 0xfe));
  expect(stream.streamSync.seekMap.map(anchor => [anchor.frame, anchor.audioSampleStart])).toEqual([[1, 0], [3, 576]]);
  const helpers = new Function('return ' + timelineHelpersSource())();
  const engine = generateTimelineEngine({ frames: [{}, {}, {}, {}], characters: {} }, { embedded: true, frameRate: 30 });
  const audio = {
    paused: true, currentTime: 0, duration: 1,
    play() { this.paused = false; }, pause() { this.paused = true; },
  };
  const timeline = new Function('loaded', 'ASSETS', 'sharedTimelineHelpers', 'FRAME_RATE', 'requestAnimationFrame', 'ctx',
    engine + '\nreturn timeline;')({ '-1': audio }, [{ id: -1, streamSync: stream.streamSync }], helpers, 30, () => 1, null);
  timeline.setStreamPlaybackSuspended(false);
  expect(audio.paused).toBe(true);
  timeline.gotoAndPlay(3);
  expect(audio.paused).toBe(false);
  expect(audio.currentTime).toBeCloseTo(468 / 11025);
  timeline.gotoAndPlay(4);
  expect(audio.currentTime).toBeCloseTo(835 / 11025);
});

it('seeks named AVM1 sprite streams independently on adjacent and same-frame goto', () => {
  const show = { type: 'ShowFrame' };
  const pcm = { type: 'SoundStreamBlock', rawData: new Uint8Array(220) };
  const stream = encodeSoundStream([
    { type: 'SoundStreamHead', streamCompression: 3, streamRate: 1, stream16bit: true },
    pcm, show, pcm, show, pcm, show,
  ]);
  const engine = generateTimelineEngine({
    frames: [{ places: [{ characterId: 12, depth: 1, name: 'left' }, { characterId: 12, depth: 2, name: 'right' }] }],
    characters: { 12: { type: 'sprite', hasStream: true, frames: [{}, {}, {}] } },
  }, { embedded: true, frameRate: 30, frameCount: 1 });
  const media = [];
  class Audio {
    paused = true;
    currentTime = 0;
    duration = 1;
    constructor() { media.push(this); }
    cloneNode() { return new Audio(); }
    play() { this.paused = false; }
    pause() { this.paused = true; }
  }
  const context = {
    loaded: { '-1000012': new Audio() }, ASSETS: [{ id: -1000012, streamSync: stream.streamSync }],
    FRAME_RATE: 30, requestAnimationFrame: () => 1, ctx: null,
  };
  context.window = context;
  const { root, timeline } = runInNewContext(`
    ${SWFLIB_SOURCE}
    ${AVM1_RUNTIME_STUB}
    var sharedTimelineHelpers = ${timelineHelpersSource()};
    ${engine}
    window.__swoof = { root, timeline };
    timeline.enter();
    timeline.setStreamPlaybackSuspended(false);
    ({ root, timeline });
  `, context);
  expect(root.left).not.toBe(root.right);
  expect(media).toHaveLength(2);
  expect(media.map(audio => audio.paused)).toEqual([false, false]);
  media[0].currentTime = 0.03;
  media[1].currentTime = 0.04;
  root.left.gotoAndPlay(2);
  timeline.setStreamPlaybackSuspended(false);
  expect(media[0].currentTime).toBeCloseTo(110 / 11025);
  expect(media[1].currentTime).toBe(0.04);
  media[0].currentTime = 0.05;
  root.left.gotoAndPlay(2);
  root.right.stop();
  timeline.setStreamPlaybackSuspended(false);
  expect(media[0].currentTime).toBeCloseTo(110 / 11025);
  expect(media.map(audio => audio.paused)).toEqual([false, true]);
  root.right.gotoAndStop(3);
  timeline.setStreamPlaybackSuspended(false);
  expect(media[1].paused).toBe(true);
  root.right.play();
  timeline.setStreamPlaybackSuspended(false);
  expect(media[1].currentTime).toBeCloseTo(220 / 11025);
  expect(media.map(audio => audio.paused)).toEqual([false, false]);
});
