import { bitmapDisplayImage } from './bitmap-image.js';
import { cursorFlag } from './cursor-flag.js';
import { DisplayObject, DisplayObjectContainer, cssColor, gradientStops } from './display.js';
import { Matrix, Rectangle } from './geom.js';
import { spriteMark } from './marks.js';
import {
  startSpriteMouseDrag, stopSpriteMouseDrag, startSpriteTouchDrag, stopSpriteTouchDrag,
} from './sprite-drag.js';

export class GraphicsPathCommand {
  static NO_OP = 0;
  static MOVE_TO = 1;
  static LINE_TO = 2;
  static CURVE_TO = 3;
  static WIDE_LINE_TO = 4;
  static WIDE_MOVE_TO = 5;
  static CUBIC_CURVE_TO = 6;
}

export class GraphicsPathWinding {
  static EVEN_ODD = 'evenOdd';
  static NON_ZERO = 'nonZero';
}

function gradientFill(type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio) {
  return { gradientType: type || 'linear', colors: colors || [], alphas: alphas || [], ratios: ratios || [], matrix: matrix || null,
    spreadMethod: spreadMethod || 'pad', interpolationMethod: interpolationMethod || 'rgb', focalPointRatio: +focalPointRatio || 0 };
}

function strokeGradient(ctx, fill) {
  const m = fill.matrix || new Matrix();
  const repeat = fill.spreadMethod === 'repeat' || fill.spreadMethod === 'reflect';
  let gradient, first = 0, last = repeat ? 7 : 0;
  if (fill.gradientType === 'radial') {
    const focus = fill.focalPointRatio * 819.2;
    const x = m.tx + m.a * focus, y = m.ty + m.b * focus;
    gradient = ctx.createRadialGradient(x, y, 0, m.tx + (m.tx - x) * last, m.ty + (m.ty - y) * last,
      Math.max(0.01, Math.hypot(m.a, m.b) * 819.2 * (last + 1)));
  } else {
    // Gradient colors are constant along its transformed Y axis, including under shear.
    const length = m.c * m.c + m.d * m.d;
    const projection = length && (m.a * m.d - m.b * m.c) / length;
    const x = length ? m.d * projection : m.a, y = length ? -m.c * projection : m.b;
    first = repeat ? -4 : 0;
    last = repeat ? 4 : 0;
    const from = (first * 2 - 1) * 819.2, to = (last * 2 + 1) * 819.2;
    gradient = ctx.createLinearGradient(m.tx + x * from, m.ty + y * from, m.tx + x * to, m.ty + y * to);
  }
  const stops = gradientStops({ ...fill, spreadMethod: 'pad' });
  for (let tile = first; tile <= last; tile++) {
    const reverse = fill.spreadMethod === 'reflect' && Math.abs(tile % 2) === 1;
    for (let i = 0; i < stops.length; i++) {
      const stop = stops[reverse ? stops.length - 1 - i : i];
      const ratio = (tile - first + (reverse ? 1 - stop.ratio : stop.ratio)) / (last - first + 1);
      gradient.addColorStop(ratio, cssColor(stop.color, stop.alpha));
    }
  }
  return gradient;
}

/** Canvas-backed AS3/AS2 Graphics — records commands, replayed in renderTree. */

export class Graphics {
  constructor() {
    this._cmds = [];
    this._fill = null;
    this._line = null;
  }
  clear() {
  this._cmds = [];
  this._fill = null;
  this._line = null;
  }
  beginFill(color, alpha) {
  this._fill = { color: cssColor(color, alpha), alpha: alpha == null ? 1 : +alpha };
  this._cmds.push({ op: 'fill', fill: this._fill });
  }
  beginBitmapFill(bitmap, matrix, repeat, smooth) {
  this._fill = { bitmap: bitmap, matrix: matrix, repeat: repeat !== false, smooth: !!smooth };
  this._cmds.push({ op: 'fill', fill: this._fill });
  }
  beginGradientFill(type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio) {
  this._fill = gradientFill(type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio);
  this._cmds.push({ op: 'fill', fill: this._fill });
  }
  lineBitmapStyle(bitmap, matrix, repeat, smooth) {
    if (!this._line) return;
    this._line = { ...this._line, fill: { bitmap, matrix, repeat: repeat !== false, smooth: !!smooth } };
    this._cmds.push({ op: 'lineStyle', line: this._line });
  }
  lineGradientStyle(type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio) {
    if (!this._line) return;
    const fill = gradientFill(type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio);
    this._line = { ...this._line, fill };
    this._cmds.push({ op: 'lineStyle', line: this._line });
  }
  endFill() {
  this._cmds.push({ op: 'endFill' });
  this._fill = null;
  }
  lineStyle(thickness, color, alpha, pixelHinting, scaleMode, caps, joints, miterLimit) {
    this._setLineStyle(thickness == null ? NaN : Math.min(255, Math.max(0, +thickness)), color, alpha, pixelHinting, scaleMode, caps, joints, miterLimit);
  }
  _setLineStyle(width, color, alpha, pixelHinting, scaleMode, caps, joints, miterLimit) {
  this._line = {
    width,
    color: cssColor(color == null ? 0 : color, alpha),
    pixelHinting: !!pixelHinting,
    scaleMode: scaleMode || 'normal',
    cap: caps === 'none' ? 'butt' : (caps === 'square' || caps === 'round' ? caps : 'round'),
    join: joints === 'miter' || joints === 'bevel' || joints === 'round' ? joints : 'round',
    miterLimit: miterLimit == null || isNaN(+miterLimit) ? 3 : Math.min(255, Math.max(1, +miterLimit)),
  }
  this._cmds.push({ op: 'lineStyle', line: this._line });
  }
  moveTo(x, y) { this._cmds.push({ op: 'M', x: +x || 0, y: +y || 0 }); };
  lineTo(x, y) { this._cmds.push({ op: 'L', x: +x || 0, y: +y || 0 }); };
  curveTo(cx, cy, x, y) {
  this._cmds.push({ op: 'Q', cx: +cx || 0, cy: +cy || 0, x: +x || 0, y: +y || 0 });
  }
  cubicCurveTo(c1x, c1y, c2x, c2y, x, y) {
  this._cmds.push({ op: 'C', c1x: +c1x || 0, c1y: +c1y || 0, c2x: +c2x || 0, c2y: +c2y || 0, x: +x || 0, y: +y || 0 });
  }
  drawPath(commands, data, winding) {
  if (!commands || !data) return;
  var values = data;
  var index = 0;
  var decoded = [];
  var move = function () {
    if (index + 1 >= values.length) { index = values.length; return null; }
    return { x: +values[index++], y: +values[index++] };
  }
  var rules = GraphicsPathWinding;
  var rule = winding === rules.EVEN_ODD || winding === 'evenodd' ? 'evenodd' : 'nonzero';
  for (var i = 0; i < commands.length; i++) {
    var command = commands[i] | 0;
    switch (command) {
      case GraphicsPathCommand.NO_OP:
        break;
      case GraphicsPathCommand.MOVE_TO:
      case GraphicsPathCommand.LINE_TO: {
        var point = move();
        if (!point) return;
        decoded.push({ op: command === GraphicsPathCommand.MOVE_TO ? 'M' : 'L', x: point.x, y: point.y });
        break;
      }
      case GraphicsPathCommand.CURVE_TO: {
        var control = move(), end = move();
        if (!control || !end) return;
        decoded.push({ op: 'Q', cx: control.x, cy: control.y, x: end.x, y: end.y });
        break;
      }
      case GraphicsPathCommand.WIDE_LINE_TO:
      case GraphicsPathCommand.WIDE_MOVE_TO:
        // The first pair carries obsolete line-width values; coordinates follow it.
        index += 2;
        var widePoint = move();
        if (!widePoint) return;
        decoded.push({ op: command === GraphicsPathCommand.WIDE_MOVE_TO ? 'M' : 'L', x: widePoint.x, y: widePoint.y });
        break;
      case GraphicsPathCommand.CUBIC_CURVE_TO: {
        var c1 = move(), c2 = move(), cubicEnd = move();
        if (!c1 || !c2 || !cubicEnd) return;
        decoded.push({ op: 'C', c1x: c1.x, c1y: c1.y, c2x: c2.x, c2y: c2.y, x: cubicEnd.x, y: cubicEnd.y });
        break;
      }
      default:
        // Unknown commands have no specified payload width; stop so later operands stay aligned.
        return;
    }
  }
  this._cmds.push({ op: 'winding', rule: rule });
  for (var d = 0; d < decoded.length; d++) this._cmds.push(decoded[d]);
  }
  drawTriangles(vertices, indices, uvtData, culling) {
  if (!vertices || vertices.length < 6) return;
  var count = indices && indices.length ? indices.length : vertices.length / 2;
  var mode = culling || 'none';
  var vertexCount = Math.floor(vertices.length / 2);
  var stride = uvtData && uvtData.length >= vertexCount * 3 ? 3 : 2;
  var textured = !!(uvtData && uvtData.length >= vertexCount * 2);
  var triangles = [];
  function vertexIndex(i) { return indices && indices.length ? indices[i] | 0 : i; }
  for (var i = 0; i + 2 < count; i += 3) {
    var ia = vertexIndex(i), ib = vertexIndex(i + 1), ic = vertexIndex(i + 2);
    if (ia < 0 || ib < 0 || ic < 0 || ia * 2 + 1 >= vertices.length || ib * 2 + 1 >= vertices.length || ic * 2 + 1 >= vertices.length) continue;
    var ax = +vertices[ia * 2], ay = +vertices[ia * 2 + 1];
    var bx = +vertices[ib * 2], by = +vertices[ib * 2 + 1];
    var cx = +vertices[ic * 2], cy = +vertices[ic * 2 + 1];
    var area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if ((mode === 'positive' && area > 0) || (mode === 'negative' && area < 0)) continue;
    if (textured) {
      var points = [[ax, ay], [bx, by], [cx, cy]];
      var uvs = [ia, ib, ic].map(function (index) {
        return { u: +uvtData[index * stride], v: +uvtData[index * stride + 1], t: stride === 3 ? +uvtData[index * stride + 2] : 1 };
      });
      if (uvs.every(function (uv) { return Number.isFinite(uv.u) && Number.isFinite(uv.v) && Number.isFinite(uv.t) && uv.t !== 0; })) {
        triangles.push({ points: points, uvs: uvs });
        continue;
      }
    }
    this._cmds.push(
      { op: 'M', x: ax, y: ay }, { op: 'L', x: bx, y: by },
      { op: 'L', x: cx, y: cy }, { op: 'Z' }
    );
  }
  if (triangles.length) this._cmds.push({ op: 'triangles', triangles: triangles });
  }
  drawRect(x, y, w, h) {
  x = +x || 0; y = +y || 0; w = +w || 0; h = +h || 0;
  this.moveTo(x, y);
  this.lineTo(x + w, y);
  this.lineTo(x + w, y + h);
  this.lineTo(x, y + h);
  this._cmds.push({ op: 'Z' });
  }
  drawCircle(x, y, r) {
  x = +x || 0; y = +y || 0; r = +r || 0;
  this._cmds.push({ op: 'circle', x: x, y: y, r: Math.abs(r) });
  }
  drawEllipse(x, y, width, height) {
  x = +x || 0; y = +y || 0; width = +width || 0; height = +height || 0;
  var cx = x + width / 2, cy = y + height / 2;
  var rx = Math.abs(width) / 2, ry = Math.abs(height) / 2;
  var k = 0.5522847498;
  this._cmds.push(
    { op: 'M', x: cx + rx, y: cy },
    { op: 'C', c1x: cx + rx, c1y: cy + ry * k, c2x: cx + rx * k, c2y: cy + ry, x: cx, y: cy + ry },
    { op: 'C', c1x: cx - rx * k, c1y: cy + ry, c2x: cx - rx, c2y: cy + ry * k, x: cx - rx, y: cy },
    { op: 'C', c1x: cx - rx, c1y: cy - ry * k, c2x: cx - rx * k, c2y: cy - ry, x: cx, y: cy - ry },
    { op: 'C', c1x: cx + rx * k, c1y: cy - ry, c2x: cx + rx, c2y: cy - ry * k, x: cx + rx, y: cy },
    { op: 'Z' }
  );
  }
  drawRoundRect(x, y, w, h, ellipseW, ellipseH) {
  x = +x || 0; y = +y || 0; w = +w || 0; h = +h || 0;
  var rx = Math.min(Math.abs(+ellipseW || 0) / 2, Math.abs(w) / 2);
  var ry = Math.min(Math.abs(ellipseH == null ? ellipseW : ellipseH) / 2, Math.abs(h) / 2);
  this.drawRoundRectComplex(x, y, w, h, rx, ry, rx, ry, rx, ry, rx, ry);
  }
  drawRoundRectComplex(x, y, width, height,
    topLeftRadiusX, topLeftRadiusY, topRightRadiusX, topRightRadiusY,
    bottomLeftRadiusX, bottomLeftRadiusY, bottomRightRadiusX, bottomRightRadiusY) {
  x = +x || 0; y = +y || 0; width = +width || 0; height = +height || 0;
  var left = Math.min(x, x + width), right = Math.max(x, x + width);
  var top = Math.min(y, y + height), bottom = Math.max(y, y + height);
  function rx(value) { return Math.max(0, Math.min(Math.abs(+value || 0), (right - left) / 2)); }
  function ry(value) { return Math.max(0, Math.min(Math.abs(+value || 0), (bottom - top) / 2)); }
  var tlx = rx(topLeftRadiusX), tly = ry(topLeftRadiusY);
  var trx = rx(topRightRadiusX), try_ = ry(topRightRadiusY);
  var blx = rx(bottomLeftRadiusX), bly = ry(bottomLeftRadiusY);
  var brx = rx(bottomRightRadiusX), bry = ry(bottomRightRadiusY);
  var k = 0.5522847498;
  this._cmds.push(
    { op: 'M', x: left + tlx, y: top },
    { op: 'L', x: right - trx, y: top },
    { op: 'C', c1x: right - trx + trx * k, c1y: top, c2x: right, c2y: top + try_ - try_ * k, x: right, y: top + try_ },
    { op: 'L', x: right, y: bottom - bry },
    { op: 'C', c1x: right, c1y: bottom - bry + bry * k, c2x: right - brx + brx * k, c2y: bottom, x: right - brx, y: bottom },
    { op: 'L', x: left + blx, y: bottom },
    { op: 'C', c1x: left + blx - blx * k, c1y: bottom, c2x: left, c2y: bottom - bly + bly * k, x: left, y: bottom - bly },
    { op: 'L', x: left, y: top + tly },
    { op: 'C', c1x: left, c1y: top + tly - tly * k, c2x: left + tlx - tlx * k, c2y: top, x: left + tlx, y: top },
    { op: 'Z' }
  );
  }
  getBounds(includeStrokes) {
  var xs = [], ys = [], strokePadding = 0, line = null;
  for (var i = 0; i < this._cmds.length; i++) {
    var c = this._cmds[i];
    if (c.op === 'lineStyle') line = c.line;
    else if (includeStrokes !== false && line && line.width >= 0 && c.op !== 'M' &&
        (c.x != null || c.op === 'Z' || c.op === 'triangles' || c.op === 'path')) {
      // The local envelope is conservative for square caps and miter joins.
      var extension = Math.max(line.cap === 'square' ? Math.SQRT2 : 1, line.join === 'miter' ? line.miterLimit : 1);
      strokePadding = Math.max(strokePadding, (line.width || 1) * extension / 2);
    }
    if (c.x != null) xs.push(c.x);
    if (c.y != null) ys.push(c.y);
    if (c.cx != null) xs.push(c.cx);
    if (c.cy != null) ys.push(c.cy);
    if (c.c1x != null) { xs.push(c.c1x, c.c2x); ys.push(c.c1y, c.c2y); }
    if (c.r != null) { xs.push(c.x - c.r, c.x + c.r); ys.push(c.y - c.r, c.y + c.r); }
    if (c.bounds) { xs.push(c.bounds[0], c.bounds[2]); ys.push(c.bounds[1], c.bounds[3]); }
    if (c.op === 'triangles') for (var ti = 0; ti < c.triangles.length; ti++) {
      for (var pi = 0; pi < c.triangles[ti].points.length; pi++) {
        xs.push(c.triangles[ti].points[pi][0]); ys.push(c.triangles[ti].points[pi][1]);
      }
    }
  }
  if (!xs.length || !ys.length) return new Rectangle();
  var x0 = Math.min.apply(Math, xs), y0 = Math.min.apply(Math, ys);
  return new Rectangle(x0 - strokePadding, y0 - strokePadding,
    Math.max.apply(Math, xs) - x0 + strokePadding * 2,
    Math.max.apply(Math, ys) - y0 + strokePadding * 2);
  }
  containsPoint(x, y, matrix, fillsOnly) {
  if (typeof Path2D === 'undefined' || typeof Path2D.prototype?.moveTo !== 'function' ||
      typeof document === 'undefined') return false;
  var ctx = Graphics._hitCtx;
  if (!ctx) {
    var canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    ctx = Graphics._hitCtx = canvas.getContext('2d');
  }
  if (!ctx) return false;
  var path = new Path2D(), found = false, filling = false;
  var fillRule = 'nonzero', strokes = graphicsStrokeRuns();
  function hitStroke(run) {
    if (fillsOnly || typeof ctx.isPointInStroke !== 'function') return false;
    var plan = graphicsStrokePlan(run.line, matrix);
    var point = plan.control ? plan.control(x, y) : [x, y];
    applyGraphicsLineStyle(ctx, run.line, plan.width);
    return ctx.isPointInStroke(buildGraphicsStrokePath(run, plan), point[0], point[1]);
  }
  function flush() {
    return (found && filling && ctx.isPointInPath(path, x, y, fillRule)) || strokes.flush(hitStroke);
  }
  for (var i = 0; i < this._cmds.length; i++) {
    var c = this._cmds[i];
    if (c.op === 'winding' || c.op === 'fill' || c.op === 'endFill') {
      if (flush()) return true;
      path = new Path2D(); found = false;
      if (c.op === 'winding') fillRule = c.rule || 'nonzero';
      else filling = c.op === 'fill';
    } else if (c.op === 'lineStyle') {
      strokes.setLine(c.line);
    } else if (c.op === 'path') {
      if (flush()) return true;
      path = new Path2D(); found = false;
      if ((filling && ctx.isPointInPath(c.path, x, y)) || strokes.visit({ path: c.path }, hitStroke)) return true;
    } else if (c.op === 'triangles') {
      if (flush()) return true;
      path = new Path2D(); found = false;
      for (var ti = 0; ti < c.triangles.length; ti++) {
        var triangleRun = { commands: graphicsTriangleCommands(c.triangles[ti].points) };
        if ((filling && ctx.isPointInPath(buildGraphicsStrokePath(triangleRun, {}), x, y, fillRule)) ||
            strokes.visit(triangleRun, hitStroke)) return true;
      }
    } else {
      appendGraphicsPath(path, c);
      strokes.append(c);
      found = true;
    }
  }
  return flush();
  }
  _paint(ctx, maskFill) {
  if (!ctx || !this._cmds.length) return;
  var path = null;
  var pathHasCommands = false;
  var filling = false;
  var fillStyle = null;
  var activeFill = null;
  var strokes = graphicsStrokeRuns();
  var fillRule = 'nonzero';
  function bitmapPattern(ctx, fill) {
    const image = bitmapDisplayImage(fill.bitmap.bitmapData || fill.bitmap) || fill.bitmap;
    try {
      const pattern = ctx.createPattern(image, fill.repeat ? 'repeat' : 'no-repeat');
      const m = fill.matrix;
      if (m && typeof pattern?.setTransform === 'function') pattern.setTransform({ a: m.a, b: m.b, c: m.c, d: m.d, e: m.tx, f: m.ty });
      return pattern || '#888';
    } catch (_) { return '#888'; }
  }
  function paintStroke(run) {
    var matrix = null;
    if ((run.line.width === 0 || run.line.pixelHinting || run.line.scaleMode !== 'normal') && typeof ctx.getTransform === 'function') {
      var m = ctx.getTransform();
      matrix = new Matrix(m.a, m.b, m.c, m.d, m.e, m.f);
    }
    var plan = graphicsStrokePlan(run.line, matrix);
    var strokePath = buildGraphicsStrokePath(run, plan);
    applyGraphicsLineStyle(ctx, run.line, plan.width);
    const bitmap = run.line.fill?.bitmap;
    if (bitmap) {
      ctx.save();
      ctx.imageSmoothingEnabled = run.line.fill.smooth;
    }
    ctx.strokeStyle = bitmap ? bitmapPattern(ctx, run.line.fill) : run.line.fill?.gradientType ? strokeGradient(ctx, run.line.fill) : run.line.color;
    if (plan.pen && typeof ctx.getTransform === 'function') {
      var pen = plan.pen;
      ctx.save();
      ctx.setTransform(pen.a, pen.b, pen.c, pen.d, pen.tx, pen.ty);
      ctx.stroke(strokePath);
      ctx.restore();
    } else ctx.stroke(strokePath);
    if (bitmap) ctx.restore();
  }
  function paintFill(path, rule) {
    ctx.fillStyle = fillStyle;
    if (activeFill?.bitmap) {
      var smoothing = ctx.imageSmoothingEnabled;
      ctx.imageSmoothingEnabled = activeFill.smooth;
      try { ctx.fill(path, rule); }
      finally { ctx.imageSmoothingEnabled = smoothing; }
      return;
    }
    var m = activeFill?.gradientType && activeFill.matrix;
    if (m && typeof path.addPath === 'function' && typeof ctx.transform === 'function') {
      var determinant = m.a * m.d - m.b * m.c;
      if (determinant && Number.isFinite(determinant)) {
        var a = m.d / determinant, b = -m.b / determinant;
        var c = -m.c / determinant, d = m.a / determinant;
        var e = -a * m.tx - c * m.ty, f = -b * m.tx - d * m.ty;
        if ([a, b, c, d, e, f].every(Number.isFinite)) {
          // Canvas uses the current transform when painting a gradient.
          var gradientPath = new Path2D();
          gradientPath.addPath(path, { a: a, b: b, c: c, d: d, e: e, f: f });
          ctx.save();
          try {
            ctx.transform(m.a, m.b, m.c, m.d, m.tx, m.ty);
            ctx.fill(gradientPath, rule);
          } finally { ctx.restore(); }
          return;
        }
      }
    }
    ctx.fill(path, rule);
  }
  function flush() {
    if (!path) return;
    if (pathHasCommands && filling && fillStyle) paintFill(path, fillRule);
    strokes.flush(paintStroke);
    path = null;
    pathHasCommands = false;
  }
  function paintTexturedTriangle(triangle, img) {
    var p = triangle.points, uv = triangle.uvs;
    var w = img.naturalWidth || img.videoWidth || img.width || 0;
    var h = img.naturalHeight || img.videoHeight || img.height || 0;
    if (!w || !h) return false;
    var source = uv.map(function (value) { return [value.u * w, value.v * h]; });
    var det = (source[1][0] - source[0][0]) * (source[2][1] - source[0][1]) - (source[2][0] - source[0][0]) * (source[1][1] - source[0][1]);
    if (Math.abs(det) < 1e-10) return false;
    var x1 = p[1][0] - p[0][0], y1 = p[1][1] - p[0][1];
    var x2 = p[2][0] - p[0][0], y2 = p[2][1] - p[0][1];
    var a = (x1 * (source[2][1] - source[0][1]) - x2 * (source[1][1] - source[0][1])) / det;
    var c = (x2 * (source[1][0] - source[0][0]) - x1 * (source[2][0] - source[0][0])) / det;
    var b = (y1 * (source[2][1] - source[0][1]) - y2 * (source[1][1] - source[0][1])) / det;
    var d = (y2 * (source[1][0] - source[0][0]) - y1 * (source[2][0] - source[0][0])) / det;
    var e = p[0][0] - a * source[0][0] - c * source[0][1];
    var f = p[0][1] - b * source[0][0] - d * source[0][1];
    try {
      ctx.save();
      var clip = new Path2D(); clip.moveTo(p[0][0], p[0][1]); clip.lineTo(p[1][0], p[1][1]); clip.lineTo(p[2][0], p[2][1]); clip.closePath();
      ctx.clip(clip);
      ctx.transform(a, b, c, d, e, f);
      ctx.imageSmoothingEnabled = activeFill.smooth;
      ctx.drawImage(img, 0, 0);
      ctx.restore();
      return true;
    } catch (_) { try { ctx.restore(); } catch (_) {} return false; }
  }
  function lerpPoint(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }
  function perspectiveUv(vertices, weights) {
    var denominator = 0, u = 0, v = 0;
    for (var k = 0; k < 3; k++) {
      var q = weights[k] / vertices[k].t;
      denominator += q; u += q * vertices[k].u; v += q * vertices[k].v;
    }
    return { u: u / denominator, v: v / denominator, t: 1 };
  }
  function paintTriangle(triangle, img) {
    var p = triangle.points, uv = triangle.uvs;
    var minT = Math.min(uv[0].t, uv[1].t, uv[2].t), maxT = Math.max(uv[0].t, uv[1].t, uv[2].t);
    var subdivisions = maxT / minT > 1.05 ? Math.min(12, Math.max(2, Math.ceil(Math.log(maxT / minT) / Math.log(1.2)))) : 1;
    if (subdivisions === 1) { paintTexturedTriangle(triangle, img); return; }
    var grid = [];
    for (var row = 0; row <= subdivisions; row++) {
      grid[row] = [];
      for (var col = 0; col <= row; col++) {
        var wa = 1 - row / subdivisions, wb = (row - col) / subdivisions, wc = col / subdivisions;
        var weights = [wa, wb, wc];
        grid[row][col] = {
          p: [wa * p[0][0] + wb * p[1][0] + wc * p[2][0], wa * p[0][1] + wb * p[1][1] + wc * p[2][1]],
          uv: perspectiveUv(uv, weights), weights: weights,
  }
      }
    }
    for (var r = 0; r < subdivisions; r++) for (var c = 0; c <= r; c++) {
      var a = grid[r][c], b = grid[r + 1][c], d = grid[r + 1][c + 1];
      paintTexturedTriangle({ points: [a.p, b.p, d.p], uvs: [a.uv, b.uv, d.uv] }, img);
      if (c < r) {
        var e = grid[r + 1][c + 1], f = grid[r][c + 1];
        paintTexturedTriangle({ points: [a.p, e.p, f.p], uvs: [a.uv, e.uv, f.uv] }, img);
      }
    }
  }
  for (var i = 0; i < this._cmds.length; i++) {
    var c = this._cmds[i];
    if (c.op === 'winding') {
      flush();
      fillRule = c.rule || 'nonzero';
    } else if (c.op === 'fill') {
      flush();
      filling = true;
      activeFill = maskFill ? null : c.fill || null;
      if (maskFill) {
        fillStyle = '#fff';
      } else if (c.fill && c.fill.gradientType) {
        var focal = c.fill.focalPointRatio * 819.2;
        var grad = c.fill.gradientType === 'radial'
          ? ctx.createRadialGradient(focal, 0, 0, 0, 0, 819.2)
          : ctx.createLinearGradient(-819.2, 0, 819.2, 0);
        var stops = gradientStops(c.fill);
        for (var gi = 0; gi < stops.length; gi++) {
          try { grad.addColorStop(stops[gi].ratio, cssColor(stops[gi].color, stops[gi].alpha)); } catch (_) {}
        }
        fillStyle = grad;
      } else if (c.fill && c.fill.bitmap) {
        fillStyle = bitmapPattern(ctx, c.fill);
      } else {
        fillStyle = (c.fill && c.fill.color) || '#000';
      }
      path = new Path2D();
    } else if (c.op === 'endFill') {
      flush();
      filling = false;
      fillStyle = null;
      activeFill = null;
    } else if (c.op === 'lineStyle') {
      if (!maskFill) strokes.setLine(c.line);
    } else if (c.op === 'path') {
      flush();
      if (filling && fillStyle) paintFill(c.path, 'nonzero');
      strokes.visit({ path: c.path }, paintStroke);
    } else if (c.op === 'triangles') {
      flush();
      var bitmap = activeFill && activeFill.bitmap;
      var image = bitmap && (bitmapDisplayImage(bitmap.bitmapData || bitmap) || bitmap);
      for (var ti = 0; ti < c.triangles.length; ti++) {
        var triangle = c.triangles[ti];
        var triangleRun = { commands: graphicsTriangleCommands(triangle.points) };
        if (filling && triangle.uvs && image && typeof ctx.clip === 'function' && typeof ctx.transform === 'function' && typeof ctx.drawImage === 'function') {
          paintTriangle(triangle, image);
        } else if (filling && fillStyle) {
          paintFill(buildGraphicsStrokePath(triangleRun, {}), fillRule);
        }
        strokes.visit(triangleRun, paintStroke);
      }
    } else {
      if (!path) path = new Path2D();
      appendGraphicsPath(path, c);
      strokes.append(c);
      pathHasCommands = true;
    }
  }
  flush();
  }

}

export function appendGraphicsPath(path, command, anchor, control, offset) {
  var op = command.op;
  if (op === 'Z') { path.closePath(); return; }
  if (op === 'circle') {
    path.moveTo(command.x + command.r, command.y);
    path.arc(command.x, command.y, command.r, 0, Math.PI * 2);
    path.closePath();
    return;
  }
  var p = anchor ? anchor(command.x, command.y, offset) : [command.x, command.y];
  if (op === 'M') path.moveTo(p[0], p[1]);
  else if (op === 'L') path.lineTo(p[0], p[1]);
  else if (op === 'Q') {
    var q = control ? control(command.cx, command.cy) : [command.cx, command.cy];
    path.quadraticCurveTo(q[0], q[1], p[0], p[1]);
  } else if (op === 'C') {
    var c1 = control ? control(command.c1x, command.c1y) : [command.c1x, command.c1y];
    var c2 = control ? control(command.c2x, command.c2y) : [command.c2x, command.c2y];
    path.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], p[0], p[1]);
  }
}

// Move the centerline into pen coordinates while keeping its stage position fixed.
export function graphicsStrokePlan(line, matrix) {
  var width = line.width === 0 ? 1 : line.width;
  var fixed = line.width === 0 || line.scaleMode === 'none';
  if (!fixed && !line.pixelHinting && line.scaleMode === 'normal') return { width: width };
  matrix = matrix || new Matrix();
  var det = matrix.a * matrix.d - matrix.b * matrix.c;
  var invertible = isFinite(det) && Math.abs(det) >= 1e-12;
  var pen, pathMatrix;
  if (fixed) {
    pen = new Matrix();
    pathMatrix = matrix;
  } else if (invertible && (line.scaleMode === 'horizontal' || line.scaleMode === 'vertical')) {
    var sx = line.scaleMode === 'horizontal' ? Math.hypot(matrix.a, matrix.b) : 1;
    var sy = line.scaleMode === 'vertical' ? Math.hypot(matrix.c, matrix.d) : 1;
    pen = new Matrix(matrix.a / sx, matrix.b / sx, matrix.c / sy, matrix.d / sy, matrix.tx, matrix.ty);
    pathMatrix = new Matrix(sx, 0, 0, sy);
  }

  var effectivePen = pen || matrix;
  var hinting = line.pixelHinting && invertible;
  var oddWidth = false;
  if (hinting) {
    var scaleX = Math.hypot(effectivePen.a, effectivePen.b);
    var scaleY = Math.hypot(effectivePen.c, effectivePen.d);
    var dot = effectivePen.a * effectivePen.c + effectivePen.b * effectivePen.d;
    if (Math.abs(scaleX - scaleY) <= scaleX * 1e-8 && Math.abs(dot) <= scaleX * scaleY * 1e-8) {
      var outputWidth = Math.max(1, Math.round(width * scaleX));
      width = outputWidth / scaleX;
      oddWidth = outputWidth % 2 === 1;
    }
  }

  function toPen(x, y) {
    return [pathMatrix.a * x + pathMatrix.c * y + pathMatrix.tx,
      pathMatrix.b * x + pathMatrix.d * y + pathMatrix.ty];
  }
  function snap(value, half) {
    return half ? Math.floor(value) + 0.5 : Math.round(value);
  }
  function hint(x, y, axes) {
    var px = snap(matrix.a * x + matrix.c * y + matrix.tx, axes & 1) - matrix.tx;
    var py = snap(matrix.b * x + matrix.d * y + matrix.ty, axes & 2) - matrix.ty;
    var lx = (matrix.d * px - matrix.c * py) / det, ly = (-matrix.b * px + matrix.a * py) / det;
    return pathMatrix ? toPen(lx, ly) : [lx, ly];
  }
  function hintCircle(command) {
    // Transform the analytic arc by its snapped device-space bounds. An
    // ellipse stays analytic, including when the parent matrix has shear.
    var x = matrix.a * command.x + matrix.c * command.y + matrix.tx;
    var y = matrix.b * command.x + matrix.d * command.y + matrix.ty;
    var rx = command.r * Math.hypot(matrix.a, matrix.c);
    var ry = command.r * Math.hypot(matrix.b, matrix.d);
    var left = snap(x - rx, oddWidth), right = snap(x + rx, oddWidth);
    var top = snap(y - ry, oddWidth), bottom = snap(y + ry, oddWidth);
    if (!(right > left && bottom > top)) return pathMatrix;
    var sx = (right - left) / (2 * rx), sy = (bottom - top) / (2 * ry);
    var adjusted = new Matrix(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty);
    adjusted.concat(new Matrix(sx, 0, 0, sy, (left + right) / 2 - x * sx, (top + bottom) / 2 - y * sy));
    return adjusted.concat(new Matrix(effectivePen.a, effectivePen.b, effectivePen.c, effectivePen.d,
      effectivePen.tx, effectivePen.ty).invert());
  }
  return {
    width: width, pen: pen, pathMatrix: pathMatrix,
    control: pathMatrix ? toPen : null,
    anchor: hinting ? hint : pathMatrix ? toPen : null,
    circle: hinting ? hintCircle : null,
    oddWidthMatrix: oddWidth ? matrix : null,
  };
}

export function graphicsStrokeAnchorOffsets(commands, matrix) {
  var offsets = new Map(), start, previous;
  for (var command of commands) {
    var next = command.op === 'Z' ? start : command.op === 'circle' ? null : command;
    if (previous && next && (command.op === 'L' || command.op === 'Z')) {
      var dx = next.x - previous.x, dy = next.y - previous.y;
      var x = Math.abs(matrix.a * dx + matrix.c * dy);
      var y = Math.abs(matrix.b * dx + matrix.d * dy);
      // Bit 0 shifts stage x for vertical edges, bit 1 shifts stage y for horizontal edges.
      var axes = x < 1e-8 && y > 1e-8 ? 1 : y < 1e-8 && x > 1e-8 ? 2 : 0;
      if (axes) {
        offsets.set(previous, (offsets.get(previous) || 0) | axes);
        offsets.set(next, (offsets.get(next) || 0) | axes);
      }
    }
    if (command.op === 'M' || command.op === 'circle') start = next;
    previous = next;
  }
  return offsets;
}

export function buildGraphicsStrokePath(run, plan) {
  if (run.path && !plan.pathMatrix) return run.path;
  var path = new Path2D();
  function addTransformed(source, m) {
    path.addPath(source, { a: m.a, b: m.b, c: m.c, d: m.d, e: m.tx, f: m.ty });
  }
  if (run.path) addTransformed(run.path, plan.pathMatrix);
  else {
    var offsets = plan.oddWidthMatrix && graphicsStrokeAnchorOffsets(run.commands, plan.oddWidthMatrix);
    for (var i = 0; i < run.commands.length; i++) {
      var command = run.commands[i];
      var circleMatrix = command.op === 'circle' && (plan.circle ? plan.circle(command) : plan.pathMatrix);
      if (circleMatrix) {
        var circle = new Path2D();
        appendGraphicsPath(circle, command);
        addTransformed(circle, circleMatrix);
      } else appendGraphicsPath(path, command, plan.anchor, plan.control, offsets && offsets.get(command));
    }
  }
  return path;
}

export function graphicsTriangleCommands(points) {
  return [
    { op: 'M', x: points[0][0], y: points[0][1] },
    { op: 'L', x: points[1][0], y: points[1][1] },
    { op: 'L', x: points[2][0], y: points[2][1] },
    { op: 'Z' },
  ];
}

export function applyGraphicsLineStyle(ctx, line, width) {
  ctx.lineWidth = width;
  ctx.lineCap = line.cap;
  ctx.lineJoin = line.join;
  ctx.miterLimit = line.miterLimit;
}

// Split stroke paths at lineStyle changes without splitting the fill path.
export function graphicsStrokeRuns() {
  var line = null, commands = null, runs = [], startsAtSubpath = true;
  var x = 0, y = 0, startX = 0, startY = 0;
  return {
    setLine: function (nextLine) {
      line = nextLine && nextLine.width >= 0 ? nextLine : null;
      commands = null;
    },
    append: function (command) {
      if (line) {
        if (!commands) {
          commands = [];
          if (command.op !== 'M' && command.op !== 'circle') commands.push({ op: 'M', x: x, y: y });
          startsAtSubpath = x === startX && y === startY;
          runs.push({ commands: commands, line: line });
        }
        if (command.op === 'M' || command.op === 'circle') startsAtSubpath = true;
        if (command.op === 'Z' && !startsAtSubpath) commands.push({ op: 'L', x: startX, y: startY });
        else commands.push(command);
      }
      if (command.op === 'M') { startX = command.x; startY = command.y; }
      if (command.op === 'Z') { x = startX; y = startY; }
      else if (command.op === 'circle') { startX = x = command.x + command.r; startY = y = command.y; }
      else if (command.x != null) { x = command.x; y = command.y; }
    },
    flush: function (visit) {
      var hit = runs.some(visit);
      runs = [];
      commands = null;
      return hit;
    },
    visit: function (run, visit) {
      if (!line) return false;
      run.line = line;
      return visit(run);
    },
  };
}


export class Sprite extends DisplayObjectContainer {
  constructor() {
    super();
    this.graphics = new Graphics();
    this._dropTarget = null;
  }

  startDrag(lockCenter, bounds) {
    startSpriteMouseDrag(this, lockCenter, bounds);
  }

  stopDrag() {
    stopSpriteMouseDrag(this);
  }

  startTouchDrag(id, lockCenter, bounds) {
    startSpriteTouchDrag(this, id, lockCenter, bounds);
  }

  stopTouchDrag(id) {
    stopSpriteTouchDrag(this, id);
  }
}
Sprite.prototype[spriteMark] = true;
Object.defineProperties(Sprite.prototype, {
  buttonMode: cursorFlag('_buttonMode', false),
  useHandCursor: cursorFlag('_useHandCursor', true),
  dropTarget: {
    configurable: true,
    enumerable: true,
    get: function () { return this._dropTarget == null ? null : this._dropTarget; },
  },
});

export class Shape extends DisplayObject {
  constructor() {
    super();
    this.graphics = new Graphics();
  }
}
