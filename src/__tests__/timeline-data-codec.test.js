import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { emit } from '../emitter/bundle-emitter.js';
import { encodeTimelineDataScript, openPackedTimeline } from '../emitter/timeline-data-codec.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

const data = {
  frames: JSON.stringify([{ label: '日本語' }]),
  characters: '{}',
  frameCount: 1,
  scenes: '[]',
};

function runPacked(source, sandbox) {
  runInContext(`globalThis.__swoof_swflib = { openPackedTimeline: ${openPackedTimeline.toString()} };\n${source}`, createContext(sandbox));
}

describe('timeline data sidecars', () => {
  it('packs large timelines in auto mode and leaves small data inspectable', () => {
    expect(encodeTimelineDataScript(data, 'auto')).toMatchObject({ packed: false });
    const large = { ...data, characters: JSON.stringify({ 2: { name: 'x'.repeat(8 * 1024 * 1024) } }) };
    const plain = encodeTimelineDataScript(large);
    const packed = encodeTimelineDataScript(large, 'auto');
    expect(plain.packed).toBe(false);
    expect(packed.packed).toBe(true);
    expect(packed.source.length).toBeLessThan(plain.source.length / 100);
  });

  it('decodes UTF-8 over native gzip streams before inserting the classic bundle', async () => {
    const packed = encodeTimelineDataScript(data, 'packed');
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
    expect(sandbox.__swoofTimelineData).toEqual({
      frames: [{ label: '日本語' }], characters: {}, frameCount: 1, scenes: [],
    });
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
    runPacked(encodeTimelineDataScript(data, 'packed').source, sandbox);
    expect(alerts).toEqual([expect.stringContaining('--plain-timeline')]);
    expect(sandbox.__swoofTimelineData).toBeUndefined();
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
      expect(html).toContain('src="timeline-data.js"');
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
      runInContext(readFileSync(bundle.timelineDataPath, 'utf8'), context);
      await entered;
      expect(frameEntries).toBe(1);
      expect(sandbox.__swoof.timeline.frame).toBe(0);
      expect(sandbox.__swoofTimelineData).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
