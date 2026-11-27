import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { emit, backgroundFromTags } from '../emitter/bundle-emitter.js';
import { encodePng, fixJpegData, encodeBitmap, encodeSound, toDataUri } from '../emitter/asset-encoder.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

describe('asset-encoder', () => {
  it('toDataUri embeds base64', () => {
    const data = Uint8Array.of(1, 2, 3);
    expect(toDataUri('application/octet-stream', data)).toMatch(/^data:application\/octet-stream;base64,/);
  });

  it('fixJpegData strips FFD9FFD8 and ensures SOI/EOI', () => {
    // EOI+SOI + SOI + payload + (no EOI)
    const raw = Uint8Array.of(
      0xff, 0xd9, 0xff, 0xd8,
      0xff, 0xd8,
      0x00, 0x11, 0x22
    );
    const fixed = fixJpegData(raw);
    expect(fixed[0]).toBe(0xff);
    expect(fixed[1]).toBe(0xd8);
    expect(fixed[fixed.length - 2]).toBe(0xff);
    expect(fixed[fixed.length - 1]).toBe(0xd9);
    // no FFD9FFD8 in the middle
    const str = Buffer.from(fixed).toString('hex');
    expect(str.includes('ffd9ffd8')).toBe(false);
  });

  it('encodePng writes a valid PNG signature', () => {
    const rgba = new Uint8Array(2 * 2 * 4);
    rgba.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]);
    const png = encodePng(rgba, 2, 2);
    expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.length).toBeGreaterThan(50);
  });

  it('encodeSound strips MP3 seek samples', () => {
    const raw = new Uint8Array(10);
    raw[0] = 0x01; raw[1] = 0x02; // seek
    raw[2] = 0xff; raw[3] = 0xfb; // fake mp3 sync
    const out = encodeSound({ characterId: 1, codecId: 2, rawData: raw });
    expect(out.ext).toBe('mp3');
    expect(out.data[0]).toBe(0xff);
    expect(out.data.length).toBe(8);
  });

  it('encodeBitmap lossless → png', () => {
    const rgba = new Uint8Array(4);
    rgba.set([10, 20, 30, 255]);
    const out = encodeBitmap({ characterId: 1, format: 'lossless2', width: 1, height: 1, rawData: rgba });
    expect(out.ext).toBe('png');
    expect(out.mimeType).toBe('image/png');
  });
});

describe('bundle-emitter', () => {
  /** @type {string} */
  let tmp;

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'swoof-emit-'));
  });

  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('emits index.html + bundle.js + assets for age-of-war.swf', async () => {
    const swfPath = join(process.cwd(), 'Swf/age-of-war.swf');
    const bytes = new Uint8Array(readFileSync(swfPath));
    const diag = new DiagnosticsCollector();
    const { doc } = await parse(bytes, diag);
    const { tags, symbolTable } = decode(doc, diag);
    const asResult = transpileActionScript(tags, diag);

    const result = emit(
      {
        header: doc.header,
        tags,
        symbolTable,
        actionScript: asResult,
        backgroundColor: backgroundFromTags(tags),
      },
      swfPath,
      tmp,
      diag
    );

    expect(existsSync(result.htmlPath)).toBe(true);
    expect(existsSync(result.jsPath)).toBe(true);
    expect(existsSync(result.swflibPath)).toBe(true);
    expect(result.assetCount).toBeGreaterThan(0);

    const html = readFileSync(result.htmlPath, 'utf8');
    expect(html).toContain('<canvas');
    expect(html).toContain('swflib.js');
    expect(html).toContain('bundle.js');
    expect(html.indexOf('swflib.js')).toBeLessThan(html.indexOf('bundle.js'));
    expect(html).toContain('width="650"'); // 13000/20
    expect(html).toContain('height="450"');

    const swflib = readFileSync(result.swflibPath, 'utf8');
    expect(swflib).toContain('__swoof_swflib');
    expect(swflib).toContain('ColorTransform');
    expect(swflib).not.toContain('var FRAMES');

    const js = readFileSync(result.jsPath, 'utf8');
    expect(js).toContain('FRAME_RATE');
    expect(js).toContain('#000000');
    expect(js).toContain('timeline.play');
    expect(js).toContain('bitmap_');
    expect(js).toContain('sound_');
    expect(js).toContain('var FRAMES =');
    expect(js).toContain('var CHARACTERS =');
    expect(js).toContain('var FRAME_SCRIPTS =');
    expect(js).toContain('displayList');
    expect(js).toContain('drawCharacter');
    expect(js).toContain('drawDynamicMovieClip');
    expect(js).toContain('timeline.enter');
    expect(js).toContain('playing: true');
    expect(js).toContain('loop: true');
    // Bundle may *call* __swoof_swflib (stage/sound); must not embed the library body
    expect(js).not.toContain('global.__swoof_swflib =');
    expect(swflib).toContain('__swoof_swflib');
    expect(js).not.toContain('draw them in a simple grid');
    expect(js).not.toContain('shapes/timeline are stubs');
  });
});
