import { describe, expect, it } from 'vitest';
import { encodeBrowserFont } from '../emitter/font-encoder.js';

function fixture(version = 2) {
  const scale = version === 3 ? 20 : 1;
  return {
    name: 'Fixture Quadratic',
    version,
    flags: 3,
    codes: [86, 32, 65, 0x1f600],
    glyphs: [
      { path: [['M', -16, 0], ['Q', 50, -200, 200, 0], ['L', 100, 25], ['Z']]
        .map(([op, ...coordinates]) => [op, ...coordinates.map(value => value * scale)]) },
      null,
      { path: [['M', 0, 0], ['L', 10 * scale, 0], ['L', 10 * scale, -20 * scale], ['Z']] },
      null,
    ],
    layout: {
      ascent: 820 * scale, descent: 204 * scale, leading: -5 * scale,
      advances: [300, 240, 310, 400].map(value => value * scale),
      kerning: [[65, 86, -25 * scale], [65, 66, -50 * scale]],
    },
  };
}

function checksum(input) {
  const padded = Buffer.alloc(Math.ceil(input.length / 4) * 4);
  input.copy(padded);
  let sum = 0;
  for (let offset = 0; offset < padded.length; offset += 4) sum = (sum + padded.readUInt32BE(offset)) >>> 0;
  return sum;
}

function readTables(font) {
  const tables = {};
  for (let index = 0; index < font.readUInt16BE(4); index++) {
    const record = 12 + index * 16;
    const tag = font.toString('ascii', record, record + 4);
    const offset = font.readUInt32BE(record + 8);
    const length = font.readUInt32BE(record + 12);
    expect(offset % 4).toBe(0);
    const table = font.subarray(offset, offset + length);
    const check = Buffer.from(table);
    if (tag === 'head') check.writeUInt32BE(0, 8);
    expect(checksum(check), tag).toBe(font.readUInt32BE(record + 4));
    tables[tag] = table;
  }
  return tables;
}

describe('encodeBrowserFont', () => {
  it('writes a checksummed SFNT with quadratic controls and stable blank-glyph locations', () => {
    const binary = encodeBrowserFont(fixture());
    expect(binary.readUInt32BE(0)).toBe(0x00010000);
    expect(checksum(binary)).toBe(0xb1b0afba);
    const { head, hhea, hmtx, glyf, loca, maxp, name } = readTables(binary);
    expect(head.readUInt16BE(18)).toBe(1024);
    expect(head.readInt16BE(50)).toBe(1);
    expect(maxp.readUInt16BE(4)).toBe(5);
    expect([4, 6, 8].map(offset => hhea.readInt16BE(offset))).toEqual([820, -204, -5]);
    expect([4, 8, 12, 16].map(offset => hmtx.readUInt16BE(offset))).toEqual([300, 240, 310, 400]);
    expect(hmtx.readInt16BE(6)).toBe(-16);
    expect(loca.readUInt32BE(8)).toBe(loca.readUInt32BE(12));
    expect(loca.readUInt32BE(16)).toBe(loca.readUInt32BE(20));
    const firstGlyph = glyf.subarray(loca.readUInt32BE(4), loca.readUInt32BE(8));
    expect(firstGlyph.readUInt16BE(10)).toBe(3);
    expect([...firstGlyph.subarray(14, 18)]).toEqual([1, 0, 1, 1]);
    expect([18, 20, 22, 24].map(offset => firstGlyph.readInt16BE(offset))).toEqual([-16, 66, 150, -100]);
    expect([26, 28, 30, 32].map(offset => firstGlyph.readInt16BE(offset))).toEqual([0, 200, -200, -25]);
    expect(Buffer.from(name.subarray(name.readUInt16BE(4))).swap16().toString('utf16le')).toContain('Fixture Quadratic Bold Italic');
  });

  it('normalizes Font3 metrics, outline resolution, Unicode mappings and pair kerning', () => {
    const binary = encodeBrowserFont(fixture(3));
    expect(binary).toEqual(encodeBrowserFont(fixture(2)));
    const { cmap, kern } = readTables(binary);
    expect(cmap.readUInt16BE(2)).toBe(2);
    expect(cmap.readUInt16BE(cmap.readUInt32BE(8))).toBe(4);
    const unicodeMap = cmap.subarray(cmap.readUInt32BE(16));
    expect(unicodeMap.readUInt16BE(0)).toBe(12);
    expect(Array.from({ length: unicodeMap.readUInt32BE(12) }, (_, index) =>
      [16, 20, 24].map(offset => unicodeMap.readUInt32BE(offset + index * 12))))
      .toEqual([[32, 32, 2], [65, 65, 3], [86, 86, 1], [0x1f600, 0x1f600, 4]]);
    expect(kern.readUInt16BE(10)).toBe(1);
    expect([18, 20, 22].map(offset => kern.readInt16BE(offset))).toEqual([3, 1, -25]);
  });

  it('returns null when outlines or layout are unavailable or unsupported', () => {
    const font = fixture();
    expect(encodeBrowserFont({ ...font, version: 1 })).toBeNull();
    expect(encodeBrowserFont({ ...font, layout: undefined })).toBeNull();
    expect(encodeBrowserFont({ ...font, glyphs: [null, null, null, null] })).toBeNull();
    expect(encodeBrowserFont({ ...font, glyphs: [{ path: [['M', NaN, 0]] }, null, null, null] })).toBeNull();
  });
});
