/**
 * @fileoverview Decode SWF SHAPEWITHSTYLE → canvas-ready path draw lists.
 *
 * FillStyle0 is left of directed edges, FillStyle1 is right. Edges for fill0
 * are reversed so each fill gets consistent winding for Canvas nonzero fill.
 */

import { BitReader } from '../parser/bit-reader.js';

/**
 * @typedef {{ type: 'solid', color: string }} SolidFill
 * @typedef {{ type: 'linear'|'radial', matrix: object, stops: { ratio: number, color: string }[], focal?: number }} GradientFill
 * @typedef {{ type: 'bitmap', bitmapId: number, matrix: object, repeat: boolean, smoothed: boolean }} BitmapFill
 * @typedef {SolidFill|GradientFill|BitmapFill} FillStyle
 * @typedef {{ width: number, color: string, noClose?: boolean }} LineStyle
 * @typedef {{ x0: number, y0: number, x1: number, y1: number, cx?: number, cy?: number }} Edge
 * @typedef {(string|number)[]} PathCmd
 * @typedef {{ fill?: FillStyle, stroke?: { width: number, color: string, noClose?: boolean }, path: PathCmd[], evenOdd?: boolean }} ShapeDraw
 */

/**
 * Decode DefineShape raw tag body into drawable path layers (pixel space).
 * @param {Uint8Array} rawData - full DefineShape tag body
 * @param {number} version - 1..4
 * @returns {{ bounds: { xMin: number, xMax: number, yMin: number, yMax: number }, draws: ShapeDraw[], evenOdd: boolean }}
 */
export function decodeShape(rawData, version = 1) {
  const r = new BitReader(rawData);
  r.readUI16(); // characterId
  const bounds = r.readRect();
  r.align();

  let evenOdd = false;
  if (version >= 4) {
    r.readRect(); // edgeBounds
    r.align();
    r.readUB(5); // reserved
    evenOdd = !!r.readUB(1); // UsesFillWindingRule
    r.readUB(1); // UsesNonScalingStrokes
    r.readUB(1); // UsesScalingStrokes
  }

  const parsed = parseShapeRecords(r, version);
  return { bounds, draws: buildDrawList(parsed, evenOdd), evenOdd };
}

/** Decode the paired geometry and styles stored by DefineMorphShape/2. */
export function decodeMorphShape(rawData, version = 1) {
  const r = new BitReader(rawData);
  const characterId = r.readUI16();
  const startBounds = r.readRect();
  r.align();
  const endBounds = r.readRect();
  r.align();
  if (version >= 2) {
    r.readRect(); r.align(); r.readRect(); r.align();
    r.readUB(6); r.readUB(1); r.readUB(1);
  }
  const offset = r.readUI32();
  const endEdgesPos = r.bytePos + offset;
  if (endEdgesPos > rawData.length || endEdgesPos < r.bytePos) throw new Error('Invalid morph EndEdges offset');

  const startFills = [], endFills = [];
  const fillCount = readStyleCount(r);
  for (let i = 0; i < fillCount; i++) {
    const pair = readMorphFillStyle(r);
    startFills.push(pair.start); endFills.push(pair.end);
  }
  const startLines = [], endLines = [];
  const lineCount = readStyleCount(r);
  for (let i = 0; i < lineCount; i++) {
    const pair = readMorphLineStyle(r, version >= 2);
    startLines.push(pair.start); endLines.push(pair.end);
  }

  const startRecords = readMorphEdges(r, false);
  if (r.bytePos > endEdgesPos) throw new Error('Morph StartEdges crossed EndEdges offset');
  r.seek(endEdgesPos);
  const endRecords = readMorphEdges(r, true);
  if (startRecords.edges.length !== endRecords.edges.length) {
    throw new Error(`Morph edge count mismatch (${startRecords.edges.length}/${endRecords.edges.length})`);
  }

  const start = parsedMorphDraws(startRecords, startFills, startLines);
  const end = parsedMorphDraws({ ...endRecords, styles: startRecords.styles }, endFills, endLines);
  return { characterId, version, startBounds, endBounds, startDraws: start, endDraws: end };
}

function readStyleCount(r) {
  let count = r.readUI8();
  if (count === 0xff) count = r.readUI16();
  return count;
}

function readMorphFillStyle(r) {
  const type = r.readUI8();
  if (type === 0) {
    const a = colorToCss(r.readRGBA()), b = colorToCss(r.readRGBA());
    return { start: { type: 'solid', color: a }, end: { type: 'solid', color: b } };
  }
  if (type === 0x10 || type === 0x12) {
    const startMatrix = r.readMatrix(), endMatrix = r.readMatrix();
    const n = r.readUI8(), startStops = [], endStops = [];
    for (let i = 0; i < n; i++) {
      startStops.push({ ratio: r.readUI8(), color: colorToCss(r.readRGBA()) });
      endStops.push({ ratio: r.readUI8(), color: colorToCss(r.readRGBA()) });
    }
    return {
      start: { type: type === 0x10 ? 'linear' : 'radial', matrix: startMatrix, stops: startStops },
      end: { type: type === 0x10 ? 'linear' : 'radial', matrix: endMatrix, stops: endStops },
    };
  }
  if (type >= 0x40 && type <= 0x43) {
    const bitmapId = r.readUI16(), startMatrix = r.readMatrix(), endMatrix = r.readMatrix();
    const base = { type: 'bitmap', bitmapId, repeat: type === 0x40 || type === 0x42, smoothed: type === 0x40 || type === 0x41 };
    return { start: { ...base, matrix: startMatrix }, end: { ...base, matrix: endMatrix } };
  }
  throw new Error(`Unsupported morph fill style ${type}`);
}

function readMorphLineStyle(r, v2) {
  const startWidth = r.readUI16(), endWidth = r.readUI16();
  if (v2) {
    const startCap = r.readUB(2), join = r.readUB(2), hasFill = r.readUB(1);
    r.readUB(1); r.readUB(1); r.readUB(1); r.readUB(5);
    const noClose = !!r.readUB(1), endCap = r.readUB(2);
    if (join === 2) r.readUI16();
    r.align();
    if (hasFill) {
      const fill = readMorphFillStyle(r);
      return {
        start: { width: startWidth, color: fill.start.color || '#000000', noClose, startCap, endCap },
        end: { width: endWidth, color: fill.end.color || '#000000', noClose, startCap, endCap },
      };
    }
    return { start: { width: startWidth, color: colorToCss(r.readRGBA()), noClose }, end: { width: endWidth, color: colorToCss(r.readRGBA()), noClose } };
  }
  return { start: { width: startWidth, color: colorToCss(r.readRGBA()) }, end: { width: endWidth, color: colorToCss(r.readRGBA()) } };
}

function readMorphEdges(r, endShape) {
  let fillBits = r.readUB(4), lineBits = r.readUB(4);
  let x = 0, y = 0, fill0 = 0, fill1 = 0, line = 0;
  const edges = [], styles = [];
  while (!r.eof) {
    const type = r.readUB(1);
    if (!type) {
      const newStyles = r.readUB(1), hasLine = r.readUB(1), hasFill1 = r.readUB(1), hasFill0 = r.readUB(1), hasMove = r.readUB(1);
      if (!(newStyles || hasLine || hasFill1 || hasFill0 || hasMove)) break;
      if (hasMove) { const bits = r.readUB(5); x = r.readSB(bits); y = r.readSB(bits); }
      if (hasFill0) { const value = r.readUB(fillBits); if (!endShape) fill0 = value; }
      if (hasFill1) { const value = r.readUB(fillBits); if (!endShape) fill1 = value; }
      if (hasLine) { const value = r.readUB(lineBits); if (!endShape) line = value; }
      if (newStyles) throw new Error('NewStyles is invalid in morph edge records');
      continue;
    }
    const straight = r.readUB(1), bits = r.readUB(4) + 2;
    let edge;
    if (straight) {
      const general = r.readUB(1); let dx = 0, dy = 0;
      if (general) { dx = r.readSB(bits); dy = r.readSB(bits); }
      else if (r.readUB(1)) dy = r.readSB(bits); else dx = r.readSB(bits);
      edge = { x0: x, y0: y, x1: x + dx, y1: y + dy }; x += dx; y += dy;
    } else {
      const cdx = r.readSB(bits), cdy = r.readSB(bits), adx = r.readSB(bits), ady = r.readSB(bits);
      const cx = x + cdx, cy = y + cdy, x1 = cx + adx, y1 = cy + ady;
      edge = { x0: x, y0: y, cx, cy, x1, y1 }; x = x1; y = y1;
    }
    edges.push(edge); styles.push({ fill0, fill1, line });
  }
  r.align();
  return { edges, styles };
}

function parsedMorphDraws(records, fills, lines) {
  const fillEdges = [], strokes = [];
  for (let i = 0; i < records.edges.length; i++) {
    const edge = records.edges[i], style = records.styles[i] || {};
    if (style.fill1) fillEdges.push({ style: style.fill1, edge });
    if (style.fill0) fillEdges.push({ style: style.fill0, edge: reverseEdge(edge) });
    if (style.line) strokes.push({ style: style.line, edge });
  }
  return buildDrawList({ fillStyles: fills, lineStyles: lines, fills: fillEdges, strokes }, false);
}

/**
 * @param {BitReader} r
 * @param {number} version
 */
function parseShapeRecords(r, version) {
  /** @type {FillStyle[]} */
  let fillStyles = readFillStyleArray(r, version);
  /** @type {LineStyle[]} */
  let lineStyles = readLineStyleArray(r, version);
  let numFillBits = r.readUB(4);
  let numLineBits = r.readUB(4);

  /** @type {{ style: number, edge: Edge }[]} */
  const fills = [];
  /** @type {{ style: number, edge: Edge }[]} */
  const strokes = [];

  // Style indices are 1-based into the *current* style arrays. When NewStyles
  // appears, arrays are replaced — we offset so indices stay unique globally.
  let fillOffset = 0;
  let lineOffset = 0;
  /** @type {FillStyle[]} */
  const allFills = fillStyles.slice();
  /** @type {LineStyle[]} */
  const allLines = lineStyles.slice();

  let fill0 = 0;
  let fill1 = 0;
  let line = 0;
  let x = 0;
  let y = 0;

  for (;;) {
    const typeFlag = r.readUB(1);
    if (typeFlag === 0) {
      const stateNewStyles = r.readUB(1);
      const stateLineStyle = r.readUB(1);
      const stateFillStyle1 = r.readUB(1);
      const stateFillStyle0 = r.readUB(1);
      const stateMoveTo = r.readUB(1);

      if (!stateNewStyles && !stateLineStyle && !stateFillStyle1 && !stateFillStyle0 && !stateMoveTo) {
        break; // EndShapeRecord
      }

      if (stateMoveTo) {
        const moveBits = r.readUB(5);
        x = r.readSB(moveBits);
        y = r.readSB(moveBits);
      }
      if (stateFillStyle0) fill0 = r.readUB(numFillBits);
      if (stateFillStyle1) fill1 = r.readUB(numFillBits);
      if (stateLineStyle) line = r.readUB(numLineBits);

      if (stateNewStyles) {
        fillOffset = allFills.length;
        lineOffset = allLines.length;
        fillStyles = readFillStyleArray(r, version);
        lineStyles = readLineStyleArray(r, version);
        for (const fs of fillStyles) allFills.push(fs);
        for (const ls of lineStyles) allLines.push(ls);
        numFillBits = r.readUB(4);
        numLineBits = r.readUB(4);
        fill0 = 0;
        fill1 = 0;
        line = 0;
      }
      continue;
    }

    const straightFlag = r.readUB(1);
    const numBits = r.readUB(4) + 2;
    /** @type {Edge} */
    let edge;
    if (straightFlag) {
      const general = r.readUB(1);
      let dx = 0;
      let dy = 0;
      if (general) {
        dx = r.readSB(numBits);
        dy = r.readSB(numBits);
      } else if (r.readUB(1)) {
        dy = r.readSB(numBits);
      } else {
        dx = r.readSB(numBits);
      }
      edge = { x0: x, y0: y, x1: x + dx, y1: y + dy };
      x += dx;
      y += dy;
    } else {
      const cdx = r.readSB(numBits);
      const cdy = r.readSB(numBits);
      const adx = r.readSB(numBits);
      const ady = r.readSB(numBits);
      const cx = x + cdx;
      const cy = y + cdy;
      const x1 = cx + adx;
      const y1 = cy + ady;
      edge = { x0: x, y0: y, cx, cy, x1, y1 };
      x = x1;
      y = y1;
    }

    // Map local 1-based style index → global 1-based into allFills/allLines
    if (fill1 > 0) fills.push({ style: fillOffset + fill1, edge });
    if (fill0 > 0) fills.push({ style: fillOffset + fill0, edge: reverseEdge(edge) });
    if (line > 0) strokes.push({ style: lineOffset + line, edge });
  }

  return { fillStyles: allFills, lineStyles: allLines, fills, strokes };
}

/**
 * @param {Edge} e
 * @returns {Edge}
 */
function reverseEdge(e) {
  if (e.cx != null && e.cy != null) {
    return { x0: e.x1, y0: e.y1, cx: e.cx, cy: e.cy, x1: e.x0, y1: e.y0 };
  }
  return { x0: e.x1, y0: e.y1, x1: e.x0, y1: e.y0 };
}

/**
 * @param {{ fillStyles: FillStyle[], lineStyles: LineStyle[], fills: {style:number,edge:Edge}[], strokes: {style:number,edge:Edge}[] }} parsed
 * @param {boolean} evenOdd
 * @returns {ShapeDraw[]}
 */
function buildDrawList(parsed, evenOdd) {
  /** @type {ShapeDraw[]} */
  const draws = [];
  const { fillStyles, lineStyles, fills, strokes } = parsed;

  /** @type {Map<number, Edge[]>} */
  const byFill = new Map();
  for (const { style, edge } of fills) {
    if (!byFill.has(style)) byFill.set(style, []);
    byFill.get(style).push(edge);
  }

  for (const idx of [...byFill.keys()].sort((a, b) => a - b)) {
    const fs = fillStyles[idx - 1];
    if (!fs) continue;
    const path = edgesToPathCommands(byFill.get(idx), true);
    if (!path.length) continue;
    draws.push({ fill: serializeFill(fs), path, evenOdd });
  }

  /** @type {Map<number, Edge[]>} */
  const byLine = new Map();
  for (const { style, edge } of strokes) {
    if (!byLine.has(style)) byLine.set(style, []);
    byLine.get(style).push(edge);
  }
  for (const idx of [...byLine.keys()].sort((a, b) => a - b)) {
    const ls = lineStyles[idx - 1];
    if (!ls) continue;
    const path = edgesToPathCommands(byLine.get(idx), !ls.noClose);
    if (!path.length) continue;
    draws.push({
      stroke: { width: ls.width / 20, color: ls.color, noClose: ls.noClose },
      path,
    });
  }

  return draws;
}

/**
 * Gradient matrices stay in twips; path cmds are pixels. Runtime maps matrix.
 * @param {FillStyle} fs
 * @returns {FillStyle}
 */
function serializeFill(fs) {
  if (fs.type === 'solid') return fs;
  if (fs.type === 'linear' || fs.type === 'radial') {
    return {
      type: fs.type,
      matrix: scaleMatrixToPixels(fs.matrix),
      stops: fs.stops,
      focal: fs.focal,
    };
  }
  if (fs.type === 'bitmap') {
    return {
      type: 'bitmap',
      bitmapId: fs.bitmapId,
      matrix: scaleMatrixToPixels(fs.matrix),
      repeat: fs.repeat,
      smoothed: fs.smoothed,
    };
  }
  return fs;
}

/**
 * SWF fill matrices map a unit gradient/bitmap into shape twip space.
 * Convert translate to pixels; keep scale (scale already maps to twips… actually
 * gradient matrices include *20 scale typically). Divide translate by 20; also
 * divide a/d/b/c by 20 so the gradient unit square maps into pixel space.
 * @param {object} m
 */
function scaleMatrixToPixels(m) {
  if (!m) return { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  return {
    a: m.a / 20,
    b: m.b / 20,
    c: m.c / 20,
    d: m.d / 20,
    tx: m.tx / 20,
    ty: m.ty / 20,
  };
}

/**
 * @param {Edge[]} edges
 * @param {boolean} close
 * @returns {PathCmd[]}
 */
function edgesToPathCommands(edges, close) {
  if (!edges || !edges.length) return [];
  const TW = 20;
  const used = new Uint8Array(edges.length);
  /** @type {PathCmd[]} */
  const cmds = [];

  for (let start = 0; start < edges.length; start++) {
    if (used[start]) continue;
    used[start] = 1;
    let e = edges[start];
    cmds.push(['M', e.x0 / TW, e.y0 / TW]);
    emitEdge(cmds, e, TW);
    let x = e.x1;
    let y = e.y1;
    const sx = e.x0;
    const sy = e.y0;
    let guard = edges.length + 2;
    while (guard-- > 0) {
      if (close && approx(x, sx) && approx(y, sy)) {
        cmds.push(['Z']);
        break;
      }
      let next = -1;
      for (let j = 0; j < edges.length; j++) {
        if (used[j]) continue;
        const cand = edges[j];
        if (approx(cand.x0, x) && approx(cand.y0, y)) {
          next = j;
          break;
        }
      }
      if (next < 0) break;
      used[next] = 1;
      e = edges[next];
      emitEdge(cmds, e, TW);
      x = e.x1;
      y = e.y1;
    }
  }
  return cmds;
}

/** @param {PathCmd[]} cmds @param {Edge} e @param {number} TW */
function emitEdge(cmds, e, TW) {
  if (e.cx != null && e.cy != null) {
    cmds.push(['Q', e.cx / TW, e.cy / TW, e.x1 / TW, e.y1 / TW]);
  } else {
    cmds.push(['L', e.x1 / TW, e.y1 / TW]);
  }
}

/** @param {number} a @param {number} b */
function approx(a, b) {
  return Math.abs(a - b) < 0.1;
}

// --- low-level readers ---

/** @param {BitReader} r @param {number} version */
function readFillStyleArray(r, version) {
  r.align();
  let count = r.readUI8();
  if (version >= 2 && count === 0xff) count = r.readUI16();
  /** @type {FillStyle[]} */
  const styles = [];
  for (let i = 0; i < count; i++) styles.push(readFillStyle(r, version));
  return styles;
}

/** @param {BitReader} r @param {number} version @returns {FillStyle} */
function readFillStyle(r, version) {
  const type = r.readUI8();
  if (type === 0x00) {
    return { type: 'solid', color: colorToCss(readColor(r, version >= 3)) };
  }
  if (type === 0x10 || type === 0x12 || type === 0x13) {
    const matrix = r.readMatrix();
    const grad = readGradient(r, version, type === 0x13);
    return {
      type: type === 0x10 ? 'linear' : 'radial',
      matrix,
      stops: grad.stops,
      focal: grad.focal,
    };
  }
  if (type >= 0x40 && type <= 0x43) {
    const bitmapId = r.readUI16();
    const matrix = r.readMatrix();
    return {
      type: 'bitmap',
      bitmapId,
      matrix,
      repeat: type === 0x40 || type === 0x42,
      smoothed: type === 0x40 || type === 0x41,
    };
  }
  return { type: 'solid', color: 'rgba(0,0,0,0)' };
}

/** @param {BitReader} r @param {number} version @param {boolean} focal */
function readGradient(r, version, focal) {
  r.align();
  r.readUB(2); // SpreadMode
  r.readUB(2); // InterpolationMode
  const n = r.readUB(4);
  /** @type {{ ratio: number, color: string }[]} */
  const stops = [];
  for (let i = 0; i < n; i++) {
    stops.push({ ratio: r.readUI8(), color: colorToCss(readColor(r, version >= 3)) });
  }
  const focalPos = focal ? r.readSI16() / 256 : 0;
  return { stops, focal: focalPos };
}

/** @param {BitReader} r @param {number} version */
function readLineStyleArray(r, version) {
  r.align();
  let count = r.readUI8();
  if (version >= 2 && count === 0xff) count = r.readUI16();
  /** @type {LineStyle[]} */
  const styles = [];
  for (let i = 0; i < count; i++) {
    styles.push(version >= 4 ? readLineStyle2(r, version) : readLineStyle(r, version));
  }
  return styles;
}

/** @param {BitReader} r @param {number} version @returns {LineStyle} */
function readLineStyle(r, version) {
  return { width: r.readUI16(), color: colorToCss(readColor(r, version >= 3)) };
}

/** @param {BitReader} r @param {number} version @returns {LineStyle} */
function readLineStyle2(r, version) {
  const width = r.readUI16();
  r.readUB(2);
  const joinStyle = r.readUB(2);
  const hasFill = r.readUB(1);
  r.readUB(1);
  r.readUB(1);
  r.readUB(1);
  r.readUB(5);
  const noClose = !!r.readUB(1);
  r.readUB(2);
  if (joinStyle === 2) r.readUI16();
  let color = '#000000';
  if (hasFill) {
    const fill = readFillStyle(r, version);
    if (fill.type === 'solid') color = fill.color;
    else if (fill.type === 'linear' || fill.type === 'radial') color = fill.stops[0]?.color || color;
  } else {
    color = colorToCss(readColor(r, true));
  }
  return { width, color, noClose };
}

/** @param {BitReader} r @param {boolean} withAlpha */
function readColor(r, withAlpha) {
  if (withAlpha) {
    const c = r.readRGBA();
    return { r: c.r, g: c.g, b: c.b, a: c.a };
  }
  const c = r.readRGB();
  return { r: c.r, g: c.g, b: c.b, a: 255 };
}

/** @param {{ r: number, g: number, b: number, a?: number }} c */
function colorToCss(c) {
  const a = c.a != null ? c.a / 255 : 1;
  if (a >= 1) {
    return '#' + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, '0')).join('');
  }
  return `rgba(${c.r},${c.g},${c.b},${+(a.toFixed(4))})`;
}
