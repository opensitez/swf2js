import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { emit, backgroundFromTags } from '../emitter/bundle-emitter.js';
import { encodePng, fixJpegData, encodeBitmap, encodeSound, toDataUri } from '../emitter/asset-encoder.js';
import { deflateSync, inflateSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { SymbolTable } from '../decoder/symbol-table.js';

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

  it('preserves JPEG3 alpha as a separate PNG plane', () => {
    // Minimal JPEG stream containing a 2x1 SOF segment; image decoding happens in the browser.
    const jpeg = Uint8Array.of(
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b,
      0x08, 0x00, 0x01, 0x00, 0x02, 0x03, 0x01, 0x11, 0x00,
      0xff, 0xd9,
    );
    const out = encodeBitmap({
      characterId: 9,
      format: 'jpeg3',
      rawData: jpeg,
      alphaData: new Uint8Array(deflateSync(Buffer.from([0, 255]))),
    }, null, true);
    expect(out.mimeType).toBe('image/jpeg');
    expect(out.alphaMimeType).toBe('image/png');
    expect(out.width).toBe(2);
    expect(out.height).toBe(1);
    expect(out.maskCoverage).toBe('Ag==');
    expect([...out.alphaData.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const pngView = new DataView(out.alphaData.buffer, out.alphaData.byteOffset, out.alphaData.byteLength);
    expect(pngView.getUint32(16)).toBe(2);
    expect(pngView.getUint32(20)).toBe(1);
    const idatLength = pngView.getUint32(33);
    const pixels = new Uint8Array(inflateSync(Buffer.from(out.alphaData.subarray(41, 41 + idatLength))));
    expect([...pixels]).toEqual([0, 255, 255, 255, 0, 255, 255, 255, 255]);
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

  it('initializes linked ByteArray subclasses with independent copies before their body runs', () => {
    const diagnostics = new DiagnosticsCollector();
    const rawTags = [
      { code: TAG.DefineBinaryData, data: Uint8Array.of(0x34, 0x12, 1, 2, 3, 4, 0, 255, 27) },
      { code: TAG.SymbolClass, data: Uint8Array.from([1, 0, 0x34, 0x12, ...Buffer.from('example.Payload'), 0]) },
      { code: TAG.ShowFrame, data: new Uint8Array(0) },
    ];
    const { tags, symbolTable } = decode({ tags: rawTags }, diagnostics);
    expect(symbolTable.get(0x1234)).toEqual({
      type: 'DefineBinaryData', characterId: 0x1234, rawData: Uint8Array.of(0, 255, 27),
    });

    const bundle = emit({
      header: { frameSize: { xMin: 0, yMin: 0, xMax: 200, yMax: 200 }, frameRate: 24, frameCount: 1 },
      tags, symbolTable,
      actionScript: { fullJs: `
        class Payload extends ByteArray {
          constructor() {
            super();
            this.initialState = [this.position, this.length, this.readUnsignedByte()];
          }
        }
        Payload.__swoofQualifiedName = 'example.Payload';
        class OtherPayload extends ByteArray {}
        OtherPayload.__swoofQualifiedName = 'other.Payload';
        var first = new Payload();
        first[1] = 7;
        var second = new Payload();
        globalThis.result = {
          initial: first.initialState,
          changed: first[1],
          independent: second[1],
          instance: second instanceof Payload && second instanceof ByteArray,
          unrelatedLength: new OtherPayload().length,
        };
      ` },
    }, 'binary-link.swf', tmp, diagnostics, { omitEmbeddedSwfBytes: true });
    const context = { document: { getElementById: () => null }, addEventListener() {}, atob };
    context.window = context;
    runInNewContext(readFileSync(bundle.swflibPath, 'utf8'), context);
    runInNewContext(readFileSync(bundle.jsPath, 'utf8'), context);
    expect(context.result).toEqual({
      initial: [0, 3, 0], changed: 7, independent: 255, instance: true, unrelatedLength: 0,
    });
  });

  it('attaches the qualified document class from the AVM2 registry before the first root frame runs', async () => {
    const documentClass = Uint8Array.from([1, 0, 0, 0, ...Buffer.from('example.BootClip'), 0]);
    const bundle = emit({
      header: { frameSize: { xMin: 0, yMin: 0, xMax: 200, yMax: 200 }, frameRate: 24, frameCount: 1 },
      tags: [{ type: 'SymbolClass', rawData: documentClass }, { type: 'ShowFrame' }],
      symbolTable: new SymbolTable(),
      actionScript: { fullJs: `
        class BootClip extends MovieClip {
          constructor() {
            super();
            globalThis.__swoof_bindAs3SymbolInstance(this);
            const child = new Sprite();
            this.addChild(child);
            visits.push(child.root === this && child.stage === __swoof_swflib.stage);
            this.addFrameScript(0, function () {
              visits.push(this.stage === __swoof_swflib.stage);
              this.gotoAndStop(1);
            });
          }
        }
        function _getDefinition(name) { if (name === 'example.BootClip') return BootClip; }
        globalThis.BootClip = class BootClip {};
        FRAME_SCRIPTS[0] = [function () { visits.push(!!window.__swoof.main); }];
      ` },
    }, 'boot-test.swf', tmp, new DiagnosticsCollector(), { externalTimelineData: true });
    let load;
    const context = {
      document: { getElementById: () => null },
      addEventListener: (type, callback) => { if (type === 'load') load = callback; },
      requestAnimationFrame: () => 1,
      visits: [],
    };
    context.window = context;
    const html = readFileSync(bundle.htmlPath, 'utf8');
    const generated = readFileSync(bundle.jsPath, 'utf8');
    expect(html.indexOf('movie-data.js')).toBeLessThan(html.indexOf('bundle.js'));
    expect(generated).toContain('__swoof_swflib.mountMovie(');
    expect(generated).not.toContain('function loadMovieAssets(');
    expect(generated).not.toContain('function renderDisplayList(');
    expect(generated).not.toContain('function hitTestButtonGeometry(');
    runInNewContext(readFileSync(bundle.swflibPath, 'utf8'), context);
    runInNewContext(readFileSync(bundle.movieDataPath, 'utf8'), context);
    runInNewContext(generated, context);
    load();
    await Promise.resolve();
    await Promise.resolve();
    expect(context.visits).toEqual([true, true, true]);
    expect(context.__swoof.timeline.playing).toBe(false);
  });

  it.each([true, false])('loads an authored input font asset before first paint when the browser accepts it (%s)', async (acceptFont) => {
    const symbols = new SymbolTable();
    const bounds = { xMin: 0, yMin: 0, xMax: 1600, yMax: 500 };
    symbols.set(1, { type: 'Font', version: 2, name: 'Example Embed', flags: 1, codes: [65],
      glyphs: [{ path: [['M', 0, 0], ['L', 500, 0], ['L', 250, -800], ['Z']] }],
      layout: { ascent: 800, descent: 200, leading: 24, advances: [540], kerning: [] } });
    symbols.set(2, { type: 'EditText', fontId: 1, useOutlines: true, initialText: 'A', bounds });
    symbols.set(3, { type: 'EditText', fontId: 1, initialText: 'Device', bounds });
    const result = emit({
      header: { frameSize: { xMin: 0, yMin: 0, xMax: 2000, yMax: 1200 }, frameRate: 24, frameCount: 1 },
      tags: [
        { type: 'PlaceObject2', depth: 1, characterId: 2, name: 'outlined' },
        { type: 'PlaceObject2', depth: 2, characterId: 3, name: 'device', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 600 } },
        { type: 'ShowFrame' },
      ],
      symbolTable: symbols,
      actionScript: { fullJs: '' },
    }, 'native-font.swf', tmp, new DiagnosticsCollector());

    const scripts = [], inputs = [], fonts = [];
    const ctx = { globalAlpha: 1, save() {}, restore() {}, setTransform() {}, clearRect() {}, fillRect() {} };
    const canvas = { width: 100, height: 60, style: {}, getContext: () => ctx,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 60 }), addEventListener() {} };
    ctx.canvas = canvas;
    const hud = { style: {}, isConnected: true, appendChild: input => inputs.push(input) };
    const context = { atob, requestAnimationFrame: () => 1, addEventListener() {},
      document: {
        readyState: 'complete', fonts: { add: face => fonts.push(face) },
        head: { appendChild: node => scripts.push(node) },
        getElementById: id => id === 'stage' ? canvas : id === 'stage-hud' ? hud : null,
        createElement: tagName => tagName === 'canvas' ? { getContext: () => null } :
          { tagName, style: {}, dataset: {}, value: '', remove() {}, addEventListener() {} },
      },
      FontFace: class {
        constructor(family, bytes, format) { Object.assign(this, { family, bytes, format }); }
        async load() { if (!acceptFont) throw new Error('Font rejected'); return this; }
      },
    };
    context.window = context;
    runInNewContext(readFileSync(result.swflibPath, 'utf8'), context);
    runInNewContext(readFileSync(result.jsPath, 'utf8'), context);
    expect(result.assetCount).toBe(1);
    expect(scripts.map(script => script.src)).toEqual(['assets/font-example-embed-1.js']);
    expect(inputs).toHaveLength(0);

    const [script] = scripts;
    context.document.currentScript = script;
    runInNewContext(readFileSync(join(result.bundleDir, script.src), 'utf8'), context);
    script.onload();
    await new Promise(setImmediate);
    expect(inputs.map(input => input.value)).toEqual(['A', 'Device']);
    expect(inputs[1].style.fontFamily).toBe('"Example Embed", Arial, sans-serif');
    expect(fonts).toHaveLength(acceptFont ? 1 : 0);
    if (acceptFont) {
      expect(Array.from(fonts[0].bytes.slice(0, 4))).toEqual([0, 1, 0, 0]);
      expect(inputs[0].style.fontFamily).toBe(`"${fonts[0].family}", "Example Embed", Arial, sans-serif`);
      expect(inputs[0].style.fontWeight).toBe('bold');
    } else {
      expect(inputs[0].style.fontFamily).toBe(inputs[1].style.fontFamily);
    }
  });

  it('emits index.html + bundle.js + assets for age-of-war.swf', async () => {
    const swfPath = join(process.cwd(), 'archive/Swf/age-of-war.swf');
    const bytes = new Uint8Array(readFileSync(swfPath));
    const diag = new DiagnosticsCollector();
    const { doc } = await parse(bytes, diag);
    const { tags, symbolTable } = decode(doc, diag);
    const asResult = transpileActionScript(tags, diag, { sharedAvm1Runtime: true });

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
    expect(html).toContain('swoof.js');
    expect(html).toContain('bundle.js');
    expect(html.indexOf('swoof.js')).toBeLessThan(html.indexOf('bundle.js'));
    expect(html).toContain('width="650"'); // 13000/20
    expect(html).toContain('height="450"');

    const swflib = readFileSync(result.swflibPath, 'utf8');
    expect(swflib).toContain('__swoof_swflib');
    expect(swflib).toContain('ColorTransform');
    expect(swflib).toContain('function createTimelineEngine(');
    expect(swflib).toContain('function mountMovie(');
    expect(swflib).toContain('function loadMovieAssets(');
    expect(swflib).toContain('function syncStreamAudio(');
    expect(swflib).toContain('function drawDynamicMovieClip(');
    expect(swflib).toContain('function bindCanvasPointer(');
    expect(swflib).toContain("globalCompositeOperation = 'destination-in'");

    const noScript = emit({
      header: doc.header,
      tags: [{ type: 'ShowFrame' }],
      symbolTable: new SymbolTable(),
      actionScript: { needsSwflib: false, fullJs: '' },
    }, 'no-script.swf', tmp, diag, { externalTimelineData: true });
    expect(readFileSync(noScript.htmlPath, 'utf8')).toContain('src="swoof.js"');
    expect(readFileSync(noScript.swflibPath, 'utf8') === swflib).toBe(true);

    const js = readFileSync(result.jsPath, 'utf8');
    expect(js).toContain('FRAME_RATE');
    expect(js).toContain('#000000');
    expect(js).toContain('bitmap_');
    expect(js).toContain('sound_');
    expect(js).toContain('timelineData: { frames:');
    expect(js).toContain('FRAME_SCRIPTS');
    expect(js).toContain('__swoof_swflib.createAvm1Runtime(');
    expect(js).not.toContain('function createMovieClip(');
    expect(js).not.toContain('function drawCharacter(');
    expect(js).not.toContain('function bindCanvasPointer(');
    expect(js).not.toContain("document.createElement('button')");
    expect(js).not.toContain('function syncStreamAudio(');
    expect(js).not.toContain('global.__swoof_swflib =');
  });

  it('writes the player as swoof.js or as modules in swoof/', () => {
    const input = {
      header: { frameSize: { xMin: 0, xMax: 400, yMin: 0, yMax: 300 }, frameRate: 12, frameCount: 1, version: 9, fileLength: 20 },
      tags: [{ type: 'ShowFrame' }],
      symbolTable: new SymbolTable(),
      actionScript: { needsSwflib: false, fullJs: '', avm1Scripts: [], avm2Blocks: [] },
    };
    const diag = new DiagnosticsCollector();
    const file = emit(input, 'layout-file.swf', tmp, diag, { externalTimelineData: true, swoof: 'file' });
    expect(existsSync(file.swflibPath)).toBe(true);
    expect(file.swflibPath.endsWith('swoof.js')).toBe(true);
    expect(readFileSync(file.htmlPath, 'utf8')).toContain('src="swoof.js"');
    expect(existsSync(join(file.bundleDir, 'swoof'))).toBe(false);

    const split = emit(input, 'layout-split.swf', tmp, diag, { externalTimelineData: true, swoof: 'split' });
    expect(split.swflibPath.endsWith(join('swoof', 'boot.js'))).toBe(true);
    expect(existsSync(join(split.bundleDir, 'swoof', 'builtins.js'))).toBe(true);
    expect(existsSync(join(split.bundleDir, 'swoof', 'geom.js'))).toBe(true);
    expect(existsSync(join(split.bundleDir, 'swoof.js'))).toBe(false);
    const html = readFileSync(split.htmlPath, 'utf8');
    expect(html).toContain('type="module" src="swoof/boot.js"');
    expect(html).not.toContain('src="bundle.js"');
    const boot = readFileSync(split.swflibPath, 'utf8');
    expect(boot).toContain("import './builtins.js'");
    expect(boot).toContain("await import(\"../movie-data.js\")");
    expect(boot).toContain("await import(\"../bundle.js\")");
  });

  it('shares one player beside the movie folders unless standalone', () => {
    const input = {
      header: { frameSize: { xMin: 0, xMax: 400, yMin: 0, yMax: 300 }, frameRate: 12, frameCount: 1, version: 9, fileLength: 20 },
      tags: [{ type: 'ShowFrame' }],
      symbolTable: new SymbolTable(),
      actionScript: { needsSwflib: false, fullJs: '', avm1Scripts: [], avm2Blocks: [] },
    };
    const diag = new DiagnosticsCollector();
    const parent = join(tmp, 'shared-player');
    const standalone = emit(input, 'one.swf', parent, diag, { externalTimelineData: true });
    expect(existsSync(join(standalone.bundleDir, 'swoof.js'))).toBe(true);

    // Reconverting with a shared player removes the movie's own copy.
    const a = emit(input, 'one.swf', parent, diag, { externalTimelineData: true, sharedPlayer: true });
    const b = emit(input, 'two.swf', parent, diag, { externalTimelineData: true, sharedPlayer: true });
    expect(a.swflibPath).toBe(join(parent, 'swoof.js'));
    expect(b.swflibPath).toBe(a.swflibPath);
    expect(existsSync(join(a.bundleDir, 'swoof.js'))).toBe(false);
    expect(readFileSync(a.htmlPath, 'utf8')).toContain('src="../swoof.js"');
    const player = readFileSync(a.swflibPath, 'utf8');
    const movieData = readFileSync(a.movieDataPath, 'utf8');
    const id = /playerId = "([0-9a-f]+)"/.exec(player)[1];
    expect(movieData).toMatch(new RegExp(`"player": ?"${id}"`));

    const split = emit(input, 'three.swf', parent, diag, { externalTimelineData: true, sharedPlayer: true, swoof: 'split' });
    expect(split.swflibPath).toBe(join(split.bundleDir, 'boot.js'));
    expect(existsSync(join(parent, 'swoof', 'builtins.js'))).toBe(true);
    expect(existsSync(join(split.bundleDir, 'swoof'))).toBe(false);
    expect(readFileSync(split.htmlPath, 'utf8')).toContain('type="module" src="boot.js"');
    const boot = readFileSync(split.swflibPath, 'utf8');
    expect(boot).toContain("import '../swoof/builtins.js'");
    expect(boot).toContain('await import("./movie-data.js")');
  });
});
