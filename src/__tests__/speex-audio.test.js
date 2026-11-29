import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeSound, encodeSoundStream } from '../emitter/asset-encoder.js';
import { emit } from '../emitter/bundle-emitter.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

// Three frames of a 440 Hz tone from Xiph libspeex 1.2.1 wideband mode, quality 8.
const aligned = Buffer.from('MFSYItUAAGjo6Ojo6Ojogfn0dHRgSI2kfAD22H0qKi89jDOga65lE0FqyD0h2zvzq6urq6sKuriaurCrq6urqwq6urq6tzBUmCLTA101OJjReejjFNP4QErDAZAWfTEpmTKBetUtTIIeVMyezaEu2BjHEKs4YKurq6urCrq6urqwq6urq6sKurq6urcwVIIg07gc3g8wiG+pMLjTmop/ey0cZFh86a06r6Upt+INjDKHoGlgYhXnHwkbOGCrq6urqwq6urq6sKurq6urCrq6urq3', 'base64');
const packed = Buffer.from('MFSYItUAAGjo6Ojo6Ojogfn0dHRgSI2kfAD22H0qKi89jDOga65lE0FqyD0h2zvzq6urq6sKuriaurCrq6urqwq6urq6swVJgi0wNdNTiY0Xno4xTT+EBKwwGQFn0xKZkygXrVLUyCHlTMns2hLtgYxxCrOGCrq6urqwq6urq6sKurq6urCrq6urqzBUgiDTuBzeDzCIb6kwuNOain97LRxkWHzprTqvpSm34g2MMoegaWBiFecfCRs4YKurq6urCrq6urqwq6urq6sKurq6urc=', 'base64');
const decoders = spawnSync('ffmpeg', ['-hide_banner', '-decoders'], { encoding: 'utf8' });
const hasDecoder = decoders.status === 0 && /\bspeex\b/.test(decoders.stdout);
const show = { type: 'ShowFrame' };
const block = rawData => ({ type: 'SoundStreamBlock', rawData });
const event = rawData => ({ type: 'Sound', characterId: 7, codecId: 11, sampleRate: 44100,
  sampleCount: 900, is16bit: false, isStereo: true, rawData });
const tags = [
  { type: 'SoundStreamHead', streamCompression: 11, streamRate: 3, streamStereo: true },
  show, block(aligned.subarray(0, 70)), show, show, block(aligned.subarray(70)), show,
];

function wavFormat(data) {
  const bytes = Buffer.from(data);
  return [bytes.toString('ascii', 0, 4), bytes.readUInt32LE(24), bytes.readUInt16LE(22),
    bytes.readUInt16LE(34), bytes.readUInt32LE(40)];
}

describe('SWF Speex assets', () => {
  it.skipIf(!hasDecoder)('decodes byte-aligned and packed frames and trims the event sample count', () => {
    const decoded = encodeSound(event(aligned));
    expect(decoded).toMatchObject({ ext: 'wav', sampleRate: 16000, sampleCount: 900 });
    expect(wavFormat(decoded.data)).toEqual(['RIFF', 16000, 1, 16, 1800]);
    expect(decoded.data.slice(44).some(value => value !== 0)).toBe(true);
    expect(encodeSound(event(packed)).data).toEqual(decoded.data);
  });

  it.skipIf(!hasDecoder)('emits mono WAVs and uses decoded samples to anchor stream blocks', () => {
    const output = mkdtempSync(join(tmpdir(), 'swoof-speex-assets-'));
    try {
      const stream = encodeSoundStream(tags);
      expect(wavFormat(stream.data)).toEqual(['RIFF', 16000, 1, 16, 1920]);
      expect(stream.streamSync).toEqual({ codec: 11, sampleRate: 16000, latencySeek: 0, seekMap: [
        { frame: 1, sampleCount: 320, seekSamples: 0, audioSampleStart: 0 },
        { frame: 3, sampleCount: 640, seekSamples: 0, audioSampleStart: 320 },
      ] });
      expect(stream.data.subarray(44, 44 + 1800)).toEqual(encodeSound(event(aligned)).data.subarray(44));
      const symbols = new SymbolTable();
      symbols.set(7, event(packed));
      const diagnostics = new DiagnosticsCollector();
      const bundle = emit({
        header: { version: 10, frameSize: { xMin: 0, xMax: 100, yMin: 0, yMax: 100 }, frameRate: 24, frameCount: 4 },
        tags, symbolTable: symbols, actionScript: { fullJs: '' },
      }, 'speech.swf', output, diagnostics);
      expect(wavFormat(readFileSync(join(bundle.bundleDir, 'assets/sound_7.wav')))).toEqual(['RIFF', 16000, 1, 16, 1800]);
      expect(readFileSync(join(bundle.bundleDir, 'assets/sound_stream.wav'))).toEqual(Buffer.from(stream.data));
      expect(readFileSync(bundle.jsPath, 'utf8')).toMatch(/"sampleRate": 16000,\s*"sampleCount": 900/);
      expect(diagnostics.warnings()).toEqual([]);
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });

  it('diagnoses truncated packets and missing FFmpeg without producing WAV data', () => {
    expect(encodeSound(event(aligned.subarray(0, 50)))).toMatchObject({ ext: 'bin', warning: expect.stringContaining('truncated') });
    const original = process.env.PATH;
    try {
      process.env.PATH = '/nonexistent-swoof-ffmpeg-bin';
      expect(encodeSound(event(aligned)).warning).toMatch(/Speex decoding requires FFmpeg on PATH/);
    } finally {
      if (original == null) delete process.env.PATH;
      else process.env.PATH = original;
    }
  });
});
