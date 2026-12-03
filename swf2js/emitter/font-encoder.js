const UNITS_PER_EM = 1024;
const GLYPH_OPT = { min: -32768, max: 32767 };

function signed(value) { return Math.max(GLYPH_OPT.min, Math.min(GLYPH_OPT.max, value)); }
function unsigned(value) { return Math.max(0, Math.min(65535, value)); }
function aligned(size) { return (size + 3) & ~3; }

function searchFields(count, width) {
  if (!count) return [0, 0, 0];
  const selector = Math.floor(Math.log2(count));
  const range = (2 ** selector) * width;
  return [range, selector, count * width - range];
}

function boundsOf(points) {
  if (!points.length) return { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  for (const { x, y } of points) {
    xMin = Math.min(xMin, x); xMax = Math.max(xMax, x);
    yMin = Math.min(yMin, y); yMax = Math.max(yMax, y);
  }
  return { xMin, yMin, xMax, yMax };
}

function writeBounds(table, offset, bounds) {
  ['xMin', 'yMin', 'xMax', 'yMax'].forEach((field, index) => table.writeInt16BE(bounds[field], offset + index * 2));
}

function encodeGlyph(path, scale) {
  const contours = [];
  let contour = [];
  function finish() {
    if (contour.length > 1) {
      const first = contour[0], end = contour[contour.length - 1];
      if (end.on && end.x === first.x && end.y === first.y) contour.pop();
      if (contour.length > 1) contours.push(contour);
    }
    contour = [];
  }
  function point(x, y, on) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid glyph point');
    const nx = scale(x), ny = -scale(y);
    if (signed(nx) !== nx || signed(ny) !== ny) throw new Error('Glyph point is outside the TrueType range');
    contour.push({ x: nx, y: ny, on });
  }
  for (const [op, x, y, nx, ny] of path) {
    if (op === 'M') { finish(); point(x, y, true); }
    else if (op === 'L' && contour.length) point(x, y, true);
    else if (op === 'Q' && contour.length) { point(x, y, false); point(nx, ny, true); }
    else if (op === 'Z') finish();
    else throw new Error('Unsupported glyph path');
  }
  finish();

  const points = contours.flat();
  const bounds = boundsOf(points);
  if (!points.length) return { data: Buffer.alloc(0), contours: 0, points: 0, bounds };
  if (contours.length > 32767 || points.length > 65535) throw new Error('Oversized glyph outline');

  const header = 12 + contours.length * 2;
  const data = Buffer.alloc(aligned(header + points.length * 5));
  data.writeInt16BE(contours.length, 0);
  writeBounds(data, 2, bounds);
  let end = -1;
  for (const [index, part] of contours.entries()) {
    end += part.length;
    data.writeUInt16BE(end, 10 + index * 2);
  }
  let x = 0, y = 0;
  for (const [index, p] of points.entries()) {
    data[header + index] = p.on ? 1 : 0;
    data.writeInt16BE(p.x - x, header + points.length + index * 2);
    data.writeInt16BE(p.y - y, header + 3 * points.length + index * 2);
    x = p.x; y = p.y;
  }
  return { data, contours: contours.length, points: points.length, bounds };
}

function encodeCmap(mapping) {
  const groups = [];
  for (const [code, glyph] of mapping) {
    const prior = groups[groups.length - 1];
    if (prior && code === prior.end + 1 && glyph === prior.glyph + code - prior.start) prior.end = code;
    else groups.push({ start: code, end: code, glyph });
  }
  const cmap12 = Buffer.alloc(16 + groups.length * 12);
  cmap12.writeUInt16BE(12, 0);
  cmap12.writeUInt32BE(cmap12.length, 4);
  cmap12.writeUInt32BE(groups.length, 12);
  for (const [index, group] of groups.entries()) {
    cmap12.writeUInt32BE(group.start, 16 + index * 12);
    cmap12.writeUInt32BE(group.end, 20 + index * 12);
    cmap12.writeUInt32BE(group.glyph, 24 + index * 12);
  }

  const segments = groups.filter(group => group.start < 0xffff).map(group =>
    ({ start: group.start, end: Math.min(0xfffe, group.end), delta: (group.glyph - group.start) & 0xffff }));
  segments.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const count = segments.length;
  const cmap4 = 16 + count * 8 <= 65535 ? Buffer.alloc(16 + count * 8) : null;
  if (cmap4) {
    cmap4.writeUInt16BE(4, 0);
    cmap4.writeUInt16BE(cmap4.length, 2);
    cmap4.writeUInt16BE(count * 2, 6);
    searchFields(count, 2).forEach((value, index) => cmap4.writeUInt16BE(value, 8 + index * 2));
    for (const [index, segment] of segments.entries()) {
      cmap4.writeUInt16BE(segment.end, 14 + index * 2);
      cmap4.writeUInt16BE(segment.start, 16 + (count + index) * 2);
      cmap4.writeUInt16BE(segment.delta, 16 + (2 * count + index) * 2);
    }
  }

  const records = cmap4 ? [[3, 1, cmap4], [3, 10, cmap12]] : [[3, 10, cmap12]];
  const directory = Buffer.alloc(4 + records.length * 8);
  directory.writeUInt16BE(records.length, 2);
  let offset = directory.length;
  for (const [index, [platform, encoding, table]] of records.entries()) {
    const address = 4 + index * 8;
    directory.writeUInt16BE(platform, address);
    directory.writeUInt16BE(encoding, address + 2);
    directory.writeUInt32BE(offset, address + 4);
    offset += table.length;
  }
  return Buffer.concat([directory, ...records.map(record => record[2])]);
}

function encodeName(name, bold, italic) {
  const family = String(name || 'SWF Embedded Font').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120) || 'SWF Embedded Font';
  const style = bold && italic ? 'Bold Italic' : bold ? 'Bold' : italic ? 'Italic' : 'Regular';
  const full = style === 'Regular' ? family : family + ' ' + style;
  const postscript = full.replace(/[^a-z0-9-]+/gi, '-').slice(0, 63) || 'SWFEmbeddedFont';
  const values = [[1, family], [2, style], [3, postscript], [4, full], [6, postscript]];
  const directory = Buffer.alloc(6 + 12 * values.length);
  directory.writeUInt16BE(values.length, 2);
  directory.writeUInt16BE(directory.length, 4);
  const strings = [];
  let offset = 0;
  for (const [index, [id, value]] of values.entries()) {
    const data = Buffer.from(value, 'utf16le').swap16();
    const record = 6 + index * 12;
    [3, 1, 0x409, id, data.length, offset].forEach((part, index) => directory.writeUInt16BE(part, record + index * 2));
    strings.push(data);
    offset += data.length;
  }
  return Buffer.concat([directory, ...strings]);
}

function addAuthoredNames(table, font) {
  const values = [[0, font.copyright], [4, font.fullName]].filter(([, value]) => value);
  if (!values.length || table.length < 6) return table;
  const count = table.readUInt16BE(2);
  const recordEnd = 6 + 12 * count;
  const storage = table.readUInt16BE(4);
  if (table.readUInt16BE(0) > 1 || storage < recordEnd || storage > table.length) return table;

  let records = Array.from({ length: count }, (_, index) => table.subarray(6 + 12 * index, 18 + 12 * index));
  const extra = table.subarray(recordEnd, storage); // Format 1 can carry language-tag records here.
  const strings = [table.subarray(storage)];
  let offset = strings[0].length;
  for (const [id, value] of values) {
    const data = Buffer.from(value, 'utf16le').swap16();
    if (data.length > 65535 || offset > 65535) continue;
    const record = Buffer.alloc(12);
    [3, 1, 0x409, id, data.length, offset].forEach((part, index) => record.writeUInt16BE(part, index * 2));
    const selector = record.subarray(0, 8);
    records = records.filter(existing => !existing.subarray(0, 8).equals(selector));
    records.push(record);
    strings.push(data);
    offset += data.length;
  }
  const newStorage = 6 + 12 * records.length + extra.length;
  if (strings.length === 1 || newStorage > 65535) return table;
  records.sort((a, b) => a.subarray(0, 8).compare(b.subarray(0, 8)));
  const header = Buffer.from(table.subarray(0, 6));
  header.writeUInt16BE(records.length, 2);
  header.writeUInt16BE(newStorage, 4);
  return Buffer.concat([header, ...records, extra, ...strings]);
}

function encodeKern(kerning, mapping, scale) {
  const pairs = new Map();
  for (const [left, right, adjustment] of kerning || []) {
    const a = mapping.get(left), b = mapping.get(right);
    if (a == null || b == null || !Number.isFinite(adjustment)) continue;
    const value = signed(scale(adjustment));
    if (value) pairs.set(a * 65536 + b, value);
  }
  if (!pairs.size) return null;
  const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
  const tables = [];
  const limit = Math.floor((65535 - 14) / 6);
  for (let start = 0; start < sorted.length; start += limit) {
    const chunk = sorted.slice(start, start + limit);
    const table = Buffer.alloc(14 + chunk.length * 6);
    table.writeUInt16BE(table.length, 2);
    table.writeUInt16BE(1, 4); // Horizontal kerning, format 0.
    table.writeUInt16BE(chunk.length, 6);
    searchFields(chunk.length, 6).forEach((value, index) => table.writeUInt16BE(value, 8 + index * 2));
    for (const [index, [key, value]] of chunk.entries()) {
      table.writeUInt32BE(key, 14 + index * 6);
      table.writeInt16BE(value, 18 + index * 6);
    }
    tables.push(table);
  }
  const header = Buffer.alloc(4);
  header.writeUInt16BE(tables.length, 2);
  return Buffer.concat([header, ...tables]);
}

function checksum(data) {
  let value = 0;
  for (let at = 0; at < data.length; at += 4) {
    const word = ((data[at] || 0) << 24) | ((data[at + 1] || 0) << 16) | ((data[at + 2] || 0) << 8) | (data[at + 3] || 0);
    value = (value + word) >>> 0;
  }
  return value;
}

function encodeSfnt(tables) {
  const entries = Object.entries(tables).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const directorySize = 12 + 16 * entries.length;
  const file = Buffer.alloc(directorySize + entries.reduce((size, [, table]) => size + aligned(table.length), 0));
  file.writeUInt32BE(tables['CFF '] ? 0x4f54544f : 0x00010000, 0);
  file.writeUInt16BE(entries.length, 4);
  searchFields(entries.length, 16).forEach((value, index) => file.writeUInt16BE(value, 6 + index * 2));
  let offset = directorySize, headOffset = 0;
  for (const [index, [tag, table]] of entries.entries()) {
    const record = 12 + index * 16;
    file.write(tag, record, 4, 'ascii');
    file.writeUInt32BE(checksum(table), record + 4);
    file.writeUInt32BE(offset, record + 8);
    file.writeUInt32BE(table.length, record + 12);
    if (tag === 'head') headOffset = offset;
    table.copy(file, offset);
    offset += aligned(table.length);
  }
  file.writeUInt32BE((0xb1b0afba - checksum(file)) >>> 0, headOffset + 8);
  return file;
}

function encodeCffFont(font) {
  if (!font.fontData) return null;
  const bytes = Buffer.from(font.fontData);
  const tables = Object.create(null);
  for (let index = 0; index < bytes.readUInt16BE(4); index++) {
    const record = 12 + 16 * index;
    const tag = bytes.toString('ascii', record, record + 4);
    const start = bytes.readUInt32BE(record + 8);
    tables[tag] = bytes.subarray(start, start + bytes.readUInt32BE(record + 12));
  }
  // SWF allows the name table to be absent, while browser font sanitizers require it.
  const name = addAuthoredNames(tables.name || encodeName(font.name, !!(font.flags & 1), !!(font.flags & 2)), font);
  if (name === tables.name) return bytes;
  tables.head = Buffer.from(tables.head);
  tables.head.writeUInt32BE(0, 8);
  tables.name = name;
  return encodeSfnt(tables);
}

/** Return a browser font from an authored DefineFont2/3 subset or decoded DefineFont4. */
export function encodeBrowserFont(font) {
  const { version, glyphs, codes, layout } = font || {};
  if (version === 4) return encodeCffFont(font);
  if ((version !== 2 && version !== 3) || !glyphs?.length || glyphs.length >= 65535 ||
      codes?.length !== glyphs.length || layout?.advances?.length !== glyphs.length ||
      ![layout.ascent, layout.descent, layout.leading, ...layout.advances].every(Number.isFinite)) return null;

  const scale = value => Math.round(value / (version === 3 ? 20 : 1));
  const mapping = new Map();
  for (const [index, code] of codes.entries()) {
    if (Number.isInteger(code) && code >= 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) && !mapping.has(code)) {
      mapping.set(code, index + 1);
    }
  }
  if (!mapping.size) return null;
  const codeMap = [...mapping].sort((a, b) => a[0] - b[0]);

  try {
    const outlines = [encodeGlyph([], scale)];
    for (const glyph of glyphs) outlines.push(encodeGlyph(glyph?.path ?? [], scale));
    const glyphCount = outlines.length;
    const loca = Buffer.alloc(4 * (glyphCount + 1));
    const hmtx = Buffer.alloc(4 * glyphCount);
    let offset = 0, advanceMax = 0, lsbMin = 32767, rsbMin = 32767, extentMax = -32768;
    for (const [index, outline] of outlines.entries()) {
      loca.writeUInt32BE(offset, index * 4);
      offset += outline.data.length;
      const advance = index ? unsigned(scale(layout.advances[index - 1])) : UNITS_PER_EM / 2;
      const { xMin: lsb, xMax } = outline.bounds;
      hmtx.writeUInt16BE(advance, index * 4);
      hmtx.writeInt16BE(lsb, index * 4 + 2);
      advanceMax = Math.max(advanceMax, advance);
      if (outline.contours) {
        lsbMin = Math.min(lsbMin, lsb);
        rsbMin = Math.min(rsbMin, advance - xMax);
        extentMax = Math.max(extentMax, xMax);
      }
    }
    loca.writeUInt32BE(offset, glyphCount * 4);
    const rendered = outlines.filter(glyph => glyph.contours);
    if (!rendered.length) return null;
    const bounds = boundsOf(rendered.flatMap(({ bounds }) => [
      { x: bounds.xMin, y: bounds.yMin }, { x: bounds.xMax, y: bounds.yMax },
    ]));
    const bold = !!(font.flags & 1), italic = !!(font.flags & 2);
    const ascent = signed(Math.abs(scale(layout.ascent)));
    const descent = signed(-Math.abs(scale(layout.descent)));
    const leading = signed(scale(layout.leading));

    const head = Buffer.alloc(54);
    head.writeUInt32BE(0x00010000, 0);
    head.writeUInt32BE(0x00010000, 4);
    head.writeUInt32BE(0x5f0f3cf5, 12);
    head.writeUInt16BE(3, 16);
    head.writeUInt16BE(UNITS_PER_EM, 18);
    writeBounds(head, 36, bounds);
    head.writeUInt16BE((bold ? 1 : 0) | (italic ? 2 : 0), 44);
    head.writeUInt16BE(8, 46);
    head.writeInt16BE(2, 48);
    head.writeInt16BE(1, 50); // loca uses 32-bit offsets.

    const hhea = Buffer.alloc(36);
    hhea.writeUInt32BE(0x00010000, 0);
    hhea.writeInt16BE(ascent, 4);
    hhea.writeInt16BE(descent, 6);
    hhea.writeInt16BE(leading, 8);
    hhea.writeUInt16BE(advanceMax, 10);
    hhea.writeInt16BE(lsbMin, 12);
    hhea.writeInt16BE(signed(rsbMin), 14);
    hhea.writeInt16BE(extentMax, 16);
    hhea.writeInt16BE(1, 18);
    hhea.writeUInt16BE(glyphCount, 34);

    const maxp = Buffer.alloc(32);
    maxp.writeUInt32BE(0x00010000, 0);
    maxp.writeUInt16BE(glyphCount, 4);
    maxp.writeUInt16BE(outlines.reduce((max, glyph) => Math.max(max, glyph.points), 0), 6);
    maxp.writeUInt16BE(outlines.reduce((max, glyph) => Math.max(max, glyph.contours), 0), 8);
    maxp.writeUInt16BE(1, 14);

    const os2 = Buffer.alloc(78);
    const average = Math.round(layout.advances.reduce((sum, value) => sum + scale(value), 0) / glyphs.length);
    os2.writeInt16BE(signed(average), 2);
    os2.writeUInt16BE(bold ? 700 : 400, 4);
    os2.writeUInt16BE(5, 6);
    os2.writeUInt16BE((italic ? 1 : 0) | (bold ? 32 : 0) | (!italic && !bold ? 64 : 0), 62);
    os2.writeUInt16BE(unsigned(codeMap[0][0]), 64);
    os2.writeUInt16BE(unsigned(codeMap[codeMap.length - 1][0]), 66);
    os2.writeInt16BE(ascent, 68);
    os2.writeInt16BE(descent, 70);
    os2.writeInt16BE(leading, 72);
    os2.writeUInt16BE(Math.max(ascent, bounds.yMax), 74);
    os2.writeUInt16BE(Math.max(-descent, -bounds.yMin), 76);

    const post = Buffer.alloc(32);
    post.writeUInt32BE(0x00030000, 0);
    const tables = { cmap: encodeCmap(codeMap), glyf: Buffer.concat(outlines.map(glyph => glyph.data)),
      head, hhea, hmtx, loca, maxp, name: addAuthoredNames(encodeName(font.name, bold, italic), font), 'OS/2': os2, post };
    const kern = encodeKern(layout.kerning, mapping, scale);
    if (kern) tables.kern = kern;
    return encodeSfnt(tables);
  } catch (_) {
    return null;
  }
}
