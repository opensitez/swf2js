import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runInNewContext } from 'node:vm';
import * as acorn from 'acorn';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { decodeGlyphShape } from '../decoder/shape-decoder.js';
import { encodeBrowserFont } from '../emitter/font-encoder.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine, serializeTimelineData, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

const corpus = ['archive/Swf/bubble-tanks-2.swf', 'archive/Swf/age-of-war.swf', 'archive/Swf/plazma-burst-2.swf'];

function packBits(bits) {
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).padEnd(8, '0'), 2));
  return bytes;
}

function tinyGlyph() {
  const edges = ['11000010100', '11000011101', '11000010011'];
  return new Uint8Array([0x10, ...packBits('000011' + '0000100' + '1' + edges.join('') + '000000')]);
}

describe('embedded font outline text', () => {
  it('paints the UTF-8 block character from the original Plazma Burst 2 status field', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/plazma-burst-2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const id = 1198;
    const label = '_subj.Main█';
    const edit = symbolTable.get(id);
    expect(edit.initialText).toContain(label);
    const font = symbolTable.get(edit.fontId);
    expect(font.codes).toContain(0x2588);

    const selected = new SymbolTable();
    selected.set(id, edit);
    selected.set(edit.fontId, font);
    const engine = generateTimelineEngine(buildDisplayList([], selected), {});
    const draw = runInNewContext(`${SWFLIB_SOURCE}\n${engine}\ndrawCharacter;`, {
      Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} },
    });
    let outlines = 0;
    const deviceText = [];
    const ctx = {
      globalAlpha: 1, save() {}, restore() {}, setTransform() {}, translate() {}, scale() {},
      beginPath() {}, rect() {}, clip() {},
      fill() { outlines++; },
      fillText(text) { deviceText.push(text); },
    };
    draw(ctx, id, { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, 0);
    expect(outlines).toBe(label.length);
    expect(deviceText).toEqual([]);
  });

  it.each([[5, [0xe9]], [6, [0xc3, 0xa9]]])('decodes initial authored text according to SWF %i', (version, bytes) => {
    const { symbolTable } = decode({ header: { version }, tags: [
      // Character ID, empty bounds, HasText, empty variable name, then the terminated initial text.
      { code: TAG.DefineEditText, data: Uint8Array.of(1, 0, 0, 0x80, 0, 0, ...bytes, 0) },
    ] });
    expect(symbolTable.get(1).initialText).toBe('é');
  });

  it('preserves UTF-8 font names from Grow Tower through its text field and packaged font', async () => {
    const { doc } = await parse(readFileSync('archive/Swf/grow-tower.swf'));
    const { tags, symbolTable } = decode(doc);
    const { characters } = buildDisplayList(tags, symbolTable);
    const japanese = 'ヒラギノ角ゴ8等幅';

    expect(symbolTable.get(53).name).toBe(japanese);
    expect(characters[54].font).toBe(japanese);
    expect(encodeBrowserFont(symbolTable.get(53)).includes(Buffer.from(japanese, 'utf16le').swap16())).toBe(true);
  });

  it('retains the authored Age of War full name and copyright in its TrueType font', async () => {
    const { doc } = await parse(readFileSync('archive/Swf/age-of-war.swf'));
    const { symbolTable } = decode(doc);
    const font = symbolTable.get(197);
    expect(font).toMatchObject({ name: 'Arial_12pt_st', fullName: 'Arial Bold', copyright: expect.stringContaining('©') });
    const packaged = encodeBrowserFont(font);
    for (const value of [font.name, font.fullName, font.copyright]) {
      expect(packaged.includes(Buffer.from(value, 'utf16le').swap16())).toBe(true);
    }
  });

  it.each([
    [6, TAG.DefineFontInfo, [0xc3, 0xa9], 0x01, 'é'],
    [6, TAG.DefineFontInfo2, [0xe6, 0x98, 0x8e], 0x01, '明'],
    [5, TAG.DefineFontInfo, [0x83, 0x65, 0x83, 0x58, 0x83, 0x67], 0x11, 'テスト'],
    [5, TAG.DefineFontInfo, [0x80], 0x09, '€'],
  ])('decodes SWF %i supplementary font names with the authored encoding', (version, code, name, flags, expected) => {
    const language = code === TAG.DefineFontInfo2 ? [2] : [];
    const { symbolTable } = decode({ header: { version }, tags: [
      { code: TAG.DefineFont, data: Uint8Array.of(1, 0, 2, 0, ...tinyGlyph()) },
      { code, data: Uint8Array.of(1, 0, name.length, ...name, flags, ...language, 65, 0) },
    ] });

    expect(symbolTable.get(1)).toMatchObject({ name: expected, codes: [65] });
  });

  it('associates Font3 alignment zones with their glyphs in source order', () => {
    const glyph = tinyGlyph();
    const offsets = [6, 6 + glyph.length, 6 + 2 * glyph.length].flatMap(offset => [offset, 0]);
    const font = { code: TAG.DefineFont3, data: Uint8Array.of(1, 0, 4, 0, 0, 2, 0, ...offsets, ...glyph, ...glyph, 65, 0, 66, 0) };
    const zoneHeader = [1, 0, 0x80];
    const firstGlyph = [2, 0, 0x40, 0, 0x3c, 0, 0xc1, 0, 2, 0x03];
    const secondGlyph = [2, 0, 0, 0, 0, 0, 0x80, 0, 0, 0x02];
    const zones = { code: TAG.DefineFontAlignZones, data: Uint8Array.of(...zoneHeader, ...firstGlyph, ...secondGlyph) };
    const diagnostics = new DiagnosticsCollector();
    const { tags, symbolTable } = decode({ tags: [zones, font] }, diagnostics);
    const alignment = symbolTable.get(1).alignmentZones;
    expect(alignment).toBe(tags[0].alignmentZones);
    expect(alignment).toEqual({ csmTableHint: 2, records: [
      { data: [{ coordinate: 1, range: 0.5 }, { coordinate: -1.25, range: 2 ** -16 }], maskX: true, maskY: true },
      { data: [{ coordinate: 0, range: 0 }, { coordinate: -0, range: 0 }], maskX: false, maskY: true },
    ] });
    expect(buildDisplayList(tags, symbolTable).characters[1].alignmentZones).toBeUndefined();
    expect(diagnostics.all()).toEqual([]);

    for (const [badZoneData, message] of [
      [[...zoneHeader, ...firstGlyph.slice(0, -1)], 'Invalid DefineFontAlignZones record'],
      [[...zoneHeader, ...firstGlyph], 'record count does not match'],
    ]) {
      const badDiagnostics = new DiagnosticsCollector();
      const { symbolTable: badSymbols } = decode({ tags: [font, { ...zones, data: Uint8Array.from(badZoneData) }] }, badDiagnostics);
      expect(badSymbols.get(1).alignmentZones).toBeUndefined();
      expect(badDiagnostics.errors()).toHaveLength(0);
      expect(badDiagnostics.warnings()[0].message).toContain(message);
    }
  });

  it('links CSM rendering settings to both static-text tags and EditText', () => {
    function settings(id, mode, fit, thickness, sharpness) {
      const data = new Uint8Array(12);
      const view = new DataView(data.buffer);
      view.setUint16(0, id, true);
      view.setUint8(2, (mode << 6) | (fit << 3));
      view.setFloat32(3, thickness, true);
      view.setFloat32(7, sharpness, true);
      return { code: TAG.CSMTextSettings, data };
    }
    const truncated = settings(3, 1, 0, 2, 2).data.subarray(0, 11);
    const diagnostics = new DiagnosticsCollector();
    const { tags, symbolTable } = decode({ tags: [
      { code: TAG.DefineText, data: Uint8Array.of(1, 0, 0, 0, 0, 0, 0) },
      settings(1, 1, 2, 0.75, -0.25),
      { code: TAG.DefineText2, data: Uint8Array.of(2, 0, 0, 0, 0, 0, 0) },
      settings(2, 0, 0, 0, 0),
      { code: TAG.DefineEditText, data: Uint8Array.of(3, 0, 0, 0, 0, 0) },
      settings(3, 1, 1, -0.5, 0.125),
      { code: TAG.CSMTextSettings, data: truncated },
      settings(3, 1, 2, NaN, 0),
    ] }, diagnostics);
    const entries = [tags[1], tags[3], tags[5]];
    expect(entries.map(tag => [tag.type, tag.textId, tag.csmTextSettings])).toEqual([
      ['CSMTextSettings', 1, { useFlashType: 1, gridFit: 2, thickness: 0.75, sharpness: -0.25 }],
      ['CSMTextSettings', 2, { useFlashType: 0, gridFit: 0, thickness: 0, sharpness: 0 }],
      ['CSMTextSettings', 3, { useFlashType: 1, gridFit: 1, thickness: -0.5, sharpness: 0.125 }],
    ]);
    const displayList = buildDisplayList(tags, symbolTable);
    const serialized = JSON.parse(serializeTimelineData(displayList, {}).characters);
    for (const { textId, csmTextSettings } of entries) {
      expect(symbolTable.get(textId).csmTextSettings).toBe(csmTextSettings);
      expect(displayList.characters[textId].csmTextSettings).toBe(csmTextSettings);
      expect(serialized[textId].csmTextSettings).toEqual(csmTextSettings);
    }
    expect(diagnostics.errors()).toEqual([]);
    expect(diagnostics.warnings().map(warning => warning.message)).toEqual([
      'Truncated CSMTextSettings record', 'Invalid CSMTextSettings thickness or sharpness',
    ]);
  });

  it('decodes a DefineFont v1 glyph outline and its supplementary character mapping', () => {
    const glyph = tinyGlyph();
    const fontData = new Uint8Array([1, 0, 2, 0, ...glyph]);
    const fontInfoData = new Uint8Array([1, 0, 4, 84, 101, 115, 116, 1, 65, 0]);
    const { symbolTable } = decode({ tags: [
      { code: TAG.DefineFont, offset: 0, data: fontData },
      { code: TAG.DefineFontInfo, offset: fontData.length, data: fontInfoData },
    ] });
    const font = symbolTable.get(1);

    expect(font.codes).toEqual([65]);
    expect(font.name).toBe('Test');
    expect(font.glyphs[0].path[0][0]).toBe('M');
    expect(decodeGlyphShape(glyph).path.length).toBeGreaterThan(3);
  });

  it('allows empty whitespace outlines and falls back when a visible glyph outline is missing', () => {
    const symbols = new SymbolTable();
    symbols.set(1, { type: 'Font', characterId: 1, version: 2, name: 'Test', codes: [65, 32, 66], glyphs: [
      { path: [['M', 0, 0], ['L', 100, 0], ['Z']] }, null, null,
    ] });
    symbols.set(2, { type: 'Text', characterId: 2, bounds: { xMin: 0, yMin: 0, xMax: 1000, yMax: 300 }, matrix: null, records: [
      { fontId: 1, fontHeight: 240, x: 0, y: 0, color: '#fff', glyphs: [
        { glyphIndex: 0, advance: 100 }, { glyphIndex: 1, advance: 100 },
      ] },
    ] });
    symbols.set(3, { type: 'Text', characterId: 3, bounds: { xMin: 0, yMin: 0, xMax: 1000, yMax: 300 }, matrix: null, records: [
      { fontId: 1, fontHeight: 240, x: 0, y: 0, color: '#fff', glyphs: [{ glyphIndex: 2, advance: 100 }] },
    ] });
    const { characters } = buildDisplayList([], symbols);

    expect(characters['2'].outlineGlyphRuns[0].glyphs.map((glyph) => glyph.text)).toEqual(['A', ' ']);
    expect(characters['3'].outlineGlyphRuns).toBeUndefined();
    expect(characters['3'].text).toBe('B');
  });

  it('decodes layout and paints dynamic Font3 text using the embedded advances and kerning', () => {
    const glyph = tinyGlyph();
    const u16 = value => [value & 255, (value >> 8) & 255];
    const fontData = Uint8Array.of(1, 0, 0x84, 0, 4, ...Buffer.from('Test'), ...u16(2),
      ...u16(6), ...u16(6 + glyph.length), ...u16(6 + 2 * glyph.length), ...glyph, ...glyph, ...u16(65), ...u16(66),
      ...u16(16384), ...u16(4096), ...u16(-32), ...u16(10240), ...u16(33792), 0, 0,
      ...u16(1), ...u16(65), ...u16(66), ...u16(-1024));
    const fontClass = Buffer.from('fixture.Embedded\0');
    const b11 = value => value.toString(2).padStart(11, '0');
    const rect = packBits('01011' + b11(0) + b11(1000) + b11(0) + b11(600));
    const editText = Uint8Array.of(2, 0, ...rect, 0x8c, 0xa3, ...fontClass, ...u16(400), 255, 255, 255, 255,
      0, ...u16(0), ...u16(0), ...u16(-20), ...u16(0), 0, ...Buffer.from('<font kerning="1">AB</font>\0'));
    const { tags, symbolTable } = decode({ tags: [
      { code: TAG.DefineFont3, offset: 0, data: fontData },
      { code: TAG.DefineEditText, offset: 0, data: editText },
      { code: TAG.SymbolClass, offset: 0, data: Uint8Array.of(1, 0, 1, 0, ...fontClass) },
    ] });
    expect(symbolTable.get(1).layout).toEqual({ ascent: 16384, descent: 4096, leading: -32,
      advances: [10240, 33792], kerning: [[65, 66, -1024]] });
    expect(symbolTable.get(2)).toMatchObject({ fontClass: 'fixture.Embedded', fontHeight: 400, indent: -20 });
    const displayList = buildDisplayList(tags, symbolTable);
    const engine = generateTimelineEngine(displayList, {});
    const { draw, font, TextField } = runInNewContext(`${SWFLIB_SOURCE}\n${engine}\n({ draw: drawCharacter,
      font: CHARACTERS[1], TextField: __swoof_swflib.builtins.TextField });`, {
      Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} },
    });
    const vectorOrigins = [], scales = [], fallback = [];
    let position;
    const ctx = {
      globalAlpha: 1, save() {}, restore() {}, setTransform() {}, beginPath() {}, rect() {}, clip() {},
      translate(x, y) { position = [x, y]; }, scale(x, y) { scales.push([x, y]); },
      fill() { vectorOrigins.push(position); }, fillText(text) { fallback.push(text); },
    };
    draw(ctx, 2, { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, 0);
    expect(vectorOrigins).toEqual([[-1, 16], [8, 16]]);
    expect(scales).toEqual([[1 / 1024, 1 / 1024], [1 / 1024, 1 / 1024]]);
    expect(fallback).toEqual([]);
    const text = new TextField();
    text._swoofEmbeddedFont = font;
    text.embedFonts = true;
    Object.assign(text.defaultTextFormat, { font: 'Test', size: 20, kerning: true });
    text.text = 'AB';
    expect(text.textWidth).toBe(42);
    expect(text.getCharBoundaries(1)).toMatchObject({ x: 9, width: 33, height: 20 });
    text.htmlText = '<font kerning="1">AB</font><font kerning="0">AB</font>';
    expect(text.textWidth).toBe(85);
    expect(text.getCharBoundaries(3)).toMatchObject({ x: 52, width: 33 });
    text.htmlText = '<font face="Arial">AB</font>';
    expect(text.textWidth).toBe(20);
  });

  it('fits read-only unwrapped DefineEditText paint when the SWF 6 AutoSize flag is set', () => {
    const b11 = value => value.toString(2).padStart(11, '0');
    const rect = packBits('01011' + b11(40) + b11(440) + b11(60) + b11(460));
    const editTag = (id, lowFlags, highFlags) => ({
      code: TAG.DefineEditText,
      data: Uint8Array.of(id, 0, ...rect, lowFlags | 0x80, highFlags | 0x08, 0, ...Buffer.from('short\0')),
    });
    const { tags, symbolTable } = decode({ tags: [
      editTag(1, 0x08, 0x40), // ReadOnly, AutoSize
      editTag(2, 0x08, 0), // fixed read-only field
      editTag(3, 0x68, 0x40), // ReadOnly, WordWrap, Multiline, AutoSize
      editTag(4, 0, 0x40), // editable AutoSize field
    ] });
    expect(symbolTable.get(1).autoSize).toBe(true);
    const displayList = buildDisplayList(tags, symbolTable, null, { swfVersion: 6 });
    expect(displayList.characters[1]).toMatchObject({ autoSize: true, bounds: { x: 2, y: 3, w: 20, h: 20 } });
    const olderDisplayList = buildDisplayList(tags, symbolTable, null, { swfVersion: 5 });
    expect(olderDisplayList.characters[1].autoSize).toBeUndefined();

    const engine = generateTimelineEngine(displayList, {});
    const draw = runInNewContext(`${SWFLIB_SOURCE}\n${engine}\ndrawCharacter;`);
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    function paint(id, clip = null, forceCanvas = false) {
      const result = { clips: [], borders: [], translations: [] };
      const ctx = {
        globalAlpha: 1, save() {}, restore() {}, setTransform() {}, beginPath() {}, clip() {}, fillText() {},
        measureText: value => ({ width: value.length * 7, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2 }),
        rect(...values) { result.clips.push(values); },
        strokeRect(...values) { result.borders.push(values); },
        translate(...values) { result.translations.push(values); },
      };
      draw(ctx, id, matrix, 0, '', undefined, undefined, clip, null, null, forceCanvas);
      return result;
    }
    expect(paint(1)).toEqual({
      clips: [[0, 0, 35, 10]], borders: [[0.5, 0.5, 34, 9]], translations: [[2, 3]],
    });
    expect(paint(1, { text: 'A' }).clips).toEqual([[0, 0, 7, 10]]);
    expect(paint(2).clips).toEqual([[0, 0, 20, 20]]);
    expect(paint(3).clips).toEqual([[0, 0, 20, 20]]);
    expect(paint(4, null, true).clips).toEqual([[0, 0, 20, 20]]);
  });

  it('paints the alternate embedded face in Plazma Burst 2’s authored credits links', async () => {
    const diagnostics = new DiagnosticsCollector();
    const { doc } = await parse(readFileSync('archive/Swf/plazma-burst-2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const symbols = new SymbolTable();
    for (const id of [10, 1072, 1279]) symbols.set(id, symbolTable.get(id));
    const displayList = buildDisplayList([], symbols);
    expect(displayList.characters[1279]).toMatchObject({ outlineFontId: 1072, font: 'DejaVu Sans Mono' });
    expect(displayList.characters[10].name).toBe('EuropeExt');

    const engine = generateTimelineEngine(displayList, {});
    const draw = runInNewContext(`${SWFLIB_SOURCE}\n${engine}\ndrawCharacter;`, {
      Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} },
    });
    const vectorFontSizes = [], fallback = [];
    const ctx = {
      globalAlpha: 1, save() {}, restore() {}, setTransform() {}, translate() {},
      beginPath() {}, rect() {}, clip() {}, fill() {}, fillRect() {},
      scale(x) { vectorFontSizes.push(x * 20480); },
      fillText(text) { fallback.push(text); },
    };
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    draw(ctx, 1279, matrix, 0);
    expect(vectorFontSizes.filter(size => size === 28)).toHaveLength('Coolbuddy.comwww.PlazmaBurst2.com'.length);
    expect(vectorFontSizes).toContain(12);
    expect(fallback).not.toContain('Coolbuddy.com');
    expect(fallback).not.toContain('www.PlazmaBurst2.com');
  });

  it('uses the regular and bold Arial outlines in Bubble Tanks 2’s authored credits', async () => {
    const { doc } = await parse(readFileSync('archive/Swf/bubble-tanks-2.swf'));
    const { symbolTable } = decode(doc, new DiagnosticsCollector());
    const symbols = new SymbolTable();
    for (const id of [385, 408, 437]) symbols.set(id, symbolTable.get(id));
    const displayList = buildDisplayList([], symbols);
    expect(displayList.characters[437].outlineFontId).toBe(408);

    const engine = generateTimelineEngine(displayList, {});
    const draw = runInNewContext(`${SWFLIB_SOURCE}\n${engine}\ndrawCharacter;`, {
      Path2D: class {
        moveTo(x, y) { this.firstPoint ??= [x, y]; }
        lineTo() {} quadraticCurveTo() {} closePath() {}
      },
    });
    const glyphs = [];
    let size;
    const ctx = {
      globalAlpha: 1, save() {}, restore() {}, setTransform() {}, translate() {},
      beginPath() {}, rect() {}, clip() {}, fillRect() {}, fillText() {},
      scale(x) { size = x * 20480; },
      fill(path) { glyphs.push({ size, firstPoint: path.firstPoint }); },
    };
    const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    draw(ctx, 437, identity, 0);
    expect(glyphs.find(glyph => glyph.size === 21)?.firstPoint).toEqual([1500, -14660]); // Bold H.
    expect(glyphs.find(glyph => glyph.size === 14)?.firstPoint).toEqual([1350, -14660]); // Regular h.

    glyphs.length = 0;
    draw(ctx, 437, identity, 0, '', undefined, undefined, { text: 'h', htmlText: 'h' });
    expect(glyphs[0]?.firstPoint).toEqual([4270, -9270]); // The linked bold face remains the plain-text default.
  });

  it('applies the authored letter spacing to Bubble Tanks 2’s enemy name outlines', async () => {
    const { doc } = await parse(readFileSync('archive/Swf/bubble-tanks-2.swf'));
    const { symbolTable } = decode(doc, new DiagnosticsCollector());
    const symbols = new SymbolTable();
    for (const id of [385, 476, 491]) symbols.set(id, symbolTable.get(id));
    const displayList = buildDisplayList([], symbols);
    expect(displayList.characters[476].text).toContain('letterSpacing="1.000000"');
    for (const id of [476, 491]) {
      expect(displayList.characters[id].csmTextSettings).toEqual({ useFlashType: 1, gridFit: 1, thickness: 0, sharpness: 0 });
    }
    const draw = runInNewContext(`${SWFLIB_SOURCE}\n${generateTimelineEngine(displayList, {})}\ndrawCharacter;`, {
      Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} },
    });
    const glyphXs = [];
    let x;
    const ctx = {
      globalAlpha: 1, save() {}, restore() {}, setTransform() {}, scale() {},
      beginPath() {}, rect() {}, clip() {}, translate(glyphX) { x = glyphX; },
      fill() { glyphXs.push(x); },
    };
    draw(ctx, 476, { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, 0);
    const font = symbols.get(385);
    const glyphAdvance = char => font.layout.advances[font.codes.indexOf(char.charCodeAt(0))] * 12 / 20480;
    expect(glyphXs[1] - glyphXs[0]).toBeCloseTo(glyphAdvance('e') + 1);
    expect(glyphXs[5] - glyphXs[4]).toBeCloseTo(glyphAdvance('y') + glyphAdvance(' ') + 2);
  });

  it('decodes usable glyph outlines and attaches them to static text runs in the corpus', async () => {
    for (const [index, file] of corpus.entries()) {
      const bytes = new Uint8Array(readFileSync(file));
      const { doc } = await parse(bytes);
      const { tags, symbolTable } = decode(doc);
      const { characters } = buildDisplayList(tags, symbolTable);
      const fonts = Object.values(characters).filter((character) => character.type === 'font');
      const outlinedFonts = fonts.filter((font) => font.glyphs?.some((glyph) => glyph?.path?.length));
      const staticText = Object.values(characters).filter((character) => character.kind === 'static');
      const outlinedText = staticText.filter((character) => character.outlineGlyphRuns?.length);
      const alignmentTags = tags.filter(tag => tag.code === TAG.DefineFontAlignZones);
      expect(alignmentTags.length, file).toBe([7, 10, 10][index]);
      for (const tag of alignmentTags) {
        const font = symbolTable.get(tag.fontId);
        expect(font.alignmentZones, file).toBe(tag.alignmentZones);
        expect(font.alignmentZones.records, file).toHaveLength(font.glyphs.length);
      }

      expect(outlinedFonts.length, file).toBeGreaterThan(0);
      expect(outlinedText.length, file).toBeGreaterThan(0);
      for (const text of outlinedText) {
        for (const run of text.outlineGlyphRuns) {
          const font = characters[String(run.fontId)];
          expect(font?.glyphs).toBeDefined();
          expect(run.glyphs.every((entry) => font.glyphs[entry.glyphIndex]?.path?.length || /^\s+$/u.test(entry.text || '')), file).toBe(true);
        }
      }
      expect(staticText.length, file).toBeGreaterThanOrEqual(outlinedText.length);
    }
  });

  it.each([
    ['archive/flasharchive/PC Breakdown.swf', 284, 287, '0', 'Arial'],
    ['archive/flasharchive/Super Mario Flash.swf', 11, 144, 'Mario', 'Courier New TUR'],
  ])('uses the linked device-font style in %s', async (file, fontId, textId, text, family) => {
    const { doc } = await parse(readFileSync(file));
    const { symbolTable } = decode(doc, new DiagnosticsCollector());
    const symbols = new SymbolTable();
    for (const id of [fontId, textId]) symbols.set(id, symbolTable.get(id));
    const engine = generateTimelineEngine(buildDisplayList([], symbols), {});
    const draw = runInNewContext(`${SWFLIB_SOURCE}\n${engine}\ndrawCharacter;`);
    const draws = [];
    const ctx = {
      globalAlpha: 1, save() {}, restore() {}, setTransform() {}, translate() {},
      beginPath() {}, rect() {}, clip() {}, fillRect() {}, strokeRect() {},
      fillText(value) { draws.push([value, this.font]); },
    };
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    const clip = { _swoofAvm1TextField: true, type: 'dynamic' };
    draw(ctx, textId, matrix, 0, '', undefined, undefined, clip);
    expect(draws).toEqual([[text, `bold 14px "${family}"`]]);

    draws.length = 0;
    clip.htmlText = '<i>' + text + '</i>';
    draw(ctx, textId, matrix, 0, '', undefined, undefined, clip);
    expect(draws).toEqual([[text, `italic bold 14px "${family}"`]]);
  });

  it.each([
    ['archive/flasharchive/PC Breakdown.swf', 287, false, 14],
    ['archive/Swf/raze-3.swf', 3668, true, 15],
  ])('uses the live Canvas size for authored %s EditText %i', async (file, textId, masked, authoredSize) => {
    const { doc, diagnostics } = await parse(readFileSync(file));
    const { symbolTable } = decode(doc, diagnostics);
    const edit = symbolTable.get(textId);
    const symbols = new SymbolTable();
    for (const id of [edit.fontId, textId]) symbols.set(id, symbolTable.get(id));
    const displayList = buildDisplayList([], symbols);
    const engine = generateTimelineEngine(displayList, {});
    const { draw, TextField } = runInNewContext(`${SWFLIB_SOURCE}\n${engine}\n
      ({ draw: drawCharacter, TextField: __swoof_swflib.builtins.TextField });`, {
      Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} },
    });
    const clip = new TextField();
    clip.type = masked ? 'input' : 'dynamic';
    clip.embedFonts = edit.useOutlines;
    clip.text = edit.initialText;
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    const units = symbolTable.get(edit.fontId).version === 3 ? 20480 : 1024;
    function renderedSize() {
      const device = [], outlines = [];
      const ctx = {
        globalAlpha: 1, save() {}, restore() {}, setTransform() {}, translate() {},
        beginPath() {}, rect() {}, clip() {}, fill() {},
        measureText: value => ({ width: value.length * 6 }),
        fillText() { device.push(parseFloat(/([\d.]+)px/.exec(this.font)?.[1])); },
        scale(value) { outlines.push(value * units); },
      };
      draw(ctx, textId, matrix, 0, '', undefined, undefined, clip, null, null, masked);
      expect(masked ? device : outlines).toEqual([]);
      return (masked ? outlines : device)[0];
    }
    expect(renderedSize()).toBeCloseTo(authoredSize);
    clip.setTextFormat({ size: 18 });
    expect(renderedSize()).toBeCloseTo(18);
    clip.htmlText = '<font size="20">' + edit.initialText + '</font>';
    expect(renderedSize()).toBeCloseTo(20);
    clip.text = edit.initialText;
    clip.setTextFormat({ size: Infinity });
    expect(renderedSize()).toBeCloseTo(authoredSize);
  });

  it('retains the authored Nv2 credits link color and applies its rollover format', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const textId = 71;
    const edit = symbolTable.get(textId);
    const symbols = new SymbolTable();
    for (const id of [edit.fontId, textId]) symbols.set(id, symbolTable.get(id));
    expect(edit).toMatchObject({ readOnly: true, html: true, useOutlines: true });
    expect(edit.initialText).toMatch(/<font\b[^>]*color="#000000"[^>]*><a\b/i);
    const engine = generateTimelineEngine(buildDisplayList([], symbols), {});
    const { draw, TextField } = runInNewContext(`${SWFLIB_SOURCE}\n${engine}\n
      ({ draw: drawCharacter, TextField: __swoof_swflib.builtins.TextField });`, {
      Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} },
    });
    const clip = new TextField();
    clip.embedFonts = true;
    clip.htmlText = edit.initialText;
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    function paintColors() {
      const colors = new Set();
      const ctx = {
        globalAlpha: 1, save() {}, restore() {}, setTransform() {}, translate() {}, scale() {},
        beginPath() {}, rect() {}, clip() {}, fillRect() {}, fillText() {},
        fill() { colors.add(this.fillStyle); },
      };
      draw(ctx, textId, matrix, 0, '', undefined, undefined, clip);
      return Array.from(colors);
    }
    expect(paintColors()).toEqual(['#000000']);

    // Nv2 TextLink's authored rollover and rollout handlers set these colors.
    const format = clip.getTextFormat();
    format.color = 0x990000;
    clip.setTextFormat(format);
    expect(paintColors()).toEqual(['#990000']);
    format.color = 0;
    clip.setTextFormat(format);
    expect(paintColors()).toEqual(['#000000']);

    clip.htmlText = edit.initialText;
    expect(paintColors()).toEqual(['#000000']);
    format.color = 0x990000;
    clip.setTextFormat(format, 0, 1);
    expect(paintColors()).toEqual(['#000000']);
  });

  it('paints the original Strike Force Heroes HUD feed with per-segment colors', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/strike-force-heroes-1.swf'));
    const { tags, symbolTable } = decode(doc, diagnostics);
    const textId = 1463;
    const edit = symbolTable.get(textId);
    const symbols = new SymbolTable();
    for (const id of [edit.fontId, textId]) symbols.set(id, symbolTable.get(id));
    const engine = generateTimelineEngine(buildDisplayList([], symbols), {});
    const { fullJs } = transpileActionScript(tags.filter(tag => tag.type === 'DoABC'), diagnostics,
      { sharedAvm2Runtime: true, deferAvm2Initializers: true });
    const { hud, field, draw } = runInNewContext(`${SWFLIB_SOURCE}\n${engine}\n${fullJs}
      const hud = Object.create(Hud.prototype);
      const field = new __swoof_swflib.builtins.TextField();
      const info = CHARACTERS[1463];
      field.defaultTextFormat.size = info.fontSize;
      field.textColor = 0xff6600;
      field.embedFonts = true;
      field.htmlText = info.text;
      hud.txt_feed = field;
      hud.__avm2ns_5_abc_659bf256_0_ns_433_txtFmt = new __swoof_swflib.builtins.TextFormat();
      // Use the message text from DefineEditText with the HUD's three-part feed record.
      const parts = field.text.match(/^(.+?)( \\[.+?\\] )(.+)$/).slice(1);
      hud.__avm2ns_5_abc_659bf256_0_ns_433_feeds = [{ txt: parts, col: [0xff6600, 0xcccccc, 0xff5050] }];
      ({ hud, field, draw: drawCharacter });
    `, {
      Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} },
    });
    hud.processFeed();
    expect(field.text).toBe('Johson [AWP.50 Cal] Richards\n');
    expect(field.defaultTextFormat.size).toBe(12);
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    function paintColors() {
      const colors = [];
      function record() { if (colors.at(-1) !== this.fillStyle) colors.push(this.fillStyle); }
      const ctx = {
        globalAlpha: 1, save() {}, restore() {}, setTransform() {}, translate() {}, scale() {},
        beginPath() {}, rect() {}, clip() {}, fillRect() {}, fillText: record, fill: record,
      };
      draw(ctx, textId, matrix, 0, '', undefined, undefined, field);
      return colors;
    }
    expect(paintColors()).toEqual(['#ff6600', '#cccccc', '#ff5050']);
    field.text = field.text;
    expect(paintColors()).toEqual(['#ff6600']);
  });

  it('uses the emitted Canvas font path for Learn to Fly credits that contain empty space glyphs', async () => {
    const { doc } = await parse(new Uint8Array(readFileSync('archive/Swf/learn-to-fly.swf')));
    const { tags, symbolTable } = decode(doc);
    const { characters } = buildDisplayList(tags, symbolTable);
    const { canPaintOutlines } = new Function(`return ${timelineHelpersSource()};`)();
    expect(characters[34].text).toBe('a game by');
    for (const id of [33, 34, 35, 262]) {
      const runs = characters[id].outlineGlyphRuns;
      expect(runs.some(run => run.glyphs.some(glyph => glyph.text === ' '))).toBe(true);
      expect(canPaintOutlines(runs, characters)).toBe(true);
    }
    expect(canPaintOutlines([{ fontId: 10, glyphs: [{ glyphIndex: 0, text: 'A' }] }], characters)).toBe(false);
  });

  it('emits Canvas outline and browser font painting with a shared text baseline', () => {
    const engine = generateTimelineEngine({ frames: [], characters: {} }, {
      frameRate: 24, frameCount: 1, stageW: 320, stageH: 240, backgroundColor: '#000',
    });
    expect(engine).toContain('drawStaticTextGlyphs(ctx, info, m)');
    expect(engine).toContain('font.version === 3 ? 20 : 1');
    expect(engine).toContain('drawShapePaths(ctx, { draws: [{ path: glyph.path, fill:');
    expect(engine).toContain("ctx.textBaseline = 'alphabetic'");
    expect(engine).toContain('el.style.fontFamily =');
    expect(() => acorn.parse(engine, { ecmaVersion: 2020 })).not.toThrow();
  });

  it('paints fallback glyphs at authored offsets even when their field bounds are tight', () => {
    const characters = { 1: {
      type: 'text', kind: 'static', bounds: { x: 12, y: 15, w: 6, h: 2 },
      matrix: { a: 1, b: 0, c: 0, d: 1, tx: 40, ty: -20 },
      fallbackGlyphRuns: [{ x: 12, y: 17, font: 'Arial', fontSize: 12, color: '#fff',
        glyphs: [{ text: 'A', advance: 120 }, { text: ' ', advance: 50 }, { text: 'B', advance: 120 }] }],
    } };
    const engine = generateTimelineEngine({ frames: [], characters }, {
      frameRate: 24, frameCount: 1, stageW: 320, stageH: 240, backgroundColor: '#000',
    });
    const draw = runInNewContext(`${engine}\ndrawCharacter`, {});
    const ink = [], matrices = [];
    const ctx = {
      save() {}, restore() {},
      setTransform(...args) { matrices.push(args); },
      fillText(text, x, y) { ink.push([text, x, y, this.textBaseline]); },
    };
    draw(ctx, 1, { a: 1, b: 0, c: 0, d: 1, tx: 20, ty: 60 }, 0);
    expect(matrices).toEqual([[1, 0, 0, 1, 3, 2]]);
    expect(ink).toEqual([['A', 12, 17, 'alphabetic'], ['B', 20.5, 17, 'alphabetic']]);
  });

  it('paints read-only variable text on Canvas from its own timeline scope', () => {
    const characters = { 1: {
      type: 'text', kind: 'edit', bounds: { x: 2, y: 3, w: 80, h: 25 },
      text: '<b>Text</b>', html: true, variableName: '_parent.message', color: '#fff',
    } };
    const engine = generateTimelineEngine({ frames: [], characters }, { frameCount: 1 });
    const scope = { root: { message: 'Wrong' } };
    const draw = runInNewContext(`${SWFLIB_SOURCE}\n${engine}\ndrawCharacter`, { window: { __swoof: scope } });
    const ink = [], matrices = [];
    const ctx = {
      save() {}, restore() {}, translate() {}, beginPath() {}, rect() {}, clip() {},
      measureText(text) { return { width: String(text).length * 8 }; },
      setTransform(...args) { matrices.push(args); },
      fillText(text) { ink.push(text); },
    };
    const matrix = { a: 0.5, b: 0.1, c: 0.2, d: 0.5, tx: 40, ty: 60 };
    draw(ctx, 1, matrix, 0, '', null, null, null, { parent: { message: 'Correct' } });
    expect(matrices).toEqual([[0.5, 0.1, 0.2, 0.5, 2, 3]]);
    expect(ink).toEqual(['Correct']);
  });
});
