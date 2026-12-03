import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeSound, encodeSoundStream } from '../emitter/asset-encoder.js';
import { emit } from '../emitter/bundle-emitter.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

// Three 64-byte packets from an 8 kHz 440 Hz sine encoded with FFmpeg's nellymoser codec.
const packets = Buffer.from(
  'ooxz0j3JYq695h58DkIo3SLdMzQv0FS23ARzUCd90MPDw8OZmTsz4x3iHcLnIjj4oHyHuG3bts3S0tLS/////' +
  '0SctWKvgTmNOdbcgzHGyDTcM6sPY5eA7tUXqXZkrdBKDw+PmZmZGSzNNo3utbTlsnu2RuQtSSu0wkPDY2ZmRgbCp' +
  'NVir4E5jTXmGowxxuiEbYIbKpuJ8t3tjXcx0Mu87HBmZm7GZgZUWafUtgtk9ntnj4NdFTMzM1syOZszs5sB', 'base64');
const decoders = spawnSync('ffmpeg', ['-hide_banner', '-decoders'], { encoding: 'utf8' });
const hasDecoder = decoders.status === 0 && /\bnellymoser\b/.test(decoders.stdout);

const event = codecId => ({
  type: 'Sound', characterId: 7, codecId, sampleRate: 22050, sampleCount: 650,
  is16bit: false, isStereo: true, rawData: packets,
});
const show = { type: 'ShowFrame' };
const block = rawData => ({ type: 'SoundStreamBlock', rawData });
const streamTags = [
  { type: 'SoundStreamHead', streamCompression: 5, streamRate: 3, streamStereo: true },
  show, block(packets.subarray(0, 64)), show, show, block(packets.subarray(64)), show,
];

function headers(data) {
  const wav = Buffer.from(data);
  return [wav.toString('ascii', 0, 4), wav.readUInt16LE(22), wav.readUInt32LE(24),
    wav.readUInt16LE(34), wav.readUInt32LE(40)];
}

describe('Nellymoser assets', () => {
  it.skipIf(!hasDecoder).each([[4, 16000], [5, 8000], [6, 22050]])('decodes codec %i to trimmed mono PCM at %i Hz', (codec, rate) => {
    const encoded = encodeSound(event(codec));
    expect(encoded.ext).toBe('wav');
    expect(headers(encoded.data)).toEqual(['RIFF', 1, rate, 16, 1300]);
    expect(encoded.data.subarray(44).some(byte => byte !== 0)).toBe(true);
    expect(encoded).toMatchObject({ sampleRate: rate, sampleCount: 650 });
  });

  it.skipIf(!hasDecoder)('emits actual event and stream WAV files with normalized bundle metadata', () => {
    const output = mkdtempSync(join(tmpdir(), 'swoof-nelly-assets-'));
    try {
      const stream = encodeSoundStream(streamTags);
      expect(headers(stream.data)).toEqual(['RIFF', 1, 8000, 16, 1536]);
      expect(stream.streamSync).toEqual({ codec: 5, sampleRate: 8000, latencySeek: 0, seekMap: [
        { frame: 1, sampleCount: 256, seekSamples: 0, audioSampleStart: 0 },
        { frame: 3, sampleCount: 512, seekSamples: 0, audioSampleStart: 256 },
      ] });
      const symbolTable = new SymbolTable();
      symbolTable.set(7, event(4));
      const diagnostics = new DiagnosticsCollector();
      const result = emit({
        header: { version: 10, frameSize: { xMin: 0, xMax: 100, yMin: 0, yMax: 100 }, frameRate: 24, frameCount: 4 },
        tags: streamTags, symbolTable, actionScript: { fullJs: '' },
      }, 'nelly.swf', output, diagnostics);
      expect(headers(readFileSync(join(result.bundleDir, 'assets/sound_7.wav')))).toEqual(['RIFF', 1, 16000, 16, 1300]);
      expect(readFileSync(join(result.bundleDir, 'assets/sound_stream.wav'))).toEqual(Buffer.from(stream.data));
      expect(readFileSync(result.jsPath, 'utf8')).toMatch(/"sampleRate": 16000,\s*"sampleCount": 650/);
      expect(diagnostics.warnings()).toEqual([]);
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });

  it('reports missing FFmpeg and rejects truncated packets without emitting a purported WAV', () => {
    const truncated = encodeSound({ ...event(5), rawData: packets.subarray(0, 63) });
    expect(truncated.ext).toBe('bin');
    expect(truncated.warning).toMatch(/truncated 64-byte packet/);
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = '/nonexistent-swoof-ffmpeg-bin';
      expect(encodeSound(event(5)).warning).toMatch(/requires FFmpeg on PATH/);
      expect(encodeSoundStream(streamTags)).toMatchObject({ ext: 'bin', data: new Uint8Array(), warning: 'Nellymoser decoding requires FFmpeg on PATH' });
    } finally {
      if (oldPath == null) delete process.env.PATH;
      else process.env.PATH = oldPath;
    }
  });
});
