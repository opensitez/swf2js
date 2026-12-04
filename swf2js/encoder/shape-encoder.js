// DefineShape3/4 bodies from display-list draws (the shape decoder's output format):
// `{ fill, path, evenOdd }` or `{ stroke: { width, color, cap, join, ... }, path }`, with path
// commands M, L, Q and Z in pixels.
//
// Each draw becomes its own style layer (StateNewStyles), so draws stack in order as they do in
// the display list, whatever their geometry. Coordinates are snapped to twips and every edge
// delta is taken between snapped absolute points, so a shape never drifts.
import { BitWriter, parseColor, signedBits } from './bit-writer.js';

const TWIPS = 20;
// Edge deltas are at most 17-bit signed fields (NumBits is 4 bits, plus 2).
const MAX_DELTA = 65535;
const CAPS = { round: 0, none: 1, butt: 1, square: 2 };
const JOINS = { round: 0, bevel: 1, miter: 2 };

const twips = value => Math.round(value * TWIPS);

/** Fill style record (FILLSTYLE) for DefineShape3/4. */
function writeFillStyle(w, fill, report, shapeVersion, hasBitmap) {
  if (!fill || fill.type === 'solid') {
    w.writeUI8(0x00);
    w.writeRGBA(parseColor(fill?.color ?? '#000000'));
    return;
  }
  if (fill.type === 'linear' || fill.type === 'radial') {
    // DefineShape3 (before SWF 8): no focal point, spread or interpolation modes, 8 stops.
    let focal = fill.type === 'radial' && fill.focal ? fill.focal : 0;
    if (focal && shapeVersion < 4) {
      report?.('Gradient focal points (need SWF 8)');
      focal = 0;
    }
    const legacy = shapeVersion < 4;
    if (legacy && (fill.spreadMode || fill.interpolationMode)) report?.('Gradient spread and interpolation modes (need SWF 8)');
    w.writeUI8(fill.type === 'linear' ? 0x10 : focal ? 0x13 : 0x12);
    const m = fill.matrix ?? {};
    // Gradient matrices keep SWF scale terms; translation is in pixels.
    w.writeMatrix({ a: m.a ?? 1, b: m.b ?? 0, c: m.c ?? 0, d: m.d ?? 1, tx: twips(m.tx ?? 0), ty: twips(m.ty ?? 0) });
    let stops = fill.stops ?? [];
    const maxStops = legacy ? 8 : 15;
    if (stops.length > maxStops) {
      report?.(`Gradients with more than ${maxStops} colors (first ${maxStops} kept)`);
      stops = stops.slice(0, maxStops);
    }
    w.writeUB(legacy ? 0 : fill.spreadMode ?? 0, 2);
    w.writeUB(legacy ? 0 : fill.interpolationMode ?? 0, 2);
    w.writeUB(stops.length, 4);
    for (const stop of stops) {
      w.writeUI8(Math.max(0, Math.min(255, Math.round(stop.ratio ?? 0))));
      w.writeRGBA(parseColor(stop.color));
    }
    if (focal) w.writeFixed8(Math.max(-1, Math.min(1, focal)));
    return;
  }
  if (fill.type === 'bitmap') {
    // 0x40 repeating, 0x41 clipped; +2 for no smoothing.
    w.writeUI8((fill.repeat ? 0x40 : 0x41) | (fill.smoothed === false ? 0x02 : 0));
    // 0xFFFF is "no bitmap": used when the image could not be written.
    const present = fill.bitmapId != null && (!hasBitmap || hasBitmap(fill.bitmapId));
    w.writeUI16(present ? fill.bitmapId : 0xffff);
    const m = fill.matrix ?? {};
    // Bitmap matrices map image pixels to twips.
    w.writeMatrix({ a: (m.a ?? 1) * TWIPS, b: (m.b ?? 0) * TWIPS, c: (m.c ?? 0) * TWIPS, d: (m.d ?? 1) * TWIPS, tx: twips(m.tx ?? 0), ty: twips(m.ty ?? 0) });
    return;
  }
  report?.(`Unsupported fill type ${fill.type} (drawn black)`);
  w.writeUI8(0x00);
  w.writeRGBA({ r: 0, g: 0, b: 0, a: 255 });
}

/** Line style record: LINESTYLE (DefineShape3) or LINESTYLE2 (DefineShape4). */
function writeLineStyle(w, stroke, shapeVersion, report, hasBitmap) {
  const width = Math.max(0, Math.min(65535, twips(stroke.width ?? 1)));
  if (shapeVersion < 4) {
    if (stroke.fill) report?.('Filled strokes (need SWF 8, first color used)');
    if ((stroke.cap && stroke.cap !== 'round') || (stroke.join && stroke.join !== 'round')) {
      report?.('Line caps and joins other than round (need SWF 8)');
    }
    w.writeUI16(width);
    w.writeRGBA(parseColor(stroke.fill?.stops?.[0]?.color ?? stroke.fill?.color ?? stroke.color, stroke.alpha ?? 1));
    return;
  }
  const cap = typeof stroke.startCap === 'number' ? stroke.startCap : CAPS[stroke.cap] ?? 0;
  const endCap = typeof stroke.endCap === 'number' ? stroke.endCap : cap;
  const join = typeof stroke.joinStyle === 'number' ? stroke.joinStyle : JOINS[stroke.join] ?? 0;
  w.writeUI16(width);
  w.writeUB(cap, 2);
  w.writeUB(join, 2);
  w.writeUB(stroke.fill ? 1 : 0, 1);
  w.writeUB(stroke.noHScale ? 1 : 0, 1);
  w.writeUB(stroke.noVScale ? 1 : 0, 1);
  w.writeUB(stroke.pixelHinting ? 1 : 0, 1);
  w.writeUB(0, 5);
  w.writeUB(stroke.noClose ? 1 : 0, 1);
  w.writeUB(endCap, 2);
  if (join === 2) w.writeFixed8(stroke.miterLimit ?? 3);
  if (stroke.fill) writeFillStyle(w, stroke.fill, report, shapeVersion, hasBitmap);
  else w.writeRGBA(parseColor(stroke.color, stroke.alpha ?? 1));
}

function writeStraightEdge(w, dx, dy) {
  if (!dx && !dy) return;
  // Long edges are split so each delta fits a 17-bit field.
  if (Math.abs(dx) > MAX_DELTA || Math.abs(dy) > MAX_DELTA) {
    const hx = Math.trunc(dx / 2), hy = Math.trunc(dy / 2);
    writeStraightEdge(w, hx, hy);
    writeStraightEdge(w, dx - hx, dy - hy);
    return;
  }
  const bits = Math.max(2, signedBits(dx, dy));
  w.writeUB(1, 1); // Edge record.
  w.writeUB(1, 1); // Straight.
  w.writeUB(bits - 2, 4);
  if (dx && dy) {
    w.writeUB(1, 1); // General line.
    w.writeSB(dx, bits);
    w.writeSB(dy, bits);
  } else {
    w.writeUB(0, 1);
    w.writeUB(dx ? 0 : 1, 1); // Vertical when there is no x delta.
    w.writeSB(dx || dy, bits);
  }
}

/** Quadratic edge between absolute twip points; split in half while deltas are too large. */
function writeCurvedEdge(w, x0, y0, cx, cy, x, y) {
  const deltas = [cx - x0, cy - y0, x - cx, y - cy];
  if (deltas.some(value => Math.abs(value) > MAX_DELTA)) {
    const ax = Math.round((x0 + cx) / 2), ay = Math.round((y0 + cy) / 2);
    const bx = Math.round((cx + x) / 2), by = Math.round((cy + y) / 2);
    const mx = Math.round((ax + bx) / 2), my = Math.round((ay + by) / 2);
    writeCurvedEdge(w, x0, y0, ax, ay, mx, my);
    writeCurvedEdge(w, mx, my, bx, by, x, y);
    return;
  }
  if (deltas.every(value => !value)) return;
  const bits = Math.max(2, signedBits(...deltas));
  w.writeUB(1, 1);
  w.writeUB(0, 1); // Curved.
  w.writeUB(bits - 2, 4);
  for (const value of deltas) w.writeSB(value, bits);
}

/** Bounds in twips of the draws' points, widened by half of each stroke. */
function drawsBounds(draws, withStrokes) {
  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  for (const draw of draws) {
    const pad = withStrokes && draw.stroke ? twips(draw.stroke.width ?? 1) / 2 : 0;
    for (const command of draw.path ?? []) {
      for (let i = 1; i + 1 < command.length; i += 2) {
        const x = twips(command[i]), y = twips(command[i + 1]);
        xMin = Math.min(xMin, x - pad); xMax = Math.max(xMax, x + pad);
        yMin = Math.min(yMin, y - pad); yMax = Math.max(yMax, y + pad);
      }
    }
  }
  if (xMin === Infinity) return { xMin: 0, xMax: 0, yMin: 0, yMax: 0 };
  return { xMin: Math.floor(xMin), xMax: Math.ceil(xMax), yMin: Math.floor(yMin), yMax: Math.ceil(yMax) };
}

/**
 * Encode a shape character body. `shapeVersion` is 3 (DefineShape3) or 4 (DefineShape4, SWF 8).
 * `report(message)` receives anything that could not be written exactly.
 */
export function encodeShape(characterId, draws, { shapeVersion = 4, report = null, hasBitmap = null } = {}) {
  const w = new BitWriter();
  w.writeUI16(characterId);
  w.writeRect(drawsBounds(draws, true));
  if (shapeVersion >= 4) {
    w.writeRect(drawsBounds(draws, false));
    const scaling = draws.some(draw => draw.stroke && !draw.stroke.noHScale && !draw.stroke.noVScale);
    const nonScaling = draws.some(draw => draw.stroke && (draw.stroke.noHScale || draw.stroke.noVScale));
    w.writeUB(0, 5);
    w.writeUB(0, 1); // UsesFillWindingRule: even-odd, as Flash fills.
    w.writeUB(nonScaling ? 1 : 0, 1);
    w.writeUB(scaling ? 1 : 0, 1);
  }
  // Initial style arrays are empty; every draw brings its own.
  w.writeUI8(0);
  w.writeUI8(0);
  let fillBits = 0, lineBits = 0;
  w.writeUB(fillBits, 4);
  w.writeUB(lineBits, 4);

  for (const draw of draws) {
    const path = draw.path ?? [];
    if (!path.length) continue;
    const isStroke = !!draw.stroke;
    // A style remains selected across StateNewStyles. Clear the previous selection
    // while its index widths are still active, especially when switching fill to line.
    if (fillBits || lineBits) {
      w.writeUB(0, 2); // Non-edge record without StateNewStyles.
      w.writeUB(lineBits ? 1 : 0, 1);
      w.writeUB(fillBits ? 1 : 0, 1);
      w.writeUB(0, 2); // FillStyle0 and MoveTo.
      w.writeUB(0, fillBits);
      w.writeUB(0, lineBits);
    }
    // StyleChangeRecord with only StateNewStyles: the new arrays, then their index widths.
    w.writeUB(0, 1);
    w.writeUB(1, 1); // StateNewStyles
    w.writeUB(0, 4); // LineStyle, FillStyle1, FillStyle0, MoveTo
    w.writeUI8(isStroke ? 0 : 1);
    if (!isStroke) writeFillStyle(w, draw.fill, report, shapeVersion, hasBitmap);
    w.writeUI8(isStroke ? 1 : 0);
    if (isStroke) writeLineStyle(w, draw.stroke, shapeVersion, report, hasBitmap);
    fillBits = isStroke ? 0 : 1;
    lineBits = isStroke ? 1 : 0;
    w.writeUB(fillBits, 4);
    w.writeUB(lineBits, 4);

    let x = null, y = null, startX = 0, startY = 0, selected = false;
    for (const command of path) {
      const op = command[0];
      if (op === 'M') {
        const mx = twips(command[1]), my = twips(command[2]);
        const moveBits = signedBits(mx, my);
        w.writeUB(0, 1);
        w.writeUB(0, 1); // StateNewStyles
        w.writeUB(!selected && isStroke ? 1 : 0, 1); // LineStyle
        w.writeUB(!selected && !isStroke ? 1 : 0, 1); // FillStyle1
        w.writeUB(0, 1); // FillStyle0
        w.writeUB(1, 1); // MoveTo
        w.writeUB(moveBits, 5);
        w.writeSB(mx, moveBits);
        w.writeSB(my, moveBits);
        if (!selected) w.writeUB(1, isStroke ? lineBits : fillBits);
        selected = true;
        x = startX = mx;
        y = startY = my;
      } else if (x === null) {
        continue; // Edges before any MoveTo have no start point.
      } else if (op === 'L') {
        const nx = twips(command[1]), ny = twips(command[2]);
        writeStraightEdge(w, nx - x, ny - y);
        x = nx; y = ny;
      } else if (op === 'Q') {
        const cx = twips(command[1]), cy = twips(command[2]), nx = twips(command[3]), ny = twips(command[4]);
        writeCurvedEdge(w, x, y, cx, cy, nx, ny);
        x = nx; y = ny;
      } else if (op === 'Z') {
        writeStraightEdge(w, startX - x, startY - y);
        x = startX; y = startY;
      }
    }
  }
  w.writeUB(0, 6); // EndShapeRecord
  w.align();
  return w.toBytes();
}
