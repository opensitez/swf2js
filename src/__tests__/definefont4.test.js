import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { decode, decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { encodeBrowserFont } from '../emitter/font-encoder.js';
import { emit } from '../emitter/bundle-emitter.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function cffFixture({ includeName = true } = {}) {
  const tt = encodeBrowserFont({
    name: 'Box', version: 2, codes: [65],
    glyphs: [{ path: [['M', 0, 0], ['L', 500, 0], ['L', 500, -500], ['L', 0, -500], ['Z']] }],
    layout: { ascent: 800, descent: 224, leading: 0, advances: [600] },
  });
  // CFF 1.0 header, Name INDEX ("Box"), Top DICT pointing to CharStrings
  // at byte 23, empty String/Global Subr INDEXes, and two Type 2 charstrings.
  const cff = Buffer.from([
    1, 0, 4, 1, 0, 1, 1, 1, 4, 66, 111, 120,
    0, 1, 1, 1, 3, 162, 17, 0, 0, 0, 0,
    0, 2, 1, 1, 2, 19, 14,
    139, 139, 21, 248, 136, 139, 139, 248, 136, 252, 136, 139, 139, 252, 136, 5, 14,
  ]);
  const tables = new Map([['CFF ', cff], ['maxp', Buffer.from([0, 0, 0x50, 0, 0, 2])]]);
  for (let index = 0; index < tt.readUInt16BE(4); index++) {
    const entry = 12 + index * 16;
    const tag = tt.toString('ascii', entry, entry + 4);
    const offset = tt.readUInt32BE(entry + 8);
    if (!['glyf', 'loca', 'maxp'].includes(tag) && (includeName || tag !== 'name')) {
      tables.set(tag, Buffer.from(tt.subarray(offset, offset + tt.readUInt32BE(entry + 12))));
    }
  }
  tables.get('head').writeInt16BE(0, 50);
  tables.get('head').writeInt32BE(0, 8);
  const entries = [...tables].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const align = size => (size + 3) & ~3;
  const headerSize = 12 + entries.length * 16;
  const otf = Buffer.alloc(headerSize + entries.reduce((sum, [, bytes]) => sum + align(bytes.length), 0));
  otf.write('OTTO');
  otf.writeUInt16BE(entries.length, 4);
  otf.writeUInt16BE(128, 6);
  otf.writeUInt16BE(3, 8);
  otf.writeUInt16BE(entries.length * 16 - 128, 10);
  let offset = headerSize;
  let headOffset;
  const sumWords = bytes => {
    let sum = 0;
    for (let i = 0; i < bytes.length; i += 4) sum = (sum + bytes.readUInt32BE(i)) >>> 0;
    return sum;
  };
  for (const [index, [tag, bytes]] of entries.entries()) {
    const entry = 12 + index * 16;
    otf.write(tag, entry, 4);
    otf.writeUInt32BE(offset, entry + 8);
    otf.writeUInt32BE(bytes.length, entry + 12);
    bytes.copy(otf, offset);
    otf.writeUInt32BE(sumWords(otf.subarray(offset, offset + align(bytes.length))), entry + 4);
    if (tag === 'head') headOffset = offset;
    offset += align(bytes.length);
  }
  otf.writeUInt32BE((0xb1b0afba - sumWords(otf)) >>> 0, headOffset + 8);
  return otf;
}

function decodeFont4(flags, bytes = Buffer.alloc(0), diagnostics) {
  return decodeTag({
    code: TAG.DefineFont4,
    data: Buffer.concat([Buffer.from([0x34, 0x12, flags]), Buffer.from('Café\0'), bytes]),
  }, null, diagnostics);
}

function getFontTable(bytes, name) {
  for (let index = 0; index < bytes.readUInt16BE(4); index++) {
    const record = 12 + index * 16;
    if (bytes.toString('ascii', record, record + 4) !== name) continue;
    const offset = bytes.readUInt32BE(record + 8);
    return bytes.subarray(offset, offset + bytes.readUInt32BE(record + 12));
  }
  throw new Error(`Missing font table ${name}`);
}

function getWindowsNames(font) {
  const table = getFontTable(font, 'name');
  const storage = table.readUInt16BE(4);
  const names = new Map();
  for (let index = 0; index < table.readUInt16BE(2); index++) {
    const record = 6 + index * 12;
    if (table.readUInt16BE(record) !== 3 || table.readUInt16BE(record + 2) !== 1 || table.readUInt16BE(record + 4) !== 0x409) continue;
    const start = storage + table.readUInt16BE(record + 10);
    const text = Buffer.from(table.subarray(start, start + table.readUInt16BE(record + 8))).swap16().toString('utf16le');
    names.set(table.readUInt16BE(record + 6), text);
  }
  return names;
}

function compatibilityAbc(label, weight, posture) {
  const names = ['flash.text.engine', '', 'FontDescription', 'isFontCompatible', 'recordFontCompatibility',
    label, 'Café', weight, posture, 'TextBlock'];
  const bytes = [16, 0, 46, 0, 0, 0, 0, names.length + 1];
  for (const name of names) { const encoded = Buffer.from(name); bytes.push(encoded.length, ...encoded); }
  bytes.push(3, 0x16, 1, 0x16, 2, 0, 5, 7, 1, 3, 7, 2, 4, 7, 2, 5, 7, 1, 10);
  bytes.push(1, 0, 0, 0, 0, 0, 0, 1, 0, 0); // script initializer without traits
  const code = [
    0x5d, 3, 0x2c, 6,                    // record receiver and movie name
    0x60, 1, 0x66, 2,                    // extract FontDescription.isFontCompatible
    0x60, 1, 0x2c, 7, 0x2c, 8, 0x2c, 9, 0x46, 2, 3, // call the static method directly
    0x60, 4, 0x4f, 3, 4, 0x47,
  ];
  bytes.push(1, 0, 7, 1, 0, 0, code.length, ...code, 0, 0);
  return Uint8Array.from(bytes);
}

describe('DefineFont4', () => {
  it('decodes its UTF-8 name and passes through the complete OpenType CFF font', () => {
    const bytes = cffFixture();
    const font = decodeFont4(7, bytes);
    expect(font).toMatchObject({ type: 'Font', characterId: 0x1234, version: 4, name: 'Café', flags: 7, hasFontData: true });
    expect(encodeBrowserFont(font)).toEqual(bytes);
  });

  it('keeps device font metadata with no packaged font data', () => {
    const font = decodeFont4(2);
    expect(font).toMatchObject({ name: 'Café', flags: 2, hasFontData: false });
    expect(encodeBrowserFont(font)).toBeNull();
  });

  it('adds a missing name table for browser packaging without changing CFF bytes', () => {
    const bytes = cffFixture({ includeName: false });
    const font = decodeFont4(4, bytes);
    const packaged = encodeBrowserFont(font);
    expect(packaged.toString('ascii', 0, 4)).toBe('OTTO');
    expect(packaged.readUInt16BE(4)).toBe(bytes.readUInt16BE(4) + 1);
    const cff = fontBytes => fontBytes.subarray(fontBytes.readUInt32BE(20), fontBytes.readUInt32BE(20) + fontBytes.readUInt32BE(24));
    expect(cff(packaged)).toEqual(cff(bytes));
    expect(packaged.includes(Buffer.from('Café', 'utf16le').swap16())).toBe(true);
  });

  it.each([true, false])('carries DefineFontName metadata into a CFF font with original name table %s', includeName => {
    const bytes = cffFixture({ includeName });
    const diagnostics = new DiagnosticsCollector();
    const { symbolTable } = decode({ tags: [
      { code: TAG.DefineFontName, data: Buffer.concat([Buffer.from([0x34, 0x12]), Buffer.from('Box, Édition\0© Créateur\0')]) },
      { code: TAG.DefineFont4, data: Buffer.concat([Buffer.from([0x34, 0x12, 4]), Buffer.from('Café\0'), bytes]) },
    ] }, diagnostics);
    const font = symbolTable.get(0x1234);
    expect(diagnostics.all()).toEqual([]);
    expect(font).toMatchObject({ name: 'Café', fullName: 'Box, Édition', copyright: '© Créateur' });
    const packaged = encodeBrowserFont(font);
    const names = getWindowsNames(packaged);
    expect(names.size).toBe(6);
    expect(names.get(0)).toBe('© Créateur');
    expect(names.get(1)).toBe(includeName ? 'Box' : 'Café');
    expect(names.get(4)).toBe('Box, Édition');
    expect(getFontTable(packaged, 'CFF ')).toEqual(getFontTable(bytes, 'CFF '));
  });

  it('keeps an optional truncated font name tag from corrupting a valid font', () => {
    const diagnostics = new DiagnosticsCollector();
    const tag = decodeTag({ code: TAG.DefineFontName, data: Buffer.from([0x34, 0x12, 65, 0, 66]) }, null, diagnostics);
    expect(tag.fullName).toBeUndefined();
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()[0].message).toContain('Truncated DefineFontName');
  });

  it('excludes truncated tables and out-of-range Unicode cmap offsets', () => {
    const bytes = cffFixture();
    const warn = vi.fn();
    expect(encodeBrowserFont(decodeFont4(4, bytes.subarray(0, 18), { warn }))).toBeNull();
    const corrupt = Buffer.from(bytes);
    const cmapOffset = corrupt.readUInt32BE(12 + 16 * 2 + 8);
    expect(corrupt.toString('ascii', 44, 48)).toBe('cmap');
    corrupt.writeUInt32BE(corrupt.length, cmapOffset + 8);
    corrupt.writeUInt32BE(corrupt.length, cmapOffset + 16);
    expect(encodeBrowserFont(decodeFont4(4, corrupt, { warn }))).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('binds compiled FontDescription compatibility to the packaged fonts of each movie', async () => {
    const output = mkdtempSync(join(tmpdir(), 'swoof-font-lookup-'));
    try {
      const header = { version: 10, frameSize: { xMin: 0, xMax: 200, yMin: 0, yMax: 200 }, frameRate: 24, frameCount: 1 };
      const diagnostics = new DiagnosticsCollector();
      const fontBytes = cffFixture({ includeName: false });
      function fixture(label, styleFlags, weight, posture, deferAvm2Initializers) {
        const font = decodeFont4(4 | styleFlags, fontBytes);
        const symbolTable = new SymbolTable();
        symbolTable.set(font.characterId, font);
        const tags = [{ type: 'DoABC', abcData: compatibilityAbc(label, weight, posture) }, { type: 'ShowFrame' }];
        const actionScript = transpileActionScript(tags, diagnostics, { sharedAvm2Runtime: true, deferAvm2Initializers });
        return { header, tags, symbolTable, actionScript };
      }
      const root = fixture('root', 0, 'normal', 'normal', false);
      const child = fixture('child', 3, 'bold', 'italic', true);
      const bytes = [0x46, 0x57, 0x53, 10, 8, 0, 0, 0];
      const bundle = emit({ ...root, embeddedSwfs: [{ ...child, characterId: 5,
        bytes: Uint8Array.from(bytes), embeddedSwfs: [] }] }, 'fonts.swf', output, diagnostics);
      expect(diagnostics.all()).toEqual([]);
      const queries = new Map();
      const faces = new Set();
      let boot;
      const measure = { measureText() { return { width: this.font.includes('swoof-') ? 17 : 5 }; } };
      const sandbox = {
        atob, setTimeout, clearTimeout, requestAnimationFrame() { return 1; },
        addEventListener(type, handler) { if (type === 'load') boot = handler; }, removeEventListener() {},
        recordFontCompatibility(label, query, directResult, Block) { queries.set(label, { query, directResult, Block }); },
        FontFace: class {
          constructor(family, bytes, descriptors) { Object.assign(this, { family, bytes, descriptors }); }
          load() { return Promise.resolve(this); }
        },
        document: {
          fonts: { add(face) { faces.add(face); } },
          getElementById() { return null; },
          createElement(tag) { return tag === 'script' ? { remove() {} } : { getContext: () => measure }; },
          head: { appendChild(script) {
            sandbox.document.currentScript = script;
            try { runInContext(readFileSync(join(bundle.bundleDir, script.src), 'utf8'), context); }
            finally { sandbox.document.currentScript = null; }
            script.onload();
          } },
        },
      };
      sandbox.window = sandbox;
      const context = createContext(sandbox);
      for (const path of [bundle.swflibPath, bundle.jsPath]) runInContext(readFileSync(path, 'utf8'), context);
      expect(queries.get('root').directResult).toBe(true); // root ABC runs before FontFace loading
      expect(sandbox.__swoof.fontLookup.findCffFont('Café', 'normal', 'normal')).toMatchObject({
        id: 0x1234, fontVersion: 4, fontName: 'Café', family: expect.stringMatching(/^swoof-/),
      });
      const engine = sandbox.flash.text.engine;
      function newBlock(Block, weight, posture, fontLookup = 'embeddedCFF') {
        const description = new engine.FontDescription('Missing, Café', weight, posture, fontLookup);
        return new Block(new engine.TextElement('A', new engine.ElementFormat(description)));
      }
      const rootBlock = newBlock(queries.get('root').Block, 'normal', 'normal');
      const before = rootBlock.createTextLine();
      expect(before.textWidth).toBe(5);
      boot();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(rootBlock.recreateTextLine(before).textWidth).toBe(17);
      await runInContext(`new Promise((resolve, reject) => {
        const loader = new Loader();
        loader.contentLoaderInfo.addEventListener('complete', resolve);
        loader.contentLoaderInfo.addEventListener('ioError', event => reject(new Error(event.text)));
        loader.loadBytes(Uint8Array.of(${bytes.join(',')}));
      })`, context);
      expect(queries.get('child').directResult).toBe(true);
      const { query: rootQuery } = queries.get('root');
      const { query: childQuery } = queries.get('child');
      expect(rootQuery('Café', 'normal', 'normal')).toBe(true);
      expect(rootQuery('Café', 'bold', 'italic')).toBe(false);
      expect(childQuery('Café', 'bold', 'italic')).toBe(true);
      expect(childQuery('Café', 'normal', 'normal')).toBe(false);
      expect(childQuery('Café', 'bold', 'normal')).toBe(false);
      const ChildBlock = queries.get('child').Block;
      const childLine = newBlock(ChildBlock, 'bold', 'italic').createTextLine();
      expect(childLine.textWidth).toBe(17);
      expect(newBlock(ChildBlock, 'normal', 'normal').createTextLine().textWidth).toBe(5);
      expect(newBlock(ChildBlock, 'bold', 'italic', 'device').createTextLine().textWidth).toBe(5);
      const styles = [];
      const canvas = new Proxy({ globalAlpha: 1, fillText() { styles.push(this.font); } },
        { get: (target, key) => key in target ? target[key] : () => {} });
      sandbox.__swoof_swflib.renderDisplayTree(canvas, childLine, 0);
      const childFace = [...faces].find(face => face.descriptors.style === 'italic');
      expect(styles).toEqual([`italic bold 12px "${childFace.family}","Missing","Café"`]);
      expect(rootQuery('café', 'normal', 'normal')).toBe(false);
      expect(() => childQuery('Café', 'semibold', 'italic')).toThrow(/Invalid FontWeight/);
      const lookup = sandbox.__swoof_swflib.createMovieFontLookup([
        { id: 7, type: 'font', fontVersion: 3, fontName: 'Café', family: 'legacy' },
      ]);
      expect(lookup.isFontCompatible('Café', 'normal', 'normal')).toBe(false);
      expect(sandbox.FontDescription.isFontCompatible('Café', 'normal', 'normal')).toBe(true);
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  });
});
