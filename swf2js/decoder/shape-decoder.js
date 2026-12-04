/**
 * @fileoverview Decode SWF SHAPEWITHSTYLE → canvas-ready path draw lists.
 *
 * FillStyle0 is left of directed edges, FillStyle1 is right. Edges for fill0
 * are reversed so each fill gets consistent winding for Canvas.
 */

import { BitReader } from '../parser/bit-reader.js';

/**
 * @typedef {{ type: 'solid', color: string }} SolidFill
 * @typedef {{ type: 'linear'|'radial', matrix: object, stops: { ratio: number, color: string }[], focal?: number, spreadMode?: number, interpolationMode?: number }} GradientFill
 * @typedef {{ type: 'bitmap', bitmapId: number, matrix: object, repeat: boolean, smoothed: boolean }} BitmapFill
 * @typedef {SolidFill|GradientFill|BitmapFill} FillStyle
 * @typedef {{ width: number, color?: string, fill?: FillStyle, noClose?: boolean, startCap?: number, endCap?: number, joinStyle?: number, miterLimit?: number, noHScale?: boolean, noVScale?: boolean, pixelHinting?: boolean }} LineStyle
 * @typedef {{ x0: number, y0: number, x1: number, y1: number, cx?: number, cy?: number }} Edge
 * @typedef {{ style: number, edge: Edge, startsStroke: boolean }} StrokeEdge
 * @typedef {(string|number)[]} PathCmd
 * @typedef {{ fill?: FillStyle, stroke?: LineStyle, path: PathCmd[], evenOdd?: boolean }} ShapeDraw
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

  let evenOdd = true;
  if (version >= 4) {
    r.readRect(); // edgeBounds
    r.align();
    r.readUB(5); // reserved
    evenOdd = !r.readUB(1); // UsesFillWindingRule selects nonzero winding.
    r.readUB(1); // UsesNonScalingStrokes
    r.readUB(1); // UsesScalingStrokes
  }

  const parsed = parseShapeRecords(r, version);
  return { bounds, draws: buildDrawList(parsed, evenOdd), evenOdd };
}

/** Decode the paired geometry and styles stored by DefineMorphShape/2. */
export function decodeMorphShape(rawData, version = 1, bitmapReferences) {
  const r = new BitReader(rawData);
  const characterId = r.readUI16();
  const startBounds = r.readRect();
  r.align();
  const endBounds = r.readRect();
  r.align();
  let startEdgeBounds;
  if (version >= 2) {
    startEdgeBounds = r.readRect(); r.align(); r.readRect(); r.align();
    r.readUB(6); r.readUB(1); r.readUB(1);
  }
  const offset = r.readUI32();
  const endEdgesPos = r.bytePos + offset;
  if (endEdgesPos > rawData.length || endEdgesPos < r.bytePos) throw new Error('Invalid morph EndEdges offset');

  const startFills = [], endFills = [];
  const fillCount = readStyleCount(r);
  for (let i = 0; i < fillCount; i++) {
    const pair = readMorphFillStyle(r, bitmapReferences);
    startFills.push(pair.start); endFills.push(pair.end);
  }
  const startLines = [], endLines = [];
  const lineCount = readStyleCount(r);
  for (let i = 0; i < lineCount; i++) {
    const pair = readMorphLineStyle(r, version >= 2, bitmapReferences);
    startLines.push(pair.start); endLines.push(pair.end);
  }

  const startRecords = readMorphEdges(r, false);
  // Some empty DefineMorphShape placeholders omit the offset. Both SHAPE records
  // are still present in sequence. Keep enforcing the boundary for drawable art.
  const emptyPlaceholder = offset === 0 && !fillCount && !lineCount && !startRecords.edges.length &&
    [startBounds, endBounds].every(box => box.xMin === box.xMax && box.yMin === box.yMax);
  if (!emptyPlaceholder) {
    if (r.bytePos > endEdgesPos) throw new Error('Morph StartEdges crossed EndEdges offset');
    r.seek(endEdgesPos);
  }
  const endRecords = readMorphEdges(r, true);
  if (startRecords.edges.length !== endRecords.edges.length) {
    throw new Error(`Morph edge count mismatch (${startRecords.edges.length}/${endRecords.edges.length})`);
  }

  const start = parsedMorphDraws(startRecords, startFills, startLines);
  const end = parsedMorphDraws(endRecords, endFills, endLines, startRecords.styles);
  const paired = alignMorphDraws(start, end);
  return { characterId, version, startBounds, endBounds, ...(startEdgeBounds && { startEdgeBounds }),
    startDraws: paired.start, endDraws: paired.end };
}

/** Normalize compatible paired contours to a shared, linearly interpolable path topology. */
export function alignMorphDraws(startDraws, endDraws) {
  const start = startDraws.map((draw) => ({ ...draw, path: draw.path.map((cmd) => cmd.slice()) }));
  const end = endDraws.map((draw) => ({ ...draw, path: draw.path.map((cmd) => cmd.slice()) }));
  const count = Math.min(start.length, end.length);
  for (let i = 0; i < count; i++) {
    const sameTopology = samePathTopology(start[i].path, end[i].path);
    const pair = alignMorphPaths(start[i].path, end[i].path);
    if (!pair) continue;
    if (!sameTopology) {
      start[i].endpointPath = start[i].path.map((command) => command.slice());
      end[i].endpointPath = end[i].path.map((command) => command.slice());
    }
    start[i].path = pair.start;
    end[i].path = pair.end;
  }
  return { start, end };
}

function alignMorphPaths(startPath, endPath) {
  if (samePathTopology(startPath, endPath)) return { start: startPath, end: endPath };
  const startContours = flattenPathContours(startPath);
  const endContours = flattenPathContours(endPath);
  if (startContours.length !== endContours.length) return null;
  const alignedStart = [], alignedEnd = [];
  for (let i = 0; i < startContours.length; i++) {
    const a = startContours[i], b = endContours[i];
    if (a.closed !== b.closed) return null;
    const segmentCount = Math.min(256, Math.max(a.points.length - (a.closed ? 0 : 1), b.points.length - (b.closed ? 0 : 1), 1));
    const ap = resampleContour(a.points, a.closed, segmentCount);
    const bp = resampleContour(b.points, b.closed, segmentCount);
    if (!ap.length || ap.length !== bp.length) return null;
    alignedStart.push(['M', ap[0][0], ap[0][1]]);
    alignedEnd.push(['M', bp[0][0], bp[0][1]]);
    for (let j = 1; j < ap.length; j++) {
      alignedStart.push(['L', ap[j][0], ap[j][1]]);
      alignedEnd.push(['L', bp[j][0], bp[j][1]]);
    }
    if (a.closed) {
      alignedStart.push(['Z']);
      alignedEnd.push(['Z']);
    }
  }
  return { start: alignedStart, end: alignedEnd };
}

function samePathTopology(a, b) {
  return a.length === b.length && a.every((cmd, i) => cmd[0] === b[i][0] && cmd.length === b[i].length);
}

function flattenPathContours(path) {
  const contours = [];
  let contour = null, x = 0, y = 0;
  const add = (px, py) => {
    const points = contour.points;
    const last = points[points.length - 1];
    if (!last || Math.hypot(px - last[0], py - last[1]) > 1e-6) points.push([px, py]);
  };
  const flattenQuadratic = (x0, y0, cx, cy, x1, y1, depth = 0) => {
    const chord = Math.hypot(x1 - x0, y1 - y0);
    const flatness = chord
      ? Math.abs((y1 - y0) * cx - (x1 - x0) * cy + x1 * y0 - y1 * x0) / chord
      : Math.hypot(cx - x0, cy - y0);
    if (flatness <= 0.25 || depth >= 10) { add(x1, y1); return; }
    const x01 = (x0 + cx) / 2, y01 = (y0 + cy) / 2;
    const x12 = (cx + x1) / 2, y12 = (cy + y1) / 2;
    const xm = (x01 + x12) / 2, ym = (y01 + y12) / 2;
    flattenQuadratic(x0, y0, x01, y01, xm, ym, depth + 1);
    flattenQuadratic(xm, ym, x12, y12, x1, y1, depth + 1);
  };
  for (const cmd of path) {
    if (cmd[0] === 'M') {
      contour = { points: [[+cmd[1], +cmd[2]]], closed: false };
      contours.push(contour); x = +cmd[1]; y = +cmd[2];
    } else if (cmd[0] === 'L' && contour) {
      x = +cmd[1]; y = +cmd[2]; add(x, y);
    } else if (cmd[0] === 'Q' && contour) {
      const x0 = x, y0 = y;
      flattenQuadratic(x0, y0, +cmd[1], +cmd[2], +cmd[3], +cmd[4]);
      x = +cmd[3]; y = +cmd[4];
    } else if (cmd[0] === 'Z' && contour) {
      contour.closed = true;
      const first = contour.points[0];
      x = first[0]; y = first[1]; contour = null;
    } else if (cmd[0] !== 'Z') return [];
  }
  return contours;
}

function resampleContour(points, closed, segmentCount) {
  if (!points.length) return [];
  const polyline = points.slice();
  if (closed && (polyline[0][0] !== polyline[polyline.length - 1][0] || polyline[0][1] !== polyline[polyline.length - 1][1])) polyline.push(polyline[0]);
  const lengths = [0];
  for (let i = 1; i < polyline.length; i++) {
    const a = polyline[i - 1], b = polyline[i];
    lengths.push(lengths[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = lengths[lengths.length - 1];
  if (total < 1e-6) return Array.from({ length: closed ? segmentCount : segmentCount + 1 }, () => points[0].slice());
  const sampleCount = closed ? segmentCount : segmentCount + 1;
  const output = [];
  for (let sample = 0; sample < sampleCount; sample++) {
    const distance = total * sample / segmentCount;
    let index = 1;
    while (index < lengths.length - 1 && lengths[index] < distance) index++;
    const a = polyline[index - 1], b = polyline[index];
    const span = lengths[index] - lengths[index - 1];
    const t = span ? (distance - lengths[index - 1]) / span : 0;
    output.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return output;
}

function readStyleCount(r) {
  let count = r.readUI8();
  if (count === 0xff) count = r.readUI16();
  return count;
}

function readMorphFillStyle(r, bitmapReferences) {
  const type = r.readUI8();
  if (type === 0) {
    const a = colorToCss(r.readRGBA()), b = colorToCss(r.readRGBA());
    return { start: { type: 'solid', color: a }, end: { type: 'solid', color: b } };
  }
  if (type === 0x10 || type === 0x12 || type === 0x13) {
    const startMatrix = r.readMatrix(), endMatrix = r.readMatrix();
    const spreadMode = r.readUB(2), interpolationMode = r.readUB(2);
    const n = r.readUB(4), startStops = [], endStops = [];
    for (let i = 0; i < n; i++) {
      startStops.push({ ratio: r.readUI8(), color: colorToCss(r.readRGBA()) });
      endStops.push({ ratio: r.readUI8(), color: colorToCss(r.readRGBA()) });
    }
    const base = { type: type === 0x10 ? 'linear' : 'radial', spreadMode, interpolationMode };
    const start = { ...base, matrix: startMatrix, stops: startStops };
    const end = { ...base, matrix: endMatrix, stops: endStops };
    if (type === 0x13) {
      start.focal = r.readSI16() / 256;
      end.focal = r.readSI16() / 256;
    }
    return { start, end };
  }
  if (type >= 0x40 && type <= 0x43) {
    const position = r.bytePos;
    const bitmapId = r.readUI16(), startMatrix = r.readMatrix(), endMatrix = r.readMatrix();
    bitmapReferences?.push({ id: bitmapId, position });
    const base = { type: 'bitmap', bitmapId, repeat: type === 0x40 || type === 0x42, smoothed: type === 0x40 || type === 0x41 };
    return { start: { ...base, matrix: startMatrix }, end: { ...base, matrix: endMatrix } };
  }
  throw new Error(`Unsupported morph fill style ${type}`);
}

function readMorphLineStyle(r, v2, bitmapReferences) {
  const startWidth = r.readUI16(), endWidth = r.readUI16();
  if (v2) {
    const startCap = r.readUB(2), join = r.readUB(2), hasFill = r.readUB(1);
    const noHScale = !!r.readUB(1), noVScale = !!r.readUB(1), pixelHinting = !!r.readUB(1); r.readUB(5);
    const noClose = !!r.readUB(1), endCap = r.readUB(2);
    const miterLimit = join === 2 ? r.readUI16() / 256 : undefined;
    r.align();
    const common = { noClose, startCap, endCap, joinStyle: join, miterLimit, noHScale, noVScale, pixelHinting };
    if (hasFill) {
      const fill = readMorphFillStyle(r, bitmapReferences);
      return {
        start: { ...common, width: startWidth, color: fill.start.color, fill: fill.start },
        end: { ...common, width: endWidth, color: fill.end.color, fill: fill.end },
      };
    }
    return {
      start: { ...common, width: startWidth, color: colorToCss(r.readRGBA()) },
      end: { ...common, width: endWidth, color: colorToCss(r.readRGBA()) },
    };
  }
  return { start: { width: startWidth, color: colorToCss(r.readRGBA()) }, end: { width: endWidth, color: colorToCss(r.readRGBA()) } };
}

function readMorphEdges(r, endShape) {
  let fillBits = r.readUB(4), lineBits = r.readUB(4);
  let x = 0, y = 0, fill0 = 0, fill1 = 0, line = 0;
  let startsStroke = true;
  const edges = [], styles = [];
  while (!r.eof) {
    const type = r.readUB(1);
    if (!type) {
      const newStyles = r.readUB(1), hasLine = r.readUB(1), hasFill1 = r.readUB(1), hasFill0 = r.readUB(1), hasMove = r.readUB(1);
      if (!(newStyles || hasLine || hasFill1 || hasFill0 || hasMove)) break;
      if (hasMove) {
        const bits = r.readUB(5);
        x = r.readSB(bits); y = r.readSB(bits);
        startsStroke = true;
      }
      if (hasFill0) { const value = r.readUB(fillBits); if (!endShape) fill0 = value; }
      if (hasFill1) { const value = r.readUB(fillBits); if (!endShape) fill1 = value; }
      if (hasLine) {
        const value = r.readUB(lineBits);
        if (!endShape) {
          startsStroke ||= line !== value;
          line = value;
        }
      }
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
    edges.push(edge); styles.push({ fill0, fill1, line, startsStroke });
    startsStroke = false;
  }
  r.align();
  return { edges, styles };
}

function parsedMorphDraws(records, fills, lines, sharedStyles = records.styles) {
  const fillEdges = [], strokes = [];
  for (let i = 0; i < records.edges.length; i++) {
    const edge = records.edges[i], style = sharedStyles[i];
    if (style.fill1) fillEdges.push({ style: style.fill1, edge });
    if (style.fill0) fillEdges.push({ style: style.fill0, edge: reverseEdge(edge) });
    if (style.line) strokes.push({ style: style.line, edge, startsStroke: style.startsStroke || records.styles[i].startsStroke });
  }
  return buildDrawList({ fillStyles: fills, lineStyles: lines, fills: fillEdges, strokes }, true);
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
  /** @type {StrokeEdge[]} */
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
  let startsStroke = true;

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
        startsStroke = true;
      }
      if (stateFillStyle0) fill0 = r.readUB(numFillBits);
      if (stateFillStyle1) fill1 = r.readUB(numFillBits);
      if (stateLineStyle) {
        const nextLine = r.readUB(numLineBits);
        startsStroke ||= line !== nextLine;
        line = nextLine;
      }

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
        startsStroke = true;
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
    if (line > 0) {
      strokes.push({ style: lineOffset + line, edge, startsStroke });
      startsStroke = false;
    }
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
 * @param {{ fillStyles: FillStyle[], lineStyles: LineStyle[], fills: {style:number,edge:Edge}[], strokes: StrokeEdge[] }} parsed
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

  /** @type {Map<number, StrokeEdge[]>} */
  const byLine = new Map();
  for (const stroke of strokes) {
    if (!byLine.has(stroke.style)) byLine.set(stroke.style, []);
    byLine.get(stroke.style).push(stroke);
  }
  for (const idx of [...byLine.keys()].sort((a, b) => a - b)) {
    const ls = lineStyles[idx - 1];
    if (!ls) continue;
    const path = strokePathCommands(byLine.get(idx), !ls.noClose);
    if (!path.length) continue;
    draws.push({
      stroke: { ...ls, width: ls.width / 20, fill: ls.fill ? serializeFill(ls.fill) : undefined },
      path,
    });
  }

  return draws;
}

/** Build each authored pen run without rejoining edges across a MoveTo or line-style change. */
function strokePathCommands(strokes, close) {
  const path = [];
  let first, last;
  const finish = () => {
    if (close && last && first.x0 === last.x1 && first.y0 === last.y1) path.push(['Z']);
  };
  for (const { edge, startsStroke } of strokes) {
    if (startsStroke || !last || last.x1 !== edge.x0 || last.y1 !== edge.y0) {
      finish();
      first = edge;
      path.push(['M', edge.x0 / 20, edge.y0 / 20]);
    }
    emitEdge(path, edge, 20);
    last = edge;
  }
  finish();
  return path;
}

/**
 * @param {FillStyle} fs
 * @returns {FillStyle}
 */
function serializeFill(fs) {
  if (fs.type === 'solid') return fs;
  if (fs.type === 'linear' || fs.type === 'radial') {
    return {
      type: fs.type,
      matrix: scaleMatrixToPixels(fs.matrix, 20),
      stops: fs.stops,
      focal: fs.focal,
      spreadMode: fs.spreadMode,
      interpolationMode: fs.interpolationMode,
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
 * Convert the destination from twips to pixels. The renderer uses pixels for
 * both the gradient square and image samples. SWF gradient coordinates use
 * twips, while SWF bitmap coordinates are already image pixels.
 */
function scaleMatrixToPixels(m, sourceUnitsPerPixel = 1) {
  if (!m) return { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const divisor = 20 / sourceUnitsPerPixel;
  return {
    a: m.a / divisor,
    b: m.b / divisor,
    c: m.c / divisor,
    d: m.d / divisor,
    tx: m.tx / 20,
    ty: m.ty / 20,
  };
}

/**
 * @param {Edge[]} edges
 * @param {boolean} close
 * @returns {PathCmd[]}
 */
function edgesToPathCommands(edges, close, coordinateScale = 20) {
  if (!edges || !edges.length) return [];
  const used = new Uint8Array(edges.length);
  /** @type {PathCmd[]} */
  const cmds = [];

  for (let start = 0; start < edges.length; start++) {
    if (used[start]) continue;
    used[start] = 1;
    let e = edges[start];
    cmds.push(['M', e.x0 / coordinateScale, e.y0 / coordinateScale]);
    emitEdge(cmds, e, coordinateScale);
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
      emitEdge(cmds, e, coordinateScale);
      x = e.x1;
      y = e.y1;
    }
  }
  return cmds;
}

/** Decode a DefineFont glyph SHAPE into EM-square path commands. */
export function decodeGlyphShape(rawData) {
  const r = new BitReader(rawData);
  let fillBits = r.readUB(4), lineBits = r.readUB(4);
  let fill0 = 0, fill1 = 0, line = 0, x = 0, y = 0;
  const fills = [];
  while (!r.eof) {
    const typeFlag = r.readUB(1);
    if (!typeFlag) {
      const newStyles = r.readUB(1), hasLine = r.readUB(1), hasFill1 = r.readUB(1), hasFill0 = r.readUB(1), hasMove = r.readUB(1);
      if (!(newStyles || hasLine || hasFill1 || hasFill0 || hasMove)) break;
      if (hasMove) { const bits = r.readUB(5); x = r.readSB(bits); y = r.readSB(bits); }
      if (hasFill0) fill0 = r.readUB(fillBits);
      if (hasFill1) fill1 = r.readUB(fillBits);
      if (hasLine) line = r.readUB(lineBits);
      if (newStyles) throw new Error('Glyph shapes cannot contain NewStyles records');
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
    if (fill1) fills.push(edge);
    if (fill0) fills.push(reverseEdge(edge));
    // Glyph SHAPEs have no line styles, but consume the record if one is present.
    if (line) throw new Error('Glyph outline unexpectedly uses a line style');
  }
  const path = edgesToPathCommands(fills, true, 1);
  return path.length ? { path } : null;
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
      spreadMode: grad.spreadMode,
      interpolationMode: grad.interpolationMode,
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
  const spreadMode = r.readUB(2);
  const interpolationMode = r.readUB(2);
  const n = r.readUB(4);
  /** @type {{ ratio: number, color: string }[]} */
  const stops = [];
  for (let i = 0; i < n; i++) {
    stops.push({ ratio: r.readUI8(), color: colorToCss(readColor(r, version >= 3)) });
  }
  const focalPos = focal ? r.readSI16() / 256 : 0;
  return { stops, focal: focalPos, spreadMode, interpolationMode };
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
  const startCap = r.readUB(2);
  const joinStyle = r.readUB(2);
  const hasFill = r.readUB(1);
  const noHScale = !!r.readUB(1);
  const noVScale = !!r.readUB(1);
  const pixelHinting = !!r.readUB(1);
  r.readUB(5);
  const noClose = !!r.readUB(1);
  const endCap = r.readUB(2);
  const miterLimit = joinStyle === 2 ? r.readUI16() / 256 : undefined;
  let color;
  let fill;
  if (hasFill) {
    fill = readFillStyle(r, version);
    if (fill.type === 'solid') color = fill.color;
  } else {
    color = colorToCss(readColor(r, true));
  }
  return { width, color, fill, noClose, startCap, endCap, joinStyle, miterLimit, noHScale, noVScale, pixelHinting };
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
