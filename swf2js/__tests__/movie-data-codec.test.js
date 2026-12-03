import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { emit } from '../emitter/bundle-emitter.js';
import { encodeMovieDataScript, openPackedMovieData } from '../emitter/movie-data-codec.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

const movie = { stageWidth: 100, assets: [] };
const data = {
  frames: JSON.stringify([{ label: '日本語' }]),
  characters: '{}',
  frameCount: 1,
  scenes: '[]',
};

function runPacked(source, sandbox) {
  runInContext(`globalThis.__swoof_swflib = { openPackedMovieData: ${openPackedMovieData.toString()} };\n${source}`, createContext(sandbox));
}

describe('movie data sidecars', () => {
  it('packs large timelines in auto mode and leaves small data inspectable', () => {
    expect(encodeMovieDataScript(movie, data, 'auto')).toMatchObject({ packed: false });
    const large = { ...data, characters: JSON.stringify({ 2: { name: 'x'.repeat(8 * 1024 * 1024) } }) };
    const plain = encodeMovieDataScript(movie, large);
    const packed = encodeMovieDataScript(movie, large, 'auto');
    expect(plain.packed).toBe(false);
    expect(packed.packed).toBe(true);
    expect(packed.source.length).toBeLessThan(plain.source.length / 100);
  });

  it('decodes UTF-8 over native gzip streams before inserting the classic bundle', async () => {
    const packed = encodeMovieDataScript(movie, data, 'packed');
    const sandbox = { atob, Blob, Response, DecompressionStream };
    const loaded = new Promise(resolve => {
      sandbox.document = {
        createElement(tag) { return { tag }; },
        head: { appendChild: resolve },
      };
    });
    expect(packed.source).not.toContain('DecompressionStream');
    runPacked(packed.source, sandbox);
    expect(await loaded).toMatchObject({ tag: 'script', src: 'bundle.js' });
    expect(sandbox.__swoofMovieData).toEqual({
      ...movie, timelineData: { frames: [{ label: '日本語' }], characters: {}, frameCount: 1, scenes: [] },
    });
  });

  it('inflates deflated geometry pieces into bytes alongside the packed JSON', async () => {
    const pieces = [Uint8Array.from([1, 2, 3, 250]), new Uint8Array(4096).fill(7)];
    const packed = encodeMovieDataScript(movie, { ...data, geometry: '[]', geometryPieces: pieces }, 'packed');
    const sandbox = { atob, Blob, Response, DecompressionStream, Uint8Array };
    const loaded = new Promise(resolve => {
      sandbox.document = { createElement(tag) { return { tag }; }, head: { appendChild: resolve } };
    });
    runPacked(packed.source, sandbox);
    await loaded;
    const geometry = sandbox.__swoofMovieData.timelineData.geometry;
    expect(geometry.map(piece => Array.from(piece))).toEqual(pieces.map(piece => Array.from(piece)));
    expect(sandbox.__swoofMovieData.timelineData.frames).toEqual([{ label: '日本語' }]);
  });

  it('shows a plain-output instruction on browsers without native gzip decoding', () => {
    const alerts = [];
    const sandbox = {
      console: { error() {} },
      document: {
        createElement: () => ({ setAttribute() {} }),
        body: { appendChild: message => alerts.push(message.textContent) },
      },
    };
    runPacked(encodeMovieDataScript(movie, data, 'packed').source, sandbox);
    expect(alerts).toEqual([expect.stringContaining('--plain-timeline')]);
    expect(sandbox.__swoofMovieData).toBeUndefined();
  });

  it('boots a packed emitted bundle after the window load event has already passed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swoof-packed-'));
    try {
      const bundle = emit({
        header: { frameSize: { xMin: 0, yMin: 0, xMax: 200, yMax: 200 }, frameRate: 24, frameCount: 1 },
        tags: [{ type: 'ShowFrame' }],
        symbolTable: new SymbolTable(),
        actionScript: {
          needsSwflib: false,
          fullJs: 'FRAME_SCRIPTS[0] = [function () { globalThis.didEnter(); }];',
        },
      }, 'packed.swf', dir, new DiagnosticsCollector(), { externalTimelineData: true, timelineDataMode: 'packed' });

      expect(bundle.packedTimelineData).toBe(true);
      const html = readFileSync(bundle.htmlPath, 'utf8');
      expect(html).toContain('src="movie-data.js"');
      expect(html).not.toContain('src="bundle.js"');

      let resolveEntered;
      const entered = new Promise(resolve => { resolveEntered = resolve; });
      let frameEntries = 0;
      const sandbox = {
        atob, Blob, Response, DecompressionStream,
        requestAnimationFrame() { return 1; },
        didEnter() { frameEntries++; resolveEntered(); },
      };
      const context = createContext(sandbox);
      sandbox.window = sandbox;
      sandbox.document = {
        readyState: 'complete',
        getElementById() { return null; },
        createElement(tag) { return { tag }; },
        head: {
          appendChild(script) {
            expect(script).toMatchObject({ tag: 'script', src: 'bundle.js' });
            runInContext(readFileSync(bundle.jsPath, 'utf8'), context);
          },
        },
      };
      runInContext(readFileSync(bundle.swflibPath, 'utf8'), context);
      runInContext(readFileSync(bundle.movieDataPath, 'utf8'), context);
      await entered;
      expect(frameEntries).toBe(1);
      expect(sandbox.__swoof.timeline.frame).toBe(0);
      expect(sandbox.__swoofMovieData).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
