import { resolveStreamAudioTime } from '../../../swooflib/stream-time.js';
export { resolveStreamAudioTime };
import { defineTextAdvancePixels, fontOutlineScale } from '../../../swooflib/glyph-metrics.js';
import { isEncodablePath, PathWriter } from '../../../swooflib/path-stream.js';

/**
 * @fileoverview Emit browser timeline + display-list runtime JS.
 *
 * SWF timelines are FPS keyframes: each ShowFrame is one frame at FRAME_RATE.
 * Classic tweens are already baked by the authoring tool into per-frame PlaceObject
 * moves — we replay those deltas (or land on an absolute rebuild) at the SWF rate.
 * Root DoAction scripts are registered into FRAME_SCRIPTS[frame] and run on enter.
 */

/**
 * @param {{ frames: object[], characters: Record<string, object> }} displayList
 * @param {object} opts
 * @param {number} opts.frameRate
 * @param {number} opts.frameCount - SWF header frame count (fallback)
 * @param {number} opts.stageW
 * @param {number} opts.stageH
 * @param {string} opts.backgroundColor
 * @returns {string} JS source (no IIFE wrapper) defining timeline, displayList, helpers
 */

export function pointOnStroke(contours, px, py, stroke, radius = Math.max(0.5, (stroke.width || 1) / 2)) {
  var startCap = stroke.startCap == null ? 0 : stroke.startCap;
  var endCap = stroke.endCap == null ? 0 : stroke.endCap;
  var joinStyle = stroke.joinStyle == null ? 0 : stroke.joinStyle;
  var miterLimit = stroke.miterLimit == null ? 10 : Math.max(0, stroke.miterLimit);
  function withinCircle(x, y) {
    var dx = px - x, dy = py - y;
    return dx * dx + dy * dy <= radius * radius;
  }
  function withinPolygon(poly) {
    var inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var a = poly[i], b = poly[j];
      var cross = (px - a[0]) * (b[1] - a[1]) - (py - a[1]) * (b[0] - a[0]);
      var dot = (px - a[0]) * (b[0] - a[0]) + (py - a[1]) * (b[1] - a[1]);
      if (Math.abs(cross) < 1e-6 && dot >= 0 && dot <= (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) return true;
      if ((a[1] > py) !== (b[1] > py) && px < (b[0] - a[0]) * (py - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
  }
  function joinHit(prev, vertex, next) {
    var ux = vertex[0] - prev[0], uy = vertex[1] - prev[1];
    var vx = next[0] - vertex[0], vy = next[1] - vertex[1];
    var ul = Math.hypot(ux, uy), vl = Math.hypot(vx, vy);
    if (!ul || !vl) return false;
    ux /= ul; uy /= ul; vx /= vl; vy /= vl;
    var turn = ux * vy - uy * vx;
    if (Math.abs(turn) < 1e-8) return false;
    if (joinStyle === 0) return withinCircle(vertex[0], vertex[1]);
    var side = turn > 0 ? -1 : 1;
    var p1 = [vertex[0] - uy * radius * side, vertex[1] + ux * radius * side];
    var p2 = [vertex[0] - vy * radius * side, vertex[1] + vx * radius * side];
    if (joinStyle !== 2) return withinPolygon([vertex, p1, p2]); // bevel
    var denom = ux * vy - uy * vx;
    var qx = p2[0] - p1[0], qy = p2[1] - p1[1];
    var t = (qx * vy - qy * vx) / denom;
    var miter = [p1[0] + t * ux, p1[1] + t * uy];
    if (Math.hypot(miter[0] - vertex[0], miter[1] - vertex[1]) / radius > miterLimit) {
      return withinPolygon([vertex, p1, p2]);
    }
    return withinPolygon([p1, miter, p2, vertex]);
  }
  function capHit(point, adjacent, cap, isStart) {
    var dx = isStart ? adjacent[0] - point[0] : point[0] - adjacent[0];
    var dy = isStart ? adjacent[1] - point[1] : point[1] - adjacent[1];
    var len = Math.hypot(dx, dy);
    if (!len) return false;
    dx /= len; dy /= len;
    var along = (px - point[0]) * dx + (py - point[1]) * dy;
    var across = Math.abs((px - point[0]) * -dy + (py - point[1]) * dx);
    if (cap === 0) return (isStart ? along <= 0 : along >= 0) && along * along + across * across <= radius * radius;
    if (cap === 2) return (isStart ? along >= -radius && along <= 0 : along >= 0 && along <= radius) && across <= radius;
    return false; // no cap / butt
  }
  for (var ci = 0; ci < contours.length; ci++) {
    var contour = contours[ci], pts = contour;
    var uniqueCount = contour.closed && pts.length > 1 ? pts.length - 1 : pts.length;
    if (uniqueCount < 2) continue;
    var segmentCount = contour.closed ? uniqueCount : uniqueCount - 1;
    for (var si = 0; si < segmentCount; si++) {
      var nextIndex = (si + 1) % uniqueCount;
      var a = pts[si], b = pts[nextIndex], dx = b[0] - a[0], dy = b[1] - a[1];
      var len = Math.hypot(dx, dy);
      if (!len) continue;
      var ux = dx / len, uy = dy / len;
      var along = (px - a[0]) * ux + (py - a[1]) * uy;
      var across = Math.abs((px - a[0]) * -uy + (py - a[1]) * ux);
      if (along >= 0 && along <= len && across <= radius) return true;
    }
    if (!contour.closed) {
      if (capHit(pts[0], pts[1], startCap, true) || capHit(pts[uniqueCount - 1], pts[uniqueCount - 2], endCap, false)) return true;
    }
    var firstJoin = contour.closed ? 0 : 1;
    var lastJoin = contour.closed ? uniqueCount : uniqueCount - 1;
    for (var ji = firstJoin; ji < lastJoin; ji++) {
      var prev = pts[(ji - 1 + uniqueCount) % uniqueCount];
      var vertex = pts[ji % uniqueCount];
      var next = pts[(ji + 1) % uniqueCount];
      if (joinStyle === 0 ? withinCircle(vertex[0], vertex[1]) : joinHit(prev, vertex, next)) return true;
    }
  }
  return false;
}

/** Build the outer cap geometry for an open SWF stroke with unequal caps. */
export function unequalStrokeCaps(commands, startCap, endCap, radius) {
  startCap = startCap == null ? 0 : startCap;
  endCap = endCap == null ? 0 : endCap;
  if (startCap === endCap || radius <= 0) return null;
  var path = null, x = 0, y = 0, first = null, last = null;
  function cap(endpoint, kind) {
    if (kind !== 0 && kind !== 2) return;
    var px = endpoint[0], py = endpoint[1], dx = endpoint[2], dy = endpoint[3];
    var length = Math.hypot(dx, dy);
    if (!length) return;
    path = path || new Path2D();
    var nx = -dy * radius / length, ny = dx * radius / length;
    path.moveTo(px - nx, py - ny);
    if (kind === 0) {
      var angle = Math.atan2(dy, dx);
      path.arc(px, py, radius, angle - Math.PI / 2, angle + Math.PI / 2);
    } else {
      dx *= radius / length; dy *= radius / length;
      path.lineTo(px - nx + dx, py - ny + dy);
      path.lineTo(px + nx + dx, py + ny + dy);
      path.lineTo(px + nx, py + ny);
    }
    path.closePath();
  }
  function flush() {
    if (first) { cap(first, startCap); cap(last, endCap); }
    first = last = null;
  }
  for (var i = 0; i < commands.length; i++) {
    var command = commands[i], op = command[0];
    if (op === 'Z') { first = last = null; continue; }
    if (op === 'M') { flush(); x = command[1]; y = command[2]; continue; }
    if (op !== 'L' && op !== 'Q') continue;
    var endX = command[command.length - 2], endY = command[command.length - 1];
    var startDx = x - command[1], startDy = y - command[2];
    var endDx = op === 'Q' ? endX - command[1] : endX - x;
    var endDy = op === 'Q' ? endY - command[2] : endY - y;
    if (!startDx && !startDy) { startDx = x - endX; startDy = y - endY; }
    if (!endDx && !endDy) { endDx = endX - x; endDy = endY - y; }
    if (startDx || startDy) {
      if (!first) first = [x, y, startDx, startDy];
      last = [endX, endY, endDx, endDy];
    }
    x = endX; y = endY;
  }
  flush();
  return path;
}
/**
 * Test a button hit character in stage coordinates. The function is embedded
 * in emitted timelines and kept exportable so its geometry rules can be tested
 * independently of browser canvas input.
 */
export function buttonRecordsFor(info, state) {
  var records = state === 'hit' ? (info.buttonHitStates ?? info.buttonStates?.hit) : info.buttonStates?.[state];
  if (Array.isArray(records)) return records;
  records = records || info.buttonStates?.up || info.buttonUp;
  return Array.isArray(records) ? records : records ? [records] : [];
}

export function hitTestButtonGeometry(characters, characterId, matrix, x, y, spritePlay, depth = 0, clip, fillsOnly = false, acceptsClip, morphRatio, bitmapHit) {
  function combine(a, b) {
    a = a || { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    b = b || { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    return {
      a: a.a * b.a + a.c * b.b, b: a.b * b.a + a.d * b.b,
      c: a.a * b.c + a.c * b.d, d: a.b * b.c + a.d * b.d,
      tx: a.a * b.tx + a.c * b.ty + a.tx, ty: a.b * b.tx + a.d * b.ty + a.ty,
    };
  }
  function localPoint(m, px, py) {
    var det = m.a * m.d - m.b * m.c;
    if (!det) return null;
    px -= m.tx / 20; py -= m.ty / 20;
    return { x: (m.d * px - m.c * py) / det, y: (-m.b * px + m.a * py) / det };
  }
  function boundsHit(bounds, point) {
    return !!bounds && bounds.w != null && bounds.h != null && point.x >= bounds.x && point.y >= bounds.y &&
      point.x <= bounds.x + bounds.w && point.y <= bounds.y + bounds.h;
  }
  function pathContours(commands) {
    var cache = hitTestButtonGeometry._pathContourCache;
    if (!cache && typeof WeakMap !== 'undefined') cache = hitTestButtonGeometry._pathContourCache = new WeakMap();
    if (cache && commands && cache.has(commands)) return cache.get(commands);
    var contours = [], contour = null, px = 0, py = 0;
    function begin(x, y) { contour = [[x, y]]; contours.push(contour); px = x; py = y; }
    function flattenQuadratic(x0, y0, cx, cy, x1, y1, depth) {
      var dx = x1 - x0, dy = y1 - y0, length = Math.sqrt(dx * dx + dy * dy);
      var flatness = length
        ? Math.abs(dy * cx - dx * cy + dx * y0 - dy * x0) / length
        : Math.sqrt((cx - x0) * (cx - x0) + (cy - y0) * (cy - y0));
      if (flatness <= 0.05 || depth >= 12) {
        contour.push([x1, y1]);
        return;
      }
      var x01 = (x0 + cx) / 2, y01 = (y0 + cy) / 2;
      var x12 = (cx + x1) / 2, y12 = (cy + y1) / 2;
      var xm = (x01 + x12) / 2, ym = (y01 + y12) / 2;
      flattenQuadratic(x0, y0, x01, y01, xm, ym, depth + 1);
      flattenQuadratic(xm, ym, x12, y12, x1, y1, depth + 1);
    }
    for (var i = 0; i < (commands || []).length; i++) {
      var c = commands[i];
      if (!c || !c.length) continue;
      if (c[0] === 'M') {
        begin(+c[1], +c[2]);
        contour.closed = false;
      }
      else if (c[0] === 'L') {
        if (!contour) begin(px, py);
        px = +c[1]; py = +c[2]; contour.push([px, py]);
      } else if (c[0] === 'Q') {
        if (!contour) begin(px, py);
        var x0 = px, y0 = py, cx = +c[1], cy = +c[2], x1 = +c[3], y1 = +c[4];
        flattenQuadratic(x0, y0, cx, cy, x1, y1, 0);
        px = x1; py = y1;
      } else if (c[0] === 'Z' && contour && contour.length) {
        var start = contour[0];
        if (px !== start[0] || py !== start[1]) contour.push([start[0], start[1]]);
        contour.closed = true;
        px = start[0]; py = start[1]; contour = null;
      }
    }
    if (cache && commands) cache.set(commands, contours);
    return contours;
  }
  function pointInDraw(draw, info, point, matrix) {
    if (fillsOnly && draw && !draw.fill) return false;
    if (!draw || !Array.isArray(draw.path) || !draw.path.length) return null;
    for (var cmdIndex = 0; cmdIndex < draw.path.length; cmdIndex++) {
      var op = draw.path[cmdIndex] && draw.path[cmdIndex][0];
      if (op !== 'M' && op !== 'L' && op !== 'Q' && op !== 'Z') return null;
    }
    var contours = pathContours(draw.path);
    if (!contours.length) return null;
    var crossings = 0, winding = 0;
    for (var ci = 0; draw.fill && ci < contours.length; ci++) {
      var pts = contours[ci];
      if (pts.length < 2) continue;
      var first = pts[0], last = pts[pts.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) pts = pts.concat([[first[0], first[1]]]);
      for (var i = 1; i < pts.length; i++) {
        var a = pts[i - 1], b = pts[i];
        var edgeDx = b[0] - a[0], edgeDy = b[1] - a[1];
        var edgeLen2 = edgeDx * edgeDx + edgeDy * edgeDy;
        var edgeT = edgeLen2 ? Math.max(0, Math.min(1, ((point.x - a[0]) * edgeDx + (point.y - a[1]) * edgeDy) / edgeLen2)) : 0;
        var edgeX = a[0] + edgeT * edgeDx, edgeY = a[1] + edgeT * edgeDy;
        if ((edgeX - point.x) * (edgeX - point.x) + (edgeY - point.y) * (edgeY - point.y) < 0.0001) return true;
        if ((a[1] > point.y) !== (b[1] > point.y)) {
          var crossingX = a[0] + (point.y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
          if (crossingX > point.x) crossings++;
        }
        if (a[1] <= point.y && b[1] > point.y && (b[0] - a[0]) * (point.y - a[1]) - (point.x - a[0]) * (b[1] - a[1]) > 0) winding++;
        else if (a[1] > point.y && b[1] <= point.y && (b[0] - a[0]) * (point.y - a[1]) - (point.x - a[0]) * (b[1] - a[1]) < 0) winding--;
      }
    }
    if (draw.fill && (draw.evenOdd || info.evenOdd ? crossings % 2 === 1 : winding !== 0)) return true;
    if (fillsOnly || !draw.stroke) return false;
    var strokePlan = prepareStrokeOutput(draw.stroke, draw.path, matrix, true);
    var strokePoint = pointInStrokePlan(strokePlan, point);
    var strokeContours = strokePlan.commands === draw.path ? contours : pathContours(strokePlan.commands);
    return pointOnStroke(strokeContours, strokePoint.x, strokePoint.y, draw.stroke, strokePlan.width / 2);
  }
  if (depth > 24 || clip && acceptsClip && !acceptsClip(clip, x, y)) return false;
  var info = characters && characters[String(characterId)];
  var m = combine(matrix, null);
  if (bitmapHit && (info?.type === 'bitmap' || clip?._swoofLoadedImage)) {
    var bitmapPoint = localPoint(m, x, y);
    return !!bitmapPoint && bitmapHit(info, characterId, clip, bitmapPoint, fillsOnly);
  }
  if (!info) return false;
  if (info.type === 'shape') {
    var shapePoint = localPoint(m, x, y);
    if (!shapePoint) return false;
    var ratio = morphRatio ?? clip?._swoofMaskRatio;
    var draws = morphDrawsFor(info, ratio);
    if (draws.length) {
      var unsupportedDraw = false;
      for (var di = 0; di < draws.length; di++) {
        var shapeHit = pointInDraw(draws[di], info, shapePoint, m);
        if (shapeHit === true) return true;
        if (shapeHit == null) unsupportedDraw = true;
      }
      return unsupportedDraw ? boundsHit(morphBoundsFor(info, ratio), shapePoint) : false;
    }
    return boundsHit(morphBoundsFor(info, ratio), shapePoint);
  }
  if (info.type === 'button') {
    return buttonRecordsFor(info, fillsOnly ? 'up' : 'hit').some(function (record) {
      return hitTestButtonGeometry(characters, record.characterId, combine(m, record.matrix),
        x, y, fillsOnly ? spritePlay : null, depth + 1, null, fillsOnly, acceptsClip, undefined, bitmapHit);
    });
  }
  if (info.type === 'sprite' && Array.isArray(info.frames) && info.frames.length) {
    var playhead = clip?._swoofTimelinePlayhead || clip?._swoofClonePlayhead || (spritePlay && spritePlay[String(characterId)]);
    var targetFrame = playhead ? Math.max(0, Math.min(info.frames.length - 1, playhead.frame | 0)) : 0;
    var entries = Object.create(null);
    for (var fi = 0; fi <= targetFrame; fi++) {
      var frame = info.frames[fi];
      if (!frame) continue;
      for (var ri = 0; ri < (frame.removes || []).length; ri++) delete entries[frame.removes[ri]];
      for (var pi = 0; pi < (frame.places || []).length; pi++) {
        var place = frame.places[pi], current = entries[place.depth];
        if (place.remove) {
          if (place.removeCharacterId == null || place.removeCharacterId === current?.characterId) delete entries[place.depth];
          continue;
        }
        if (place.tabIndex != null || (place.move && !current && place.characterId == null)) continue;
        if (place.move && current) {
          if (place.characterId != null) current.characterId = place.characterId;
          if (place.matrix) current.matrix = place.matrix;
          if (place.visible != null) current.visible = place.visible;
          if (place.clipDepth != null) current.clipDepth = place.clipDepth || undefined;
          if (place.ratio != null) current.ratio = place.ratio;
        } else {
          entries[place.depth] = {
            characterId: place.characterId != null ? place.characterId : current && current.characterId,
            matrix: place.matrix || current && current.matrix,
            visible: place.visible != null ? place.visible : current && current.visible,
            clipDepth: place.clipDepth != null ? place.clipDepth || undefined : current?.clipDepth,
            ratio: place.ratio ?? current?.ratio,
          };
        }
      }
    }
    var depths = Object.keys(entries).map(Number).sort(function (a, b) { return b - a; });
    var maskDepths = depths.filter(function (depth) {
      return entries[depth].clipDepth != null && !clip?._swoofSpriteChildren?.[characterId + ':' + depth]?._swoofTimelineMaskOverridden
        && !clip?._swoofSpriteChildren?.[characterId + ':' + depth]?._swoofReleasedFromTimeline;
    });
    for (var ei = 0; ei < depths.length; ei++) {
      var childDepth = depths[ei], child = entries[childDepth];
      var childClip = clip?._swoofSpriteChildren?.[characterId + ':' + childDepth];
      if (!child || !authoredPlacementVisible(child, childClip) || authoredPlacementDetached(childClip, clip) ||
          (child.clipDepth != null && !childClip?._swoofTimelineMaskOverridden) || child.characterId == null) continue;
      var maskedOut = maskDepths.some(function (maskDepth) {
        var mask = entries[maskDepth];
        var maskClip = clip?._swoofSpriteChildren?.[characterId + ':' + maskDepth];
        return maskDepth < childDepth && childDepth <= mask.clipDepth &&
          !hitTestButtonGeometry(characters, mask.characterId, combine(m, as3PlacementMatrix(maskClip) || mask.matrix), x, y, spritePlay,
            depth + 1, maskClip, true, undefined, mask.ratio, bitmapHit);
      });
      if (!maskedOut && hitTestButtonGeometry(characters, child.characterId, combine(m, as3PlacementMatrix(childClip) || child.matrix),
          x, y, spritePlay, depth + 1, childClip, fillsOnly, acceptsClip, child.ratio, bitmapHit)) return true;
    }
    return false;
  }
  var fallbackPoint = localPoint(m, x, y);
  return fallbackPoint ? boundsHit(info.bounds, fallbackPoint) : false;
}

/** Union all hit-state button records using their independent placements. */
export function hitTestButtonRecords(characters, records, matrix, x, y, spritePlay, bitmapHit) {
  for (var i = 0; i < (records || []).length; i++) {
    var record = records[i];
    if (!record || record.characterId == null) continue;
    var a = matrix || { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    var b = record.matrix || { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    var combined = {
      a: a.a * b.a + a.c * b.b, b: a.b * b.a + a.d * b.b,
      c: a.a * b.c + a.c * b.d, d: a.b * b.c + a.d * b.d,
      tx: a.a * b.tx + a.c * b.ty + a.tx, ty: a.b * b.tx + a.d * b.ty + a.ty,
    };
    if (hitTestButtonGeometry(characters, record.characterId, combined, x, y, spritePlay,
        0, null, false, undefined, undefined, bitmapHit)) return true;
  }
  return false;
}

/** Dispatch an AS3 mouse event with coordinates in both the clip and stage spaces. */
function authoredPointerLocal(clip, matrix, point) {
  if (!matrix && typeof clip.globalToLocal === 'function') return clip.globalToLocal(point);
  var m = matrix || { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  var det = m.a * m.d - m.b * m.c;
  if (!det) return { x: 0, y: 0 };
  var px = point.x - m.tx / 20, py = point.y - m.ty / 20;
  return { x: (m.d * px - m.c * py) / det, y: (-m.b * px + m.a * py) / det };
}

export function dispatchAs3MouseToClip(clip, MouseEventClass, matrix, point, type, nativeEvent, relatedObject) {
  if (!clip || typeof clip.dispatchEvent !== 'function' || typeof MouseEventClass !== 'function' || !point) return false;
  var source = nativeEvent || {};
  var bubbles = type !== 'rollOver' && type !== 'rollOut';
  var hover = type === 'mouseOver' || type === 'mouseOut' || type === 'mouseMove' || !bubbles;
  var event = new MouseEventClass(type, bubbles, false, 0, 0, relatedObject || null,
    source.ctrlKey || source.metaKey, source.altKey, source.shiftKey,
    type === 'mouseDown' || (hover && !!(source.buttons & 1)),
    0, source.metaKey, source.ctrlKey, source.detail);
  try {
    var local = authoredPointerLocal(clip, matrix, point);
    event.localX = local.x;
    event.localY = local.y;
  } catch (_) { event.localX = point.x; event.localY = point.y; }
  event.stageX = point.x;
  event.stageY = point.y;
  try { clip.dispatchEvent(event); return true; } catch (_) { return false; }
}

export function dispatchAs3ClickToClip(clip, MouseEventClass, matrix, point) {
  return dispatchAs3MouseToClip(clip, MouseEventClass, matrix, point, MouseEventClass && MouseEventClass.CLICK || 'click');
}

export function resolveButtonRelease(capturedKey, hitKey, cancelled = false) {
  return {
    capturedKey: capturedKey || null,
    releasedInside: !!capturedKey && !cancelled && hitKey === capturedKey,
  };
}

export function buttonStateKey(characterId, name, instancePath, birthFrame) {
  if (instancePath) return String(characterId) + ':' + instancePath + ':' + (birthFrame ?? '');
  return String(characterId) + ':' + (name || '');
}

export function hasAvm1ButtonHandlers(clip) {
  return !!clip && (typeof clip.onDragOut === 'function' || typeof clip.onDragOver === 'function' ||
    typeof clip.onPress === 'function' || typeof clip.onRelease === 'function' ||
    typeof clip.onReleaseOutside === 'function' || typeof clip.onRollOut === 'function' ||
    typeof clip.onRollOver === 'function');
}

/** Resolve the common DefineButton2 and ClipEventKeyPress key code. */
export function avm1KeyPressCode(event) {
  var key = typeof event.key === 'string' ? event.key : '';
  var special = {
    ArrowLeft: 1, ArrowRight: 2, Home: 3, End: 4, Insert: 5, Delete: 6,
    Backspace: 8, Enter: 13, ArrowUp: 14, ArrowDown: 15, PageUp: 16,
    PageDown: 17, Tab: 18, Escape: 19, Space: 32, Spacebar: 32,
  };
  if (Object.prototype.hasOwnProperty.call(special, key)) return special[key];
  if (key) {
    var ascii = key.length === 1 ? key.charCodeAt(0) : 0;
    return ascii >= 32 && ascii <= 126 ? ascii : 0;
  }
  var code = (event.keyCode || event.which || 0) | 0;
  var legacy = {
    8: 8, 9: 18, 13: 13, 27: 19, 33: 16, 34: 17, 35: 4, 36: 3,
    37: 1, 38: 14, 39: 2, 40: 15, 45: 5, 46: 6,
  };
  return legacy[code] || (code >= 32 && code <= 126 ? code : 0);
}

/** Order each branch by its local depths, with a parent preceding its descendants. */
export function compareDisplayDepthPaths(a, b) {
  for (var i = 0; i < a.length && i < b.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/** Return every active clip-depth mask, ordered from low to high depth and transformed into parent space. */
export function collectClipDepthMasks(targetDepth, entries, parentMatrix, clipAtDepth, resolveLocalMatrix) {
  var parent = parentMatrix || { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  var masks = [];
  for (var depthKey in entries || {}) {
    var mask = entries[depthKey], depth = Number(depthKey);
    if (!Number.isFinite(depth)) continue;
    if (!mask || mask.clipDepth == null || depth >= targetDepth || (mask.clipDepth | 0) < targetDepth) continue;
    if (mask.characterId == null) continue;
    var clip = clipAtDepth ? clipAtDepth(depth) : mask._clip;
    if (clip?._swoofTimelineMaskOverridden || clip?._swoofReleasedFromTimeline) continue;
    var local = (clip && resolveLocalMatrix && resolveLocalMatrix(clip)) ||
      mask.matrix || { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    masks.push({
      characterId: mask.characterId,
      matrix: {
        a: parent.a * local.a + parent.c * local.b,
        b: parent.b * local.a + parent.d * local.b,
        c: parent.a * local.c + parent.c * local.d,
        d: parent.b * local.c + parent.d * local.d,
        tx: parent.a * local.tx + parent.c * local.ty + parent.tx,
        ty: parent.b * local.tx + parent.d * local.ty + parent.ty,
      },
      depth: depth, clip: clip, ratio: mask.ratio,
    });
  }
  masks.sort(function (a, b) { return a.depth - b.depth; });
  return masks;
}

export function frameHasLabel(frame, label) {
  return frame != null && (frame.label === label || frame.labels?.includes(label) === true);
}

export function findTimelineLabel(frames, label, allowCaseFallback, start = 0, end = frames.length) {
  var folded = allowCaseFallback ? label.toLowerCase() : null;
  var fallback = -1, ambiguous = false;
  for (var i = start; i < end; i++) {
    var frame = frames[i];
    if (frameHasLabel(frame, label)) return i;
    if (folded === null || ambiguous || !frame) continue;
    if (frame.label?.toLowerCase() === folded || frame.labels?.some(name => name.toLowerCase() === folded)) {
      if (fallback < 0) fallback = i;
      else ambiguous = true;
    }
  }
  return ambiguous ? -1 : fallback;
}

/** Resolve a root timeline frame operand using decoded scene offsets and labels. */
export function resolveTimelineFrame(frame, sceneName, sceneBias, scenes, frameCount, currentFrame, frames, allowCaseFallback) {
  if (typeof frame === 'string' && frame.indexOf(':') >= 0 && sceneName == null) {
    var split = frame.split(':'); sceneName = split.shift(); frame = split.join(':');
  }
  var scene = null;
  if (sceneName != null) {
    for (var si = 0; si < scenes.length; si++) if (scenes[si].name === String(sceneName)) { scene = scenes[si]; break; }
    if (!scene) return currentFrame | 0;
  }
  if (typeof frame === 'string') {
    var start = scene ? Math.max(0, scene.offset) : 0;
    var end = scene ? Math.min(frames.length, scene.offset + scene.numFrames) : frames.length;
    var index = findTimelineLabel(frames, frame, allowCaseFallback, start, end);
    return index >= 0 ? index : currentFrame | 0;
  }
  var n = frame | 0;
  if (sceneBias != null) return Math.max(0, Math.min(frameCount - 1, (sceneBias | 0) + Math.max(0, n - 1)));
  if (scene) return Math.max(0, Math.min(frameCount - 1, scene.offset + Math.max(0, n - 1)));
  if (n >= 1 && n <= frameCount) return n - 1;
  if (n < 0) return 0;
  return ((n % frameCount) + frameCount) % frameCount;
}

/** Return the first frame for nextScene/prevScene without wrapping the scene table. */
export function sceneNavigationFrame(frame, delta, scenes) {
  if (!scenes || !scenes.length) return 0;
  var index = 0;
  for (var i = 0; i < scenes.length; i++) {
    if (frame >= scenes[i].offset && frame < scenes[i].offset + scenes[i].numFrames) { index = i; break; }
  }
  var target = Math.max(0, Math.min(scenes.length - 1, index + (delta | 0)));
  return Math.max(0, scenes[target].offset | 0);
}

/** Normalize AS2 root goto(scene, frame) and AS3 goto(frame, scene) call forms. */
export function normalizeSceneGotoArguments(first, second, sceneBias, scenes) {
  var firstScene = null, secondScene = null;
  for (var i = 0; i < (scenes || []).length; i++) {
    if (scenes[i].name === String(first)) firstScene = scenes[i].name;
    if (scenes[i].name === String(second)) secondScene = scenes[i].name;
  }
  if (firstScene != null && second != null && (typeof second === 'number' || secondScene == null)) {
    return { frame: second, scene: firstScene, sceneBias: sceneBias };
  }
  return { frame: first, scene: secondScene || (typeof second === 'string' ? second : null), sceneBias: sceneBias };
}

/** Snap stroked path anchors to the stage-pixel grid for SWF pixel hinting. */
export function pixelHintPath(commands, matrix, outputWidth) {
  var m = matrix || { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  var det = m.a * m.d - m.b * m.c;
  if (!isFinite(det) || Math.abs(det) < 1e-12) return commands;
  var tx = m.tx / 20, ty = m.ty / 20;
  var anchors = (commands || []).map(function (command) {
    var index = command[0] === 'Q' ? 3 : (command[0] === 'M' || command[0] === 'L' ? 1 : -1);
    if (index < 0) return null;
    return { index: index, x: m.a * command[index] + m.c * command[index + 1] + tx,
      y: m.b * command[index] + m.d * command[index + 1] + ty };
  });
  if (outputWidth % 2 === 1) {
    var start = null, previous = null;
    for (var i = 0; i < anchors.length; i++) {
      var op = commands[i][0], next = op === 'Z' ? start : anchors[i];
      if (previous && next && (op === 'L' || op === 'Z')) {
        var dx = Math.abs(next.x - previous.x), dy = Math.abs(next.y - previous.y);
        if (dx < 1e-8 && dy > 1e-8) previous.halfX = next.halfX = true;
        if (dy < 1e-8 && dx > 1e-8) previous.halfY = next.halfY = true;
      }
      if (op === 'M') start = next;
      previous = next;
    }
  }
  return (commands || []).map(function (command, index) {
    var out = command.slice(), anchor = anchors[index];
    if (anchor) {
      var sx = (anchor.halfX ? Math.floor(anchor.x) + 0.5 : Math.round(anchor.x)) - tx;
      var sy = (anchor.halfY ? Math.floor(anchor.y) + 0.5 : Math.round(anchor.y)) - ty;
      out[anchor.index] = (m.d * sx - m.c * sy) / det;
      out[anchor.index + 1] = (-m.b * sx + m.a * sy) / det;
    }
    return out;
  });
}

/** Transform path commands into final Canvas pixels without transforming stroke width. */
export function transformPathToOutputPixels(commands, matrix) {
  var m = matrix || { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  var tx = m.tx / 20, ty = m.ty / 20;
  function point(x, y) {
    return [m.a * x + m.c * y + tx, m.b * x + m.d * y + ty];
  }
  return (commands || []).map(function (command) {
    var out = command.slice();
    if (command[0] === 'M' || command[0] === 'L') {
      var p = point(+command[1], +command[2]); out[1] = p[0]; out[2] = p[1];
    } else if (command[0] === 'Q') {
      var c = point(+command[1], +command[2]), p = point(+command[3], +command[4]);
      out[1] = c[0]; out[2] = c[1]; out[3] = p[0]; out[4] = p[1];
    }
    return out;
  });
}

export function transformFillToOutputPixels(fill, matrix) {
  if (!fill || !fill.matrix) return fill;
  var m = matrix || { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  var f = fill.matrix;
  return Object.assign({}, fill, { matrix: {
    a: m.a * f.a + m.c * f.b,
    b: m.b * f.a + m.d * f.b,
    c: m.a * f.c + m.c * f.d,
    d: m.b * f.c + m.d * f.d,
    tx: m.a * f.tx + m.c * f.ty + m.tx / 20,
    ty: m.b * f.tx + m.d * f.ty + m.ty / 20,
  } });
}

/** Prepare the centerline, paint, and hit-test transform in the stroke pen space. */
export function prepareStrokeOutput(stroke, commands, matrix, authored) {
  if (!stroke) return { commands: commands, outputSpace: false };
  var noHScale = stroke.noHScale || stroke.scaleMode === 'horizontal';
  var noVScale = stroke.noVScale || stroke.scaleMode === 'vertical';
  var hairline = stroke.width === 0;
  var outputSpace = !!(hairline || stroke.scaleMode === 'none' || noHScale && noVScale);
  var width = hairline ? 1 : authored ? Math.max(0.05, stroke.width || 1) : stroke.width;
  var pointMatrix = outputSpace ? matrix : null;
  var pen = matrix, directionalPen;

  if (!outputSpace && matrix && (noHScale || noVScale)) {
    // Keep the object-to-stage path fixed while removing scale from one pen axis.
    var scaleX = noHScale ? Math.hypot(matrix.a, matrix.b) || 1 : 1;
    var scaleY = noVScale ? Math.hypot(matrix.c, matrix.d) || 1 : 1;
    pointMatrix = { a: scaleX, b: 0, c: 0, d: scaleY, tx: 0, ty: 0 };
    pen = directionalPen = {
      a: matrix.a / scaleX, b: matrix.b / scaleX,
      c: matrix.c / scaleY, d: matrix.d / scaleY,
      tx: matrix.tx, ty: matrix.ty,
    };
  }

  var outputWidth;
  if (stroke.pixelHinting && width > 0) {
    var uniformScale = 1;
    if (!outputSpace && pen) {
      var sx = Math.hypot(pen.a, pen.b), sy = Math.hypot(pen.c, pen.d);
      var dot = pen.a * pen.c + pen.b * pen.d;
      uniformScale = sx > 0 && Math.abs(sx - sy) <= sx * 1e-8 && Math.abs(dot) <= sx * sy * 1e-8 ? sx : 0;
    }
    if (uniformScale) {
      outputWidth = Math.max(1, Math.round(width * uniformScale));
      width = outputWidth / uniformScale;
    }
  }

  var path = stroke.pixelHinting ? pixelHintPath(commands, matrix, outputWidth) : commands;
  return {
    commands: pointMatrix ? transformPathToOutputPixels(path, pointMatrix) : path,
    width: width,
    fill: pointMatrix ? transformFillToOutputPixels(stroke.fill, pointMatrix) : stroke.fill,
    matrix: directionalPen,
    pointMatrix: pointMatrix,
    outputSpace: outputSpace,
  };
}

export function pointInStrokePlan(plan, point) {
  var matrix = plan.pointMatrix;
  if (!matrix) return point;
  return {
    x: matrix.a * point.x + matrix.c * point.y + (matrix.tx || 0) / 20,
    y: matrix.b * point.x + matrix.d * point.y + (matrix.ty || 0) / 20,
  };
}

/** Return sprite streams reachable from the currently displayed root/sprite frames. */
export function collectActiveSpriteStreams(characters, rootDisplayList, spritePlay) {
  var active = Object.create(null);
  function visit(characterId, depth, ancestors, clip) {
    if (depth > 24) return;
    var key = String(characterId), info = characters[key];
    if (!info || info.type !== 'sprite') return;
    var state = clip?._swoofTimelinePlayhead || clip?._swoofClonePlayhead || spritePlay[key] || { frame: 0, playing: true };
    if (info.hasStream) active[key] = state;
    if (ancestors[key]) return;
    var nextAncestors = Object.assign(Object.create(null), ancestors);
    nextAncestors[key] = true;
    var frames = info.frames || [];
    if (!frames.length) return;
    var frameIndex = ((state.frame | 0) % frames.length + frames.length) % frames.length;
    var local = Object.create(null);
    for (var fi = 0; fi <= frameIndex; fi++) {
      var frame = frames[fi];
      if (!frame) continue;
      for (var ri = 0; ri < (frame.removes || []).length; ri++) delete local[frame.removes[ri]];
      for (var pi = 0; pi < (frame.places || []).length; pi++) {
        var place = frame.places[pi], previous = local[place.depth];
        if (place.remove) {
          if (place.removeCharacterId == null || place.removeCharacterId === previous?.characterId) delete local[place.depth];
          continue;
        }
        if (place.tabIndex != null || (place.move && !previous && place.characterId == null)) continue;
        if (place.move && previous) {
          if (place.characterId != null) previous.characterId = place.characterId;
        } else {
          local[place.depth] = { characterId: place.characterId != null ? place.characterId : previous && previous.characterId };
        }
      }
    }
    for (var d in local) if (local[d] && local[d].characterId != null) {
      visit(local[d].characterId, depth + 1, nextAncestors, clip?._swoofSpriteChildren?.[characterId + ':' + d]);
    }
  }
  for (var depth in (rootDisplayList || {})) {
    var entry = rootDisplayList[depth];
    if (entry && entry.characterId != null) visit(entry.characterId, 0, Object.create(null), entry._clip);
  }
  return active;
}

export function canPaintOutlines(runs, characters) {
  if (!runs || !runs.length) return false;
  for (var i = 0; i < runs.length; i++) {
    var run = runs[i], font = characters[String(run.fontId)];
    if (!font || font.type !== 'font' || !font.glyphs) return false;
    for (var j = 0; j < run.glyphs.length; j++) {
      var entry = run.glyphs[j];
      if (font.glyphs[entry.glyphIndex]?.path?.length) continue;
      // Whitespace advances the pen but deliberately has no painted outline.
      if (!entry.text || entry.text.trim() !== '') return false;
    }
  }
  return true;
}

export function morphDrawsFor(info, swfRatio) {
  if (!info.morph) return info.draws || [];
  var ratio = Math.max(0, Math.min(1, (Number(swfRatio) || 0) / 65535));
  var cache = morphDrawsFor.cache || (morphDrawsFor.cache = new WeakMap());
  var previous = cache.get(info);
  if (previous?.ratio === ratio) return previous.draws;
  var draws = interpolateMorphDraws(info.morph.startDraws, info.morph.endDraws, ratio);
  cache.set(info, { ratio: ratio, draws: draws });
  return draws;

  function interpolateMorphDraws(start, end, ratio) {
    if (!start || !start.length) return end || [];
    if (!end || start.length !== end.length) return ratio < 0.5 ? start : (end || start);
    if (ratio <= 0) return start.map(function (draw) { return draw.endpointPath ? Object.assign({}, draw, { path: draw.endpointPath }) : draw; });
    if (ratio >= 1) return end.map(function (draw) { return draw.endpointPath ? Object.assign({}, draw, { path: draw.endpointPath }) : draw; });
    var out = [];
    for (var i = 0; i < start.length; i++) {
      var a = start[i], b = end[i];
      if (!a || !b || !a.path || !b.path || a.path.length !== b.path.length) return ratio < 0.5 ? start : end;
      var draw = { path: [], evenOdd: ratio < 0.5 ? a.evenOdd : b.evenOdd };
      for (var j = 0; j < a.path.length; j++) {
        var ca = a.path[j], cb = b.path[j];
        if (ca[0] !== cb[0]) return ratio < 0.5 ? start : end;
        var cmd = [ca[0]];
        for (var k = 1; k < ca.length; k++) cmd.push((+ca[k] || 0) + (((+cb[k] || 0) - (+ca[k] || 0)) * ratio));
        draw.path.push(cmd);
      }
      if (a.fill && b.fill) draw.fill = interpolateMorphFill(a.fill, b.fill, ratio);
      if (a.stroke && b.stroke) {
        draw.stroke = {
          width: a.stroke.width + (b.stroke.width - a.stroke.width) * ratio,
          color: a.stroke.color != null && b.stroke.color != null
            ? interpolateMorphColor(a.stroke.color, b.stroke.color, ratio) : undefined,
          fill: a.stroke.fill && b.stroke.fill ? interpolateMorphFill(a.stroke.fill, b.stroke.fill, ratio) : undefined,
          noClose: ratio < 0.5 ? a.stroke.noClose : b.stroke.noClose,
          startCap: ratio < 0.5 ? a.stroke.startCap : b.stroke.startCap,
          endCap: ratio < 0.5 ? a.stroke.endCap : b.stroke.endCap,
          joinStyle: ratio < 0.5 ? a.stroke.joinStyle : b.stroke.joinStyle,
          miterLimit: a.stroke.miterLimit != null && b.stroke.miterLimit != null
            ? a.stroke.miterLimit + (b.stroke.miterLimit - a.stroke.miterLimit) * ratio
            : (ratio < 0.5 ? a.stroke.miterLimit : b.stroke.miterLimit),
          noHScale: ratio < 0.5 ? a.stroke.noHScale : b.stroke.noHScale,
          noVScale: ratio < 0.5 ? a.stroke.noVScale : b.stroke.noVScale,
          pixelHinting: ratio < 0.5 ? a.stroke.pixelHinting : b.stroke.pixelHinting,
        };
      }
      out.push(draw);
    }
    return out;
  }

  function interpolateMorphFill(a, b, t) {
    if (a.type === 'solid' && b.type === 'solid') return { type: 'solid', color: interpolateMorphColor(a.color, b.color, t) };
    if (a.type === 'bitmap' && b.type === 'bitmap') return { type: 'bitmap', bitmapId: a.bitmapId, repeat: a.repeat, smoothed: a.smoothed, matrix: interpolateMorphMatrix(a.matrix, b.matrix, t) };
    if ((a.type === 'linear' || a.type === 'radial') && a.type === b.type) {
      var focal = a.focal == null && b.focal == null ? undefined : (a.focal || 0) + ((b.focal || 0) - (a.focal || 0)) * t;
      var style = t < 0.5 ? a : b;
      return {
        type: a.type, matrix: interpolateMorphMatrix(a.matrix, b.matrix, t), focal: focal,
        spreadMode: style.spreadMode, interpolationMode: style.interpolationMode,
        stops: (a.stops || []).map(function (stop, i) {
          var other = b.stops && b.stops[i] || stop;
          return { ratio: stop.ratio + (other.ratio - stop.ratio) * t, color: interpolateMorphColor(stop.color, other.color, t) };
        }),
      };
    }
    return t < 0.5 ? a : b;
  }

  function interpolateMorphMatrix(a, b, t) {
    var out = {};
    ['a', 'b', 'c', 'd', 'tx', 'ty'].forEach(function (key) {
      out[key] = (a && a[key] || 0) + (((b && b[key] || 0) - (a && a[key] || 0)) * t);
    });
    return out;
  }

  function interpolateMorphColor(a, b, t) {
    function channels(value) {
      var match = /^rgba?\(([^)]+)\)$/.exec(String(value || ''));
      if (match) {
        var parts = match[1].split(',').map(Number);
        if (parts.length === 3) parts.push(1);
        return parts;
      }
      var hex = /^#([0-9a-f]{6})$/i.exec(String(value || ''));
      return hex ? [parseInt(hex[1].slice(0, 2), 16), parseInt(hex[1].slice(2, 4), 16), parseInt(hex[1].slice(4, 6), 16), 1] : [0, 0, 0, 1];
    }
    var x = channels(a), y = channels(b);
    return 'rgba(' + [0, 1, 2].map(function (i) { return Math.round(x[i] + ((y[i] - x[i]) * t)); }).join(',') + ',' + Math.max(0, Math.min(1, x[3] + ((y[3] - x[3]) * t))) + ')';
  }
}

/** Bounds of a line/quadratic drawing, with a conservative local stroke envelope. */
export function drawPathBounds(draw, hairlineWidth = 1) {
  if (!draw?.path || (!draw.fill && !draw.stroke)) return null;
  var min = [Infinity, Infinity], max = [-Infinity, -Infinity];
  var start = [0, 0];
  for (var command of draw.path) {
    var type = command[0];
    if (type === 'Z') continue;
    var end = command.slice(-2);
    if (type !== 'M') {
      for (var axis = 0; axis < 2; axis++) {
        var a = start[axis], b = end[axis];
        min[axis] = Math.min(min[axis], a, b);
        max[axis] = Math.max(max[axis], a, b);
        if (type !== 'Q') continue;
        var c = command[axis + 1];
        var t = (a - c) / (a - 2 * c + b);
        if (t > 0 && t < 1) {
          var extremum = (1 - t) * ((1 - t) * a + 2 * t * c) + t * t * b;
          min[axis] = Math.min(min[axis], extremum);
          max[axis] = Math.max(max[axis], extremum);
        }
      }
    }
    start = end;
  }
  if (!Number.isFinite(min[0])) return null;
  var stroke = draw.stroke;
  var padding = stroke ? (stroke.width || hairlineWidth) / 2 * Math.max(
    stroke.startCap === 2 || stroke.endCap === 2 ? Math.SQRT2 : 1,
    stroke.joinStyle === 2 ? stroke.miterLimit || 3 : 1) : 0;
  return { x: min[0] - padding, y: min[1] - padding,
    w: max[0] - min[0] + 2 * padding, h: max[1] - min[1] + 2 * padding };
}

export function morphBoundsFor(info, swfRatio) {
  var ratio = Number(swfRatio) || 0;
  if (!info.morph || (ratio <= 0 && info.bounds)) return info.bounds;
  if (ratio >= 65535 && info.morph.endBounds) return info.morph.endBounds;
  var draws = morphDrawsFor(info, ratio);
  var cache = morphBoundsFor.cache || (morphBoundsFor.cache = new WeakMap());
  if (cache.has(draws)) return cache.get(draws) || info.bounds;
  var left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (var draw of draws) {
    var bounds = drawPathBounds(draw, 0);
    if (!bounds) continue;
    left = Math.min(left, bounds.x); top = Math.min(top, bounds.y);
    right = Math.max(right, bounds.x + bounds.w); bottom = Math.max(bottom, bounds.y + bounds.h);
  }
  var result = Number.isFinite(left) ? { x: left, y: top, w: right - left, h: bottom - top } : null;
  cache.set(draws, result);
  return result || info.bounds;
}

function as3PlacementMatrix(clip) {
  if (!clip?._swoofAs3Placement) return null;
  var m = clip.transform.matrix;
  return m ? { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx * 20, ty: m.ty * 20 } : null;
}

function authoredPlacementVisible(entry, clip) {
  if (clip?.visible === false) return false;
  return Boolean(clip?._swoofPlacementVisibilityTag) || entry?.visible !== false;
}

function authoredPlacementDetached(clip, expectedParent) {
  return Boolean(expectedParent && clip?._swoofAs3TimelineAttached && clip.parent !== expectedParent);
}

const timelineHelpers = {
  pointOnStroke, unequalStrokeCaps, buttonRecordsFor, hitTestButtonGeometry, hitTestButtonRecords,
  authoredPointerLocal, dispatchAs3MouseToClip,
  resolveButtonRelease, buttonStateKey, hasAvm1ButtonHandlers, avm1KeyPressCode, resolveTimelineFrameOperand: resolveTimelineFrame,
  frameHasLabel, findTimelineLabel, sceneNavigationFrame, normalizeSceneGotoArguments, pixelHintPath, transformPathToOutputPixels,
  transformFillToOutputPixels, prepareStrokeOutput, pointInStrokePlan, resolveStreamAudioTime,
  clipDepthMasks: collectClipDepthMasks, compareDisplayDepthPaths, canPaintOutlines,
  morphDrawsFor, drawPathBounds, morphBoundsFor, as3PlacementMatrix, authoredPlacementVisible, authoredPlacementDetached,
};

export function timelineHelperBindings() {
  return `{ ${Object.keys(timelineHelpers).join(', ')} }`;
}

export function timelineHelpersSource() {
  const definitions = Object.entries(timelineHelpers).map(([name, helper]) => `var ${name} = ${helper.toString()};`);
  return `(function () {\n${definitions.join('\n')}\nreturn ${timelineHelperBindings()};\n})()`;
}

export function serializeTimelineData(displayList, opts) {
  const frames = displayList.frames || [];
  const characters = displayList.characters || {};
  const frameCount = Math.max(1, frames.length || opts.frameCount || 1);

  const stripStreamDecodeData = (key, value) => key === 'streamHead' || key === 'streamBlocks' ? undefined : value;
  const runtimeCharacters = Object.create(null);
  // Script-created fields and HTML face spans can select fonts at runtime.
  const keepFontLayout = opts.embedded || opts.retainFontLayout || Object.values(characters).some(info => info?.outlineFontId != null);
  for (const [id, info] of Object.entries(characters)) {
    if (info?.type === 'button' || info?.studioControl) {
      const { actions, ...buttonInfo } = info;
      runtimeCharacters[id] = buttonInfo;
    } else if (info?.type === 'font' && info.layout && !keepFontLayout) {
      const { layout, codes, ...fontInfo } = info;
      runtimeCharacters[id] = fontInfo;
    } else {
      runtimeCharacters[id] = info;
    }
  }
  const scenes = displayList.scenes || [{ name: 'Scene 1', offset: 0, numFrames: frameCount }];
  const geometry = opts.geometry ? encodeShapeGeometry(runtimeCharacters) : null;
  return {
    frames: JSON.stringify(frames, stripStreamDecodeData),
    characters: JSON.stringify(runtimeCharacters, stripStreamDecodeData),
    frameCount,
    scenes: JSON.stringify(scenes),
    geometry: geometry ? JSON.stringify(geometry.map(piece => Buffer.from(piece).toString('base64'))) : null,
    geometryPieces: geometry,
  };
}

// Raw bytes per geometry piece. Each piece becomes one base64 string in the timeline data.
const GEOMETRY_PIECE_BYTES = 4 * 1024 * 1024;

/**
 * Replace shape paths with references into compact geometry pieces (see
 * swooflib/path-stream.js). Morph shapes and paths with sub-twip coordinates stay as JSON.
 * Replaces entries of `characters` with copies; the display list is not modified.
 * @returns {Uint8Array[]|null} raw geometry pieces, or null when nothing was encoded
 */
function encodeShapeGeometry(characters) {
  const writer = new PathWriter();
  const pieces = [];
  const flush = () => {
    if (writer.length) pieces.push(writer.take());
  };
  for (const [id, info] of Object.entries(characters)) {
    if (info?.type !== 'shape' || info.morph || !Array.isArray(info.draws) || !info.draws.length) continue;
    if (!info.draws.every(draw => isEncodablePath(draw?.path))) continue;
    if (writer.length >= GEOMETRY_PIECE_BYTES) flush();
    characters[id] = {
      ...info,
      draws: info.draws.map(({ path, ...draw }) => ({ ...draw, p: [pieces.length, writer.path(path)] })),
    };
  }
  flush();
  return pieces.length ? pieces : null;
}

export function generateTimelineEngine(displayList, opts) {
  const data = opts.externalData ? null : serializeTimelineData(displayList, opts);
  const buttonActionsLit = emitButtonActionTable(displayList.characters || {});
  if (opts.sharedFactory) {
    const movieData = data
      ? `{ frames: ${data.frames}, characters: ${data.characters}, frameCount: ${data.frameCount}, scenes: ${data.scenes}${data.geometry ? `, geometry: ${data.geometry}` : ''} }`
      : 'TIMELINE_DATA';
    const bridge = timelineBridgeSource(['bindConstructingDocument', 'resolveLinkedClass']);
    return `var { ${timelineFactoryBindings} } = __swoof_swflib.createTimelineEngine(
  ${movieData},
  { embedded: ${Boolean(opts.embedded)}, frameRate: FRAME_RATE, stageWidth: STAGE_WIDTH,
    stageHeight: STAGE_HEIGHT, background: BACKGROUND, assets: ASSETS, symbolClasses: SYMBOL_CLASSES },
  { global: globalThis, window: typeof window === 'undefined' ? undefined : window,
    document: typeof document === 'undefined' ? undefined : document,
    runtime: __swoof_swflib, loaded: loaded, ctx: ctx,
    requestAnimationFrame: function (callback) { return requestAnimationFrame(callback); },
    ${bridge}
  }, ${buttonActionsLit});`;
  }

  return `
  var EMBEDDED_TIMELINE = ${Boolean(opts.embedded)};
  var FRAMES = ${data ? data.frames : 'TIMELINE_DATA.frames'};
  var CHARACTERS = ${data ? data.characters : 'TIMELINE_DATA.characters'};
  var BUTTON_ACTIONS = ${buttonActionsLit};
  var FRAME_COUNT = ${data ? data.frameCount : 'TIMELINE_DATA.frameCount'};
  var SCENES = ${data ? data.scenes : 'TIMELINE_DATA.scenes'};
  ${Object.entries(timelineHelpers).map(([name, helper]) =>
    `var ${name} = ${opts.embedded || opts.sharedHelpers ? `sharedTimelineHelpers.${name}` : helper.toString()};`).join('\n  ')}
  ${timelineEngineBody('')}
`.trim();
}

export function timelineBridgeSource(extra = []) {
  return [
    'root', 'globals', 'MovieClip', 'Sprite', '_clip', '_clipWorldMatrix', '_clipDepthPath', '_ensureNamedClip', '_avm1TextFocusChanged', '_avm1TextVariableBinding', '_avm1KeyboardFocusBounds',
    '_enterFrameAll', '_resolveClipFrame', '_spriteHead', 'createMovieClip', 'runClipScript', 'callAvm1ClipScript',
    '_avm1ReportScriptError', '_avm1RetainSwappedClip',
    '_avm1PrepareAuthoredClass', '_avm1ConstructRootClasses', '_avm1ConstructAuthoredClass', '_avm1LoadAuthoredClass',
    '_removeMovieClipImpl', '_clipMatrix', '_avm1IsMask', '_avm1MaskContains', '_avm1PassesMasks', '_avm1HitAreaContains',
    'hitTestAvm1ClipGeometry', ...extra,
  ].map(name => `get ${name}() { return typeof ${name} === 'undefined' ? undefined : ${name}; }`).join(',\n    ');
}

export const timelineFactoryBindings = [
  'timeline', 'displayList', 'FRAMES', 'CHARACTERS', 'FRAME_COUNT', 'SCENES', 'FRAME_SCRIPTS',
  'SPRITE_FRAME_SCRIPTS', 'spritePlay', 'ensureSpritePlay', 'syncSpriteChildren', 'runSpriteFrameScripts', 'normalizeSceneGotoArguments',
  'authoredSpriteBounds',
].join(', ');

export function timelineEngineFactorySource() {
  return `(function (helpers) {
  return function createTimelineEngine(data, config, bridge, BUTTON_ACTIONS) {
    'use strict';
    // Encoded shape geometry decodes lazily, the first time each path is read.
    if (data.geometry) bridge.runtime.hydrateTimelineGeometry(data);
    var FRAMES = data.frames, CHARACTERS = data.characters, FRAME_COUNT = data.frameCount, SCENES = data.scenes;
    var EMBEDDED_TIMELINE = config.embedded, FRAME_RATE = config.frameRate, STAGE_WIDTH = config.stageWidth;
    var STAGE_HEIGHT = config.stageHeight, BACKGROUND = config.background, ASSETS = config.assets;
    var SYMBOL_CLASSES = config.symbolClasses;
    var globalThis = bridge.global, window = bridge.window, document = bridge.document;
    var __swoof_swflib = bridge.runtime, loaded = bridge.loaded, ctx = bridge.ctx;
    var requestAnimationFrame = bridge.requestAnimationFrame;
    var ${timelineHelperBindings()} = helpers;
    ${timelineEngineBody('bridge.')}
    return { ${timelineFactoryBindings} };
  };
})(globalThis.__swoof_swflib.timelineHelpers)`;
}

function timelineEngineBody(bridge) {
  const call = name => bridge ? `(0, ${bridge}${name})` : name;
  return `
  // Per-frame AVM1 scripts (root timeline). Filled by transpiled DoAction registrations.
  var FRAME_SCRIPTS = [];
  var rootInitializers = [], nextRootInitializerFrame = 0;
  // spriteId → array of frame → script fns
  var SPRITE_FRAME_SCRIPTS = Object.create(null);

  var displayList = Object.create(null); // depth → { characterId, matrix, name }

  function identityMatrix() {
    return { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  }

  function cloneMatrix(m) {
    if (!m) return identityMatrix();
    return { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx, ty: m.ty };
  }

  function mulMatrix(m1, m2) {
    // m1 then m2 (apply m2 in m1's space): out = m1 * m2
    return {
      a: m1.a * m2.a + m1.c * m2.b,
      b: m1.b * m2.a + m1.d * m2.b,
      c: m1.a * m2.c + m1.c * m2.d,
      d: m1.b * m2.c + m1.d * m2.d,
      tx: m1.a * m2.tx + m1.c * m2.ty + m1.tx,
      ty: m1.b * m2.tx + m1.d * m2.ty + m1.ty
    };
  }

  function applyFrame(frame, frameIndex) {
    if (!frame) return;
    var i, rem = frame.removes || [], places = frame.places || [];
    for (i = 0; i < rem.length; i++) delete displayList[rem[i]];
    for (i = 0; i < places.length; i++) {
      var p = places[i];
      var depth = p.depth;
      var cur = displayList[depth];
      if (p.remove) {
        if (p.removeCharacterId == null || p.removeCharacterId === cur?.characterId) delete displayList[depth];
        continue;
      }
      if (p.tabIndex != null) {
        if (cur) cur.tabIndexTag = p;
        continue;
      }
      if (p.move && !cur && p.characterId == null) continue;
      if (p.move && cur) {
        if (p.matrix) { cur.matrix = cloneMatrix(p.matrix); cur.authoredMatrix = p.matrix; }
        if (p.characterId != null) {
          cur.characterId = p.characterId;
          cur.birthFrame = frameIndex;
          delete cur.tabIndexTag;
        }
        applyPlaceProperties(cur, p);
      } else {
        displayList[depth] = {
          birthFrame: frameIndex,
          authoredMatrix: p.matrix || (cur && cur.authoredMatrix) || null,
          characterId: p.characterId != null ? p.characterId : (cur && cur.characterId),
          hasImage: p.characterId != null ? p.hasImage : cur?.hasImage,
          matrix: cloneMatrix(p.matrix || (cur && cur.matrix) || identityMatrix()),
          name: p.name != null ? p.name : (cur && cur.name),
          nameTag: p.name != null ? p : cur?.nameTag,
          colorTransform: p.colorTransform || (cur && cur.colorTransform),
          ratio: p.ratio != null ? p.ratio : (cur && cur.ratio),
          clipDepth: p.clipDepth != null ? p.clipDepth || undefined : cur?.clipDepth,
          blendMode: p.blendMode != null ? p.blendMode : (cur && cur.blendMode),
          filters: p.filters != null ? p.filters : (cur && cur.filters),
          visible: p.visible != null ? p.visible : (cur && cur.visible),
          visibilityTag: p.visible != null ? p : cur?.visibilityTag,
          cacheAsBitmapTag: p.cacheAsBitmap != null ? p : null,
          opaqueBackgroundTag: p.opaqueBackground != null ? p : null
        };
      }
    }
  }

  function applyPlaceProperties(entry, p) {
    if (p.characterId != null) entry.hasImage = p.hasImage;
    if (p.name != null) {
      entry.name = p.name;
      entry.nameTag = p;
    }
    if (p.colorTransform != null) entry.colorTransform = p.colorTransform;
    if (p.ratio != null) entry.ratio = p.ratio;
    if (p.clipDepth != null) entry.clipDepth = p.clipDepth || undefined;
    if (p.blendMode != null) entry.blendMode = p.blendMode;
    if (p.filters != null) entry.filters = p.filters;
    if (p.visible != null) {
      entry.visible = p.visible;
      entry.visibilityTag = p;
    }
    if (p.cacheAsBitmap != null) entry.cacheAsBitmapTag = p;
    if (p.opaqueBackground != null) entry.opaqueBackgroundTag = p;
  }

  function syncPlacementBitmapEffects(clip, entry) {
    if (!clip) return;
    clip._swoofTimelineBitmapEffects = true;
    var cacheTag = entry.cacheAsBitmapTag, backgroundTag = entry.opaqueBackgroundTag;
    if (cacheTag && clip._swoofCacheAsBitmapTag !== cacheTag) {
      if (!clip._swoofCacheAsBitmapTag) {
        clip._swoofOriginalCacheAsBitmap = typeof clip._cacheAsBitmap === 'boolean' ? clip._cacheAsBitmap : clip.cacheAsBitmap;
      }
      clip.cacheAsBitmap = !!cacheTag.cacheAsBitmap;
      clip._swoofCacheAsBitmapTag = cacheTag;
    } else if (!cacheTag && clip._swoofCacheAsBitmapTag) {
      clip.cacheAsBitmap = clip._swoofOriginalCacheAsBitmap;
      clip._swoofCacheAsBitmapTag = null;
    }
    if (backgroundTag && clip._swoofOpaqueBackgroundTag !== backgroundTag) {
      if (!clip._swoofOpaqueBackgroundTag) clip._swoofOriginalOpaqueBackground = clip.opaqueBackground;
      var color = backgroundTag.opaqueBackground;
      clip.opaqueBackground = (color.r << 16) | (color.g << 8) | color.b;
      clip._swoofOpaqueBackgroundTag = backgroundTag;
    } else if (!backgroundTag && clip._swoofOpaqueBackgroundTag) {
      clip.opaqueBackground = clip._swoofOriginalOpaqueBackground;
      clip._swoofOpaqueBackgroundTag = null;
    }
  }
  function syncPlacementTabIndex(clip, entry, info, avm1) {
    var tag = entry.tabIndexTag, previous = clip._swoofTabIndexTag;
    if (tag === previous) return;
    if (tag) {
      if (!previous) clip._swoofOriginalTabIndex = clip.tabIndex;
      clip._swoofTabIndexTag = tag;
      if (!avm1 && info?.type === 'button' && clip._tabEnabled === undefined) clip.tabEnabled = true;
      clip.tabIndex = tag.tabIndex;
    } else {
      delete clip._swoofTabIndexTag;
      if (clip.tabIndex === previous.tabIndex) clip.tabIndex = clip._swoofOriginalTabIndex ?? -1;
      delete clip._swoofOriginalTabIndex;
    }
  }
  function indexedInteractivePlace(entry, info) {
    return !!entry.tabIndexTag && (info?.type === 'sprite' || info?.type === 'button' || info?.kind === 'edit');
  }
  function indexedLeaf(info) {
    return info?.type === 'shape' || info?.type === 'bitmap';
  }

  function syncAs3PlacementColor(clip, value) {
    var transform = clip.transform;
    if (!transform?._colorTransform || transform._owner !== clip) return;
    var placed = clip._swoofAs3Color;
    if (placed && (placed.scripted || placed.source === value)) return;
    var current = transform._colorTransform;
    if (placed && Object.keys(placed.previous).some(function (key) { return current[key] !== placed.previous[key]; })) {
      placed.scripted = true;
      return;
    }
    if (value || placed) {
      transform.colorTransform = decodedColorTransform(value);
      current = transform._colorTransform;
    }
    clip._swoofAs3Color = { source: value, previous: Object.assign({}, current), scripted: false };
  }

  function syncPlacementVisibility(clip, entry) {
    var tag = entry.visibilityTag, previous = clip._swoofPlacementVisibilityTag;
    if (tag === previous) return;
    if (!previous) clip._swoofOriginalVisibility = clip.visible;
    clip.visible = tag ? tag.visible : clip._swoofOriginalVisibility;
    clip._swoofPlacementVisibilityTag = tag;
  }

  function as3CanvasAlpha(clip, entry) {
    var ct = clip.transform._colorTransform;
    if (ct.redMultiplier !== 1 || ct.greenMultiplier !== 1 || ct.blueMultiplier !== 1 ||
        ct.redOffset || ct.greenOffset || ct.blueOffset || ct.alphaOffset || ct.alphaMultiplier > 1 ||
        hasPlaceColorTransform(entry?.colorTransform) || entry?.filters?.length) return null;
    return Math.max(0, ct.alphaMultiplier || 0);
  }


  function sortedDepths(map) {
    return Object.keys(map).map(Number).filter(Number.isFinite).sort(function (a, b) { return a - b; });
  }

  function clipMaskPlacements(entries) {
    var masks = null;
    for (var depth in entries) {
      var entry = entries[depth];
      if (entry?.clipDepth == null) continue;
      (masks || (masks = Object.create(null)))[depth] = entry;
    }
    return masks;
  }

  function sortedDisplayEntries() {
    var avm1 = typeof ${bridge}_clipDepthPath === 'function';
    return Object.keys(displayList).map(function (key) {
      var entry = displayList[key];
      var depthPath = avm1 && entry && entry._clip && (entry._avm1Dynamic || entry._clip._swoofSwappedDepth != null)
        ? ${call('_clipDepthPath')}(entry._clip) : [Number(key) - (avm1 ? 16384 : 0)];
      return { key: key, entry: entry, depthPath: depthPath };
    }).sort(function (a, b) {
      return compareDisplayDepthPaths(a.depthPath, b.depthPath);
    });
  }

  // Fallback heads for art without a scriptable instance.
  var spritePlay = Object.create(null);
  var spritePlacements = new WeakMap();

  function ensureSpritePlay(characterId, frameCount) {
    var key = String(characterId);
    var len = Math.max(1, frameCount | 0);
    var s = spritePlay[key];
    if (!s) {
      s = spritePlay[key] = { frame: 0, playing: true, len: len };
      return s;
    }
    s.len = len;
    if (s.frame >= len) s.frame = s.frame % len;
    return s;
  }

  function spritePlacementsAtFrame(frames, frameIndex) {
    var previous = spritePlacements.get(frames);
    if (previous && previous.frame === frameIndex) return previous.placements;
    var forward = previous && previous.frame < frameIndex;
    var local = Object.assign(Object.create(null), forward ? previous.placements : null);
    for (var fi = forward ? previous.frame + 1 : 0; fi <= frameIndex; fi++) {
      var frame = frames[fi];
      if (!frame) continue;
      for (var depth of frame.removes || []) delete local[depth];
      for (var place of frame.places || []) {
        var current = local[place.depth];
        if (place.remove) {
          if (place.removeCharacterId == null || place.removeCharacterId === current?.characterId) delete local[place.depth];
          continue;
        }
        if (place.tabIndex != null) {
          if (current) local[place.depth] = Object.assign({}, current, { tabIndexTag: place });
          continue;
        }
        if (place.move && !current && place.characterId == null) continue;
        var entry = place.move && current ? Object.assign({}, current) : {
          depth: place.depth,
          birthFrame: fi,
          characterId: current && current.characterId,
          hasImage: current?.hasImage,
          name: current && current.name,
          nameTag: current?.nameTag,
          matrix: current && current.matrix || identityMatrix(),
          colorTransform: current && current.colorTransform,
          ratio: current && current.ratio,
          clipDepth: current && current.clipDepth,
          blendMode: current && current.blendMode,
          filters: current && current.filters,
          visible: current && current.visible,
          visibilityTag: current?.visibilityTag
        };
        if (place.characterId != null) {
          entry.characterId = place.characterId;
          entry.birthFrame = fi;
          delete entry.tabIndexTag;
        }
        if (place.matrix) entry.matrix = place.matrix;
        applyPlaceProperties(entry, place);
        local[place.depth] = entry;
      }
    }
    spritePlacements.set(frames, { frame: frameIndex, placements: local });
    return local;
  }

  function authoredSpriteBounds(characterId, clip, nesting, buttonState, ratio, boundsMode) {
    if (nesting > 24) return null;
    var info = CHARACTERS[String(characterId)];
    if (!info) return null;
    if (info.morph) {
      // Flash reports the declared start rectangle to scripts throughout a morph.
      // Rendering and point hits follow the interpolated artwork.
      if (boundsMode === 'edges') return info.morph.startEdgeBounds || info.bounds;
      if (boundsMode === 'shape') return info.bounds;
      return morphBoundsFor(info, ratio ?? clip?._swoofMaskRatio);
    }
    if (info.bounds) {
      if (clip?._swoofAuthoredText && info.type === 'text' && typeof __swoof_swflib !== 'undefined') {
        return __swoof_swflib.authoredTextBounds?.(info.bounds, clip) ?? info.bounds;
      }
      return info.bounds;
    }
    if (info.type === 'bitmap') {
      var image = timelineBitmapImage(info, characterId, clip);
      var w = image?.naturalWidth || image?.width, h = image?.naturalHeight || image?.height;
      return w > 0 && h > 0 ? { x: 0, y: 0, w: w, h: h } : null;
    }
    var frames = info.frames;
    var head = clip?._swoofTimelinePlayhead || clip?._swoofClonePlayhead;
    var entries;
    if (info.type === 'button') entries = buttonRecordsFor(info, buttonState || 'up');
    else if (info.type === 'sprite' && frames?.length) entries = spritePlacementsAtFrame(frames, head ? head.frame : 0);
    else return null;
    var left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (var depth in entries) {
      var entry = entries[depth];
      if (entry.clipDepth != null) continue;
      var child = info.type === 'sprite' ? authoredClipForDraw(clip, characterId, depth, entry) : null;
      if (authoredPlacementDetached(child, clip)) continue;
      var bounds = authoredSpriteBounds(entry.characterId, child, (nesting || 0) + 1, undefined, entry.ratio, boundsMode);
      if (!bounds) continue;
      var matrix = child && child._swoofLiveTransform && typeof ${bridge}_clipMatrix === 'function'
        ? ${call('_clipMatrix')}(child) : as3PlacementMatrix(child) || entry.matrix || identityMatrix();
      for (var x of [bounds.x, bounds.x + bounds.w]) {
        for (var y of [bounds.y, bounds.y + bounds.h]) {
          var px = matrix.a * x + matrix.c * y + matrix.tx / 20;
          var py = matrix.b * x + matrix.d * y + matrix.ty / 20;
          left = Math.min(left, px); right = Math.max(right, px);
          top = Math.min(top, py); bottom = Math.max(bottom, py);
        }
      }
    }
    if (!Number.isFinite(left)) return null;
    return { x: left, y: top, w: right - left, h: bottom - top };
  }

  var pendingAuthoredSpriteSizing = new WeakSet();
  function syncAuthoredSpriteSizing(clip, id, scalingGrid) {
    var bounds = authoredSpriteBounds(id, clip, 0);
    if (scalingGrid || (bounds && bounds.w > 0 && bounds.h > 0)) {
      pendingAuthoredSpriteSizing.delete(clip);
      __swoof_swflib.registerAuthoredSpriteSizing?.(clip, bounds);
    } else if (CHARACTERS[String(id)].frames?.length > 1) {
      pendingAuthoredSpriteSizing.add(clip);
    }
  }

  function timelineBitmapImage(info, characterId, clip) {
    if (clip?._swoofHasImage) return clip.bitmapData?._getDisplayImage?.();
    return clip?._swoofLoadedImage || loaded[info?.assetId ?? characterId];
  }

  function advanceSprites() {
    if (typeof ${bridge}createMovieClip === 'function') {
      advanceAvm1Sprites(${bridge}root, true, 0);
      return;
    }
    for (var key in spritePlay) {
      var s = spritePlay[key];
      if (!s || !s.playing || s.len <= 1) continue;
      s.frame = (s.frame + 1) % s.len;
      try {
        runSpriteFrameScripts(key | 0, s.frame);
      } catch (_) {}
    }
    var main = typeof window !== 'undefined' && window.__swoof && window.__swoof.main;
    if (main) syncPlayingSpriteTree(main);
  }

  function advanceAvm1Sprites(parent, advance, nest) {
    if (!parent || nest > 24) return;
    var children = new Set([
      ...Object.values(parent._swoofChildren || {}),
      ...Object.values((parent === ${bridge}root ? parent._swoofRootChildren : parent._swoofSpriteChildren) || {}),
    ]);
    for (var clip of children) {
      if (clip.parent !== parent || clip._swoofDetached) continue;
      if (typeof ${bridge}_avm1ConstructAuthoredClass === 'function') {
        ${call('_avm1ConstructAuthoredClass')}(clip);
      }
      if (clip.parent !== parent || clip._swoofDetached) continue;
      var head = clip._swoofTimelinePlayhead || clip._swoofClonePlayhead;
      if (head) {
        if (!head.booted) {
          runSpriteFrameScripts(clip._swoofSpriteId, head.frame, clip);
        } else if (advance && head.startedTick !== timeline._ticks && head.playing && head.len > 1) {
          head.frame = (head.frame + 1) % head.len;
          runSpriteFrameScripts(clip._swoofSpriteId, head.frame, clip);
        }
      }
      if (typeof ${bridge}_avm1LoadAuthoredClass === 'function' && clip.parent === parent && !clip._swoofDetached) {
        ${call('_avm1LoadAuthoredClass')}(clip);
      }
      if (clip.parent === parent) advanceAvm1Sprites(clip, advance, nest + 1);
    }
  }

  function syncPlayingSpriteTree(parent) {
    if (!parent._children) return;
    var children = parent._children.slice();
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (child.parent !== parent) continue;
      // An attached movie document has its own frame-rate driver.
      if (child._swoofHostTimeline && child._swoofTimeline && child._swoofTimeline !== timeline) continue;
      child._swoofLocalTimeline?.advance?.(timeline);
      syncPlayingSpriteTree(child);
    }
  }

  function isAvm1Mask(clip) {
    return clip && typeof ${bridge}_avm1IsMask === 'function' && ${call('_avm1IsMask')}(clip);
  }

  function avm1BranchMasks(clip) {
    var masks = [];
    for (var current = clip; current; current = current.parent) {
      if (current._swoofMask) masks.push({ avm1Clip: current._swoofMask });
    }
    return masks;
  }

  var freeTimelineSurfaces = [];
  var freeReadbackSurfaces = [];
  var readbackSurfaces = new WeakSet();

  function timelineSurfaceLimit() {
    return Math.min(8, Math.floor(2097152 / (STAGE_WIDTH * STAGE_HEIGHT)));
  }

  function timelineSurface(persistent, readPixels) {
    if (typeof document === 'undefined') return null;
    if (avm1BitmapCapture) {
      var captureCanvas = document.createElement('canvas');
      captureCanvas.width = avm1BitmapRaster.width;
      captureCanvas.height = avm1BitmapRaster.height;
      return captureCanvas.getContext('2d', readPixels ? { willReadFrequently: true } : undefined);
    }
    var pool = readPixels ? freeReadbackSurfaces : freeTimelineSurfaces;
    var previous = !persistent && pool.pop();
    if (previous) {
      // Reset drawing state, pixels and origin cleanliness before reusing it.
      previous.canvas.width = STAGE_WIDTH;
      return previous;
    }
    var canvas = document.createElement('canvas');
    canvas.width = STAGE_WIDTH;
    canvas.height = STAGE_HEIGHT;
    if (!readPixels) return canvas.getContext('2d');
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) readbackSurfaces.add(ctx);
    return ctx;
  }

  function recycleTimelineSurface(ctx) {
    if (avm1BitmapCapture) return;
    // Bound the idle memory even when there are many simultaneous effects.
    if (ctx && freeTimelineSurfaces.length + freeReadbackSurfaces.length < timelineSurfaceLimit() && !ctx.isContextLost?.()) {
      var pool = readbackSurfaces.has(ctx) ? freeReadbackSurfaces : freeTimelineSurfaces;
      pool.push(ctx);
    }
  }

  function paintAvm1Stencil(ctx, clip, nest, authoredPainted, placement) {
    if (!clip || clip._swoofDetached || clip._swoofMovieUnloaded || nest > 24) return;
    if (clip.visible === false && (nest || !isAvm1Mask(clip))) return;
    var matrix = placement?.matrix || (avm1BitmapCapture ? avm1CaptureMaskMatrix(clip) : ${call('_clipWorldMatrix')}(clip));
    if (!matrix) return;
    if (!authoredPainted) {
      drawCharacter(ctx, placement?.characterId ?? clip._swoofCharacterId ?? clip._swoofSpriteId,
        matrix, nest, '', placement && { ratio: placement.ratio }, null, clip, null, null, true);
    }
    if (clip._swoofLoadedImage) return;
    if (clip._swoofDraws?.length) {
      drawDynamicMovieClip(ctx, { matrix: matrix, _dynamicDraws: clip._swoofDraws }, { alpha: 1 }, true);
    }
    for (var child of Object.values(clip._swoofChildren || {})) {
      if (child.parent === clip) paintAvm1Stencil(ctx, child, nest + 1, false);
    }
    for (var child of Object.values(clip._swoofSpriteChildren || {})) {
      if (child.parent === clip) paintAvm1Stencil(ctx, child, nest + 1, true);
    }
  }

  function avm1CaptureMaskMatrix(clip) {
    var chain = [], owner = clip, raster = avm1BitmapRaster;
    while (owner && owner !== avm1BitmapCapture && owner !== raster.root && chain.length <= 24) {
      if (owner._swoofDetached || owner._swoofMovieUnloaded) return null;
      chain.push(owner);
      owner = owner.parent;
    }
    var matrix = owner === avm1BitmapCapture ? raster.matrix : owner === raster.root ? raster.worldToCapture : null;
    if (!matrix) return null;
    for (var i = chain.length - 1; i >= 0; i--) matrix = mulMatrix(matrix, ${call('_clipMatrix')}(chain[i]));
    return matrix;
  }

  var stencilSurfaces = null;
  var timelinePaintedBranches = new Set();
  function mixedChildOrder(entries, owner, clipFor) {
    if (!owner?._children?.length || owner.visible === false) return entries;
    var named = new Map();
    for (var entry of entries) {
      var clip = clipFor(entry);
      if (clip?.parent === owner) named.set(clip, entry);
    }
    if (!named.size) return entries;
    var slots = [], pending = [], changed = false;
    var authoredOrder = named.keys();
    for (var node of owner._children) {
      if (named.has(node)) {
        if (authoredOrder.next().value !== node) changed = true;
        pending.push(named.get(node));
        slots.push(pending);
        pending = [];
      } else if (!node._swoofAs3Placement) {
        pending.push({ scriptChild: node });
        changed = true;
      }
    }
    if (!changed || slots.length !== named.size) return entries;
    var ordered = [], index = 0;
    for (var entry of entries) {
      if (named.has(clipFor(entry))) ordered.push(...slots[index++]);
      else ordered.push(entry);
    }
    return ordered.concat(pending);
  }
  function paintMixedChild(ctx, node, matrix, alpha, masks) {
    var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    if (!runtime?.renderDisplayTree) return;
    timelinePaintedBranches.add(node);
    node._swoofTimelinePaintOwner = timeline;
    node._swoofTimelinePaintParent = node.parent;
    if (masks?.length) node._swoofTimelinePointerAllowed = function (x, y) {
      var main = typeof window !== 'undefined' && window.__swoof?.main;
      var stagePoint = { x: x, y: y };
      var local = EMBEDDED_TIMELINE && main ? main.globalToLocal(stagePoint) : stagePoint;
      return timelineInteractionMasksContain(masks, local.x, local.y, stagePoint);
    };
    ctx.save();
    try {
      ctx.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx / 20, matrix.ty / 20);
      ctx.globalAlpha *= alpha;
      var stageOverlay = !EMBEDDED_TIMELINE && ctx === _textOcclusionContext;
      runtime.renderDisplayTree(ctx, node, 0, false, null, false, false, false,
        stageOverlay && node.parent?.mouseChildren !== false ? collectStageTextOverlay : null, undefined, undefined,
        stageOverlay ? collectStageTextCover : null);
    } finally { ctx.restore(); }
  }
  function assignedRectangleMaskBounds(masks, lib) {
    if (EMBEDDED_TIMELINE || avm1BitmapCapture || masks?.length !== 1 || !lib?.rasterBounds) return null;
    var clip = masks[0].avm1Clip;
    if (!clip || clip._swoofDetached || clip.visible === false || clip._swoofMovieUnloaded ||
        clip._swoofCharacterId != null || clip._swoofSpriteId != null || clip._swoofLoadedImage || clip._swoofAttachedBitmap ||
        Object.keys(clip._swoofChildren || {}).length || Object.keys(clip._swoofSpriteChildren || {}).length ||
        clip._swoofDraws?.length !== 1) return null;
    var draw = clip._swoofDraws[0];
    var rect = draw && !draw.stroke && isOpaqueSolidFill(draw.fill) && axisAlignedRectanglePath(draw.path);
    if (!rect) return null;
    var m = ${call('_clipWorldMatrix')}(clip);
    if (m.b || m.c || !Number.isFinite(m.a) || !Number.isFinite(m.d) || !m.a || !m.d) return null;
    var raster = lib.rasterBounds(rect.x, rect.y, rect.w, rect.h,
      { a: m.a, b: 0, c: 0, d: m.d, tx: m.tx / 20, ty: m.ty / 20 });
    // Retain the fractional stencil edge inside a conservative pixel bound.
    var x = Math.max(0, raster.left - 1), y = Math.max(0, raster.top - 1);
    var w = Math.min(STAGE_WIDTH, raster.right + 1) - x;
    var h = Math.min(STAGE_HEIGHT, raster.bottom + 1) - y;
    return w > 0 && h > 0 && w * h < STAGE_WIDTH * STAGE_HEIGHT ? { x: x, y: y, w: w, h: h } : null;
  }

  function blitTimelineSurface(ctx, canvas, bounds) {
    if (bounds) {
      ctx.drawImage(canvas, bounds.x, bounds.y, bounds.w, bounds.h, bounds.x, bounds.y, bounds.w, bounds.h);
    } else ctx.drawImage(canvas, 0, 0);
  }

  function subtractTimelineSurface(ctx, source) {
    var width = Math.min(ctx.canvas.width, source.canvas.width);
    var height = Math.min(ctx.canvas.height, source.canvas.height);
    if (!(width > 0 && height > 0) || typeof ctx.rect !== 'function') return false;
    var opacity = ctx.globalAlpha;
    if (!(opacity > 0)) return true;
    try {
      var foreground = source.getImageData(0, 0, width, height).data;
      var backdrop = ctx.getImageData(0, 0, width, height);
      var pixels = backdrop.data;
      var changed = false;
      for (var p = 0; p < pixels.length; p += 4) {
        if (!foreground[p + 3]) continue;
        changed = true;
        var foregroundAlpha = foreground[p + 3] * opacity / 255;
        var backgroundAlpha = pixels[p + 3] / 255;
        var backgroundOnly = backgroundAlpha * (1 - foregroundAlpha);
        var foregroundOnly = foregroundAlpha * (1 - backgroundAlpha);
        var shared = foregroundAlpha * backgroundAlpha;
        var alpha = backgroundOnly + foregroundAlpha;
        for (var c = 0; c < 3; c++) {
          var base = pixels[p + c], ink = foreground[p + c];
          pixels[p + c] = (base * backgroundOnly + ink * foregroundOnly + Math.max(0, base - ink) * shared) / alpha;
        }
        pixels[p + 3] = alpha * 255;
      }
      if (!changed) return true;
      source.putImageData(backdrop, 0, 0);
    } catch (_) {
      // Keep the Canvas blend fallback when an external image blocks pixel reads.
      return false;
    }
    // Copy the composed pixels through the destination clip, including any scroll rectangle.
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'copy';
    blitTimelineSurface(ctx, source.canvas, { x: 0, y: 0, w: width, h: height });
    return true;
  }

  function compositeTimelineMasks(ctx, masks, nest, bounds) {
    for (var mask of masks) {
      if (avm1BitmapCapture && (mask.displayObject || (mask.avm1Clip && !avm1CaptureMaskMatrix(mask.avm1Clip)))) continue;
      var assigned = mask.avm1Clip || mask.displayObject;
      var maskCtx = assigned && stencilSurfaces?.get(assigned);
      var release = false;
      try {
        if (!maskCtx) {
          maskCtx = timelineSurface();
          if (!maskCtx) continue;
          release = true;
          if (mask.avm1Clip) paintAvm1Stencil(maskCtx, mask.avm1Clip, 0, false);
          else if (mask.displayObject) __swoof_swflib.paintStageMask(maskCtx, mask.displayObject);
          else if (avm1BitmapCapture && mask.clip) paintAvm1Stencil(maskCtx, mask.clip, nest + 1, false, mask);
          else drawCharacter(maskCtx, mask.characterId, mask.matrix || identityMatrix(), nest + 1, '',
            { ratio: mask.ratio }, null, mask.clip, null, null, true);
          if (assigned && stencilSurfaces) {
            // Keep nearby stencil hits while leaving room to recycle effect surfaces.
            var limit = avm1BitmapCapture ? Infinity : Math.floor(timelineSurfaceLimit() / 2);
            if (limit > 0 && stencilSurfaces.size >= limit) {
              var oldest = stencilSurfaces.keys().next().value;
              var previous = stencilSurfaces.get(oldest);
              stencilSurfaces.delete(oldest);
              recycleTimelineSurface(previous);
            }
            if (limit > 0) {
              stencilSurfaces.set(assigned, maskCtx);
              release = false;
            }
          }
        }
        ctx.save();
        try {
          ctx.globalCompositeOperation = 'destination-in';
          blitTimelineSurface(ctx, maskCtx.canvas, bounds);
        } finally { ctx.restore(); }
      } finally { if (release) recycleTimelineSurface(maskCtx); }
    }
  }

  function paintMaskedTimelineItem(ctx, masks, paint, effects) {
    var surface = (masks.length || effects) && timelineSurface(false, effects?.colorTransform || effects?.filters?.length);
    if (!surface) return paint(ctx);
    try {
      paint(surface);
      if (effects?.colorTransform || effects?.filters?.length) {
        __swoof_swflib.applyDisplayEffects(surface, effects.colorTransform, effects.filters);
      }
      compositeTimelineMasks(surface, masks, 0);
      ctx.save();
      try {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (effects?.blend) ctx.globalCompositeOperation = effects.blend;
        ctx.drawImage(surface.canvas, 0, 0);
      } finally { ctx.restore(); }
    } finally { recycleTimelineSurface(surface); }
  }

  function scalingGridAxis(start, end, splitStart, splitEnd, scale) {
    if (splitStart < start || splitEnd > end || !(splitEnd > splitStart)) return null;
    var source = [start, splitStart, splitEnd, end];
    var target = [start * scale, start * scale + splitStart - start,
      end * scale - (end - splitEnd), end * scale];
    if (!(target[2] > target[1])) return null;
    var slices = [];
    for (var i = 0; i < 3; i++) {
      var length = source[i + 1] - source[i];
      if (!length) continue;
      var stretch = (target[i + 1] - target[i]) / length;
      slices.push({ from: source[i], length: length, scale: stretch, offset: target[i] - source[i] * stretch });
    }
    return slices;
  }

  function spriteScalingSlices(info, characterId, clip, matrix, localMatrix, buttonState) {
    if (!info.scalingGrid || !localMatrix || localMatrix.b || localMatrix.c ||
        !(localMatrix.a > 0 && localMatrix.d > 0) || (localMatrix.a === 1 && localMatrix.d === 1)) return null;
    var bounds = authoredSpriteBounds(characterId, clip, 0, buttonState);
    if (!bounds) return null;
    var grid = info.scalingGrid;
    var columns = scalingGridAxis(bounds.x, bounds.x + bounds.w, grid.x, grid.x + grid.w, localMatrix.a);
    var rows = scalingGridAxis(bounds.y, bounds.y + bounds.h, grid.y, grid.y + grid.h, localMatrix.d);
    if (!columns || !rows) return null;
    // Remove only this object's scale. The position and the full parent basis stay in place.
    var outer = { a: matrix.a / localMatrix.a, b: matrix.b / localMatrix.a,
      c: matrix.c / localMatrix.d, d: matrix.d / localMatrix.d, tx: matrix.tx, ty: matrix.ty };
    var slices = [];
    for (var row of rows) for (var column of columns) {
      var adjust = { a: column.scale, b: 0, c: 0, d: row.scale, tx: column.offset * 20, ty: row.offset * 20 };
      slices.push({ x: column.from, y: row.from, w: column.length, h: row.length, matrix: mulMatrix(outer, adjust) });
    }
    return slices;
  }

  function drawScalingGridShape(ctx, shape, matrix, slices) {
    for (var slice of slices) {
      ctx.save();
      try {
        var m = slice.matrix;
        ctx.setTransform(m.a, m.b, m.c, m.d, m.tx / 20, m.ty / 20);
        ctx.beginPath();
        ctx.rect(slice.x, slice.y, slice.w, slice.h);
        ctx.clip();
        drawShapePaths(ctx, shape, mulMatrix(m, matrix));
      } finally { ctx.restore(); }
    }
  }

  function drawCharacter(ctx, characterId, matrix, nest, name, placeEffects, instancePath, clip, clipOwner, interactionMasks, stencil, standaloneScale) {
    if ((nest | 0) > 24) return;
    if (clip?._swoofMovieUnloaded) return;
    var lib = typeof __swoof_swflib === 'undefined' ? null : __swoof_swflib;
    if (!stencil && clip && clip !== avm1BitmapCapture && (lib?.isDisplayMask?.(clip) || isAvm1Mask(clip))) return;
    var assignedMask = null;
    if (!stencil && !placeEffects?.paintSourceOnly && clip) {
      var displayMask = lib?.assignedDisplayMask?.(clip);
      if (displayMask) assignedMask = { displayObject: displayMask };
      else if (clip._swoofMask) assignedMask = { avm1Clip: clip._swoofMask };
    }
    if (assignedMask) {
      placeEffects = Object.assign({}, placeEffects, { maskInstances: [
        ...(placeEffects?.maskInstances || []), assignedMask,
      ] });
    }
    var info = CHARACTERS[String(characterId)];
    var replacement = clip && clip._swoofLoadedImage;
    var placedBitmap = clip?._swoofHasImage && clip;
    var attachedBitmap = clip?._swoofAttachedBitmap;
    if (!info && !replacement) return;
    if (clip && instancePath && !stencil && !avm1BitmapCapture && typeof ${bridge}_clipDepthPath === 'function') {
      avm1PaintPaths.set(clip, instancePath);
    }
    var m = matrix || identityMatrix();
    if (placeEffects && placeEffects.maskInstances && placeEffects.maskInstances.length) {
      interactionMasks = (interactionMasks || []).concat(placeEffects.maskInstances);
    }
    var captureChild = avm1BitmapCapture && clip && clip !== avm1BitmapCapture;
    var filters = !stencil && (captureChild && Array.isArray(clip.filters) ? clip.filters : placeEffects?.filters);
    var blendMode = captureChild && clip.blendMode != null ? clip.blendMode : placeEffects?.blendMode;
    var invert = !stencil && blendMode === 10;
    var subtract = !stencil && blendMode === 9;
    var blend = !stencil && (invert ? 'difference' : swfBlendMode(blendMode));
    var colorTransform = null;
    if (!stencil && placeEffects && !placeEffects.paintSourceOnly) {
      if (clip?._swoofAvm1ColorTransform) {
        colorTransform = clip._swoofAvm1ColorTransform;
      } else if (clip?._swoofAs3Color) {
        if (as3CanvasAlpha(clip, placeEffects) === null) colorTransform = clip.transform._colorTransform;
      } else if (hasPlaceColorTransform(placeEffects.colorTransform)) {
        colorTransform = decodedColorTransform(placeEffects.colorTransform);
      }
    }
    var groupAlpha = 1;
    var canApplyGroupAlpha = colorTransform && !filters?.length && !subtract && !colorTransform.alphaOffset &&
      colorTransform.alphaMultiplier >= 0 && colorTransform.alphaMultiplier <= 1;
    if (canApplyGroupAlpha && colorTransform.redMultiplier === 1 && colorTransform.greenMultiplier === 1 &&
        colorTransform.blueMultiplier === 1 && !colorTransform.redOffset && !colorTransform.greenOffset && !colorTransform.blueOffset) {
      // Apply pure alpha to the finished group so overlapping children share one opacity.
      groupAlpha = colorTransform.alphaMultiplier;
      colorTransform = null;
    }
    var opaqueTag = !stencil && placeEffects && placeEffects.opaqueBackgroundTag;
    var cacheTag = !stencil && placeEffects && placeEffects.cacheAsBitmapTag;
    var opaque = clip && (!opaqueTag || opaqueTag === clip._swoofOpaqueBackgroundTag) ? clip.opaqueBackground :
      opaqueTag && opaqueTag.opaqueBackground;
    var wantsCache = clip && (!cacheTag || cacheTag === clip._swoofCacheAsBitmapTag) ? clip.cacheAsBitmap :
      cacheTag && cacheTag.cacheAsBitmap;
    var image = replacement || info?.type === 'bitmap' ? timelineBitmapImage(info, characterId, clip) : null;
    var stableImage = !replacement && image && image.complete !== false && typeof image.getContext !== 'function' &&
      typeof image.videoWidth !== 'number';
    var cacheLeaf = !avm1BitmapCapture && !stencil && wantsCache && lib && lib.canCacheEffectRaster && lib.canCacheEffectRaster(STAGE_WIDTH, STAGE_HEIGHT) &&
      (stableImage || (!replacement && info?.type === 'shape' && !info.morph && (info.draws || []).every(function (draw) {
        var fill = draw.fill, strokeFill = draw.stroke && draw.stroke.fill;
        return (!fill || fill.type !== 'bitmap') && (!strokeFill || strokeFill.type !== 'bitmap');
      })));
    if (typeof document !== 'undefined' && placeEffects && !placeEffects.paintSourceOnly &&
        (placeEffects.maskInstances?.length || (!stencil && (colorTransform || groupAlpha !== 1 || blendMode ||
          (filters && filters.length) || opaque != null || cacheLeaf)))) {
      var cacheOwner = clip || info;
      var canCache = cacheLeaf && !colorTransform &&
        !(placeEffects.maskInstances && placeEffects.maskInstances.length) && !(filters && filters.length);
      var cacheKey = canCache && [STAGE_WIDTH, STAGE_HEIGHT, info, image, image && (image.naturalWidth || image.width),
        image && (image.naturalHeight || image.height), image && (image.currentSrc || image.src),
        opaque, m.a, m.b, m.c, m.d, m.tx, m.ty];
      var effectCanvas = cacheKey && lib.effectRasterCache(cacheOwner, cacheKey);
      var effectCtx = null;
      if (!effectCanvas) {
        effectCtx = timelineSurface(!!cacheKey, colorTransform || filters?.length || subtract);
        effectCanvas = effectCtx && effectCtx.canvas;
      }
      var maskBounds = effectCtx && typeof effectCtx.rect === 'function' && !opaqueTag && opaque == null && !wantsCache &&
        !colorTransform && !filters?.length && !blendMode && ctx.globalCompositeOperation === 'source-over' &&
        assignedRectangleMaskBounds(placeEffects.maskInstances, lib);
      try {
        if (effectCtx) {
          if (maskBounds) {
            effectCtx.save();
            effectCtx.beginPath();
            effectCtx.rect(maskBounds.x, maskBounds.y, maskBounds.w, maskBounds.h);
            effectCtx.clip();
          }
          drawCharacter(effectCtx, characterId, m, nest, name,
            { ratio: placeEffects.ratio, birthFrame: placeEffects.birthFrame, matrix: placeEffects.matrix, paintSourceOnly: true },
            instancePath, clip, clipOwner, interactionMasks, stencil, standaloneScale);
          if (!stencil && opaque != null && lib && lib.paintOpaqueBackground) {
            var localBounds = image ? { x: 0, y: 0, w: image.naturalWidth || image.width, h: image.naturalHeight || image.height } :
              !info.morph && info.bounds;
            var pixelMatrix = { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx / 20, ty: m.ty / 20 };
            var bounds = localBounds && lib.rasterBounds(localBounds.x, localBounds.y, localBounds.w, localBounds.h, pixelMatrix);
            lib.paintOpaqueBackground(effectCtx, opaque, bounds);
          }
          if (colorTransform || filters?.length) {
            var readBounds = colorTransform && image && lib?.rasterBounds?.(0, 0,
              image.naturalWidth || image.width, image.naturalHeight || image.height,
              { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx / 20, ty: m.ty / 20 });
            var colorReadbackBlocked = lib?.applyDisplayEffects?.(effectCtx, colorTransform, filters, readBounds);
            // Origin-tainted bitmaps still support group opacity at the Canvas blit.
            if (colorReadbackBlocked && canApplyGroupAlpha) groupAlpha = colorTransform.alphaMultiplier;
          }
          if (placeEffects.maskInstances?.length) compositeTimelineMasks(effectCtx, placeEffects.maskInstances, nest | 0, maskBounds);
          if (invert) {
            // Difference against white inverts the backdrop. Keep only the final source alpha.
            effectCtx.save();
            try {
              effectCtx.setTransform(1, 0, 0, 1, 0, 0);
              effectCtx.globalAlpha = 1;
              effectCtx.globalCompositeOperation = 'source-in';
              effectCtx.fillStyle = '#fff';
              effectCtx.fillRect(0, 0, effectCanvas.width, effectCanvas.height);
            } finally { effectCtx.restore(); }
          }
          if (cacheKey) lib.effectRasterCache(cacheOwner, cacheKey, effectCanvas);
        }
        if (effectCanvas) {
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalAlpha *= groupAlpha;
          try {
            if (!subtract || !subtractTimelineSurface(ctx, effectCtx)) {
              if (blend) ctx.globalCompositeOperation = blend;
              blitTimelineSurface(ctx, effectCanvas, maskBounds);
            }
          } finally { ctx.restore(); }
          return;
        }
      } finally {
        if (maskBounds) effectCtx.restore();
        if (effectCtx && !cacheKey) recycleTimelineSurface(effectCtx);
      }
    }
    var px = m.tx / 20;
    var py = m.ty / 20;

    if (replacement || info.type === 'bitmap') {
      _stubCounts.bitmap = (_stubCounts.bitmap || 0) + 1;
      if (!image) return;
      if (attachedBitmap && (attachedBitmap.snapping === 'always' ||
          attachedBitmap.snapping === 'auto' && m.a === 1 && m.d === 1 && m.b === 0 && m.c === 0)) {
        px = Math.round(px);
        py = Math.round(py);
      }
      ctx.save();
      ctx.setTransform(m.a, m.b, m.c, m.d, px, py);
      setTimelineBitmapSmoothing(ctx, attachedBitmap ? attachedBitmap.smoothing : placedBitmap?.smoothing ?? true);
      ctx.drawImage(image, 0, 0);
      ctx.restore();
      return;
    }

    if (info.type === 'sprite') {
      if (clip && clip !== avm1BitmapCapture && clip.visible === false && !(stencil && isAvm1Mask(clip))) return;
      if (info.studioControl && clip) {
        if (!stencil && !avm1BitmapCapture) {
          _hasEditableOverlay = true;
          _overlayItems.push({ kind: 'control', clip: clip, instancePath: instancePath, characterId: characterId,
            matrix: cloneMatrix(m), info: info, alpha: ctx.globalAlpha });
        }
        return;
      }
      var interaction = !avm1BitmapCapture && !stencil && instancePath && spriteInteraction(characterId, name, m, instancePath, clip, nest, interactionMasks, placeEffects?.birthFrame);
      if (interaction && (interaction.as3 || interaction.nonPrimary)) _overlayItems.push(interaction);
      var frames = info.frames || [];
      if (!frames.length) return;
      var sp = clip && (clip._swoofTimelinePlayhead || clip._swoofClonePlayhead) || ensureSpritePlay(characterId, frames.length);
      var fi = ((sp.frame | 0) % frames.length + frames.length) % frames.length;
      var local = spritePlacementsAtFrame(frames, fi);
      var depths = sortedDepths(local);
      var localMaskPlacements = clipMaskPlacements(local);
      var scalingSlices = !stencil && !avm1BitmapCapture && !placeEffects?._avm1Dynamic && typeof ctx.rect === 'function' &&
        spriteScalingSlices(info, characterId, clip, m, placeEffects?.matrix || standaloneScale);
      var visualChildren = clip?._swoofButtonVisualChildren &&
        (avm1BitmapCapture ? clip._swoofButtonVisualChildren : buttonVisualDescendants(clip, local, depths));
      var nestedOwner = clip || clipOwner;
      var placedChildren = nestedOwner?._swoofSpriteChildren;
      var clipAtDepth = (placedChildren || visualChildren) && function (depth) {
        return visualChildren?.get(depth)?.clip || placedChildren?.[characterId + ':' + depth];
      };
      var localMaskMatrix = typeof ${bridge}_clipMatrix === 'function' && function (child) {
        return child._swoofButtonVisualChildren ? null : ${call('_clipMatrix')}(child);
      };
      if (!localMaskMatrix) localMaskMatrix = as3PlacementMatrix;
      var avm1 = typeof ${bridge}createMovieClip === 'function';
      if (avm1 && !stencil && clip?._swoofDraws?.length) {
        drawDynamicMovieClip(ctx, { matrix: m, _dynamicDraws: clip._swoofDraws }, { alpha: 1 });
      }
      var children = avm1 ? depths.map(function (depth) {
        return { authoredDepth: depth, depth: clipAtDepth?.(depth)?._swoofSwappedDepth ?? depth - 16384 };
      }) : depths;
      if (avm1 && !stencil && clip) children.push(...(inlineAvm1Children?.get(clip) || []));
      if (avm1) children.sort(function (a, b) { return a.depth - b.depth; });
      else if (!stencil && !visualChildren && clip) children = mixedChildOrder(children, clip, function (depth) {
        var entry = local[depth];
        return entry && authoredClipForDraw(clip, characterId, depth, entry);
      });
      for (var child of children) {
        if (!avm1 && child.scriptChild) {
          paintMixedChild(ctx, child.scriptChild, m, 1, interactionMasks);
          continue;
        }
        if (avm1 && child.entry) {
          var masks = localMaskPlacements ? clipDepthMasks(child.depth + 16384, localMaskPlacements, m, clipAtDepth, localMaskMatrix) : [];
          paintInlineAvm1Entry(ctx, child, (nest | 0) + 1, masks, interactionMasks, avm1BitmapCapture ? m : null);
          continue;
        }
        var nestedDepth = avm1 ? child.authoredDepth : child;
        var entry = local[nestedDepth];
        if (!entry || entry.characterId == null) continue;
        var nestedClip = visualChildren?.get(nestedDepth)?.clip || authoredClipForDraw(nestedOwner, characterId, nestedDepth, entry);
        if (!authoredPlacementVisible(entry, nestedClip) || authoredPlacementDetached(nestedClip, nestedOwner)) continue;
        if (entry.clipDepth != null && !nestedClip?._swoofTimelineMaskOverridden) continue;
        var nestedEffects = entry;
        if (avm1 && nestedClip && (nestedClip._swoofLiveTransform || nestedClip._swoofScriptDepthTransform) && typeof ${bridge}_clipMatrix === 'function') {
          nestedEffects = Object.assign({}, entry);
          nestedEffects.matrix = ${call('_clipMatrix')}(nestedClip);
        } else if (!avm1 && nestedClip?._swoofAs3Placement) {
          nestedEffects = Object.assign({}, entry, { matrix: as3PlacementMatrix(nestedClip) || entry.matrix });
        }
        var childMat = mulMatrix(m, nestedEffects.matrix || identityMatrix());
        var nestedClipMasks = localMaskPlacements &&
          clipDepthMasks(avm1 ? child.depth + 16384 : nestedDepth, localMaskPlacements, m, clipAtDepth, localMaskMatrix);
        if (nestedClipMasks?.length) {
          nestedEffects = Object.assign({}, nestedEffects, { maskInstances: nestedClipMasks.concat(entry.maskInstances || []) });
        }
        var childPath = (instancePath || String(characterId)) + '/' + nestedDepth + ':' + entry.characterId;
        var priorAlpha = ctx.globalAlpha, childCanvasAlpha = 1;
        if (!stencil && avm1 && nestedClip && nestedClip.alpha != null) {
          ctx.globalAlpha = priorAlpha * (nestedClip._swoofAvm1TextField ? nestedClip.alpha : nestedClip.alpha / 100);
        } else if (!stencil && nestedClip?._swoofAs3Color) {
          childCanvasAlpha = as3CanvasAlpha(nestedClip, nestedEffects);
          ctx.globalAlpha = priorAlpha * (childCanvasAlpha ?? 1);
        }
        var shape = scalingSlices && CHARACTERS[String(entry.characterId)];
        if (shape?.type === 'shape' && !shape.morph && !nestedEffects.maskInstances?.length &&
            !nestedEffects.filters?.length && !nestedEffects.blendMode && !nestedEffects.opaqueBackgroundTag &&
            !hasPlaceColorTransform(nestedEffects.colorTransform) && !nestedClip?._swoofLoadedImage &&
            !nestedClip?._swoofMovieUnloaded && !nestedClip?._swoofAvm1ColorTransform && childCanvasAlpha !== null &&
            !nestedClip?._swoofMask && (!nestedClip || (!lib?.assignedDisplayMask?.(nestedClip) && !lib?.isDisplayMask?.(nestedClip)))) {
          drawScalingGridShape(ctx, shape, nestedEffects.matrix || identityMatrix(), scalingSlices);
          _stubCounts.shape = (_stubCounts.shape || 0) + 1;
          if (!interactionMasks?.length && textCoverEligible(ctx, childMat)) {
            for (var shapeDraw of shape.draws || []) recordTextCoverPath(ctx, childMat, shapeDraw.fill, shapeDraw.path);
          }
        } else {
          drawCharacter(ctx, entry.characterId, childMat, (nest | 0) + 1, entry.name || '', nestedEffects,
            childPath, nestedClip, nestedOwner, interactionMasks, stencil);
        }
        if (!stencil && avm1 && nestedClip && CHARACTERS[String(entry.characterId)]?.type !== 'sprite' &&
            !nestedClip._swoofLoadedImage && !nestedClip._swoofMovieUnloaded && !isAvm1Mask(nestedClip)) {
          var scriptChildren = inlineAvm1Children?.get(nestedClip);
          if (scriptChildren?.length) {
            var branchMasks = (nestedEffects.maskInstances || []).slice();
            if (nestedClip._swoofMask) branchMasks.push({ avm1Clip: nestedClip._swoofMask });
            for (var scriptChild of scriptChildren) paintInlineAvm1Entry(ctx, scriptChild, (nest | 0) + 2, branchMasks, interactionMasks,
              avm1BitmapCapture ? childMat : null);
          }
        }
        ctx.globalAlpha = priorAlpha;
      }
      // Keep AVM1 wrapper buttons above their authored state art as before.
      if (interaction && !interaction.as3 && !interaction.nonPrimary) _overlayItems.push(interaction);
      return;
    }

    if (info.type === 'shape') {
      _stubCounts.shape = (_stubCounts.shape || 0) + 1;
      var shapeInfo = info.morph ? { draws: morphDrawsFor(info, placeEffects?.ratio), evenOdd: info.evenOdd } : info;
      drawShapePaths(ctx, shapeInfo, m, stencil);
      if (!stencil && !interactionMasks?.length && textCoverEligible(ctx, m)) {
        for (var shapeDraw of shapeInfo.draws || []) recordTextCoverPath(ctx, m, shapeDraw.fill, shapeDraw.path);
      }
      return;
    }

    if (info.type === 'button') {
      // Paint the active state; canvas pointer hit testing drives hover/press.
      var stateKey = buttonInstanceKey(clip, characterId, name, instancePath, placeEffects?.birthFrame);
      var stateName = _buttonPointerStates[stateKey] || 'up';
      var records = buttonRecordsFor(info, stateName);
      var visualClips = null;
      if (!stencil) {
        if (avm1BitmapCapture) {
          var shown = buttonVisualInstances.get(stateKey);
          if (shown?.owner === clip) visualClips = shown?.children;
        } else visualClips = buttonVisualClips(stateKey, clip, placeEffects?.birthFrame, records);
      }
      var buttonSlices = !stencil && !avm1BitmapCapture && !placeEffects?._avm1Dynamic && typeof ctx.rect === 'function' &&
        spriteScalingSlices(info, characterId, clip, m, placeEffects?.matrix || standaloneScale, stateName);
      for (var index = 0; index < records.length; index++) {
        var record = records[index];
        var recordMatrix = record.matrix || identityMatrix();
        var bm = mulMatrix(m, recordMatrix);
        var shape = buttonSlices && CHARACTERS[String(record.characterId)];
        if (shape?.type === 'shape' && !shape.morph && !record.filters?.length &&
            !record.blendMode && !hasPlaceColorTransform(record.colorTransform)) {
          drawScalingGridShape(ctx, shape, recordMatrix, buttonSlices);
          _stubCounts.shape = (_stubCounts.shape || 0) + 1;
          if (!interactionMasks?.length && textCoverEligible(ctx, bm)) {
            for (var shapeDraw of shape.draws || []) recordTextCoverPath(ctx, bm, shapeDraw.fill, shapeDraw.path);
          }
          continue;
        }
        drawCharacter(ctx, record.characterId, bm, (nest | 0) + 1, '', record,
          (instancePath || String(characterId)) + '/button:' + record.depth + ':' + record.characterId,
          visualClips?.get(record.depth ?? index)?.clip || null, null, interactionMasks, stencil);
      }
      if (stencil || avm1BitmapCapture) return;
      _overlayItems.push({
        kind: 'button',
        characterId: characterId,
        matrix: cloneMatrix(m),
        name: name || '',
        stateKey: stateKey,
        clip: clip,
        owner: clip?.parent || clipOwner,
        nested: !!nest,
        masks: interactionMasks,
        info: info
      });
      return;
    }

    if (info.type === 'text') {
      if (!stencil && ctx.globalAlpha <= 0) return;
      if (info.kind === 'static' && (drawStaticTextGlyphs(ctx, info, m) || drawFallbackText(ctx, info, m))) return;
      var liveTextField = clip?._swoofAuthoredText || clip?._swoofAvm1TextField;
      var editable = !clip?.styleSheet && (liveTextField ? clip.type === 'input' : info.editable);
      if (editable && clip?._swoofAuthoredText) {
        editable = clip.mouseEnabled !== false;
        for (var ancestor = clip.parent; editable && ancestor; ancestor = ancestor.parent) {
          editable = ancestor.mouseChildren !== false;
        }
      }
      var item = {
        kind: 'text',
        instancePath: instancePath,
        clip: clip,
        owner: clip?.parent || clipOwner,
        characterId: characterId,
        matrix: info.matrix ? mulMatrix(m, info.matrix) : cloneMatrix(m),
        name: name || '',
        alpha: ctx.globalAlpha,
        info: editable === info.editable ? info : Object.assign({}, info, { editable: editable }),
      };
      if ((!editable || stencil || avm1BitmapCapture || interactionMasks?.length) && lib?.paintAuthoredText) {
        var swoof = typeof window !== 'undefined' && window.__swoof;
        var values = editableTextValues(item, swoof, clip, info.text);
        var liveHtml = clip && typeof clip.htmlText === 'string' &&
          (clip._htmlTextExplicit || clip.htmlText !== clip.text) ? clip.htmlText : null;
        var content = values.variableText ?? liveHtml ?? values.fieldText ?? values.fallbackText;
        var isHtml = values.variableText != null ? info.html : liveHtml != null || (values.fieldText == null && info.html);
        var textBounds = lib.authoredTextBounds?.(info.bounds, clip) ?? info.bounds;
        if (lib.paintAuthoredText(ctx, info, item.matrix, clip, content, isHtml, CHARACTERS[info.outlineFontId], CHARACTERS, textBounds)) {
          if (!stencil) trackCanvasText(clip, item.matrix, textBounds, interactionMasks);
          return;
        }
      }
      if (!stencil && !avm1BitmapCapture) {
        if (editable) _hasEditableOverlay = true;
        _overlayItems.push(item);
      }
      return;
    }

    if (info.type === 'font') return;

    // Unknown defs — still tracked
    if (info.type === 'other') {
      _stubCounts.other = (_stubCounts.other || 0) + 1;
      return;
    }
  }

  function hasPlaceColorTransform(value) {
    return value && ((value.rMult != null && value.rMult !== 256) || (value.gMult != null && value.gMult !== 256) ||
      (value.bMult != null && value.bMult !== 256) || (value.aMult != null && value.aMult !== 256) ||
      value.rAdd || value.gAdd || value.bAdd || value.aAdd);
  }

  function decodedColorTransform(value) {
    return {
      redMultiplier: (value?.rMult ?? 256) / 256,
      greenMultiplier: (value?.gMult ?? 256) / 256,
      blueMultiplier: (value?.bMult ?? 256) / 256,
      alphaMultiplier: (value?.aMult ?? 256) / 256,
      redOffset: value?.rAdd || 0, greenOffset: value?.gAdd || 0,
      blueOffset: value?.bAdd || 0, alphaOffset: value?.aAdd || 0,
    };
  }

  function swfBlendMode(mode) {
    if (typeof mode === 'string') mode = ({ multiply: 3, screen: 4, lighten: 5, darken: 6, difference: 7,
      add: 8, subtract: 9, invert: 10, overlay: 13, hardlight: 14 })[mode] || mode;
    return ({ 3: 'multiply', 4: 'screen', 5: 'lighten', 6: 'darken', 7: 'difference',
      8: 'lighter', 9: 'difference', 13: 'overlay', 14: 'hard-light' })[mode | 0] || null;
  }

  var _stubCounts = Object.create(null);
  var _overlayItems = [];
  var _textOccluders = [], _textOcclusionContext = null, _hasEditableOverlay = false;
  var _hudNodes = Object.create(null);
  var _hudRoot = null;
  var _buttonPointerStates = Object.create(null);
  var _buttonInputStates = Object.create(null);
  var buttonClipKeys = new WeakMap();
  var nextButtonClipKey = 0;
  var buttonVisualInstances = new Map();
  var buttonVisualRender = 0;
  var _hoveredButtonStateKey = null;
  var refreshCanvasHover = null;
  var _capturedButtonStateKey = null;
  var _pointerIsDown = false;
  var _canvasPointerBound = false;

  function buttonVisualSprite(characterId, birthFrame, child) {
    var info = CHARACTERS[String(characterId)];
    if (info?.type !== 'sprite' || !info.frames?.length) return null;
    var tick = timeline._ticks | 0;
    if (!child || child.characterId !== characterId || child.birthFrame !== birthFrame) {
      child = { characterId: characterId, birthFrame: birthFrame, startTick: tick,
        clip: { _swoofTimelinePlayhead: { frame: 0 }, _swoofButtonVisualChildren: new Map() } };
    }
    var elapsed = Math.max(0, tick - child.startTick);
    child.clip._swoofTimelinePlayhead.frame = info.buttonVisualStopFrame == null ? elapsed % info.frames.length :
      Math.min(info.buttonVisualStopFrame, elapsed, info.frames.length - 1);
    return child;
  }

  function buttonVisualDescendants(clip, placements, depths) {
    var previous = clip._swoofButtonVisualChildren;
    var children = new Map();
    for (var depth of depths) {
      var placement = placements[depth];
      var child = buttonVisualSprite(placement.characterId, placement.birthFrame, previous.get(depth));
      if (child) children.set(depth, child);
    }
    clip._swoofButtonVisualChildren = children;
    return children;
  }

  function buttonVisualClips(key, owner, birthFrame, records) {
    var prior = buttonVisualInstances.get(key);
    if (prior && (prior.owner !== owner || prior.birthFrame !== birthFrame)) prior = null;
    var children = null;
    for (var index = 0; index < records.length; index++) {
      var record = records[index];
      var depth = record.depth ?? index;
      // The same character can remain at a depth across a state change.
      var child = buttonVisualSprite(record.characterId, undefined, prior?.children.get(depth));
      if (!child) continue;
      if (!children) children = new Map();
      children.set(depth, child);
    }
    if (children) buttonVisualInstances.set(key, { owner: owner, birthFrame: birthFrame, children: children, seen: buttonVisualRender });
    else if (prior) buttonVisualInstances.delete(key);
    return children;
  }

  function buttonInstanceKey(clip, characterId, name, instancePath, birthFrame) {
    if (!clip || (typeof clip !== 'object' && typeof clip !== 'function')) {
      return buttonStateKey(characterId, name, instancePath, birthFrame);
    }
    var key = buttonClipKeys.get(clip);
    if (!key) {
      key = 'clip:' + ++nextButtonClipKey;
      buttonClipKeys.set(clip, key);
    }
    return key;
  }

  function itemButtonKey(item) {
    return item.stateKey || buttonInstanceKey(item.clip, item.characterId, item.name);
  }

  function forgetRetiredButtonStates() {
    var keys = Object.keys(_buttonInputStates).concat(Object.keys(_buttonPointerStates));
    if (!keys.length) return;
    var live = new Set([_capturedButtonStateKey, _hoveredButtonStateKey]);
    for (var item of _overlayItems) {
      if (item.kind === 'button') live.add(itemButtonKey(item));
    }
    for (var key of keys) {
      if (live.has(key)) continue;
      delete _buttonInputStates[key];
      delete _buttonPointerStates[key];
    }
  }

  function setButtonPointerState(item, state) {
    if (!item) return;
    _buttonPointerStates[itemButtonKey(item)] = state;
    if (timeline && typeof timeline.render === 'function') timeline.render();
  }

  function ensureHudRoot() {
    if (_hudRoot && _hudRoot.isConnected) return _hudRoot;
    if (typeof document === 'undefined') return null;
    _hudRoot = document.getElementById('stage-hud');
    return _hudRoot;
  }

  function syncHudScale() {
    var hud = ensureHudRoot();
    var canvasEl = (typeof document !== 'undefined') ? document.getElementById('stage') : null;
    if (!hud || !canvasEl) return;
    var rect = canvasEl.getBoundingClientRect();
    // noScale changes the backing canvas, while noBorder offsets it inside the wrapper.
    var width = canvasEl.width || STAGE_WIDTH, height = canvasEl.height || STAGE_HEIGHT;
    var sx = rect.width / Math.max(1, width);
    var sy = rect.height / Math.max(1, height);
    hud.style.width = width + 'px';
    hud.style.height = height + 'px';
    hud.style.left = canvasEl.style?.marginLeft || '0px';
    hud.style.top = canvasEl.style?.marginTop || '0px';
    hud.style.transform = 'scale(' + sx + ',' + sy + ')';
  }

  var programmaticTextIds = new WeakMap();
  var nextProgrammaticTextId = 0;
  function axisAlignedRectanglePath(path) {
    if (!path || path.length < 4 || path[0][0] !== 'M') return null;
    var points = [path[0]];
    for (var i = 1; i < path.length; i++) {
      if (i === path.length - 1 && path[i][0] === 'Z') break;
      if (path[i][0] !== 'L') return null;
      points.push(path[i]);
    }
    if (points.length === 5 && points[4][1] === points[0][1] && points[4][2] === points[0][2]) points.pop();
    if (points.length !== 4) return null;
    var x = points.map(function (point) { return point[1]; });
    var y = points.map(function (point) { return point[2]; });
    var left = Math.min.apply(null, x), right = Math.max.apply(null, x);
    var top = Math.min.apply(null, y), bottom = Math.max.apply(null, y);
    if (!(left < right && top < bottom)) return null;
    var corners = new Set();
    for (var j = 0; j < 4; j++) {
      if ((x[j] !== left && x[j] !== right) || (y[j] !== top && y[j] !== bottom)) return null;
      var next = (j + 1) % 4;
      if ((x[j] === x[next]) === (y[j] === y[next])) return null;
      corners.add(String(x[j]) + ':' + y[j]);
    }
    return corners.size === 4 ? { x: left, y: top, w: right - left, h: bottom - top } : null;
  }

  function isOpaqueSolidFill(fill) {
    if (!fill || typeof fill === 'object' && (fill.type !== 'solid' || fill.alpha != null && fill.alpha !== 1)) return false;
    var color = typeof fill === 'object' ? fill.color : fill;
    if (typeof color === 'number') return true;
    if (typeof color !== 'string') return false;
    if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) return true;
    color = color.toLowerCase();
    if (color.startsWith('rgb(')) return color.endsWith(')') && !color.includes('/');
    if (!color.startsWith('rgba(') || !color.endsWith(')')) return false;
    var channels = color.slice(5, -1).split(',');
    return channels.length === 4 && Number(channels[3]) === 1;
  }

  function textCoverEligible(ctx, matrix) {
    return _hasEditableOverlay && ctx === _textOcclusionContext && ctx.globalAlpha === 1 &&
      (!ctx.globalCompositeOperation || ctx.globalCompositeOperation === 'source-over') &&
      !matrix.b && !matrix.c && matrix.a && matrix.d;
  }

  function recordTextCover(matrix, bounds) {
    var x1 = bounds.x * matrix.a + (matrix.tx || 0) / 20;
    var x2 = x1 + bounds.w * matrix.a;
    var y1 = bounds.y * matrix.d + (matrix.ty || 0) / 20;
    var y2 = y1 + bounds.h * matrix.d;
    _textOccluders.push({ after: _overlayItems.length,
      left: Math.min(x1, x2), right: Math.max(x1, x2), top: Math.min(y1, y2), bottom: Math.max(y1, y2) });
  }

  function recordTextCoverPath(ctx, matrix, fill, path) {
    if (!textCoverEligible(ctx, matrix) || !isOpaqueSolidFill(fill)) return;
    var bounds = axisAlignedRectanglePath(path);
    if (bounds) recordTextCover(matrix, bounds);
  }

  function collectStageTextCover(node, ctx) {
    if (!_hasEditableOverlay || typeof ctx.getTransform !== 'function') return;
    var m = ctx.getTransform(), matrix = { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.e * 20, ty: m.f * 20 };
    if (!textCoverEligible(ctx, matrix)) return;
    var fill = null, path = [];
    function flush() {
      if (fill && fill.alpha === 1) recordTextCoverPath(ctx, matrix, fill.color, path);
      path = [];
    }
    for (var command of node.graphics._cmds || []) {
      if (command.op === 'fill' || command.op === 'endFill') {
        flush();
        fill = command.op === 'fill' ? command.fill : null;
      } else path.push([command.op, command.x, command.y]);
    }
    flush();
  }

  /** Subtract later opaque rectangles in the native control's own CSS coordinates. */
  function nativeTextClip(item, index, bounds) {
    var m = item.matrix || identityMatrix();
    if (m.b || m.c || !m.a || !m.d) return '';
    var x = (m.tx || 0) / 20 + m.a * (bounds.x || 0);
    var y = (m.ty || 0) / 20 + m.d * (bounds.y || 0);
    var regions = [[0, 0, bounds.w, bounds.h]], clipped = false;
    for (var cover of _textOccluders) {
      if (cover.after <= index) continue;
      var x1 = (cover.left - x) / m.a, x2 = (cover.right - x) / m.a;
      var y1 = (cover.top - y) / m.d, y2 = (cover.bottom - y) / m.d;
      var visible = [];
      for (var region of regions) {
        var left = Math.max(region[0], Math.min(x1, x2)), right = Math.min(region[2], Math.max(x1, x2));
        var top = Math.max(region[1], Math.min(y1, y2)), bottom = Math.min(region[3], Math.max(y1, y2));
        if (left >= right || top >= bottom) { visible.push(region); continue; }
        clipped = true;
        if (region[1] < top) visible.push([region[0], region[1], region[2], top]);
        if (bottom < region[3]) visible.push([region[0], bottom, region[2], region[3]]);
        if (region[0] < left) visible.push([region[0], top, left, bottom]);
        if (right < region[2]) visible.push([right, top, region[2], bottom]);
      }
      regions = visible;
      if (!regions.length) return null;
    }
    if (!clipped) return '';
    return 'path("' + regions.map(function (r) {
      return 'M' + r[0] + ' ' + r[1] + 'H' + r[2] + 'V' + r[3] + 'H' + r[0] + 'Z';
    }).join(' ') + '")';
  }

  function overlayKey(item, index) {
    if (item.programmaticText) {
      var id = programmaticTextIds.get(item.clip);
      if (id == null) { id = ++nextProgrammaticTextId; programmaticTextIds.set(item.clip, id); }
      return 'text:' + id;
    }
    if (item.instancePath) return 'authored-text:' + item.instancePath;
    return String(item.characterId) + ':' + (item.name || '') + ':' + index;
  }

  function cssTextColor(value) {
    return typeof value === 'string' ? value : '#' + ((Number(value) >>> 0) & 0xffffff).toString(16).padStart(6, '0');
  }

  function registerProgrammaticTextOverlay(field, matrix, alpha) {
    if (EMBEDDED_TIMELINE || field.styleSheet || !ensureHudRoot() || !matrix ||
        ![matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty].every(Number.isFinite) ||
        field.width <= 0 || field.height <= 0 || field.selectable === false || !(alpha > 0)) return false;
    if (_overlayItems.some(function (item) { return item.kind === 'text' && item.info.editable && item.clip === field; })) return true;
    var format = field.defaultTextFormat || {};
    _hasEditableOverlay = true;
    _overlayItems.push({
      kind: 'text', clip: field, matrix: matrix, name: field.name || '', programmaticText: true,
      info: {
        editable: true, multiline: !!field.multiline, wordWrap: !!field.wordWrap,
        password: !!(field.displayAsPassword || field.password), text: field.text,
        variableName: field._swoofAvm1TextField ? field.variable : '',
        bounds: { x: 0, y: 0, w: field.width, h: field.height },
        fontSize: +format.size || 12, font: format.font || 'Arial',
        color: cssTextColor(format.color == null ? field.textColor : format.color), align: format.align || 'left',
        border: !!field.border, borderColor: cssTextColor(field.borderColor),
        background: field.background ? cssTextColor(field.backgroundColor) : 'transparent',
        bold: !!format.bold, italic: !!format.italic, underline: !!format.underline,
        leftMargin: +format.leftMargin || 0, rightMargin: +format.rightMargin || 0,
        indent: +format.indent || 0, leading: +format.leading || 0,
        alpha: alpha, maxLength: field.maxChars | 0,
      },
    });
    return true;
  }

  function collectStageTextOverlay(field, ctx) {
    var m = typeof ctx.getTransform === 'function' && ctx.getTransform();
    if (!m && typeof field.localToGlobal === 'function') {
      var origin = field.localToGlobal({ x: 0, y: 0 });
      var ex = field.localToGlobal({ x: 1, y: 0 }), ey = field.localToGlobal({ x: 0, y: 1 });
      m = { a: ex.x - origin.x, b: ex.y - origin.y, c: ey.x - origin.x, d: ey.y - origin.y, e: origin.x, f: origin.y };
    }
    return registerProgrammaticTextOverlay(field, m && {
      a: m.a, b: m.b, c: m.c, d: m.d, tx: m.e * 20, ty: m.f * 20,
    }, ctx.globalAlpha);
  }

  function textFieldForOverlay(item, swoof) {
    if (!item || item.kind !== 'text' || !item.info || !item.info.editable) return null;
    if (item.clip && typeof item.clip.setSelection === 'function') return item.clip;
    if (!swoof) return null;
    var hosts = [swoof.main, swoof.root];
    for (var h = 0; h < hosts.length; h++) {
      var host = hosts[h];
      if (!host) continue;
      if (item.name && Object.prototype.hasOwnProperty.call(host, item.name)) {
        var named = host[item.name];
        if (named && typeof named.setSelection === 'function' &&
            typeof named.selectionBeginIndex === 'number' && typeof named.selectionEndIndex === 'number') return named;
      }
    }
    if (item.characterId == null) return null;
    var match = null, matches = 0;
    for (var hi = 0; hi < hosts.length; hi++) {
      var obj = hosts[hi];
      if (!obj) continue;
      var keys = Object.keys(obj);
      for (var ki = 0; ki < keys.length; ki++) {
        var value = obj[keys[ki]];
        if (value && value._swoofCharacterId === item.characterId &&
            typeof value.setSelection === 'function' && typeof value.selectionBeginIndex === 'number') {
          match = value; matches++;
        }
      }
    }
    return matches === 1 ? match : null;
  }

  function textGlobalObject(swoof) {
    if (swoof && swoof.globals) return swoof.globals;
    if (typeof ${bridge}globals !== 'undefined' && ${bridge}globals) return ${bridge}globals;
    return null;
  }

  function textVariableBinding(item, swoof) {
    var clip = item?.clip;
    var avm1 = clip?._swoofAvm1TextField;
    var variable = avm1 ? clip.variable : undefined;
    var name = String((variable === undefined ? item?.info?.variableName : variable) || '');
    if (!name || !swoof) return null;
    var host = item.owner || (avm1 && clip.parent) || swoof.root || swoof.main;
    if (avm1 && name.includes(':') && typeof ${bridge}_avm1TextVariableBinding === 'function') {
      return ${call('_avm1TextVariableBinding')}(host, name);
    }
    name = name.split('/').join('.').split(String.fromCharCode(92)).join('.');
    while (name.charAt(0) === '.') name = name.slice(1);
    while (name.charAt(name.length - 1) === '.') name = name.slice(0, -1);
    if (!name) return null;
    var parts = name.split('.');
    if (parts[0] === '_global') { host = textGlobalObject(swoof); parts.shift(); }
    else if (parts[0] === '_root' || parts[0] === 'root' || parts[0] === '_level0') { host = swoof.root || swoof.main; parts.shift(); }
    parts = parts.filter(function (part) { return part; });
    if (!host || !parts.length) return null;
    for (var i = 0; i < parts.length - 1; i++) {
      if (parts[i] === '_parent' && host != null) { host = host.parent; continue; }
      if (host == null || !Object.prototype.hasOwnProperty.call(host, parts[i])) return null;
      host = host[parts[i]];
    }
    return host == null ? null : { object: host, key: parts[parts.length - 1] };
  }

  function editableTextValues(item, swoof, field, fallback) {
    var binding = textVariableBinding(item, swoof);
    var variableText = null;
    if (binding && Object.prototype.hasOwnProperty.call(binding.object, binding.key)) {
      var variableValue = binding.object[binding.key];
      if (typeof variableValue === 'string' || typeof variableValue === 'number') variableText = String(variableValue);
    }
    var fieldText = field && (typeof field.text === 'string' || typeof field.text === 'number') ? String(field.text) : null;
    return { binding: binding, variableText: variableText, fieldText: fieldText,
      fallbackText: String(fallback == null ? '' : fallback) };
  }

  function currentOverlayItemForElement(el) {
    var key = el && el.dataset && el.dataset.swoofKey;
    if (!key) return null;
    for (var i = 0; i < _overlayItems.length; i++) {
      if (overlayKey(_overlayItems[i], i) === key) return _overlayItems[i];
    }
    return null;
  }

  function compileTextRestriction(pattern) {
    if (pattern == null) return null;
    var characters = Array.from(String(pattern)), tokens = [];
    for (var i = 0; i < characters.length; i++) {
      var character = characters[i];
      if (character === String.fromCharCode(92)) {
        if (++i < characters.length) tokens.push({ code: characters[i].codePointAt(0) });
      } else tokens.push(character === '^' || character === '-' ? { operator: character } : { code: character.codePointAt(0) });
    }
    var allow = [], deny = [], accepting = true, previous = null;
    if (tokens[0] && tokens[0].operator === '^') allow.push([0, 0x10ffff]);
    for (var j = 0; j < tokens.length; j++) {
      var token = tokens[j], intervals = accepting ? allow : deny;
      if (token.operator === '^') {
        accepting = !accepting;
        previous = null;
      } else if (token.operator === '-') {
        var start = previous == null ? 0 : previous;
        if (previous != null) intervals.pop();
        var end = tokens[j + 1] && tokens[j + 1].code;
        if (end != null) j++;
        intervals.push([start, end == null ? start : Math.max(start, end)]);
        previous = null;
      } else {
        intervals.push([token.code, token.code]);
        previous = token.code;
      }
    }
    function contains(intervals, code) {
      return intervals.some(function (range) { return code >= range[0] && code <= range[1]; });
    }
    return function (code) { return contains(allow, code) && !contains(deny, code); };
  }

  function filterTextInsertion(el, field, item, value, retainedLength) {
    var pattern = field && field.restrict;
    if (el._swoofRestrictPattern !== pattern) {
      el._swoofRestrictPattern = pattern;
      el._swoofRestrictCheck = compileTextRestriction(pattern);
    }
    var matches = el._swoofRestrictCheck;
    var limit = field && field._swoofMaxCharsExplicit ? field.maxChars : (item.info.maxLength | 0);
    var remaining = limit > 0 ? Math.max(0, limit - retainedLength) : Infinity;
    var multiline = el._swoofAllowsLineBreaks;
    if (multiline) value = value.replace(/\\r\\n?/g, '\\n');
    var result = '';
    for (var character of value) {
      var code = character.codePointAt(0);
      if (!multiline && (code === 10 || code === 13)) continue;
      if (matches && !matches(code)) {
        // Flash tries the other ASCII case when the typed case is excluded.
        var alternate = code >= 65 && code <= 90 ? code + 32 : code >= 97 && code <= 122 ? code - 32 : code;
        if (alternate === code || !matches(alternate)) continue;
        character = String.fromCharCode(alternate);
      }
      if (character.length > remaining) break;
      result += character;
      remaining -= character.length;
    }
    return result;
  }

  function notifyTextInput(field, value) {
    if (!field || typeof field.dispatchEvent !== 'function' || typeof __swoof_swflib === 'undefined') return true;
    var TextEventClass = __swoof_swflib.builtins && __swoof_swflib.builtins.TextEvent;
    if (!TextEventClass) return true;
    try {
      var event = new TextEventClass(TextEventClass.TEXT_INPUT, true, true, value);
      field.dispatchEvent(event);
      return !event.defaultPrevented;
    } catch (_) { return true; }
  }

  function writeOverlayText(el, value) {
    el.value = value;
    el._swoofNativeText = String(el.value || '');
  }

  function restoreNativeRange(el, start, end, direction) {
    if (typeof el.setSelectionRange === 'function') el.setSelectionRange(start, end, direction || 'none');
  }

  function dispatchTextInput(el, nativeEvent) {
    if (el._swoofComposing || nativeEvent.isComposing) return;
    var item = currentOverlayItemForElement(el);
    if (!item) return;
    var swoof = typeof window !== 'undefined' && window.__swoof;
    var field = textFieldForOverlay(item, swoof);
    var type = nativeEvent.inputType || '';
    var value = nativeEvent.data;
    if (value == null && nativeEvent.dataTransfer && typeof nativeEvent.dataTransfer.getData === 'function') value = nativeEvent.dataTransfer.getData('text/plain');
    if (value == null && (type === 'insertLineBreak' || type === 'insertParagraph')) value = String.fromCharCode(10);
    var before = String(el.value || '');
    var begin = el.selectionStart, end = el.selectionEnd, direction = el.selectionDirection;
    var snapshot = { before: before, begin: begin, end: end, direction: direction, notified: false, cancelled: false };
    el._swoofBeforeTextEdit = snapshot;
    if (value == null || !Number.isInteger(begin) || !Number.isInteger(end)) return;
    value = String(value);
    syncNativeTextSelection(field, el);
    snapshot.notified = true;
    snapshot.cancelled = !notifyTextInput(field, value);
    var accepted = filterTextInsertion(el, field, item, value, before.length - end + begin);
    if (snapshot.cancelled || accepted !== value) {
      if (nativeEvent.cancelable === false || !nativeEvent.preventDefault) return;
      nativeEvent.preventDefault();
      el._swoofBeforeTextEdit = null;
      if (!snapshot.cancelled && accepted) {
        writeOverlayText(el, before.slice(0, begin) + accepted + before.slice(end));
        restoreNativeRange(el, begin + accepted.length, begin + accepted.length);
        syncEditedText(el);
      }
    }
  }

  /** Recover the changed span when paste, IME, or another edit omits beforeinput data. */
  function nativeTextEdit(before, after, snapshot) {
    if (snapshot && Number.isInteger(snapshot.begin) && Number.isInteger(snapshot.end)) {
      var head = before.slice(0, snapshot.begin), tail = before.slice(snapshot.end);
      if (head.length + tail.length <= after.length && after.startsWith(head) && after.endsWith(tail)) {
        return { begin: snapshot.begin, end: snapshot.end, text: after.slice(head.length, after.length - tail.length) };
      }
    }
    var oldChars = Array.from(before), newChars = Array.from(after);
    var prefix = 0, suffix = 0, begin = 0, end = before.length;
    while (prefix < oldChars.length && prefix < newChars.length && oldChars[prefix] === newChars[prefix]) {
      begin += oldChars[prefix++].length;
    }
    while (suffix < oldChars.length - prefix && suffix < newChars.length - prefix &&
           oldChars[oldChars.length - suffix - 1] === newChars[newChars.length - suffix - 1]) {
      end -= oldChars[oldChars.length - ++suffix].length;
    }
    return { begin: begin, end: end, text: newChars.slice(prefix, newChars.length - suffix).join('') };
  }

  function reconcileNativeText(el, field, item, event) {
    var snapshot = el._swoofBeforeTextEdit;
    el._swoofBeforeTextEdit = null;
    var before = snapshot ? snapshot.before : el._swoofNativeText;
    var after = String(el.value || '');
    if (before == null || before === after || /^(delete|history)/.test(event && event.inputType || '')) return after;
    var change = nativeTextEdit(before, after, snapshot);
    if (!change.text && !(snapshot && snapshot.cancelled)) return after;
    var approved = snapshot && snapshot.notified ? !snapshot.cancelled : notifyTextInput(field, change.text);
    var accepted = approved ? filterTextInsertion(el, field, item, change.text, before.length - change.end + change.begin) : '';
    if (approved && accepted === change.text) return after;
    if (!approved || !accepted) {
      writeOverlayText(el, before);
      restoreNativeRange(el, snapshot && Number.isInteger(snapshot.begin) ? snapshot.begin : change.begin,
        snapshot && Number.isInteger(snapshot.end) ? snapshot.end : change.end, snapshot && snapshot.direction);
      return null;
    } else {
      writeOverlayText(el, before.slice(0, change.begin) + accepted + before.slice(change.end));
      restoreNativeRange(el, change.begin + accepted.length, change.begin + accepted.length);
    }
    return String(el.value || '');
  }

  function syncNativeTextSelection(field, el) {
    if (!field || field._swoofSelectionPending || el.isConnected === false) return;
    var start = el.selectionStart, end = el.selectionEnd;
    if (!Number.isInteger(start) || !Number.isInteger(end)) return;
    var length = String(field.text || '').length;
    field.selectionBeginIndex = Math.max(0, Math.min(length, start));
    field.selectionEndIndex = Math.max(0, Math.min(length, end));
    field.caretIndex = el.selectionDirection === 'backward' ? field.selectionBeginIndex : field.selectionEndIndex;
  }

  function syncEditedText(el, event) {
    if (el._swoofComposing || event && event.isComposing) return;
    var item = currentOverlayItemForElement(el);
    if (!item) return;
    var swoof = typeof window !== 'undefined' && window.__swoof;
    var field = textFieldForOverlay(item, swoof);
    var previousNativeValue = el._swoofNativeText;
    var value = event ? reconcileNativeText(el, field, item, event) : String(el.value || '');
    if (value == null || event && value === previousNativeValue) { syncNativeTextSelection(field, el); return; }
    el._swoofNativeText = value;
    var oldValue = field && String(field.text == null ? '' : field.text);
    if (field && oldValue !== value) field.text = value;
    var binding = textVariableBinding(item, swoof);
    if (binding && binding.object[binding.key] !== value) binding.object[binding.key] = value;
    el._swoofLastModelText = value;
    el._swoofPendingModelText = null;
    syncNativeTextSelection(field, el);
    if (field?._swoofAvm1TextField && oldValue !== value && typeof __swoof_swflib !== 'undefined') {
      __swoof_swflib.broadcastAvm1TextField?.(field, 'onChanged');
    }
    if (field && oldValue !== value && typeof field.dispatchEvent === 'function' && typeof __swoof_swflib !== 'undefined') {
      try {
        var EventClass = __swoof_swflib.builtins && __swoof_swflib.builtins.Event;
        if (EventClass) field.dispatchEvent(new EventClass(EventClass.CHANGE, true, false));
      } catch (_) {}
    }
  }

  function syncEditableOverlayValue(item, el, field, swoof) {
    var values = editableTextValues(item, swoof, field, item.info && item.info.text);
    if (item.info?.html && values.fieldText == null && values.variableText == null &&
        typeof __swoof_swflib !== 'undefined') {
      values.fallbackText = __swoof_swflib.htmlTextToPlainText(values.fallbackText);
    }
    var modelText;
    if (el._swoofLastModelText == null) {
      if (field && '_maxChars' in field && !field._swoofMaxCharsExplicit && item.info.maxLength > 0) {
        field._maxChars = item.info.maxLength | 0;
      }
      modelText = values.variableText != null ? values.variableText :
        (values.fieldText != null ? values.fieldText : values.fallbackText);
      el._swoofLastModelText = modelText;
      if (values.variableText != null && field && field.text !== modelText) field.text = modelText;
      var showModel = item.info?.html || values.variableText != null || field?._swoofAuthoredText || field?._swoofAvm1TextField;
      writeOverlayText(el, showModel ? modelText : values.fallbackText);
      return;
    }
    var variableChanged = values.variableText != null && values.variableText !== el._swoofLastModelText;
    var fieldChanged = values.fieldText != null && values.fieldText !== el._swoofLastModelText;
    if (variableChanged) {
      modelText = values.variableText;
      if (field && String(field.text == null ? '' : field.text) !== modelText) field.text = modelText;
    } else if (fieldChanged) {
      modelText = values.fieldText;
      if (values.binding) values.binding.object[values.binding.key] = modelText;
    } else modelText = values.variableText != null ? values.variableText :
      (values.fieldText != null ? values.fieldText : values.fallbackText);
    if (modelText !== el._swoofLastModelText) {
      el._swoofLastModelText = modelText;
      var focused = typeof document !== 'undefined' && document.activeElement === el;
      if (focused || el._swoofComposing) el._swoofPendingModelText = modelText;
      else { writeOverlayText(el, modelText); el._swoofPendingModelText = null; }
    } else if (el._swoofPendingModelText != null) {
      var isFocused = typeof document !== 'undefined' && document.activeElement === el;
      if (!isFocused && !el._swoofComposing) {
        writeOverlayText(el, el._swoofPendingModelText);
        el._swoofPendingModelText = null;
      }
    }
  }

  function applyTextSelection(field, el) {
    if (!field || !field._swoofSelectionPending || !el || typeof el.setSelectionRange !== 'function') return false;
    if (field._swoofAvm1TextField && String(field.text || '') !== el.value) return false;
    var length = String(el.value || '').length;
    var begin = Math.max(0, Math.min(length, field.selectionBeginIndex | 0));
    var end = Math.max(0, Math.min(length, field.selectionEndIndex | 0));
    if (begin > end) { var swap = begin; begin = end; end = swap; }
    try {
      if (typeof el.focus === 'function') el.focus();
      var direction = begin === end ? 'none' : field.caretIndex === field.selectionBeginIndex ? 'backward' : 'forward';
      el.setSelectionRange(begin, end, direction);
      field._swoofSelectionPending = false;
      return true;
    } catch (_) { return false; }
  }

  function applyPendingTextSelections(items) {
    var swoof = typeof window !== 'undefined' && window.__swoof;
    if (!swoof) return;
    for (var i = 0; i < items.length; i++) {
      var item = items[i], field = textFieldForOverlay(item, swoof);
      if (!field) continue;
      var el = _hudNodes[overlayKey(item, i)];
      if (field._swoofAvm1TextField && el) {
        if (field._swoofFocusPending) {
          field._swoofFocusPending = false;
          if (typeof el.focus === 'function') el.focus();
        }
        if (field._swoofSelectionPending && el._swoofPendingModelText != null && !el._swoofComposing) {
          writeOverlayText(el, el._swoofPendingModelText);
          el._swoofPendingModelText = null;
        }
      }
      if (field._swoofSelectionPending) applyTextSelection(field, el);
    }
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.__swoof_applyTextSelection = function (field) {
      var swoof = typeof window !== 'undefined' && window.__swoof;
      for (var i = 0; i < _overlayItems.length; i++) {
        var item = _overlayItems[i];
        if (textFieldForOverlay(item, swoof) === field) return applyTextSelection(field, _hudNodes[overlayKey(item, i)]);
      }
      return false;
    };
  }

  function matrixToCss(m, bounds) {
    // Flash matrix is in twips for tx/ty; a/b/c/d are scale/skew.
    var a = m.a, b = m.b, c = m.c, d = m.d;
    var x = bounds.x || 0, y = bounds.y || 0;
    var tx = (m.tx || 0) / 20 + a * x + c * y;
    var ty = (m.ty || 0) / 20 + b * x + d * y;
    return 'matrix(' + a + ',' + b + ',' + c + ',' + d + ',' + tx + ',' + ty + ')';
  }

  function hudClip(name, characterId) {
    var swoof = typeof window !== 'undefined' && window.__swoof;
    var main = swoof && swoof.main, rootClip = swoof && swoof.root;
    var clip = name && ((main && main[name]) || (rootClip && rootClip[name])) || null;
    if (!clip && typeof ${bridge}_ensureNamedClip === 'function' && name) clip = ${call('_ensureNamedClip')}(name, characterId);
    return { host: clip && main && main[name] === clip ? main : (rootClip || main), clip: clip };
  }

  function isDisabledAvm1Control(clip) {
    return clip?.enabled === false && typeof ${bridge}createMovieClip === 'function' &&
      typeof clip.dispatchEvent !== 'function';
  }

  function fireButtonActions(item, transition, keyPress) {
    if (!item) return;
    var button = BUTTON_ACTIONS[String(item.characterId)];
    if (!button || !button.actions || !button.actions.length) return;
    var mc = item.owner || item.clip?.parent || ${bridge}root;
    for (var i = 0; i < button.actions.length; i++) {
      var action = button.actions[i], conditions = action.conditions || {};
      if (keyPress != null ? (conditions.keyPress | 0) !== (keyPress | 0) : !conditions[transition]) continue;
      try {
        if (typeof ${bridge}runClipScript === 'function') ${call('runClipScript')}(mc, action.run);
        else action.run.call(mc);
      } catch (err) {
        if (typeof ${bridge}_avm1ReportScriptError === 'function') ${call('_avm1ReportScriptError')}('swoof: button action', err, 'message');
        else if (typeof console !== 'undefined') console.warn('swoof: button action', err && err.message ? err.message : err);
      }
    }
  }

  function fireButtonTransition(item, transition) {
    if (!item || !transition) return false;
    var key = itemButtonKey(item);
    var state = _buttonInputStates[key] || 'idle';
    if (transition.from && state !== transition.from) return false;
    _buttonInputStates[key] = transition.to || state;
    var sound = CHARACTERS[String(item.characterId)]?.buttonSounds?.[transition.name];
    if (sound) playTimelineEventSound(sound);
    fireButtonActions(item, transition.name);
    return true;
  }

  function fireHudEvent(item, eventName, transition, point, nativeEvent) {
    var name = item && item.name || '';
    var characterId = item && item.characterId;
    try {
      var resolved = item?.clip ? { clip: item.clip, host: item.clip.parent } : hudClip(name, characterId);
      var clip = item && item.clip || resolved.clip, host = resolved.host;
      if (isDisabledAvm1Control(clip)) {
        var disabledKey = itemButtonKey(item);
        _buttonInputStates[disabledKey] = 'idle';
        delete _buttonPointerStates[disabledKey];
        return false;
      }
      var method = eventName === 'press' ? 'onPress'
        : eventName === 'release' ? 'onRelease'
          : eventName === 'releaseOutside' ? 'onReleaseOutside'
            : eventName === 'dragOver' ? 'onDragOver'
              : eventName === 'dragOut' ? 'onDragOut'
                : eventName === 'rollOver' ? 'onRollOver'
                  : eventName === 'rollOut' ? 'onRollOut' : null;
      var fired = false;
      var handler = method && clip?.[method];
      if (typeof handler === 'function') {
        if (typeof ${bridge}callAvm1ClipScript === 'function') ${call('callAvm1ClipScript')}(clip, handler, true);
        else handler.call(clip);
        fired = true;
      }
      if (!fired && eventName === 'release' && host && typeof host.ClickPlay === 'function' &&
          (name === 'playButton_mc' || /play|start/i.test(name))) {
        if (typeof ${bridge}callAvm1ClipScript === 'function') ${call('callAvm1ClipScript')}(host, host.ClickPlay);
        else host.ClickPlay();
        fired = true;
      }
    } catch (err) {
      if (typeof ${bridge}_avm1ReportScriptError === 'function') ${call('_avm1ReportScriptError')}('swoof: hud click', err, 'message');
      else if (typeof console !== 'undefined') console.warn('swoof: hud click', err && err.message ? err.message : err);
    }
    if (transition) fireButtonTransition(item, transition);
    if (eventName === 'release') dispatchAs3Click(item, point, nativeEvent);
    return fired;
  }

  var as3MouseEvents = ['click', 'doubleClick', 'mouseDown', 'mouseUp', 'mouseMove', 'mouseOver', 'mouseOut', 'rollOver', 'rollOut'];
  var as3TouchEvents = ['touchBegin', 'touchMove', 'touchEnd', 'touchTap', 'touchOver', 'touchOut',
    'touchRollOver', 'touchRollOut', 'gesturePan', 'gestureZoom', 'gestureRotate', 'gestureSwipe',
    'gestureTwoFingerTap', 'gesturePressAndTap'];

  function clipHasPointerListener(clip, types) {
    for (var node = clip; node; node = node.parent) {
      for (var type of types) {
        if (typeof node.hasEventListener === 'function' && node.hasEventListener(type)) return true;
        if (node._listeners && node._listeners[type] && node._listeners[type].length) return true;
      }
    }
    return false;
  }

  function dispatchAs3Mouse(item, point, type, nativeEvent, relatedObject) {
    if (!item || !point) return false;
    var clip = item.clip, matrix = item.matrix;
    if (!clip && type === 'click') {
      try { clip = hudClip(item.name || '', item.characterId).clip; } catch (_) {}
    }
    if (!clip && !item.name && typeof ${bridge}createMovieClip !== 'function' &&
        typeof item.owner?.dispatchEvent === 'function') {
      // Some authored button records have no runtime child to receive the event.
      clip = item.owner;
      matrix = null;
    }
    var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    var MouseEventClass = runtime && runtime.builtins && runtime.builtins.MouseEvent;
    return dispatchAs3MouseToClip(clip, MouseEventClass, matrix, point, type, nativeEvent, relatedObject);
  }

  function dispatchAs3Click(item, point, nativeEvent) {
    var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    var clip = item?.clip;
    var type = nativeEvent && typeof clip?.dispatchEvent === 'function' && runtime?.primaryClickType?.(clip, nativeEvent) || 'click';
    dispatchAs3Mouse(item, point, type, nativeEvent);
  }

  function timelinePointerPassesMasks(clip, x, y, stagePoint) {
    var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    return (!runtime?.pointerPassesDisplayMasks || runtime.pointerPassesDisplayMasks(clip, stagePoint?.x ?? x, stagePoint?.y ?? y)) &&
      (typeof ${bridge}_avm1PassesMasks !== 'function' || ${call('_avm1PassesMasks')}(clip, x, y));
  }

  function timelineBitmapHit(info, characterId, clip, point, fillsOnly) {
    // Use the same live source and dimensions as drawCharacter.
    var image = timelineBitmapImage(info, characterId, clip);
    if (!image) return false;
    var width = image?.naturalWidth || image?.width || 0;
    var height = image?.naturalHeight || image?.height || 0;
    var bounds = info?.bounds;
    if ((!width || !height) && bounds) {
      return point.x >= bounds.x && point.y >= bounds.y &&
        point.x <= bounds.x + bounds.w && point.y <= bounds.y + bounds.h;
    }
    if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) return false;
    var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    return !fillsOnly || !runtime?.bitmapStencilHasPixel || runtime.bitmapStencilHasPixel(image, point.x, point.y, width);
  }

  function timelineInteractionMasksContain(masks, x, y, stagePoint) {
    var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    for (var i = 0; i < masks.length; i++) {
      var mask = masks[i];
      var contains = mask.avm1Clip ? ${call('_avm1MaskContains')}(mask.avm1Clip, x, y) :
        mask.displayObject ? runtime?.pointerMaskContains?.(mask.displayObject, stagePoint?.x ?? x, stagePoint?.y ?? y) :
        hitTestButtonGeometry(CHARACTERS, mask.characterId, mask.matrix, x, y, spritePlay,
          0, mask.clip, true, undefined, mask.ratio, timelineBitmapHit);
      if (!contains) return false;
    }
    return true;
  }

  var avm1CanvasTextHits = [];
  var authoredAs3CanvasTextHits = new WeakMap();
  var paintedAvm1TextFields = null;
  function trackCanvasText(clip, matrix, bounds, masks) {
    if (avm1BitmapCapture || !clip) return;
    if (clip._swoofAvm1TextField) paintedAvm1TextFields?.add(clip);
    if (clip.type === 'dynamic' && clip.multiline && clip.selectable !== false && bounds) {
      var item = { clip, matrix, bounds, masks };
      if (clip._swoofAvm1TextField) avm1CanvasTextHits.push(item);
      else authoredAs3CanvasTextHits.set(clip, item);
    }
  }
  function commitAvm1CanvasTextViewports(fields) {
    if (!fields || typeof __swoof_swflib === 'undefined') return;
    for (var field of fields) __swoof_swflib.commitAvm1CanvasTextViewport?.(field);
  }
  function canvasTextHit(item, x, y) {
    var { clip, matrix, bounds, masks } = item;
    if (clip._swoofDetached || clip.visible === false || clip.selectable === false ||
        !(matrix.a * matrix.d - matrix.b * matrix.c)) return false;
    var local = authoredPointerLocal(clip, matrix, { x, y });
    return local.x >= bounds.x && local.x < bounds.x + bounds.w && local.y >= bounds.y && local.y < bounds.y + bounds.h &&
      timelinePointerPassesMasks(clip, x, y) && (!masks?.length || timelineInteractionMasksContain(masks, x, y));
  }
  function pickAvm1CanvasText(x, y) {
    for (var index = avm1CanvasTextHits.length - 1; index >= 0; index--) {
      var item = avm1CanvasTextHits[index];
      if (canvasTextHit(item, x, y)) return item.clip;
    }
    return null;
  }

  function authoredAs3CanvasTextContains(clip, x, y) {
    var item = authoredAs3CanvasTextHits.get(clip);
    return item ? canvasTextHit(item, x, y) : clip._swoofAuthoredText ? false : undefined;
  }

  function buttonHit(item, x, y, stagePoint) {
    if (!item || isDisabledAvm1Control(item.clip)) return false;
    if (typeof ${bridge}createMovieClip !== 'function' &&
        (item.clip?.mouseEnabled === false || item.info?.type === 'button' && item.clip?.enabled === false)) return false;
    if (authoredPlacementDetached(item.clip, item.owner)) return false;
    for (var owner = item.clip || item.owner; owner?._swoofAs3TimelineAttached; owner = owner.parent) {
      if (!owner.parent) return false;
    }
    if (item.clip && !timelinePointerPassesMasks(item.clip, x, y, stagePoint)) return false;
    if (item.masks?.length && !timelineInteractionMasksContain(item.masks, x, y, stagePoint)) return false;
    var areaHit = typeof ${bridge}_avm1HitAreaContains === 'function' ? ${call('_avm1HitAreaContains')}(item.clip, x, y) : null;
    if (areaHit != null) return areaHit;
    if (item.avm1Drawing) {
      return ${call('hitTestAvm1ClipGeometry')}(CHARACTERS, item.clip, x, y, spritePlay, null, true) === true;
    }
    if (item.clip && CHARACTERS[String(item.characterId)]?.type === 'sprite') {
      var passesMask = stagePoint ? function (clip, localX, localY) {
        return timelinePointerPassesMasks(clip, localX, localY, stagePoint);
      } : timelinePointerPassesMasks;
      if (hitTestButtonGeometry(CHARACTERS, item.characterId, item.matrix, x, y, spritePlay, 0, item.clip, false,
          passesMask, item.ratio, timelineBitmapHit)) return true;
      if (typeof __swoof_swflib !== 'undefined' &&
          __swoof_swflib.pointerHitsLinkedChildArtwork?.(item.clip, stagePoint?.x ?? x, stagePoint?.y ?? y)) return true;
      // AS2 component skins can be attached by the constructor after placement.
      return typeof ${bridge}hitTestAvm1ClipGeometry === 'function' &&
        Object.values(item.clip._swoofChildren || {}).some(function (child) {
          return child.parent === item.clip && child.visible !== false && !child._swoofDetached;
        }) && ${call('hitTestAvm1ClipGeometry')}(CHARACTERS, item.clip, x, y, spritePlay, null, true) === true;
    }
    var info = item.info || {};
    return hitTestButtonRecords(CHARACTERS, buttonRecordsFor(info, 'hit'), item.matrix || identityMatrix(), x, y, null, timelineBitmapHit);
  }

  function authoredClipForDraw(owner, parentId, depth, entry) {
    if (!owner) return null;
    var children = owner._swoofSpriteChildren;
    var clip = children && children[parentId + ':' + depth] || (entry.name && owner[entry.name]);
    return clip && (clip._swoofCharacterId == null || clip._swoofCharacterId === entry.characterId) ? clip : null;
  }

  function spriteInteraction(characterId, name, matrix, instancePath, clip, nest, masks, birthFrame) {
    var rootHost = !nest && typeof window !== 'undefined' && window.__swoof &&
      (window.__swoof.main || window.__swoof.root);
    if (!clip && name && rootHost) clip = rootHost[name];
    if (clip && (clip.visible === false || clip.mouseEnabled === false)) return null;
    for (var ancestor = clip && clip.parent; ancestor; ancestor = ancestor.parent) {
      if (ancestor.mouseChildren === false) return null;
    }
    var as3 = (clip && clip.buttonMode) || clipHasPointerListener(clip, as3MouseEvents);
    var legacy = hasAvm1ButtonHandlers(clip) ||
      (!nest && rootHost && typeof rootHost.ClickPlay === 'function' && /play|start/i.test(name));
    var nonPrimary = !as3 && !legacy;
    var touchPick = nonPrimary && clipHasPointerListener(clip, as3TouchEvents);
    var wheelPick = nonPrimary && clip?.hasEventListener?.('mouseWheel');
    var middlePick = nonPrimary && (clip?.hasEventListener?.('middleMouseDown') ||
      clip?.hasEventListener?.('middleMouseUp') || clip?.hasEventListener?.('middleClick'));
    var rightPick = nonPrimary && (clip?.hasEventListener?.('rightMouseDown') ||
      clip?.hasEventListener?.('rightMouseUp') || clip?.hasEventListener?.('rightClick'));
    if (nonPrimary && !touchPick && !wheelPick && !middlePick && !rightPick) return null;
    return {
      kind: 'button', characterId: characterId, matrix: cloneMatrix(matrix), name: name || '',
      stateKey: buttonInstanceKey(clip, characterId, name, instancePath, birthFrame), clip: clip, owner: clip?.parent, nested: !!nest, masks: masks,
      as3: as3, nonPrimary: nonPrimary, touchPick: touchPick, wheelPick: wheelPick, middlePick: middlePick, rightPick: rightPick
    };
  }

  function registerAvm1DrawingInteraction(entry, matrix, nest, masks) {
    if (typeof ${bridge}hitTestAvm1ClipGeometry !== 'function') return;
    var item = spriteInteraction(entry.characterId, entry.name, matrix, null, entry._clip, nest, masks, entry.birthFrame);
    if (item) {
      item.avm1Drawing = true;
      _overlayItems.push(item);
    }
  }

  function timelineViewportContains(x, y) {
    var stage = !EMBEDDED_TIMELINE && typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage;
    var noScale = stage?.scaleMode === 'noScale';
    var width = noScale ? stage.stageWidth || STAGE_WIDTH : STAGE_WIDTH;
    var height = noScale ? stage.stageHeight || STAGE_HEIGHT : STAGE_HEIGHT;
    return x >= 0 && x < width && y >= 0 && y < height;
  }

  function buttonAt(x, y, touch, stagePoint, secondary) {
    if (!timelineViewportContains(x, y)) return null;
    return pickButtonItems(_overlayItems, x, y, touch, stagePoint, null, secondary);
  }

  function pickButtonItems(items, x, y, touch, stagePoint, standaloneRoot, secondary) {
    for (var i = items.length - 1; i >= 0; i--) {
      var item = items[i];
      if (item.kind !== 'button') continue;
      if (item.nonPrimary) {
        var secondaryPick = secondary === 'wheel' && item.wheelPick ||
          secondary === 'middle' && item.middlePick || secondary === 'right' && item.rightPick;
        if (!(touch && item.touchPick) && !secondaryPick) continue;
      }
      if (touch && typeof item.clip?.dispatchEvent !== 'function') continue;
      if (standaloneRoot && !standalonePointerTargetIsLive(standaloneRoot, item.clip)) continue;
      if (buttonHit(item, x, y, stagePoint)) return item;
    }
    return null;
  }

  function standalonePointerTargetIsLive(root, clip) {
    if (!clip || clip.mouseEnabled === false || clip.visible === false) return false;
    for (var node = clip; node && node !== root; node = node.parent) {
      if (node.parent?.mouseChildren === false || node.parent?.visible === false) return false;
    }
    return node === root;
  }

  function bindCanvasPointer() {
    if (_canvasPointerBound || typeof document === 'undefined') return;
    var target = document.getElementById('stage');
    if (!target || !target.addEventListener) return;
    _canvasPointerBound = true;
    if (target.style) target.style.touchAction = 'none';
    var capturedPointerId = null, capturedClip = null, capturedMenuDefault = false, lastReleaseEvent = null;
    function unrelatedPointer(ev) {
      return ev.isPrimary === false || (capturedPointerId != null && ev.pointerId != null && capturedPointerId !== ev.pointerId);
    }
    function unmappedTouch(ev) {
      return runtime?.mapsPointerToMouse?.(ev) === false;
    }
    function stagePoint(ev) {
      var rect = target.getBoundingClientRect();
      return {
        x: (ev.clientX - rect.left) * (target.width || STAGE_WIDTH) / Math.max(1, rect.width),
        y: (ev.clientY - rect.top) * (target.height || STAGE_HEIGHT) / Math.max(1, rect.height),
      };
    }
    var hoveredAs3Item = null, hoveredCanvasItem = null, hoveredAs3Path = [];
    var hoverPoint = null, hoverEvent = null, updatingHover = false;
    var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    if (typeof ${bridge}createMovieClip !== 'function' && runtime?.canvasWheelTextAt) {
      var wheelText = null, wheelFocus = null;
      function pickCanvasWheelText(x, y) {
        if (!timelineViewportContains(x, y)) return null;
        return runtime.canvasWheelTextAt(x, y, authoredAs3CanvasTextContains);
      }
      var downEvent = typeof window !== 'undefined' && typeof window.PointerEvent === 'function' ? 'pointerdown' : 'mousedown';
      target.addEventListener(downEvent, function (e) {
        if (unrelatedPointer(e) || unmappedTouch(e) || e.button !== 0) return;
        var point = stagePoint(e);
        wheelText = pickCanvasWheelText(point.x, point.y);
        wheelFocus = runtime.stage?.focus;
      }, true);
      function applyCanvasWheel(e, delta, x, y, scroll) {
        if (e.defaultPrevented || e.ctrlKey || !wheelText ||
            runtime.stage?.focus !== wheelFocus && runtime.stage?.focus !== wheelText ||
            pickCanvasWheelText(x, y) !== wheelText) return;
        if (scroll?.(wheelText, delta)) {
          e.preventDefault?.();
          timeline.render();
        }
      }
      target._swoofAs3CanvasWheel = function (e, delta, x, y) {
        applyCanvasWheel(e, delta, x, y, runtime.scrollCanvasText);
      };
      target._swoofAs3CanvasWheelHorizontal = function (e, delta, x, y) {
        applyCanvasWheel(e, delta, x, y, runtime.scrollCanvasTextHorizontal);
      };
    }
    if (runtime && runtime.setCanvasAuthoredTarget) {
      runtime.setCanvasAuthoredTarget(function (clip) {
        return _overlayItems.some(function (item) { return item.kind === 'button' && !item.nonPrimary && item.clip === clip; });
      });
    }
    runtime?.setCanvasAuthoredTouchPick?.(function (x, y, touch = true, secondary) {
      var hit = buttonAt(x, y, touch, null, secondary);
      return hit && { target: hit.clip, local: authoredPointerLocal(hit.clip, hit.matrix, { x: x, y: y }) };
    });
    runtime?.setCanvasTimelineOrder?.(function (x, y, touch, candidate, secondary) {
      var authored = buttonAt(x, y, touch, null, secondary)?.clip;
      return runtime.timelineAuthoredAbove?.(authored, candidate, timeline);
    });
    function programmaticTargetAt(point) {
      if (!runtime?.canvasProgrammaticPointerAt || !timelineViewportContains(point.x, point.y)) return null;
      return runtime.canvasProgrammaticPointerAt(point.x, point.y);
    }
    function authoredButtonAt(point) {
      return programmaticTargetAt(point) ? null : buttonAt(point.x, point.y);
    }
    function as3HoverPath(clip) {
      var path = [], stage = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage;
      for (var node = clip; node && node !== stage; node = node.parent) path.push(node);
      return path;
    }
    function rollItem(clip, hit) {
      return _overlayItems.find(function (item) { return item.clip === clip; })
        || (hit && hit.clip === clip ? hit : { clip: clip });
    }
    function updateAs3Hover(hit, point, ev, reportMove) {
      var previous = hoveredAs3Item;
      var oldClip = previous && previous.clip, newClip = hit && hit.clip;
      var oldPath = hoveredAs3Path, newPath = as3HoverPath(newClip);
      hoveredAs3Item = hit;
      hoveredAs3Path = newPath;
      if (oldClip === newClip) {
        if (reportMove) dispatchAs3Mouse(hit, point, 'mouseMove', ev);
        return;
      }

      var oldLength = oldPath.length, newLength = newPath.length;
      while (oldLength && newLength && oldPath[oldLength - 1] === newPath[newLength - 1]) {
        oldLength--;
        newLength--;
      }
      for (var i = 0; i < oldLength; i++) {
        runtime?.setMovieClipButtonState?.(oldPath[i], oldPath[i] === capturedClip ? '_over' : '_up');
      }
      for (var j = newLength - 1; j >= 0; j--) {
        runtime?.setMovieClipButtonState?.(newPath[j], newPath[j] === capturedClip ? '_down' : '_over');
      }
      if (oldClip) dispatchAs3Mouse(rollItem(oldClip, previous), point, 'mouseOut', ev, newClip);
      for (var i = 0; i < oldLength; i++) {
        dispatchAs3Mouse(rollItem(oldPath[i], previous), point, 'rollOut', ev, newClip);
      }
      for (var j = newLength - 1; j >= 0; j--) {
        dispatchAs3Mouse(rollItem(newPath[j], hit), point, 'rollOver', ev, oldClip);
      }
      dispatchAs3Mouse(hit, point, 'mouseOver', ev, oldClip);
      if (reportMove) dispatchAs3Mouse(hit, point, 'mouseMove', ev);
    }
    function updateHover(point, ev, reportMove, inside, stationary) {
      if (inside !== false) {
        hoverPoint = point;
        hoverEvent = ev;
      }
      var programmatic = inside !== false && programmaticTargetAt(point);
      var hit = inside !== false && !programmatic ? buttonAt(point.x, point.y) : null;
      if (updatingHover) return hit;
      updatingHover = true;
      try {
        var as3 = programmatic ? { clip: programmatic }
          : hit && hit.clip && typeof hit.clip.dispatchEvent === 'function' ? hit : null;
        updateAs3Hover(as3, point, ev, reportMove);
        if (!stationary) syncLegacyHover(hit, ev);
        if (runtime?.setCanvasHoveredButton) {
          var touch = ev?.pointerType === 'touch';
          var captured = _capturedButtonStateKey && !tracksAsMenu(capturedClip, capturedMenuDefault) &&
            !isDisabledAvm1Control(capturedClip) && capturedClip;
          var cursorTarget = touch ? null : captured || programmatic || hit?.clip || null;
          var cursorCharacter = captured ? captured._swoofCharacterId : programmatic ? null : hit?.characterId;
          var legacyControl = !touch && typeof ${bridge}createMovieClip === 'function' &&
            (CHARACTERS[String(cursorCharacter)]?.type === 'button' || hasAvm1ButtonHandlers(cursorTarget));
          runtime.setCanvasHoveredButton(programmatic || null, cursorTarget, legacyControl);
        }
      } finally { updatingHover = false; }
      return hit;
    }
    function isAvm1RolloverSprite(clip, characterId = clip?._swoofCharacterId) {
      return clip && typeof ${bridge}createMovieClip === 'function' && typeof clip.dispatchEvent !== 'function' &&
        CHARACTERS[String(characterId)]?.type === 'sprite';
    }
    function tracksAsMenu(clip, authoredMode) {
      var liveMode = typeof ${bridge}createMovieClip === 'function' ? clip?.trackAsMenu : undefined;
      return typeof liveMode === 'boolean' ? liveMode : !!authoredMode;
    }
    function syncLegacyHover(hit, ev) {
      var nextKey = hit ? itemButtonKey(hit) : null;
      var nextMenu = hit && tracksAsMenu(hit.clip, BUTTON_ACTIONS[String(hit.characterId)]?.trackAsMenu);
      // A push button tracks only its own hit area until mouse-up. A menu can receive a held pointer from outside.
      var capturedIsMenu = tracksAsMenu(capturedClip, capturedMenuDefault);
      var pushOwnsPointer = _capturedButtonStateKey != null && !capturedIsMenu;
      var heldRollover = _pointerIsDown && nextKey !== _capturedButtonStateKey &&
        isAvm1RolloverSprite(hit?.clip, hit?.characterId) &&
        (_capturedButtonStateKey == null || isAvm1RolloverSprite(capturedClip));
      if (_pointerIsDown && nextKey !== _capturedButtonStateKey && (pushOwnsPointer || !nextMenu) && !heldRollover) {
        hit = null;
        nextKey = null;
      }
      var previous = hoveredCanvasItem;
      hoveredCanvasItem = hit;
      if (nextKey !== _hoveredButtonStateKey) {
        if (_hoveredButtonStateKey) {
          var oldItem = _overlayItems.find(function (item) { return item.kind === 'button' && itemButtonKey(item) === _hoveredButtonStateKey; }) || previous;
          if (oldItem) {
            if (_pointerIsDown && _capturedButtonStateKey === _hoveredButtonStateKey) {
              if (capturedIsMenu) {
                _buttonPointerStates[_hoveredButtonStateKey] = 'up';
                _capturedButtonStateKey = null;
                capturedClip = null;
                capturedMenuDefault = false;
                fireHudEvent(oldItem, 'dragOut', { name: 'overDownToIdle', from: 'overDown', to: 'idle' });
              } else {
                _buttonPointerStates[_hoveredButtonStateKey] = 'over';
                fireHudEvent(oldItem, 'dragOut', { name: 'overDownToOutDown', from: 'overDown', to: 'outDown' });
              }
            } else {
              _buttonPointerStates[_hoveredButtonStateKey] = 'up';
              fireHudEvent(oldItem, 'rollOut', { name: 'overUpToIdle', from: 'overUp', to: 'idle' });
            }
          }
        }
        _hoveredButtonStateKey = nextKey;
        if (hit) {
          var nextInputState = _buttonInputStates[nextKey] || 'idle';
          if (_pointerIsDown && _capturedButtonStateKey === nextKey && nextInputState === 'outDown') {
            _buttonPointerStates[nextKey] = 'down';
            fireHudEvent(hit, 'dragOver', { name: 'outDownToOverDown', from: 'outDown', to: 'overDown' });
          } else if (_pointerIsDown && nextMenu && nextInputState === 'idle') {
            _capturedButtonStateKey = nextKey;
            capturedClip = hit.clip || null;
            capturedMenuDefault = !!BUTTON_ACTIONS[String(hit.characterId)]?.trackAsMenu;
            if (capturedPointerId == null) capturedPointerId = ev?.pointerId;
            _buttonPointerStates[nextKey] = 'down';
            fireHudEvent(hit, 'dragOver', { name: 'idleToOverDown', from: 'idle', to: 'overDown' });
          } else if (!_pointerIsDown || heldRollover) {
            fireHudEvent(hit, 'rollOver', { name: 'idleToOverUp', from: 'idle', to: 'overUp' });
          }
        }
      }
      if (hit && nextKey === _capturedButtonStateKey) _buttonPointerStates[nextKey] = 'down';
      else if (hit && !_pointerIsDown) _buttonPointerStates[nextKey] = 'over';
    }
    function clearPointerHover(ev, point, stationary) {
      // Multiple pointer types can each have a primary pointer.
      if (ev?.pointerId != null && hoverEvent?.pointerId != null && ev.pointerId !== hoverEvent.pointerId) return;
      var last = point && Number.isFinite(point.x) ? point : hoverPoint;
      hoverPoint = null;
      hoverEvent = null;
      if (last) updateHover(last, ev, false, false, stationary);
    }
    refreshCanvasHover = function () {
      if (hoverPoint) updateHover(hoverPoint, hoverEvent, false, true, true);
    };
    function move(ev) {
      if (unrelatedPointer(ev) || unmappedTouch(ev)) return;
      _pointerIsDown = _pointerIsDown || !!(ev.buttons & 1);
      updateHover(stagePoint(ev), ev, !runtime?.hasStagePrimaryDispatch?.(ev));
      if (timeline._timer) timeline._needPaint = true;
      else timeline.render();
    }
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerenter', function (ev) {
      if (!unrelatedPointer(ev) && ev.pointerType !== 'touch') updateHover(stagePoint(ev), ev);
    });
    if (typeof window !== 'undefined' && typeof window.PointerEvent !== 'function') {
      target.addEventListener('mousemove', move);
      target.addEventListener('mouseleave', function (ev) { if (!unrelatedPointer(ev)) clearPointerHover(ev, stagePoint(ev)); });
    }
    target.addEventListener('pointerdown', function (ev) {
      if (unrelatedPointer(ev) || unmappedTouch(ev) || _capturedButtonStateKey || (ev.button != null && ev.button !== 0)) return;
      var point = stagePoint(ev), hit = updateHover(point, ev);
      _pointerIsDown = true;
      capturedPointerId = ev.pointerId;
      if (!hit || runtime?.hasStagePrimaryDispatch?.(ev)) return;
      _capturedButtonStateKey = itemButtonKey(hit);
      capturedClip = hit.clip || null;
      capturedMenuDefault = !!BUTTON_ACTIONS[String(hit.characterId)]?.trackAsMenu;
      _buttonPointerStates[_capturedButtonStateKey] = 'down';
      if ((_buttonInputStates[_capturedButtonStateKey] || 'idle') === 'idle') {
        _buttonInputStates[_capturedButtonStateKey] = 'overUp';
      }
      if (hit.as3 && runtime?.focusCanvasPointerTarget) runtime.focusCanvasPointerTarget(hit.clip);
      else if (hit.avm1Drawing) target.focus?.();
      runtime?.setMovieClipButtonState?.(capturedClip, '_down');
      fireHudEvent(hit, 'press', { name: 'overUpToOverDown', from: 'overUp', to: 'overDown' });
      if (ev) ev._swoofTimelinePress = true;
      dispatchAs3Mouse(hit, point, 'mouseDown', ev);
      try { if (target.setPointerCapture && ev.pointerId != null) target.setPointerCapture(ev.pointerId); } catch (_) {}
      timeline.render();
      if (ev.preventDefault) ev.preventDefault();
    });
    var release = function (ev, cancelled) {
      if (unmappedTouch(ev)) {
        if (capturedPointerId == null || capturedPointerId !== ev.pointerId) return;
        cancelled = true;
      }
      if (lastReleaseEvent === ev || unrelatedPointer(ev) || (!cancelled && ev.button != null && ev.button !== 0)) return;
      lastReleaseEvent = ev;
      var point = stagePoint(ev);
      if (!cancelled && _pointerIsDown) updateHover(point, ev);
      var hit = cancelled || runtime?.hasStagePrimaryDispatch?.(ev) ? null : authoredButtonAt(point);
      var capturedKey = _capturedButtonStateKey;
      var pressedClip = capturedClip, pressedMenu = tracksAsMenu(capturedClip, capturedMenuDefault);
      capturedClip = null;
      capturedMenuDefault = false;
      capturedPointerId = null;
      if (cancelled) {
        clearPointerHover(ev, point, !!capturedKey);
        if (capturedKey) {
          _hoveredButtonStateKey = null;
          hoveredCanvasItem = null;
        }
      }
      if (!capturedKey) {
        _pointerIsDown = false;
        if (!ev.target || ev.target === target) dispatchAs3Mouse(hit, point, 'mouseUp', ev);
        if (!cancelled && ev.pointerType !== 'touch') updateHover(point, ev);
        else if (!cancelled) clearPointerHover(ev, point);
        timeline.render();
        return;
      }
      var pressed = _overlayItems.find(function (item) {
        return item.kind === 'button' && itemButtonKey(item) === capturedKey && (!pressedClip || item.clip === pressedClip);
      });
      var sameTarget = hit && (!pressedClip || hit.clip === pressedClip);
      var releaseState = resolveButtonRelease(capturedKey, sameTarget && itemButtonKey(hit), cancelled);
      var releasedInside = releaseState.releasedInside;
      if (!releasedInside && pressedClip) runtime?.cancelPrimaryClickSequence?.(pressedClip);
      runtime?.setMovieClipButtonState?.(pressedClip, releasedInside ? '_over' : '_up');
      _capturedButtonStateKey = null;
      _pointerIsDown = false;
      dispatchAs3Mouse(hit, point, 'mouseUp', ev);
      if (pressed) {
        if (cancelled) {
          _buttonInputStates[capturedKey] = 'idle';
          if (!pressedMenu) fireHudEvent(pressed, 'releaseOutside', null, point);
        } else if (releasedInside) {
          fireHudEvent(pressed, 'release', { name: 'overDownToOverUp', from: 'overDown', to: 'overUp' }, point, ev);
        } else if (pressedMenu) {
          fireHudEvent(pressed, 'dragOut', { name: 'overDownToIdle', from: 'overDown', to: 'idle' }, point, ev);
        } else {
          if ((_buttonInputStates[capturedKey] || 'idle') === 'overDown') {
            fireHudEvent(pressed, 'dragOut', { name: 'overDownToOutDown', from: 'overDown', to: 'outDown' }, point, ev);
          }
          fireHudEvent(pressed, 'releaseOutside', { name: 'outDownToIdle', from: 'outDown', to: 'idle' }, point, ev);
          dispatchAs3Mouse(pressed, point, 'releaseOutside', ev);
        }
      }
      if (releasedInside) _buttonPointerStates[capturedKey] = 'over';
      else delete _buttonPointerStates[capturedKey];
      if (!cancelled && ev.pointerType !== 'touch') updateHover(point, ev);
      else if (!cancelled) clearPointerHover(ev, point);
      timeline.render();
    };
    target.addEventListener('pointerup', release);
    target.addEventListener('pointercancel', function (ev) { release(ev, true); });
    target.addEventListener('lostpointercapture', function (ev) {
      if (_pointerIsDown) release(ev, true);
    });
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('pointerup', release);
    target.addEventListener('pointerleave', function (ev) {
      if (unrelatedPointer(ev) || unmappedTouch(ev)) return;
      clearPointerHover(ev, stagePoint(ev));
      if (!_capturedButtonStateKey) timeline.render();
    });
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('blur', function (ev) {
      if (_pointerIsDown) release(ev, true);
      else {
        _pointerIsDown = false;
        clearPointerHover(ev);
      }
    });
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('keydown', function (ev) {
      var keyPress = avm1KeyPressCode(ev);
      if (!keyPress) return;
      for (var i = 0; i < _overlayItems.length; i++) {
        var item = _overlayItems[i];
        if (item.kind !== 'button' || isDisabledAvm1Control(item.clip)) continue;
        var button = BUTTON_ACTIONS[String(item.characterId)];
        if (button && button.actions.some(function (action) { return (action.conditions.keyPress | 0) === keyPress; })) {
          fireButtonActions(item, null, keyPress);
        }
      }
    }, true);
  }

  function detachTextOverlay(el) {
    var field = el._swoofTextField;
    if (!field || field._swoofOverlayElement !== el) return;
    if (document.activeElement === el && typeof el.blur === 'function') el.blur();
    var stage = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage;
    if (stage && stage.focus === field) stage.focus = null;
    field._swoofOverlayElement = null;
    if (typeof ${bridge}_avm1TextFocusChanged === 'function') ${call('_avm1TextFocusChanged')}(field, false);
  }

  function nativeTextHorizontalScrollSupported(el) {
    return el.dir !== 'rtl' && el.style.direction !== 'rtl' && Number.isFinite(el.scrollLeft) && el.scrollLeft >= 0;
  }

  function modelTextHorizontalScroll(field) {
    var offset = +(field._scrollH ?? field.scrollH);
    return Number.isFinite(offset) ? Math.max(0, offset) : 0;
  }

  function measureNativeTextHorizontalMaximum(el) {
    var width = el.clientWidth;
    var overflow = el.scrollWidth - width;
    return width > 0 && Number.isFinite(overflow) ? Math.max(0, overflow) : null;
  }

  function notifyAvm1NativeTextScroll(field, vertical, horizontal) {
    if (field._swoofAvm1TextField && typeof __swoof_swflib !== 'undefined') {
      __swoof_swflib.commitAvm1TextFieldScroll?.(field, vertical, horizontal);
    }
  }

  function syncNativeTextHorizontalScroll(el, wordWrap) {
    var field = el._swoofTextField;
    if (!field || wordWrap || !nativeTextHorizontalScrollSupported(el)) {
      el._swoofHorizontalScroll = null;
      return;
    }
    var state = el._swoofHorizontalScroll;
    var requested = modelTextHorizontalScroll(field);
    var maxScrollH = measureNativeTextHorizontalMaximum(el);
    if (state?.field === field && state.requested === requested && (maxScrollH == null || requested <= maxScrollH)) {
      state.maxScrollH = maxScrollH;
      return;
    }
    // A freshly focused control may already have scrolled to its caret.
    if (!state && requested === 0) requested = el.scrollLeft;
    if (maxScrollH != null) requested = Math.min(requested, maxScrollH);
    if (el.scrollLeft !== requested) el.scrollLeft = requested;
    if (maxScrollH != null) requested = Math.min(el.scrollLeft, maxScrollH);
    el._swoofHorizontalScroll = { field: field, requested: requested, native: el.scrollLeft, maxScrollH: maxScrollH };
    if (modelTextHorizontalScroll(field) !== requested) {
      field.scrollH = requested;
      if (field._swoofAvm1TextField) notifyAvm1NativeTextScroll(field, undefined, field.hscroll);
    }
  }

  function updateTextHorizontalScrollFromNative(el) {
    var state = el._swoofHorizontalScroll;
    var field = el._swoofTextField;
    if (!state || state.field !== field || field._swoofOverlayElement !== el ||
        !nativeTextHorizontalScrollSupported(el) || state.native === el.scrollLeft) return false;
    state.native = el.scrollLeft;
    // An explicit script change waiting for a redraw takes precedence over the browser's old viewport.
    if (modelTextHorizontalScroll(field) !== state.requested) return false;
    state.maxScrollH = measureNativeTextHorizontalMaximum(el);
    var offset = state.maxScrollH == null ? state.native : Math.min(state.native, state.maxScrollH);
    if (offset === state.requested) return false;
    state.requested = offset;
    field.scrollH = offset;
    return true;
  }

  function modelTextVerticalScroll(field) {
    var line = +field.scrollV;
    return Number.isFinite(line) ? Math.max(1, Math.trunc(line)) : 1;
  }

  function nativeTextFirstVisibleLine(top, viewport) {
    var offset = Math.min(top, viewport.maxTop) - viewport.paddingTop;
    return 1 + Math.floor(Math.max(0, offset) / viewport.lineHeight);
  }

  function nativeTextScrollTopAtLine(line, viewport) {
    return line === 1 ? 0 : Math.min(viewport.maxTop, viewport.paddingTop + (line - 1) * viewport.lineHeight);
  }

  function measureNativeTextVerticalViewport(el) {
    var style = typeof window !== 'undefined' && window.getComputedStyle ? window.getComputedStyle(el) : el.style;
    var lineHeight = style.lineHeight?.endsWith('px') ? parseFloat(style.lineHeight) : NaN;
    var scrollHeight = el.scrollHeight, clientHeight = el.clientHeight;
    var maxTop = scrollHeight - clientHeight;
    if (!(lineHeight > 0 && Number.isFinite(lineHeight) && clientHeight > 0 &&
          Number.isFinite(maxTop))) return null;
    var paddingTop = parseFloat(style.paddingTop) || 0;
    var paddingBottom = parseFloat(style.paddingBottom) || 0;
    // scrollHeight reports the viewport height when the entire value already fits.
    var lineCount = maxTop > 0 ? Math.max(1, Math.round((scrollHeight - paddingTop - paddingBottom) / lineHeight)) : null;
    var viewport = { lineHeight: lineHeight, paddingTop: paddingTop, maxTop: Math.max(0, maxTop),
      clientHeight: clientHeight, lineCount: lineCount };
    viewport.maxScrollV = nativeTextFirstVisibleLine(viewport.maxTop, viewport);
    return viewport;
  }

  function syncNativeTextVerticalScroll(el) {
    var field = el._swoofTextField;
    if (!field || el._swoofOverlayTag !== 'textarea') return;
    var viewport = measureNativeTextVerticalViewport(el);
    if (!viewport || !Number.isFinite(el.scrollTop)) {
      el._swoofVerticalScroll = null;
      return;
    }
    var previous = el._swoofVerticalScroll;
    var requested = modelTextVerticalScroll(field);
    var rowGeometryChanged = previous?.lineHeight !== viewport.lineHeight || previous?.paddingTop !== viewport.paddingTop;
    if (previous?.field === field && previous.requested === requested &&
        (!rowGeometryChanged || previous.native !== el.scrollTop)) {
      // Reflow can move the caret viewport before the browser delivers its scroll event.
      Object.assign(previous, viewport);
      return;
    }
    if (previous?.field !== field && requested === 1 && document.activeElement === el) {
      // An already-focused control may have scrolled to its caret before its first measurable layout.
      requested = nativeTextFirstVisibleLine(el.scrollTop, viewport);
    } else {
      requested = Math.min(requested, viewport.maxScrollV);
      var target = nativeTextScrollTopAtLine(requested, viewport);
      if (el.scrollTop !== target) el.scrollTop = target;
    }
    viewport.field = field;
    viewport.requested = requested;
    viewport.native = el.scrollTop;
    el._swoofVerticalScroll = viewport;
    if (field.scrollV !== requested) {
      field.scrollV = requested;
      notifyAvm1NativeTextScroll(field, requested);
    }
  }

  function refreshNativeTextVerticalViewport(el, viewport) {
    var measured = measureNativeTextVerticalViewport(el);
    if (!measured) {
      el._swoofVerticalScroll = null;
      return false;
    }
    Object.assign(viewport, measured);
    return true;
  }

  function publishNativeTextVerticalScroll(viewport, line) {
    if (line === viewport.requested) return false;
    viewport.requested = line;
    viewport.field.scrollV = line;
    return true;
  }

  function dispatchNativeTextScroll(field, vertical, horizontal) {
    if (field._swoofAvm1TextField) {
      notifyAvm1NativeTextScroll(field, vertical ? field.scrollV : undefined, horizontal ? field.hscroll : undefined);
      return;
    }
    var EventClass = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.builtins?.Event;
    if (EventClass) {
      try { field.dispatchEvent(new EventClass(EventClass.SCROLL, false, false)); } catch (_) {}
    }
  }

  function updateTextVerticalScrollFromNative(el) {
    var viewport = el._swoofVerticalScroll;
    var field = viewport?.field;
    var top = el.scrollTop;
    if (!field || field._swoofOverlayElement !== el || !Number.isFinite(top) || viewport.native === top) return false;
    viewport.native = top;
    // A native scroll from the old viewport must not override a newer script assignment.
    if (modelTextVerticalScroll(field) !== viewport.requested || !refreshNativeTextVerticalViewport(el, viewport)) return false;
    return publishNativeTextVerticalScroll(viewport, nativeTextFirstVisibleLine(top, viewport));
  }

  function wheelNativeTextVerticalScroll(el, event) {
    var viewport = el._swoofVerticalScroll;
    var field = viewport?.field;
    var top = el.scrollTop;
    if (event.defaultPrevented || event.ctrlKey || !field || field._swoofOverlayElement !== el ||
        document.activeElement !== el || el.disabled || field.type !== 'input' || !field.multiline ||
        field.mouseEnabled === false || field.selectable === false || !field.mouseWheelEnabled ||
        modelTextVerticalScroll(field) !== viewport.requested || !Number.isFinite(top)) return;
    var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    var delta = runtime?.normalizeFlashWheelDelta?.(event, el.clientHeight);
    if (!delta || !refreshNativeTextVerticalViewport(el, viewport)) return;
    var current = top === viewport.native ? Math.min(viewport.requested, viewport.maxScrollV) : nativeTextFirstVisibleLine(top, viewport);
    var line = Math.max(1, Math.min(viewport.maxScrollV, current - delta));
    if (line === current) return;
    el.scrollTop = nativeTextScrollTopAtLine(line, viewport);
    if (el.scrollTop === top) return;
    viewport.native = el.scrollTop;
    event.preventDefault?.();
    if (publishNativeTextVerticalScroll(viewport, line)) dispatchNativeTextScroll(field, true, false);
  }

  function syncOverlayDom(items) {
    var hud = ensureHudRoot();
    if (!hud) return;
    syncHudScale();
    var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    var seen = Object.create(null);
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (item.kind === 'button') continue; // SWF buttons are painted and hit-tested on the canvas.
      var key = overlayKey(item, i);
      seen[key] = true;
      var el = _hudNodes[key];
      var info = item.info || {};
      if (item.kind === 'control') {
        var widgetNode = globalThis.swoofStudioControls?.refresh(item.clip);
        var controlClip = nativeTextClip(item, i, info.bounds);
        if (!widgetNode || controlClip === null) { delete seen[key]; continue; }
        if (el !== widgetNode) {
          if (el) el.remove();
          hud.appendChild(widgetNode);
          _hudNodes[key] = widgetNode;
        }
        Object.assign(widgetNode.style, { position: 'absolute', pointerEvents: 'auto', left: '0', top: '0',
          width: info.bounds.w + 'px', height: info.bounds.h + 'px', transformOrigin: '0 0',
          transform: matrixToCss(item.matrix, info.bounds), clipPath: controlClip, opacity: String(item.alpha), zIndex: String(1000 + i) });
        continue;
      }
      var focusSwoof = typeof window !== 'undefined' && window.__swoof;
      var focusField = info.editable ? textFieldForOverlay(item, focusSwoof) : null;
      var bounds = runtime?.authoredTextBounds?.(info.bounds, focusField) ?? info.bounds ?? { x: 0, y: 0, w: 80, h: 20 };
      if (!(bounds.w > 0 && bounds.h > 0)) { delete seen[key]; continue; }
      var nativeClip = info.editable ? nativeTextClip(item, i, bounds) : '';
      if (nativeClip === null) { delete seen[key]; continue; }
      var liveMode = !item.programmaticText && (focusField?._swoofAuthoredText || focusField?._swoofAvm1TextField);
      var multiline = liveMode ? !!focusField.multiline : !!info.multiline;
      var wordWrap = liveMode ? !!focusField.wordWrap : !!info.wordWrap;
      var password = liveMode ? !!(focusField.password ?? focusField.displayAsPassword) : !!info.password;
      var inputType = password ? 'password' : 'text';
      // Preserve breaks in the authored value while filtering edits by the field's multiline setting.
      var authoredBreaks = liveMode && !password && !info.multiline && /[\\r\\n]/.test(info.text || '');
      var tag = info.editable ? (multiline || authoredBreaks ? 'textarea' : 'input') : 'div';
      var carriedSelection = null, carriedValue = null;
      if (el && el._swoofOverlayTag !== tag) {
        var sameField = focusField && el._swoofTextField === focusField;
        if (sameField) carriedValue = { text: el.value, model: el._swoofLastModelText, pending: el._swoofPendingModelText };
        if (sameField && document.activeElement === el) {
          carriedSelection = [el.selectionStart, el.selectionEnd, el.selectionDirection];
          // A new native control for the same field must retain model focus.
          el._swoofTextField = null;
        } else detachTextOverlay(el);
        el.remove();
        el = null;
      }
      if (!el) {
        if (info.editable) {
          el = document.createElement(tag);
          if (tag === 'input') el.type = inputType;
          if (typeof el.addEventListener === 'function') {
            var downEvent = typeof window !== 'undefined' && typeof window.PointerEvent === 'function' ? 'pointerdown' : 'mousedown';
            var trackNativeTextPointer = function (event) {
              var field = this._swoofTextField;
              if (!field || field._swoofOverlayElement !== this) return;
              var canvas = ctx?.canvas;
              var sample = field._swoofAvm1TextField ? canvas?._swoofAvm1TextPointerPosition : canvas?._swoofStageTextPointerPosition;
              sample?.(event, field);
            };
            el.addEventListener(downEvent === 'pointerdown' ? 'pointermove' : 'mousemove', trackNativeTextPointer);
            el.addEventListener(downEvent, trackNativeTextPointer);
            el.addEventListener(downEvent, function (event) {
              var field = this._swoofTextField;
              if (!field || field._swoofAvm1TextField || field._swoofOverlayElement !== this ||
                  event.defaultPrevented || event.button !== 0 || event.isPrimary === false ||
                  document.activeElement === this) return;
              var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
              if (runtime?.allowStageMouseFocusChange?.(field) === false) event.preventDefault?.();
            });
            el.addEventListener('focus', function () {
              var field = this._swoofTextField;
              syncNativeTextSelection(field, this);
              if (typeof ${bridge}_avm1TextFocusChanged === 'function') ${call('_avm1TextFocusChanged')}(field, true);
              try { if (field && __swoof_swflib && __swoof_swflib.stage) __swoof_swflib.stage.focus = field; } catch (_) {}
            });
            // select and the pointer/key events cover browsers without control-level selectionchange.
            ['selectionchange', 'select', 'pointerup', 'keyup'].forEach(function (type) {
              el.addEventListener(type, function () {
                if (document.activeElement === this) syncNativeTextSelection(this._swoofTextField, this);
              });
            });
            el.addEventListener('scroll', function () {
              var field = this._swoofTextField;
              var horizontal = updateTextHorizontalScrollFromNative(this);
              var vertical = updateTextVerticalScrollFromNative(this);
              if (horizontal || vertical) dispatchNativeTextScroll(field, vertical, horizontal);
            });
            if (tag === 'textarea') el.addEventListener('wheel', function (event) {
              if (this._swoofAllowsLineBreaks) wheelNativeTextVerticalScroll(this, event);
            }, { passive: false });
            el.addEventListener('blur', function () {
              var field = this._swoofTextField;
              if (typeof ${bridge}_avm1TextFocusChanged === 'function') ${call('_avm1TextFocusChanged')}(field, false);
              try { if (field && __swoof_swflib && __swoof_swflib.stage && __swoof_swflib.stage.focus === field) __swoof_swflib.stage.focus = null; } catch (_) {}
              if (this._swoofPendingModelText != null && !this._swoofComposing) {
                writeOverlayText(this, this._swoofPendingModelText);
                this._swoofPendingModelText = null;
              }
            });
            el.addEventListener('beforeinput', function (event) { dispatchTextInput(this, event); });
            el.addEventListener('input', function (event) { syncEditedText(this, event); });
            el.addEventListener('change', function (event) { syncEditedText(this, event); });
            el.addEventListener('compositionstart', function () {
              this._swoofComposing = true;
              this._swoofBeforeTextEdit = {
                before: String(this.value || ''), begin: this.selectionStart, end: this.selectionEnd, direction: this.selectionDirection,
              };
            });
            el.addEventListener('compositionend', function (event) {
              this._swoofComposing = false;
              syncEditedText(this, event);
              if (this._swoofPendingModelText != null && !(typeof document !== 'undefined' && document.activeElement === this)) {
                writeOverlayText(this, this._swoofPendingModelText);
                this._swoofPendingModelText = null;
              }
            });
          }
        } else {
          el = document.createElement('div');
          var raw = String(info.htmlText || info.text || '').replace(/\\r\\n/g, '\\n').replace(/\\r/g, '\\n');
          if (info.html && raw) el.innerHTML = raw;
          else el.textContent = raw;
        }
        el._swoofOverlayTag = tag;
        el.className = 'swoof-hud';
        el.dataset.swoofKey = key;
        hud.appendChild(el);
        _hudNodes[key] = el;
      }
      if (info.editable) {
        if (el._swoofTextField && el._swoofTextField !== focusField) {
          detachTextOverlay(el);
          el._swoofLastModelText = null;
          el._swoofPendingModelText = null;
          el._swoofBeforeTextEdit = null;
        }
        el._swoofTextField = focusField;
        el._swoofAllowsLineBreaks = multiline;
        if (tag === 'textarea') {
          el.wrap = multiline && wordWrap ? 'soft' : 'off';
          el.style.webkitTextSecurity = password ? 'disc' : '';
        }
        if (focusField) focusField._swoofOverlayElement = el;
        // Bound editors enter the tab order through the movie’s focus controller.
        el.tabIndex = focusField ? -1 : 0;
        if (tag === 'input' && el.type !== inputType) {
          if (document.activeElement === el) carriedSelection = [el.selectionStart, el.selectionEnd, el.selectionDirection];
          el.type = inputType;
        }
        if (carriedValue) {
          writeOverlayText(el, carriedValue.text);
          el._swoofLastModelText = carriedValue.model;
          el._swoofPendingModelText = carriedValue.pending;
        }
        if (carriedSelection && document.activeElement !== el && typeof el.focus === 'function') el.focus();
        syncEditableOverlayValue(item, el, focusField, focusSwoof);
        if (carriedSelection) {
          if (typeof el.setSelectionRange === 'function') el.setSelectionRange.apply(el, carriedSelection);
          syncNativeTextSelection(focusField, el);
        }
        if (item.programmaticText) {
          var stage = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage;
          if (stage && focusField && stage.focus === focusField && document.activeElement !== el &&
              typeof el.focus === 'function') el.focus();
        }
      }
      el.style.left = '0px';
      el.style.top = '0px';
      el.style.width = bounds.w + 'px';
      el.style.height = bounds.h + 'px';
      el.style.transform = matrixToCss(item.matrix || identityMatrix(), bounds);
      el.style.transformOrigin = '0 0';
      el.style.clipPath = nativeClip;
      var fontSize = info.fontSize || 12;
      var textField = el._swoofTextField;
      var textFormat = textField?.defaultTextFormat;
      if (info.editable && !item.programmaticText) {
        var liveFontSize = +textFormat?.size;
        if (Number.isFinite(liveFontSize) && liveFontSize > 0) fontSize = liveFontSize;
      }
      el.style.fontSize = fontSize + 'px';
      var liveTextColor = liveMode ? textField.textColor : null;
      el.style.color = liveTextColor != null ? cssTextColor(liveTextColor) : (info.color || '#f0f0f0');
      el.style.opacity = String(item.alpha ?? info.alpha ?? 1);
      if (item.kind === 'text') {
        var fontFamily = String(textFormat?.font || info.font || '');
        var fontAsset = info.outlineFontId != null && info.editable && el._swoofTextField?.embedFonts !== false &&
          fontFamily.toLowerCase() === String(info.font || '').toLowerCase() &&
          typeof loaded !== 'undefined' && loaded[info.outlineFontId];
        var deviceFamily = runtime?.flashDeviceFontAlias?.(fontFamily);
        el.style.fontFamily = deviceFamily || (fontFamily ? '"' + fontFamily.split('"').join('') + '", Arial, sans-serif' : 'Arial, sans-serif');
        if (fontAsset) el.style.fontFamily = '"' + fontAsset.family + '", ' + el.style.fontFamily;
        el.style.fontWeight = (fontAsset?.bold ?? textFormat?.bold ?? info.bold) ? 'bold' : 'normal';
        el.style.fontStyle = (fontAsset?.italic ?? textFormat?.italic ?? info.italic) ? 'italic' : 'normal';
        var letterSpacing = textField?._swoofHtmlLetterSpacing ?? textFormat?.letterSpacing;
        el.style.letterSpacing = letterSpacing != null && Number.isFinite(+letterSpacing) ? +letterSpacing + 'px' : '';
        var kerning = textField?._swoofHtmlKerning ?? textFormat?.kerning;
        el.style.fontKerning = kerning == null ? '' : kerning ? 'normal' : 'none';
        el.style.textAlign = textFormat?.align || info.align || 'left';
        el.style.background = textField?.background ? cssTextColor(textField.backgroundColor) : 'transparent';
        var border = liveMode ? textField.border : info.border;
        el.style.border = border ? '1px solid ' + cssTextColor(textField?.borderColor ?? 0) : 'none';
        el.style.padding = border ? '1px' : '0';
        if (info.editable && !item.programmaticText) {
          var leftMargin = Math.max(0, runtime?.authoredTextFormatNumber?.(textFormat?.leftMargin, info.leftMargin) ?? (+info.leftMargin || 0));
          var rightMargin = Math.max(0, runtime?.authoredTextFormatNumber?.(textFormat?.rightMargin, info.rightMargin) ?? (+info.rightMargin || 0));
          var indent = runtime?.authoredTextFormatNumber?.(textFormat?.indent, info.indent) ?? (+info.indent || 0);
          var edgePadding = border ? 1 : 0;
          // Preserve the outer border-box even when the margins overlap.
          var available = Math.max(0, bounds.w - edgePadding * 4);
          var scale = Math.min(1, available / (leftMargin + rightMargin || 1));
          el.style.paddingLeft = (edgePadding + leftMargin * scale) + 'px';
          el.style.paddingRight = (edgePadding + rightMargin * scale) + 'px';
          el.style.textIndent = indent + 'px';
          var authoredLeading = info.leading || 0;
          var leading = +(textFormat?.leading ?? authoredLeading);
          if (!Number.isFinite(leading)) leading = authoredLeading;
          // Keep the row size measurable when a live format clears authored leading.
          el.style.lineHeight = tag === 'textarea' && (leading || authoredLeading)
            ? Math.max(1, fontSize * 1.15 + leading) + 'px'
            : '';
        }
        el.style.whiteSpace = tag === 'textarea' ? (multiline && wordWrap ? 'pre-wrap' : 'pre') : 'nowrap';
      }
      if (item.programmaticText) {
        el.style.boxSizing = 'border-box';
        el.style.background = info.background;
        el.style.borderColor = info.borderColor;
        el.style.fontWeight = info.bold ? 'bold' : 'normal';
        el.style.fontStyle = info.italic ? 'italic' : 'normal';
        el.style.textDecoration = info.underline ? 'underline' : 'none';
        el.style.paddingLeft = info.leftMargin + 'px';
        el.style.paddingRight = info.rightMargin + 'px';
        el.style.textIndent = info.indent + 'px';
        var lineHeight = info.fontSize * 1.2 + info.leading;
        el.style.lineHeight = multiline ? Math.max(1, lineHeight) + 'px' : info.leading ? lineHeight + 'px' : 'normal';
      }
      if (info.editable) {
        syncNativeTextHorizontalScroll(el, multiline && wordWrap);
        if (multiline) syncNativeTextVerticalScroll(el);
        else el._swoofVerticalScroll = null;
      }
      // Labels must not steal clicks from button hit targets underneath.
      if (item.kind === 'text' && !info.editable) {
        el.style.pointerEvents = 'none';
        el.style.zIndex = String(500 + i);
      } else {
        el.style.pointerEvents = 'auto';
        el.style.zIndex = String(1000 + i);
      }
      if (item.kind === 'text' && !info.editable) {
        var want = info.html ? null : (info.text || '');
        if (!info.html && el.textContent !== want) el.textContent = want;
      }
      // Dynamic EditText fields bind to their AVM1 variable.
      if (!info.editable && typeof window !== 'undefined' && window.__swoof) {
        var liveText = null;
        try {
          var binding = textVariableBinding(item, window.__swoof);
          if (binding && Object.prototype.hasOwnProperty.call(binding.object, binding.key)) {
            var bound = binding.object[binding.key];
            if (typeof bound === 'string' || typeof bound === 'number') liveText = bound;
          }
          // Older SWFs sometimes assign instance.text directly instead of using
          // EditText.variableName; retain that behavior as a fallback.
          if (liveText == null && item.name) {
            var inst = (window.__swoof.main && window.__swoof.main[item.name]) || (window.__swoof.root && window.__swoof.root[item.name]);
            if (inst && Object.prototype.hasOwnProperty.call(inst, 'text') &&
                (typeof inst.text === 'string' || typeof inst.text === 'number')) liveText = inst.text;
          }
        } catch (_) {}
        if (typeof liveText === 'string' || typeof liveText === 'number') {
          var t = String(liveText).replace(/\\r\\n/g, '\\n').replace(/\\r/g, '\\n');
          if (el.textContent !== t) el.textContent = t;
        }
      }
    }
    for (var k in _hudNodes) {
      if (seen[k]) continue;
      var removed = _hudNodes[k];
      detachTextOverlay(removed);
      try { removed.remove(); } catch (_) {}
      delete _hudNodes[k];
    }
    // Apply only explicit setSelection requests; regular frame refreshes never
    // focus an input or disturb a user's current native selection.
    applyPendingTextSelections(items);
  }

  var authoredPaths = new WeakMap();
  var radialFillPaths = new WeakMap();
  var repeatGradientStyles = new WeakMap();
  var sampledLinearRgbStops = new WeakMap();
  var clippedBitmapPathBounds = new WeakMap();
  var clippedBitmapImages = new WeakMap();
  function pathFromCmds(cmds, immutable) {
    if (immutable && cmds && authoredPaths.has(cmds)) return authoredPaths.get(cmds);
    var p = new Path2D();
    if (!cmds) return p;
    for (var i = 0; i < cmds.length; i++) {
      var c = cmds[i];
      if (!c || !c.length) continue;
      var op = c[0];
      if (op === 'M') p.moveTo(c[1], c[2]);
      else if (op === 'L') p.lineTo(c[1], c[2]);
      else if (op === 'Q') p.quadraticCurveTo(c[1], c[2], c[3], c[4]);
      else if (op === 'Z') p.closePath();
    }
    if (immutable) authoredPaths.set(cmds, p);
    return p;
  }

  function mulPoint(mat, x, y) {
    return {
      x: mat.a * x + mat.c * y + mat.tx,
      y: mat.b * x + mat.d * y + mat.ty
    };
  }

  function linearGradientTileExtent(matrix, commands, outset = 0) {
    var start = mulPoint(matrix, -819.2, 0);
    var spanX = matrix.a * 1638.4, spanY = matrix.b * 1638.4;
    var spanSquared = spanX * spanX + spanY * spanY;
    if (!(spanSquared > 0) || !Number.isFinite(spanSquared)) return null;
    var unitX = spanX / spanSquared, unitY = spanY / spanSquared;
    var min = Infinity, max = -Infinity;
    // The gradient coordinate is linear, so quadratic controls bound the curve.
    for (var command of commands) {
      for (var i = 1; i + 1 < command.length; i += 2) {
        var ratio = (command[i] - start.x) * unitX + (command[i + 1] - start.y) * unitY;
        min = Math.min(min, ratio);
        max = Math.max(max, ratio);
      }
    }
    var margin = outset / Math.sqrt(spanSquared);
    var first = Math.floor(min - margin), last = Math.max(first, Math.ceil(max + margin) - 1);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last - first >= 256) return null;
    return { first: first, last: last };
  }

  function clippedBitmapForPath(image, matrix, commands, outset = 0) {
    var width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
    if (!(width > 0 && height > 0)) return null;
    var m = matrix || identityMatrix();
    var determinant = m.a * m.d - m.b * m.c;
    if (!determinant || !Number.isFinite(determinant)) return null;
    var bounds = clippedBitmapPathBounds.get(commands);
    if (bounds?.matrix !== m) {
      // Find the path extent in bitmap coordinates, including quadratic controls.
      var left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (var command of commands) {
        for (var i = 1; i + 1 < command.length; i += 2) {
          var x = command[i] - m.tx, y = command[i + 1] - m.ty;
          var u = (m.d * x - m.c * y) / determinant, v = (m.a * y - m.b * x) / determinant;
          left = Math.min(u, left); right = Math.max(u, right);
          top = Math.min(v, top); bottom = Math.max(v, bottom);
        }
      }
      bounds = { matrix: m, left: left, top: top, right: right, bottom: bottom };
      clippedBitmapPathBounds.set(commands, bounds);
    }
    // Convert the stroke pen's conservative outset into bitmap coordinates.
    var radius = outset / Math.abs(determinant);
    var xOutset = radius ? radius * Math.hypot(m.d, m.c) : 0;
    var yOutset = radius ? radius * Math.hypot(m.a, m.b) : 0;
    var epsilon = 1e-8;
    var leftPad = Math.max(0, Math.ceil(xOutset - bounds.left - epsilon));
    var topPad = Math.max(0, Math.ceil(yOutset - bounds.top - epsilon));
    var rightPad = Math.max(0, Math.ceil(bounds.right + xOutset - width - epsilon));
    var bottomPad = Math.max(0, Math.ceil(bounds.bottom + yOutset - height - epsilon));
    if (!(leftPad || topPad || rightPad || bottomPad)) return null;
    var padded = clippedBitmapImages.get(image);
    if (!padded || padded.left < leftPad || padded.top < topPad || padded.right < rightPad || padded.bottom < bottomPad) {
      leftPad = Math.max(leftPad, padded?.left || 0);
      topPad = Math.max(topPad, padded?.top || 0);
      rightPad = Math.max(rightPad, padded?.right || 0);
      bottomPad = Math.max(bottomPad, padded?.bottom || 0);
      var paddedWidth = width + leftPad + rightPad, paddedHeight = height + topPad + bottomPad;
      if (!(paddedWidth * paddedHeight <= 4 * 1024 * 1024) || paddedWidth > 8192 || paddedHeight > 8192) return null;
      var canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(paddedWidth, paddedHeight) :
        typeof document !== 'undefined' && document?.createElement?.('canvas');
      if (!canvas) return null;
      if (canvas.width !== paddedWidth) canvas.width = paddedWidth;
      if (canvas.height !== paddedHeight) canvas.height = paddedHeight;
      var ctx = canvas.getContext('2d');
      if (typeof ctx?.drawImage !== 'function') return null;
      ctx.imageSmoothingEnabled = false;
      // Copy the image and stretch its outer rows and columns into the padding.
      var columns = [[0, 1, 0, leftPad], [0, width, leftPad, width], [width - 1, 1, leftPad + width, rightPad]];
      var rows = [[0, 1, 0, topPad], [0, height, topPad, height], [height - 1, 1, topPad + height, bottomPad]];
      for (var column of columns) for (var row of rows) {
        if (column[3] && row[3]) ctx.drawImage(image, column[0], row[0], column[1], row[1],
          column[2], row[2], column[3], row[3]);
      }
      padded = { image: canvas, left: leftPad, top: topPad, right: rightPad, bottom: bottomPad };
      clippedBitmapImages.set(image, padded);
    }
    return { image: padded.image, matrix: { a: m.a, b: m.b, c: m.c, d: m.d,
      tx: m.tx - m.a * padded.left - m.c * padded.top, ty: m.ty - m.b * padded.left - m.d * padded.top } };
  }

  function fillStyleFor(ctx, fill, matrixOverride, commands, outset) {
    if (!fill) return 'rgba(0,0,0,0)';
    if (fill.type === 'solid') return fill.color;
    if (fill.type === 'linear' || fill.type === 'radial') {
      var m = matrixOverride || fill.matrix || identityMatrix();
      // SWF gradient unit space ≈ (-819.2 .. 819.2) in pixels after /20
      var g;
      var spread = fill.spreadMode | 0;
      if (fill.type === 'linear') {
        var repeats = spread === 1 || spread === 2;
        if (m.a * m.c + m.b * m.d) {
          // Colors are constant along the transformed gradient Y axis.
          // Canvas uses the perpendicular projection of the gradient X axis.
          var determinant = m.a * m.d - m.b * m.c;
          var yLengthSquared = m.c * m.c + m.d * m.d;
          if (determinant && Number.isFinite(determinant) && yLengthSquared > 0 && Number.isFinite(yLengthSquared)) {
            var projection = determinant / yLengthSquared;
            m = { a: m.d * projection, b: -m.c * projection, c: 0, d: 0, tx: m.tx, ty: m.ty };
          }
        }
        var tiles = repeats && commands && linearGradientTileExtent(m, commands, outset);
        var firstTile = tiles?.first ?? (repeats ? -4 : 0);
        var lastTile = tiles?.last ?? (repeats ? 4 : 0);
        var a = mulPoint(m, -819.2 + firstTile * 1638.4, 0);
        var b = mulPoint(m, -819.2 + (lastTile + 1) * 1638.4, 0);
        if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) {
          return 'rgba(0,0,0,0)';
        }
        g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
        var stops = expandedGradientStops(fill.stops || [], spread, fill.interpolationMode | 0, firstTile, lastTile);
      } else {
        var c0 = mulPoint(m, 0, 0);
        var r1 = mulPoint(m, 819.2, 0);
        var rad = Math.sqrt((r1.x - c0.x) * (r1.x - c0.x) + (r1.y - c0.y) * (r1.y - c0.y));
        var focal = mulPoint(m, (fill.focal || 0) * 819.2, 0);
        var radialTiles = spread === 1 || spread === 2 ? 8 : 1;
        if (radialTiles > 1) {
          // Extend the circle centers along with their radii to preserve the first ramp.
          c0.x += (c0.x - focal.x) * (radialTiles - 1);
          c0.y += (c0.y - focal.y) * (radialTiles - 1);
        }
        var radius = Math.max(0.01, rad * radialTiles);
        if (!Number.isFinite(focal.x) || !Number.isFinite(focal.y) ||
            !Number.isFinite(c0.x) || !Number.isFinite(c0.y) || !Number.isFinite(radius)) {
          return 'rgba(0,0,0,0)';
        }
        g = ctx.createRadialGradient(focal.x, focal.y, 0, c0.x, c0.y, radius);
        var stops = expandedGradientStops(fill.stops || [], spread, fill.interpolationMode | 0, 0, radialTiles - 1);
      }
      for (var i = 0; i < stops.length; i++) {
        try { g.addColorStop(Math.max(0, Math.min(1, stops[i].ratio)), stops[i].color); } catch (_) {}
      }
      return g;
    }
    if (fill.type === 'bitmap') {
      var bitmap = fill.bitmapData;
      var img = bitmap && typeof bitmap._getDisplayImage === 'function'
        ? bitmap._getDisplayImage() : bitmap || loaded[fill.bitmapId];
      if (!img) return 'rgba(128,128,128,0.5)';
      var clipped = null;
      if (!fill.repeat && commands) {
        try { clipped = clippedBitmapForPath(img, fill.matrix, commands, outset); } catch (_) {}
      }
      try {
        var pat = ctx.createPattern(clipped?.image || img, fill.repeat ? 'repeat' : 'no-repeat');
        if (!pat) return 'rgba(128,128,128,0.5)';
        // SWF bitmap fill matrix maps bitmap pixels → shape space (already in px).
        var fm = clipped?.matrix || fill.matrix;
        if (fm && typeof pat.setTransform === 'function') {
          try {
            pat.setTransform(new DOMMatrix([
              fm.a == null ? 1 : fm.a, fm.b || 0, fm.c || 0,
              fm.d == null ? 1 : fm.d, fm.tx || 0, fm.ty || 0
            ]));
          } catch (_) {}
        }
        _stubCounts.bmpFill = (_stubCounts.bmpFill || 0) + 1;
        return pat;
      } catch (_) {
        return 'rgba(128,128,128,0.5)';
      }
    }
    return 'rgba(0,0,0,0)';
  }

  function parseGradientColor(color) {
    var s = String(color || '#000').trim();
    var hex = /^#([0-9a-f]{6})$/i.exec(s);
    if (hex) return [parseInt(hex[1].slice(0, 2), 16), parseInt(hex[1].slice(2, 4), 16), parseInt(hex[1].slice(4, 6), 16), 1];
    var rgb = /^rgba?\\(\\s*([\\d.]+)[, ]+\\s*([\\d.]+)[, ]+\\s*([\\d.]+)(?:\\s*[,/]\\s*([\\d.]+))?\\s*\\)$/i.exec(s);
    if (rgb) return [+rgb[1], +rgb[2], +rgb[3], rgb[4] == null ? 1 : +rgb[4]];
    return [0, 0, 0, 1];
  }
  function toLinearRgb(c) { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  function fromLinearRgb(c) { return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055); }
  function appendLinearRgbStops(stops, left, right) {
    if (left.ratio === right.ratio) return;
    var first = parseGradientColor(left.color), last = parseGradientColor(right.color);
    var startRgb = first.slice(0, 3).map(toLinearRgb);
    var endRgb = last.slice(0, 3).map(toLinearRgb);
    function split(start, end, startColor, endColor, depth) {
      if (depth >= 12) return;
      var t = (start + end) / 2;
      var rgb = startRgb.map(function (channel, i) { return fromLinearRgb(channel + (endRgb[i] - channel) * t); });
      // Canvas interpolates in sRGB. Add stops where its straight chord diverges from the ramp.
      if (!rgb.some(function (channel, i) { return Math.abs(channel - (startColor[i] + endColor[i]) / 2) > 0.5; })) return;
      split(start, t, startColor, rgb, depth + 1);
      var alpha = first[3] + (last[3] - first[3]) * t;
      stops.push({ ratio: left.ratio + (right.ratio - left.ratio) * t,
        color: 'rgba(' + rgb.map(Math.round).join(',') + ',' + alpha + ')' });
      split(t, end, rgb, endColor, depth + 1);
    }
    split(0, 1, first, last, 0);
  }
  function expandedGradientStops(source, spreadMode, interpolationMode, firstTile, lastTile) {
    var sorted = interpolationMode === 1 ? sampledLinearRgbStops.get(source) : null;
    if (!sorted) {
      sorted = source.map(function (s) { return { ratio: Math.max(0, Math.min(1, (+s.ratio || 0) / 255)), color: s.color }; })
        .sort(function (a, b) { return a.ratio - b.ratio; });
      if (interpolationMode === 1 && sorted.length > 1) {
        var dense = [];
        for (var i = 0; i < sorted.length - 1; i++) {
          dense.push(sorted[i]);
          appendLinearRgbStops(dense, sorted[i], sorted[i + 1]);
        }
        dense.push(sorted[sorted.length - 1]);
        sorted = dense;
        sampledLinearRgbStops.set(source, sorted);
      }
    }
    if ((spreadMode !== 1 && spreadMode !== 2) || !sorted.length) return sorted;
    // Extend each cycle to its edges before repeating or reflecting it.
    if (sorted[0].ratio > 0) sorted = [{ ratio: 0, color: sorted[0].color }].concat(sorted);
    var lastStop = sorted[sorted.length - 1];
    if (lastStop.ratio < 1) sorted = sorted.concat({ ratio: 1, color: lastStop.color });
    firstTile = firstTile == null ? -4 : firstTile;
    lastTile = lastTile == null ? 4 : lastTile;
    var tileCount = lastTile - firstTile + 1;
    var repeated = [];
    for (var tile = firstTile; tile <= lastTile; tile++) {
      var reverse = spreadMode === 1 && Math.abs(tile % 2) === 1;
      for (var j = 0; j < sorted.length; j++) {
        var stop = sorted[reverse ? sorted.length - 1 - j : j];
        var ratio = (tile - firstTile + (reverse ? 1 - stop.ratio : stop.ratio)) / tileCount;
        repeated.push({ ratio: ratio, color: stop.color });
      }
    }
    return repeated;
  }

  function applyStrokePlanTransform(ctx, strokePlan) {
    if (strokePlan.outputSpace) ctx.setTransform(1, 0, 0, 1, 0, 0);
    else if (strokePlan.matrix) {
      var pen = strokePlan.matrix;
      ctx.setTransform(pen.a, pen.b, pen.c, pen.d, pen.tx / 20, pen.ty / 20);
    }
  }

  function setTimelineBitmapSmoothing(ctx, enabled) {
    var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    var quality = runtime && (runtime.stage?.quality || runtime.avm1Quality);
    ctx.imageSmoothingEnabled = enabled && quality !== 'low';
  }

  function fillAuthoredPath(ctx, path, fill, rule, commands) {
    var m = fill.type === 'radial' && fill.matrix;
    if (m && typeof path.addPath === 'function' && typeof ctx.transform === 'function') {
      var xLengthSquared = m.a * m.a + m.b * m.b;
      var yLengthSquared = m.c * m.c + m.d * m.d;
      var determinant = m.a * m.d - m.b * m.c;
      if (determinant && Number.isFinite(determinant) &&
          (xLengthSquared !== yLengthSquared || m.a * m.c + m.b * m.d)) {
        var cached = radialFillPaths.get(path);
        var gradientPath = cached?.matrix === m ? cached.path : null;
        if (!gradientPath) {
          var a = m.d / determinant, b = -m.b / determinant;
          var c = -m.c / determinant, d = m.a / determinant;
          var e = -a * m.tx - c * m.ty, f = -b * m.tx - d * m.ty;
          if ([a, b, c, d, e, f].every(Number.isFinite)) {
            // Counter-transform the path so the gradient matrix only affects its colors.
            gradientPath = new Path2D();
            gradientPath.addPath(path, { a: a, b: b, c: c, d: d, e: e, f: f });
            radialFillPaths.set(path, { matrix: m, path: gradientPath });
          }
        }
        if (gradientPath) {
          ctx.save();
          try {
            ctx.transform(m.a, m.b, m.c, m.d, m.tx, m.ty);
            ctx.fillStyle = fillStyleFor(ctx, fill, identityMatrix());
            ctx.fill(gradientPath, rule);
          } finally { ctx.restore(); }
          return;
        }
      }
    }
    var repeatLinear = fill.type === 'linear' && (fill.spreadMode === 1 || fill.spreadMode === 2);
    var cachedStyle = repeatLinear && repeatGradientStyles.get(commands);
    var style = cachedStyle?.fill === fill ? cachedStyle.style : fillStyleFor(ctx, fill, undefined, commands);
    if (repeatLinear && cachedStyle?.fill !== fill) repeatGradientStyles.set(commands, { fill: fill, style: style });
    ctx.fillStyle = style;
    ctx.fill(path, rule);
  }

  function drawShapePaths(ctx, info, matrix, stencil) {
    var draws = info.draws || [];
    if (!draws.length) return;
    var m = matrix || identityMatrix();
    ctx.save();
    // Path coords are pixels; place matrix translate is twips
    ctx.setTransform(m.a, m.b, m.c, m.d, m.tx / 20, m.ty / 20);
    for (var i = 0; i < draws.length; i++) {
      var d = draws[i];
      if (!d || !d.path) continue;
      var path = pathFromCmds(d.path, true);
      if (d.fill) {
        // DefineShape bitmap fills call this flag smoothed in the decoder;
        // dynamic Graphics fills use smoothing.
        var smoothing = ctx.imageSmoothingEnabled;
        var bitmapSmoothing = !stencil && d.fill.type === 'bitmap' && d.fill.smoothed != null;
        if (bitmapSmoothing) {
          setTimelineBitmapSmoothing(ctx, !!d.fill.smoothed);
        }
        var rule = d.evenOdd || info.evenOdd ? 'evenodd' : 'nonzero';
        if (stencil) {
          ctx.fillStyle = '#fff';
          ctx.fill(path, rule);
        } else fillAuthoredPath(ctx, path, d.fill, rule, d.path);
        if (bitmapSmoothing) ctx.imageSmoothingEnabled = smoothing;
      }
      if (!stencil && d.stroke) {
        var strokePlan = prepareStrokeOutput(d.stroke, d.path, m, true);
        ctx.save();
        applyStrokePlanTransform(ctx, strokePlan);
        var strokeFill = strokePlan.fill;
        if (strokeFill?.type === 'bitmap' && strokeFill.smoothed != null) {
          setTimelineBitmapSmoothing(ctx, !!strokeFill.smoothed);
        }
        ctx.lineWidth = strokePlan.width;
        // Paint unequal SWF caps separately from the butt-capped centerline.
        var startCap = d.stroke.startCap;
        var endCap = d.stroke.endCap;
        ctx.lineCap = startCap == null && endCap == null ? 'round' :
          (startCap === endCap ? (startCap === 2 ? 'square' : startCap === 0 ? 'round' : 'butt') : 'butt');
        ctx.lineJoin = d.stroke.joinStyle == null || d.stroke.joinStyle === 0 ? 'round' :
          (d.stroke.joinStyle === 1 ? 'bevel' : 'miter');
        ctx.miterLimit = d.stroke.miterLimit != null ? d.stroke.miterLimit : 10;
        var needsStrokeExtent = (strokeFill?.type === 'bitmap' && !strokeFill.repeat) ||
          (strokeFill?.type === 'linear' && (strokeFill.spreadMode === 1 || strokeFill.spreadMode === 2));
        var outset = needsStrokeExtent ? strokePlan.width / 2 * Math.max(
          startCap === 2 || endCap === 2 ? Math.SQRT2 : 1,
          ctx.lineJoin === 'miter' ? ctx.miterLimit : 1) : 0;
        ctx.strokeStyle = strokeFill ? fillStyleFor(ctx, strokeFill, undefined,
          needsStrokeExtent ? strokePlan.commands : undefined, outset) : (d.stroke.color || '#000');
        ctx.stroke(strokePlan.commands === d.path ? path : pathFromCmds(strokePlan.commands));
        var caps = unequalStrokeCaps(strokePlan.commands, startCap, endCap, ctx.lineWidth / 2);
        if (caps) {
          ctx.fillStyle = ctx.strokeStyle;
          ctx.fill(caps);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  }

  ${fontOutlineScale.toString()}
  ${defineTextAdvancePixels.toString()}

  function drawStaticTextGlyphs(ctx, info, matrix) {
    var runs = info.outlineGlyphRuns || [];
    if (!canPaintOutlines(runs, CHARACTERS)) return false;
    var textMatrix = info.matrix ? mulMatrix(matrix || identityMatrix(), info.matrix) : (matrix || identityMatrix());
    for (var ri = 0; ri < runs.length; ri++) {
      var run = runs[ri], font = CHARACTERS[String(run.fontId)];
      var scale = fontOutlineScale(font, run.fontSize || info.fontSize || 12);
      var cursor = 0;
      for (var gi = 0; gi < (run.glyphs || []).length; gi++) {
        var entry = run.glyphs[gi], glyph = font.glyphs[entry.glyphIndex];
        var step = defineTextAdvancePixels(entry.advance);
        if (!glyph || !glyph.path || !glyph.path.length) {
          cursor += step;
          continue;
        }
        var glyphMatrix = mulMatrix(textMatrix, {
          a: scale, b: 0, c: 0, d: scale,
          tx: ((run.x || 0) + cursor) * 20,
          ty: (run.y || 0) * 20,
        });
        drawShapePaths(ctx, { draws: [{ path: glyph.path, fill: { type: 'solid', color: run.color || info.color || '#000' } }] }, glyphMatrix);
        cursor += step;
      }
    }
    _stubCounts.glyphText = (_stubCounts.glyphText || 0) + 1;
    return true;
  }

  function drawFallbackText(ctx, info, matrix) {
    var runs = info.fallbackGlyphRuns || info.outlineGlyphRuns;
    if (!runs || !runs.length) return false;
    var m = info.matrix ? mulMatrix(matrix, info.matrix) : matrix;
    ctx.save();
    try {
      ctx.setTransform(m.a, m.b, m.c, m.d, m.tx / 20, m.ty / 20);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      for (var ri = 0; ri < runs.length; ri++) {
        var run = runs[ri], x = run.x;
        ctx.font = run.fontSize + 'px ' + JSON.stringify(run.font || 'Arial') + ', sans-serif';
        ctx.fillStyle = run.color || info.color || '#000';
        for (var gi = 0; gi < run.glyphs.length; gi++) {
          var glyph = run.glyphs[gi];
          if (glyph.text && glyph.text.trim()) ctx.fillText(glyph.text, x, run.y);
          x += defineTextAdvancePixels(glyph.advance);
        }
      }
    } finally {
      ctx.restore();
    }
    return true;
  }

  function drawDynamicMovieClip(ctx, entry, state, stencil) {
    var draws = entry._dynamicDraws || [];
    if (!draws.length) return;
    var m = entry.matrix || identityMatrix();
    ctx.save();
    ctx.globalAlpha *= state.alpha;
    ctx.setTransform(m.a, m.b, m.c, m.d, m.tx / 20, m.ty / 20);
    for (var i = 0; i < draws.length; i++) {
      var d = draws[i];
      if (!d || !d.path || !d.path.length) continue;
      var p = pathFromCmds(d.path);
      if (d.fill) {
        var priorSmoothing = ctx.imageSmoothingEnabled;
        if (!stencil && typeof d.fill === 'object' && d.fill.type === 'bitmap' && (d.fill.smoothing != null || d.fill.smoothed != null)) {
          setTimelineBitmapSmoothing(ctx, !!(d.fill.smoothing != null ? d.fill.smoothing : d.fill.smoothed));
        }
        ctx.fillStyle = stencil ? '#fff' : (typeof d.fill === 'string' ? d.fill : fillStyleFor(ctx, d.fill));
        if (d.evenOdd) ctx.fill(p, 'evenodd');
        else ctx.fill(p);
        if (!stencil) recordTextCoverPath(ctx, m, d.fill, d.path);
        if (priorSmoothing != null) ctx.imageSmoothingEnabled = priorSmoothing;
      }
      if (!stencil && d.stroke) {
        var strokePlan = prepareStrokeOutput(d.stroke, d.path, m);
        var priorStrokeSmoothing = ctx.imageSmoothingEnabled;
        ctx.save();
        applyStrokePlanTransform(ctx, strokePlan);
        if (strokePlan.fill && strokePlan.fill.type === 'bitmap' && (strokePlan.fill.smoothing != null || strokePlan.fill.smoothed != null)) {
          setTimelineBitmapSmoothing(ctx, !!(strokePlan.fill.smoothing != null ? strokePlan.fill.smoothing : strokePlan.fill.smoothed));
        }
        ctx.strokeStyle = strokePlan.fill ? fillStyleFor(ctx, strokePlan.fill) : d.stroke.color;
        ctx.lineWidth = strokePlan.width;
        ctx.lineCap = d.stroke.startCap === 1 ? 'butt' : d.stroke.startCap === 2 ? 'square' : 'round';
        ctx.lineJoin = d.stroke.joinStyle === 1 ? 'bevel' : d.stroke.joinStyle === 2 ? 'miter' : 'round';
        ctx.miterLimit = d.stroke.miterLimit == null ? 3 : d.stroke.miterLimit;
        ctx.stroke(strokePlan.commands === d.path ? p : pathFromCmds(strokePlan.commands));
        ctx.restore();
        if (priorStrokeSmoothing != null) ctx.imageSmoothingEnabled = priorStrokeSmoothing;
      }
    }
    ctx.restore();
  }

  /** characterId → SymbolClass FQ name (from SYMBOL_CLASSES in the bundle). */
  function symbolClassNameFor(characterId) {
    if (typeof SYMBOL_CLASSES === 'undefined' || !SYMBOL_CLASSES || !SYMBOL_CLASSES.length) return null;
    var id = characterId | 0;
    for (var i = 0; i < SYMBOL_CLASSES.length; i++) {
      if (SYMBOL_CLASSES[i].id === id) return SYMBOL_CLASSES[i].name || null;
    }
    return null;
  }

  function resolveSymbolCtor(characterId) {
    var fq = symbolClassNameFor(characterId);
    if (!fq || (characterId | 0) === 0) return null;
    return resolveSymbolClass(fq);
  }

  function resolveSymbolClass(fq) {
    if (typeof ${bridge}resolveLinkedClass === 'function') {
      var C = ${call('resolveLinkedClass')}(fq);
      if (typeof C === 'function') return C;
    }
    var short = fq.split('.').pop();
    if (typeof globalThis[short] === 'function') return globalThis[short];
    return null;
  }

  function applyPlaceMatrix(clip, matrix, force) {
    if (!clip) return;
    // After scripts have moved a clip, do not clobber live x/y from PlaceObject every tick.
    if (!force && clip._swoofLiveTransform) return;
    var m = matrix || identityMatrix();
    clip.x = (m.tx || 0) / 20;
    clip.y = (m.ty || 0) / 20;
    // AVM1 scale is percentage based; AS3 and PlaceObject use unit scale.
    var scaleUnit = clip.transform && clip.transform._owner === clip ? 1 : 100;
    var sx = Math.sqrt((m.a || 0) * (m.a || 0) + (m.b || 0) * (m.b || 0));
    var sy = Math.sqrt((m.c || 0) * (m.c || 0) + (m.d || 0) * (m.d || 0));
    clip.scaleX = sx * scaleUnit;
    clip.scaleY = (m.a * m.d - m.b * m.c < 0 ? -sy : sy) * scaleUnit;
    if (sx) clip.rotation = Math.atan2(m.b || 0, m.a || 0) * 180 / Math.PI;
  }

  function syncAvm1PlaceMatrix(clip, matrix) {
    if (clip._swoofScriptDepthTransform || clip._swoofAuthoredMatrix === matrix) return;
    applyPlaceMatrix(clip, matrix, true);
    clip._swoofAuthoredMatrix = matrix;
    clip._swoofAuthoredScaleX = clip.scaleX;
    clip._swoofAuthoredScaleY = clip.scaleY;
    clip._swoofAuthoredRotation = clip.rotation;
    clip._swoofLiveTransform = false;
  }

  function syncAs3PlaceMatrix(clip, matrix) {
    var transform = clip.transform;
    if (!transform || transform._owner !== clip) {
      if (clip._swoofPlacedMatrix !== matrix || !clip._swoofBoundPlace) applyPlaceMatrix(clip, matrix);
      clip._swoofPlacedMatrix = matrix;
      clip._swoofBoundPlace = true;
      return;
    }
    var placed = clip._swoofAs3Placement;
    if (placed) {
      if (placed.scripted || placed.source === matrix) return;
      var live = transform.matrix, authored = placed.matrix;
      if (!live || live.a !== authored.a || live.b !== authored.b || live.c !== authored.c || live.d !== authored.d ||
          live.tx !== authored.tx || live.ty !== authored.ty) {
        placed.scripted = true;
        return;
      }
    }
    var m = matrix || identityMatrix();
    var local = { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx / 20, ty: m.ty / 20 };
    if (typeof transform._setMatrix === 'function') {
      // Authored components can consume placement scales as layout dimensions.
      transform._setMatrix(local, true);
      local = transform.matrix?.clone() || local;
    } else transform.matrix = local;
    clip._swoofAs3Placement = { source: matrix, matrix: local, scripted: false };
  }

  /** Write scripted clip transforms back into the PlaceObject matrix used for painting. */
  function writeBackClipMatrix(entry, clip) {
    if (!entry || !clip) return;
    var as3 = as3PlacementMatrix(clip);
    if (clip._swoofAs3Placement) { if (as3) entry.matrix = as3; return; }
    var rot = ((+clip.rotation || 0) * Math.PI) / 180;
    var scaleUnit = clip.transform && clip.transform._owner === clip ? 1 : 100;
    var sx = clip.scaleX == null ? 1 : Number(clip.scaleX) / scaleUnit;
    var sy = clip.scaleY == null ? 1 : Number(clip.scaleY) / scaleUnit;
    // Detect live transforms: any script write sets _swoofLiveTransform via Proxy set — also
    // treat deviation from the place matrix as live.
    var m = entry.matrix || identityMatrix();
    var px = (m.tx || 0) / 20, py = (m.ty || 0) / 20;
    if (!clip._swoofLiveTransform) {
      if (Math.abs((+clip.x || 0) - px) > 0.01 || Math.abs((+clip.y || 0) - py) > 0.01) {
        clip._swoofLiveTransform = true;
      }
    }
    if (!clip._swoofLiveTransform && clip._swoofDisplayDepth == null) return;
    var cos = Math.cos(rot), sin = Math.sin(rot);
    entry.matrix = {
      a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy,
      tx: (+clip.x || 0) * 20, ty: (+clip.y || 0) * 20
    };
  }

  function makePlainClip(info, indexedLeafPlace) {
    var builtins = (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.builtins) || {};
    if (indexedLeafPlace && info?.type === 'shape' && builtins.Shape) return new builtins.Shape();
    if (indexedLeafPlace && info?.type === 'bitmap' && builtins.Bitmap) return new builtins.Bitmap();
    if (info && info.type === 'text') {
      if (info.kind === 'edit' && builtins.TextField) {
        var field = new builtins.TextField();
        field._swoofAuthoredText = true;
        field.type = info.editable ? 'input' : 'dynamic';
        field.width = info.bounds?.w ?? field.width;
        field.height = info.bounds?.h ?? field.height;
        __swoof_swflib.bindTextFieldSize?.(field);
        __swoof_swflib.applyCsmTextSettings?.(field, info.csmTextSettings);
        field.selectable = info.selectable !== false;
        field.multiline = Boolean(info.multiline);
        field.wordWrap = Boolean(info.wordWrap);
        field.border = Boolean(info.border);
        field.maxChars = info.maxLength ?? 0;
        field.displayAsPassword = Boolean(info.password);
        Object.assign(field.defaultTextFormat, {
          font: info.font ?? null,
          size: info.fontSize ?? null,
          align: info.align ?? null,
          leftMargin: info.leftMargin ?? null,
          rightMargin: info.rightMargin ?? null,
          indent: info.indent ?? null,
          leading: info.leading ?? null,
        });
        if (info.color != null) field.textColor = info.color;
        if (info.html) field.htmlText = info.text || '';
        else field.text = info.text || '';
        return field;
      }
      return {
        visible: true, alpha: 1, x: 0, y: 0, z: 0,
        scaleX: 1, scaleY: 1, rotation: 0, rotationZ: 0,
        text: info.html ? undefined : info.text, htmlText: undefined,
        selectable: false,
        parent: null,
        gotoAndStop: function () {},
        gotoAndPlay: function () {},
        play: function () {},
        stop: function () {}
      };
    }
    // Prefer MovieClip (has play/gotoAndStop) over bare Sprite.
    var McCtor = (typeof ${bridge}MovieClip !== 'undefined' && ${bridge}MovieClip) || builtins.MovieClip || null;
    var SpriteCtor = (typeof ${bridge}Sprite !== 'undefined' && ${bridge}Sprite) || builtins.Sprite || null;
    if (McCtor) return new McCtor();
    if (SpriteCtor) return new SpriteCtor();
    return {
      visible: true, alpha: 1, x: 0, y: 0, z: 0,
      scaleX: 1, scaleY: 1, rotation: 0, rotationZ: 0,
      parent: null,
      gotoAndStop: function () {},
      gotoAndPlay: function () {},
      play: function () {},
      stop: function () {}
    };
  }

  var nextStandaloneArtworkId = 0;
  var standalonePointerArtwork = new WeakMap();
  function authoredPointInArtwork(clip, x, y, fillsOnly, acceptsClip) {
    var origin = clip.localToGlobal({ x: 0, y: 0 });
    var ex = clip.localToGlobal({ x: 1, y: 0 }), ey = clip.localToGlobal({ x: 0, y: 1 });
    var matrix = { a: ex.x - origin.x, b: ex.y - origin.y, c: ey.x - origin.x, d: ey.y - origin.y,
      tx: origin.x * 20, ty: origin.y * 20 };
    return hitTestButtonGeometry(CHARACTERS, clip._swoofCharacterId, matrix, x, y, spritePlay,
      0, clip, fillsOnly, acceptsClip, undefined, timelineBitmapHit);
  }
  var authoredMaskSource = {
    bounds: function (clip, mode) {
      return authoredSpriteBounds(clip._swoofCharacterId, clip, 0, undefined, undefined, mode);
    },
    isBitmap: function (clip) {
      return !!clip._swoofLoadedImage || CHARACTERS[clip._swoofCharacterId]?.type === 'bitmap';
    },
    paint: function (ctx, clip) {
      var m = ctx.getTransform();
      drawCharacter(ctx, clip._swoofCharacterId, { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.e * 20, ty: m.f * 20 },
        0, '', { ratio: clip._swoofMaskRatio }, null, clip, null, null, true);
    },
    paintStandalone: function (ctx, clip, localScale) {
      var m = ctx.getTransform();
      var path = 'programmatic:' + clip._swoofStandaloneArtworkId;
      var foreignTimeline = spritePlaybackClock(clip) !== timeline;
      var firstItem = _overlayItems.length;
      drawCharacter(ctx, clip._swoofCharacterId, { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.e * 20, ty: m.f * 20 },
        0, clip.name || '', null, path, clip, null, null, false, localScale);
      if (foreignTimeline) {
        // The host canvas needs this branch's picks without using the library's document overlay list.
        var buttons = _overlayItems.splice(firstItem).filter(function (item) { return item.kind === 'button'; });
        standalonePointerArtwork.set(clip, { matrix: m, buttons: buttons });
      } else standalonePointerArtwork.delete(clip);
    },
    pickStandalonePointer: function (clip, x, y, touch, secondary) {
      var paint = standalonePointerArtwork.get(clip);
      if (!paint?.buttons.length) return null;
      var stagePoint = { x: x, y: y };
      var point = clip.globalToLocal(stagePoint);
      var m = paint.matrix;
      var item = pickButtonItems(paint.buttons, m.a * point.x + m.c * point.y + m.e,
        m.b * point.x + m.d * point.y + m.f, touch, stagePoint, clip, secondary);
      return item ? { target: item.clip, timeline: timeline } : null;
    },
    contains: function (clip, x, y) {
      return authoredPointInArtwork(clip, x, y, true);
    },
    hitArtwork: function (clip, x, y) {
      var info = CHARACTERS[clip._swoofCharacterId];
      return (info?.type === 'shape' || info?.type === 'sprite') &&
        authoredPointInArtwork(clip, x, y, false, timelinePointerPassesMasks);
    },
    hitButton: function (clip, x, y, shapeFlag) {
      var id = clip._swoofCharacterId;
      if (CHARACTERS[id]?.type !== 'button') return undefined;
      if (shapeFlag) return authoredPointInArtwork(clip, x, y, false);
      var bounds = authoredSpriteBounds(id, clip, 0, 'hit');
      if (!bounds) return false;
      var p = clip.globalToLocal({ x: x, y: y });
      return p.x >= bounds.x && p.y >= bounds.y && p.x < bounds.x + bounds.w && p.y < bounds.y + bounds.h;
    },
  };

  var constructingSpritePlace = null;
  function seedPlacedBitmapData(bitmapData, image) {
    if (!image) return;
    var ctx = bitmapData._ctx;
    if (ctx) {
      ctx.clearRect(0, 0, bitmapData.width, bitmapData.height);
      ctx.drawImage(image, 0, 0);
    } else bitmapData._img = image;
  }

  function createInstanceForPlace(entry, parent, indexedLeafPlace) {
    var characterId = entry.characterId, name = entry.name || '';
    var avm1 = typeof ${bridge}createMovieClip === 'function';
    var constructedWithPlacementName = false;
    var info = CHARACTERS[String(characterId)];
    var clip = null;
    // AVM1 timeline methods live on the MovieClip proxy.
    if (typeof ${bridge}_ensureNamedClip === 'function' && (name || info?.kind === 'edit' || info?.editable)) {
      try { clip = ${call('_ensureNamedClip')}(name, characterId, parent, true); } catch (_) { clip = null; }
    } else if (avm1) {
      try {
        clip = ${call('createMovieClip')}(name || '');
        if (characterId != null) {
          clip._swoofSpriteId = characterId | 0;
          if (info && info.frames && info.frames.length) {
            clip.totalFrames = info.frames.length;
            clip.framesLoaded = info.frames.length;
          }
          if (typeof ensureSpritePlay === 'function') {
            ensureSpritePlay(characterId | 0, clip.totalFrames | 0);
          }
        }
      } catch (_) { clip = null; }
    }
    if (!clip) {
      var Ctor = resolveSymbolCtor(characterId);
      if (Ctor) {
        var builtins = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.builtins;
        var bitmapDataType = entry.hasImage && info?.type === 'bitmap' && builtins?.BitmapData;
        var image = bitmapDataType && loaded[info.assetId ?? characterId];
        var previousPlace = constructingSpritePlace;
        var place = constructingSpritePlace = {
          ctor: Ctor, parent: parent, instance: null, bitmapDataType: bitmapDataType, image: image,
          name: name, nameTag: entry.nameTag,
        };
        try {
          clip = new Ctor();
          if (bitmapDataType && clip instanceof bitmapDataType) {
            if (place.instance !== clip) seedPlacedBitmapData(clip, image);
            clip = new builtins.Bitmap(clip);
            clip._swoofHasImage = true;
          }
          constructedWithPlacementName = place.instance === clip;
        } catch (err) {
          if (typeof console !== 'undefined') console.warn('swoof: symbol constructor', symbolClassNameFor(characterId), err);
        } finally {
          constructingSpritePlace = previousPlace;
        }
      }
    }
    var plainPlacement = !clip;
    if (plainPlacement) clip = makePlainClip(info, indexedLeafPlace);
    // Keep the SWF character id and frame count on generic swflib MovieClips
    // too; their placeholder gotoAndStop methods otherwise hide the local
    // sprite playhead and named children on nonzero frames never get bound.
    if (characterId != null) {
      clip._swoofSpriteId = characterId | 0;
      if (info && info.frames && info.frames.length) {
        clip.totalFrames = info.frames.length;
        clip.framesLoaded = info.frames.length;
        if (typeof ensureSpritePlay === 'function') ensureSpritePlay(characterId | 0, info.frames.length);
      }
    }
    if (avm1) {
      clip._swoofAuthoredAttached = true;
      if (info?.type === 'sprite') {
        clip._swoofTimelinePlayhead = { frame: 0, playing: true, len: clip.totalFrames };
        if (typeof ${bridge}_avm1PrepareAuthoredClass === 'function') ${call('_avm1PrepareAuthoredClass')}(clip, characterId);
      }
    } else if (!clip._swoofHasImage && !indexedLeafPlace) attachTimelineMethods(clip, characterId);
    clip._swoofNamed = true;
    if (name && !constructedWithPlacementName) clip[authoredInstanceNameKey(clip, avm1)] = name;
    clip._swoofCharacterId = characterId;
    if (!avm1 && typeof clip.localToGlobal === 'function' &&
        typeof __swoof_swflib !== 'undefined') {
      __swoof_swflib.registerAuthoredMaskSource?.(clip, authoredMaskSource);
      if (plainPlacement && info?.type === 'sprite') syncAuthoredSpriteSizing(clip, characterId);
    }
    if (clip.visible == null) clip.visible = true;
    if (clip.alpha == null || clip.alpha === undefined) clip.alpha = 1;
    if (clip.rotationZ == null) clip.rotationZ = 0;
    if (info && info.type === 'text' && !info.html) {
      if (clip.text == null) clip.text = info.text || '';
      if (clip.htmlText == null) clip.htmlText = clip.text || '';
    }
    if (info?.outlineFontId && clip.defaultTextFormat) {
      clip.embedFonts = true;
      clip._swoofEmbeddedFont = CHARACTERS[info.outlineFontId];
      clip._swoofEmbeddedFontDefinitions = CHARACTERS;
    } else if (info?.kind === 'edit' && clip.defaultTextFormat) {
      if (info.bold && clip.defaultTextFormat.bold == null) clip.defaultTextFormat.bold = true;
      if (info.italic && clip.defaultTextFormat.italic == null) clip.defaultTextFormat.italic = true;
    }
    if (info?.studioControl && globalThis.swoofStudioControls) {
      var item = { clip: clip, owner: parent, characterId: characterId, info: { variableName: info.studioControl.variable } };
      globalThis.swoofStudioControls.install(clip, info.studioControl, name, parent,
        function (type) { fireButtonActions(item, type); },
        function () { return textVariableBinding(item, globalThis.__swoof || { root: parent }); },
        function (path) { return loaded[info.studioControl.assets[path]]?.src; });
    }
    if (indexedLeafPlace) seedIndexedLeafArtwork(clip, info, characterId, entry.ratio);
    return clip;
  }

  function seedIndexedLeafArtwork(clip, info, characterId, ratio) {
    clip._swoofAuthoredLeaf = true;
    if (info?.type === 'shape' && clip.graphics) {
      if (info.morph) {
        clip._swoofMorphLeaf = true;
        if (clip._swoofSeededRatio === ratio) return;
        clip._swoofSeededRatio = ratio;
      } else if (clip._swoofSeededArtwork) return;
      clip._swoofSeededArtwork = true;
      var graphics = clip.graphics;
      graphics.clear();
      var draws = info.morph ? morphDrawsFor(info, ratio) : (info.draws || []);
      for (var i = 0; i < draws.length; i++) appendIndexedShapeDraw(graphics, draws[i]);
    } else if (info?.type === 'bitmap') {
      var data = indexedBitmapData(info, characterId);
      if (data) {
        clip.bitmapData = data;
        seedPlacedBitmapData(clip.bitmapData, typeof loaded !== 'undefined' ? loaded[info.assetId ?? characterId] : null);
      }
    }
  }

  function authoredColorValue(color) {
    if (typeof color === 'number' && Number.isFinite(color)) return { color: color >>> 0, alpha: 1 };
    var match = String(color || '').match(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/);
    if (!match) return { color: 0, alpha: 1 };
    var hex = match[1];
    if (hex.length === 8) return { color: parseInt(hex.slice(2), 16), alpha: parseInt(hex.slice(0, 2), 16) / 255 };
    return { color: parseInt(hex, 16), alpha: 1 };
  }

  function indexedBitmapData(info, characterId) {
    var bitmapType = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.builtins?.BitmapData;
    var image = typeof loaded !== 'undefined' ? loaded[info?.assetId ?? characterId] : null;
    var width = info?.width || image?.width || 0;
    var height = info?.height || image?.height || 0;
    return bitmapType && width > 0 && height > 0 ? new bitmapType(width, height, true, 0) : null;
  }

  function indexedFillDescriptor(fill) {
    if (!fill) return null;
    if (fill.type === 'solid') {
      var solid = authoredColorValue(fill.color);
      return { solid: true, color: solid.color, alpha: fill.alpha ?? solid.alpha };
    }
    if (fill.type === 'linear' || fill.type === 'radial') {
      var colors = [], alphas = [], ratios = [];
      for (var stop of fill.stops || []) {
        var value = authoredColorValue(stop.color);
        colors.push(value.color);
        alphas.push(stop.alpha ?? value.alpha);
        ratios.push(stop.ratio);
      }
      return {
        gradientType: fill.type, colors: colors, alphas: alphas, ratios: ratios, matrix: fill.matrix || null,
        spreadMethod: fill.spreadMode === 1 ? 'reflect' : fill.spreadMode === 2 ? 'repeat' : 'pad',
        interpolationMethod: fill.interpolationMode === 1 ? 'linearRGB' : 'rgb', focalPointRatio: fill.focal || 0,
      };
    }
    if (fill.type === 'bitmap') {
      var source = CHARACTERS[String(fill.bitmapId)];
      var data = indexedBitmapData(source, fill.bitmapId);
      var image = typeof loaded !== 'undefined' ? loaded[source?.assetId ?? fill.bitmapId] : null;
      if (data) seedPlacedBitmapData(data, image);
      return {
        bitmap: data, bitmapId: fill.bitmapId, matrix: fill.matrix || null,
        repeat: fill.repeat !== false, smooth: !!fill.smoothed,
      };
    }
    return null;
  }

  function appendIndexedShapeDraw(graphics, draw) {
    if (!draw?.path) return;
    var fill = indexedFillDescriptor(draw.fill);
    var stroke = draw.stroke;
    var strokeFill = stroke?.fill ? indexedFillDescriptor(stroke.fill) : null;
    if (draw.fill && !fill) return;
    if (fill?.gradientType) {
      graphics.beginGradientFill(fill.gradientType, fill.colors, fill.alphas, fill.ratios, fill.matrix,
        fill.spreadMethod, fill.interpolationMethod, fill.focalPointRatio);
    } else if (fill?.bitmap || fill?.bitmapId != null) {
      if (fill.bitmap) graphics.beginBitmapFill(fill.bitmap, fill.matrix, fill.repeat, fill.smooth);
      else graphics._cmds.push({ op: 'fill', fill: fill });
    } else if (fill?.solid) graphics.beginFill(fill.color, fill.alpha);
    if (stroke) {
      var strokeColor = strokeFill?.solid ? strokeFill.color : (stroke.color ?? 0);
      graphics.lineStyle(stroke.width ?? stroke.thickness ?? 1, strokeColor, strokeFill?.solid ? strokeFill.alpha : stroke.alpha);
      if (strokeFill && !strokeFill.solid) graphics._cmds[graphics._cmds.length - 1].line.fill = strokeFill;
    }
    for (var c = 0; c < draw.path.length; c++) {
      var cmd = draw.path[c];
      var op = cmd && cmd[0];
      if (op === 'M') graphics.moveTo(cmd[1], cmd[2]);
      else if (op === 'L') graphics.lineTo(cmd[1], cmd[2]);
      else if (op === 'Q') graphics.curveTo(cmd[1], cmd[2], cmd[3], cmd[4]);
      else if (op === 'C') graphics.cubicCurveTo(cmd[1], cmd[2], cmd[3], cmd[4], cmd[5], cmd[6]);
      else if (op === 'Z') graphics._cmds.push({ op: 'Z' });
    }
    if (fill) graphics.endFill();
  }

  function attachAuthoredChild(parent, child, avm1, indexedOrder, materializingIndexed) {
    // A retained placement does not undo a script's removal from the live list.
    if (authoredPlacementDetached(child, parent)) return;
    if (!avm1) child._swoofAs3TimelineAttached = true;
    if (child.parent === parent) return;
    if (Array.isArray(parent._children) && typeof parent.addChild === 'function') {
      child.stage = null;
      child.loaderInfo = parent.loaderInfo;
      var index = -1;
      if (indexedOrder) {
        var position = indexedOrder.indexOf(child._swoofDepth);
        for (var i = position + 1; position >= 0 && i < indexedOrder.length; i++) {
          var entry = indexedOrder[i];
          var sibling = typeof entry === 'number'
            ? parent._swoofRootChildren?.[entry] ?? parent._swoofSpriteChildren?.[parent._swoofSpriteId + ':' + entry]
            : entry;
          index = parent._children.indexOf(sibling);
          if (index >= 0) break;
        }
        if (index < 0) index = parent._children.length;
        if (materializingIndexed) {
          // This placement was already in the display list before its wrapper existed.
          child.parent = parent;
          parent._children.splice(index, 0, child);
        } else parent.addChildAt(child, index);
        return;
      }
      if (!avm1 && typeof parent.addChildAt === 'function') {
        // Authoring depths determine where a new placement joins the existing list.
        for (var i = parent._children.length - 1; i >= 0; i--) {
          var sibling = parent._children[i];
          var depth = sibling._swoofDepth;
          if (parent._swoofRootChildren?.[depth] !== sibling &&
              parent._swoofSpriteChildren?.[parent._swoofSpriteId + ':' + depth] !== sibling) continue;
          if (depth <= child._swoofDepth) break;
          index = i;
        }
      }
      if (index >= 0) parent.addChildAt(child, index);
      else parent.addChild(child);
    } else {
      child.parent = parent;
    }
  }

  function matchesAuthoredPlacement(clip, entry) {
    return clip && entry && clip._swoofCharacterId === entry.characterId &&
      clip._swoofPlacementBirthFrame === entry.birthFrame;
  }

  function authoredInstanceNameKey(clip, avm1) {
    return avm1 && '_name' in clip ? '_name' : 'name';
  }

  function authoredPlacementName(clip, avm1) {
    return avm1 ? clip[authoredInstanceNameKey(clip, avm1)] : clip._swoofPlacementName ?? clip.name;
  }

  function syncPlacementName(owner, clip, entry, avm1) {
    // Rebuilding the same placement must preserve a later scripted rename.
    if (clip._swoofPlacementNameTag === entry.nameTag) return;
    clip._swoofPlacementNameTag = entry.nameTag;
    var name = entry.name || '';
    var previous = authoredPlacementName(clip, avm1);
    clip._swoofPlacementName = name;
    if (previous !== name) {
      if (previous && Object.prototype.hasOwnProperty.call(owner, previous) && owner[previous] === clip) {
        if (avm1) delete owner[previous];
        else owner[previous] = null;
      }
    }
    var nameKey = authoredInstanceNameKey(clip, avm1);
    if (clip[nameKey] !== name) clip[nameKey] = name;
    if (name && owner[name] !== clip) owner[name] = clip;
  }

  function frameLabelsFor(frames, offset, count) {
    var FrameLabel = typeof ${bridge}createMovieClip !== 'function' && typeof __swoof_swflib !== 'undefined' &&
      __swoof_swflib.builtins?.FrameLabel;
    var labels = [];
    var end = Math.min(frames.length, offset + count);
    for (var i = offset; i < end; i++) {
      var entry = frames[i];
      if (!entry?.label) continue;
      for (var name of entry.labels || [entry.label]) {
        var frame = i - offset + 1;
        labels.push(FrameLabel ? new FrameLabel(name, frame) : { name: name, frame: frame });
      }
    }
    return labels;
  }

  /** Wire play/stop/goto* onto authored clips. */
  function attachTimelineMethods(clip, characterId) {
    if (!clip) return clip;
    var id = characterId != null ? (characterId | 0) : (clip._swoofSpriteId | 0);
    if (id && clip._swoofSpriteId == null) clip._swoofSpriteId = id;
    // Root/document clips are host-driven; every library sprite needs the
    // local playhead even if swflib supplied placeholder MovieClip methods.
    if (clip._swoofHostTimeline) return clip;
    var movieClipClass = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.builtins.MovieClip;
    var info = CHARACTERS[String(id)];
    if (movieClipClass && clip instanceof movieClipClass && info && info.type === 'sprite') {
      var frames = info.frames || [];
      var head = clip._swoofTimelinePlayhead;
      if (!head) {
        head = clip._swoofTimelinePlayhead = { frame: 0, playing: clip._playing !== false, len: Math.max(1, frames.length) };
        clip._swoofCurrentLabels = frameLabelsFor(frames, 0, frames.length);
      }
      function gotoFrame(frame, playing) {
        var target = head.frame;
        if (typeof frame === 'string') {
          var index = frames.findIndex(function (candidate) { return frameHasLabel(candidate, frame); });
          if (index >= 0) target = index;
        } else {
          target = Math.max(0, Math.min(head.len - 1, (frame | 0) - 1));
        }
        if (target !== head.frame) clip._swoofLastEnteredFrame = undefined;
        head.frame = target;
        head.playing = clip._playing = playing;
        syncLinkedSpriteFrame(clip, true);
      }
      clip._swoofLocalTimeline = {
        play: function () { head.playing = true; },
        stop: function () { head.playing = false; },
        advance: function (clock) {
          // The displaying movie supplies the cadence, this closure owns the artwork and scripts.
          var enteredThisTick = head.startedClock === clock && head.startedTick === clock._ticks;
          if (head.playing && head.len > 1 && !enteredThisTick && clip._swoofLastEnteredFrame != null) {
            head.frame = (head.frame + 1) % head.len;
          }
          syncLinkedSpriteFrame(clip, false, clock);
        },
        gotoAndPlay: function (frame) { gotoFrame(frame, true); },
        gotoAndStop: function (frame) { gotoFrame(frame, false); },
        gotoButtonState: function (label) {
          var index = frames.findIndex(function (frame) { return frameHasLabel(frame, label); });
          if (index >= 0 && (head.frame !== index || head.playing)) gotoFrame(index + 1, false);
        },
        nextFrame: function () { gotoFrame(head.frame + 2, false); },
        prevFrame: function () { gotoFrame(head.frame, false); },
      };
      return clip;
    }
    {
      clip.gotoAndPlay = function (f) {
        var s = (typeof ${bridge}_spriteHead === 'function') ? ${call('_spriteHead')}(this) : null;
        if (!s && typeof ensureSpritePlay === 'function') {
          var info = CHARACTERS[String(this._swoofSpriteId)];
          var len = (info && info.frames && info.frames.length) || (this.totalFrames | 0) || 1;
          s = ensureSpritePlay(this._swoofSpriteId | 0, len);
        }
        if (!s) return;
        if (typeof ${bridge}_resolveClipFrame === 'function') s.frame = ${call('_resolveClipFrame')}(this, f);
        else s.frame = Math.max(0, (f | 0) - 1);
        s.playing = true;
        this.currentFrame = (s.frame | 0) + 1;
        syncSpriteChildren(this, this._swoofSpriteId | 0, 0);
        if (typeof runSpriteFrameScripts === 'function') {
          try { runSpriteFrameScripts(this._swoofSpriteId, s.frame | 0); } catch (_) {}
        }
      };
    }
    {
      clip.gotoAndStop = function (f) {
        var s = (typeof ${bridge}_spriteHead === 'function') ? ${call('_spriteHead')}(this) : null;
        if (!s && typeof ensureSpritePlay === 'function') {
          var info = CHARACTERS[String(this._swoofSpriteId)];
          var len = (info && info.frames && info.frames.length) || (this.totalFrames | 0) || 1;
          s = ensureSpritePlay(this._swoofSpriteId | 0, len);
        }
        if (!s) return;
        if (typeof ${bridge}_resolveClipFrame === 'function') s.frame = ${call('_resolveClipFrame')}(this, f);
        else s.frame = Math.max(0, (f | 0) - 1);
        s.playing = false;
        this.currentFrame = (s.frame | 0) + 1;
        syncSpriteChildren(this, this._swoofSpriteId | 0, 0);
        if (typeof runSpriteFrameScripts === 'function') {
          try { runSpriteFrameScripts(this._swoofSpriteId, s.frame | 0); } catch (_) {}
        }
      };
    }
    {
      clip.play = function () {
        var s = (typeof ${bridge}_spriteHead === 'function') ? ${call('_spriteHead')}(this) : null;
        if (!s && typeof ensureSpritePlay === 'function' && this._swoofSpriteId != null) {
          s = ensureSpritePlay(this._swoofSpriteId | 0, this.totalFrames | 0 || 1);
        }
        if (s) s.playing = true;
      };
    }
    {
      clip.stop = function () {
        var s = (typeof ${bridge}_spriteHead === 'function') ? ${call('_spriteHead')}(this) : null;
        if (!s && typeof ensureSpritePlay === 'function' && this._swoofSpriteId != null) {
          s = ensureSpritePlay(this._swoofSpriteId | 0, this.totalFrames | 0 || 1);
        }
        if (s) s.playing = false;
      };
    }
    return clip;
  }

  function spritePlaybackClock(clip) {
    for (var owner = clip.parent; owner; owner = owner.parent) {
      if (owner._swoofHostTimeline && owner._swoofTimeline) return owner._swoofTimeline;
    }
    return timeline;
  }

  function syncLinkedSpriteFrame(clip, explicitSeek, clock, constructOnly) {
    var id = clip._swoofSpriteId;
    var head = clip._swoofTimelinePlayhead;
    if (!head || clip._swoofLastEnteredFrame === head.frame || (clip._swoofScriptDepth | 0) >= 32) return;
    var fi = head.frame;
    clip.currentFrame = fi + 1;
    var frames = CHARACTERS[String(id)].frames;
    clip.currentFrameLabel = frames[fi] && frames[fi].label || null;
    clip.currentLabel = clip.currentFrameLabel;
    for (var i = fi - 1; i >= 0 && !clip.currentLabel; i--) clip.currentLabel = frames[i] && frames[i].label || null;
    var onStage = clip.stage && as3DocumentReady();
    if (!onStage && !explicitSeek) return;
    if (head.startedTick == null) {
      head.startedClock = clock || spritePlaybackClock(clip);
      head.startedTick = head.startedClock._ticks;
    }
    clip._swoofLastEnteredFrame = fi;
    clip._swoofScriptDepth = (clip._swoofScriptDepth | 0) + 1;
    try {
      // A caller can draw a sought frame offstage after its children and scripts are ready.
      syncSpriteChildren(clip, id, 0);
      if (pendingAuthoredSpriteSizing.has(clip)) syncAuthoredSpriteSizing(clip, id);
      clip._swoofEnteredOnStage = !!onStage;
      // Explicit seeks enter the frame offstage the same way as staged pulses, including StartSound.
      clip._swoofFrameSoundReady = !!(onStage || explicitSeek);
      __swoof_swflib.dispatchOffstageFrameConstructed?.(clip);
      if (head.frame !== fi) return;
      // The whole constructed tree hears frameConstructed before any of its scripts.
      constructPlacedChildren(clip, clock);
      if (constructOnly) {
        if (head.frame === fi) clip._swoofPendingScriptFrame = fi;
        return;
      }
      if (head.frame !== fi) return;
      if (clip._swoofFrameSoundReady) playFrameSounds(frames[fi]);
      runAs3FrameScripts(clip, fi);
      runPlacedSpriteFrames(clip);
    } finally {
      clip._swoofScriptDepth--;
    }
  }

  function placementKeyDepth(key) {
    var n = Number(String(key).slice(String(key).lastIndexOf(':') + 1));
    return Number.isFinite(n) ? n : 0;
  }

  function constructPlacedChildren(parent, clock) {
    if (!parent || typeof ${bridge}createMovieClip === 'function') return;
    var placed = parent._swoofSpriteId != null ? parent._swoofSpriteChildren : parent._swoofRootChildren;
    if (!placed) return;
    var keys = Object.keys(placed).sort(function (a, b) { return placementKeyDepth(a) - placementKeyDepth(b); });
    for (var i = 0; i < keys.length; i++) {
      var clip = placed[keys[i]];
      if (!clip || clip.parent !== parent || !clip._swoofLocalTimeline) continue;
      syncLinkedSpriteFrame(clip, !!parent._swoofFrameSoundReady, clock, true);
    }
  }

  function runPlacedSpriteFrames(parent) {
    if (!parent || typeof ${bridge}createMovieClip === 'function') return;
    var placed = parent._swoofSpriteId != null ? parent._swoofSpriteChildren : parent._swoofRootChildren;
    if (!placed) return;
    var keys = Object.keys(placed).sort(function (a, b) { return placementKeyDepth(a) - placementKeyDepth(b); });
    for (var i = 0; i < keys.length; i++) {
      var clip = placed[keys[i]];
      if (!clip || clip.parent !== parent) continue;
      var pending = clip._swoofPendingScriptFrame;
      if (pending != null) {
        clip._swoofPendingScriptFrame = null;
        var pendingHead = clip._swoofTimelinePlayhead;
        if (pendingHead && pendingHead.frame === pending) {
          var pendingFrames = CHARACTERS[String(clip._swoofSpriteId)].frames;
          if (clip._swoofFrameSoundReady) playFrameSounds(pendingFrames[pending]);
          try { runAs3FrameScripts(clip, pending); } catch (_) {}
        }
        runPlacedSpriteFrames(clip);
        continue;
      }
      if (clip._swoofLocalTimeline) syncLinkedSpriteFrame(clip);
      else if (as3DocumentReady() && clip.stage != null && !clip._swoofFrame0ScriptRun) {
        clip._swoofFrame0ScriptRun = true;
        try { runAs3FrameScripts(clip, 0); } catch (_) {}
      }
    }
  }

  var spritePlacementInstances = new WeakMap();
  var indexedSpriteParents = new WeakSet();
  var indexedRootParents = new WeakSet();
  // Animate each placement independently and keep wrappers for scriptable descendants.
  function spriteNeedsPlacementInstance(info) {
    if (info?.type !== 'sprite') return false;
    var known = spritePlacementInstances.get(info);
    if (known !== undefined) return known;
    var pending = [info], visited = new Set();
    while (pending.length) {
      var sprite = pending.pop();
      if (visited.has(sprite) || spritePlacementInstances.get(sprite) === false) continue;
      if (sprite.frames?.length > 1 || spritePlacementInstances.get(sprite) === true) {
        spritePlacementInstances.set(info, true);
        return true;
      }
      visited.add(sprite);
      for (var frame of sprite.frames || []) for (var place of frame.places || []) {
        var id = place.characterId;
        if (place.name || place.tabIndex != null || (id && symbolClassNameFor(id))) {
          spritePlacementInstances.set(info, true);
          return true;
        }
        var child = CHARACTERS[String(id)];
        if (child?.type === 'sprite') pending.push(child);
      }
    }
    for (var sprite of visited) spritePlacementInstances.set(sprite, false);
    return false;
  }

  function collectSpriteChildren(parentClip, characterId, nest, children) {
    if (nest > 12) return;
    var info = CHARACTERS[String(characterId)];
    if (!info || info.type !== 'sprite' || !info.frames || !info.frames.length) return;
    var head = (parentClip._swoofSpriteId === characterId &&
      (parentClip._swoofTimelinePlayhead || parentClip._swoofClonePlayhead)) || spritePlay[String(characterId)];
    var fi = head ? (head.frame | 0) : 0;
    var placements = spritePlacementsAtFrame(info.frames, fi);
    var avm1 = typeof ${bridge}createMovieClip === 'function';
    for (var depth of sortedDepths(placements)) {
      var p = placements[depth];
      if (p.characterId == null) continue;
      var childInfo = CHARACTERS[String(p.characterId)];
      var linked = symbolClassNameFor(p.characterId);
      var key = characterId + ':' + p.depth;
      var eager = p.name || matchesAuthoredPlacement(parentClip._swoofSpriteChildren?.[key], p) ||
          indexedInteractivePlace(p, childInfo) ||
          (avm1 && (childInfo?.type === 'sprite' || childInfo?.type === 'text' || childInfo?.type === 'button')) ||
          (linked && (p.characterId | 0) !== 0) || (!avm1 && spriteNeedsPlacementInstance(childInfo));
      var indexedOnly = !eager && indexedSpriteParents.has(parentClip) &&
        (childInfo?.type === 'sprite' || indexedLeaf(childInfo));
      if (eager || indexedOnly) {
        children[key] = { placement: p, info: childInfo, nest: nest, indexedOnly: indexedOnly };
      }
    }
    return placements;
  }

  function indexedAuthoredPaintOrder(parent, depths, clipAt) {
    var order = mixedChildOrder(depths, parent, clipAt).map(function (entry) {
      return entry.scriptChild || entry;
    });
    var represented = new Set(order.map(function (entry) {
      return typeof entry === 'number' ? clipAt(entry) : entry;
    }));
    for (var child of parent._children) if (!represented.has(child)) order.push(child);
    return order;
  }

  function indexedSpritePaintOrder(parent, id, placements) {
    return indexedAuthoredPaintOrder(parent, sortedDepths(placements), function (depth) {
      return authoredClipForDraw(parent, id, depth, placements[depth]);
    });
  }

  /** Reconcile authored children before an ActionScript frame script can read them. */
  function syncSpriteChildren(parentClip, characterId, nest, materializingIndexed) {
    if (!parentClip || nest > 12) return;
    var avm1 = typeof ${bridge}createMovieClip === 'function';
    var head = parentClip._swoofTimelinePlayhead || parentClip._swoofClonePlayhead;
    if (avm1 && head) {
      if (parentClip._swoofSyncedFrame === head.frame) return;
      parentClip._swoofSyncedFrame = head.frame;
    }
    var children = Object.create(null);
    var placements = collectSpriteChildren(parentClip, characterId, nest, children);
    var placed = parentClip._swoofSpriteChildren || (parentClip._swoofSpriteChildren = Object.create(null));
    var retainedAliases = null;
    var indexedOrder = indexedSpriteParents.has(parentClip) &&
      Object.values(children).some(function (item) { return item.indexedOnly; })
      ? indexedSpritePaintOrder(parentClip, characterId, placements) : null;
    var depthKeys = Object.keys(placed);
    for (var childKey in children) if (depthKeys.indexOf(childKey) < 0) depthKeys.push(childKey);
    depthKeys.sort(function (a, b) { return placementKeyDepth(a) - placementKeyDepth(b); });
    for (var ki = 0; ki < depthKeys.length; ki++) {
      var key = depthKeys[ki];
      if (!materializingIndexed) {
        var oldClip = placed[key], current = children[key] && children[key].placement;
        if (oldClip && !matchesAuthoredPlacement(oldClip, current)) {
          delete placed[key];
          oldClip._swoofTimelineBitmapEffects = false;
          if (!(avm1 && typeof ${bridge}_avm1RetainSwappedClip === 'function' &&
              ${call('_avm1RetainSwappedClip')}(oldClip, oldClip._swoofLastAuthoredPlacement))) {
            if (oldClip.parent === parentClip) {
              if (avm1 && typeof ${bridge}_removeMovieClipImpl === 'function') ${call('_removeMovieClipImpl')}(oldClip);
              else if (typeof parentClip.removeChild === 'function') parentClip.removeChild(oldClip);
              else oldClip.parent = null;
            }
            var oldName = authoredPlacementName(oldClip, avm1);
            if (oldName && Object.prototype.hasOwnProperty.call(parentClip, oldName) && parentClip[oldName] === oldClip) {
              if (avm1) delete parentClip[oldName];
              else {
                if (!retainedAliases) {
                  retainedAliases = new Map();
                  for (var remainingKey in children) {
                    var remaining = children[remainingKey].placement;
                    var retained = placed[remainingKey];
                    if (remaining.name && retained?.parent === parentClip && matchesAuthoredPlacement(retained, remaining)) {
                      retainedAliases.set(remaining.name, retained);
                    }
                  }
                }
                var sibling = retainedAliases.get(oldName);
                parentClip[oldName] = sibling?.parent === parentClip ? sibling : null;
              }
            }
          }
        }
      }
      var item = children[key];
      if (!item) continue;
      var p = item.placement;
      if (materializingIndexed && !item.indexedOnly) continue;
      var clip = placed[key];
      if (!clip) {
        clip = createInstanceForPlace(p, parentClip, item.indexedOnly && indexedLeaf(item.info));
        clip._swoofPlacementBirthFrame = p.birthFrame;
        placed[key] = clip;
        if (p.name) parentClip[p.name] = clip;
      }
      if (avm1 && clip._swoofDetached) continue;
      if (!avm1 && authoredPlacementDetached(clip, parentClip)) continue;
      syncPlacementName(parentClip, clip, p, avm1);
      if (avm1) clip._swoofLastAuthoredPlacement = p;
      if (avm1) syncAvm1PlaceMatrix(clip, p.matrix);
      else {
        syncAs3PlaceMatrix(clip, p.matrix);
        syncAs3PlacementColor(clip, p.colorTransform);
      }
      syncPlacementVisibility(clip, p);
      syncPlacementBitmapEffects(clip, p);
      syncPlacementTabIndex(clip, p, item.info, avm1);
      clip._swoofClipDepth = p.clipDepth;
      clip._swoofMaskRatio = p.ratio;
      if (clip._swoofAuthoredLeaf && item.info?.morph) seedIndexedLeafArtwork(clip, item.info, p.characterId, p.ratio);
      clip._swoofDepth = p.depth;
      attachAuthoredChild(parentClip, clip, avm1, item.indexedOnly ? indexedOrder : null, materializingIndexed);
      if (item.info && item.info.type === 'sprite') {
        syncSpriteChildren(clip, p.characterId, item.nest + 1);
      }
      if (materializingIndexed) continue;
      // The child is on the list before this clip's frame script. Its own
      // frame script waits until that script returns.
    }
    if (!materializingIndexed && !avm1 && !indexedSpriteParents.has(parentClip)) {
      __swoof_swflib.registerIndexedAuthoredChildren?.(parentClip, function () {
        indexedSpriteParents.add(parentClip);
        syncSpriteChildren(parentClip, characterId, 0, true);
      });
    }
  }

  function as3DocumentReady() {
    var main = (typeof window !== 'undefined' && window.__swoof && window.__swoof.main) || null;
    return !!(main && (typeof main.register_glow === 'function' || typeof main.frame1 === 'function' || main._swoofHostTimeline));
  }

  /** Attach PlaceObject instance names onto an AS3 host (document class). */
  function syncNamedInstances(host, materializingIndexed) {
    if (!host) return;
    if (host.root == null) host.root = host;
    var avm1 = typeof ${bridge}createMovieClip === 'function';
    var placed = host._swoofRootChildren;
    var armIndexedChildren = false;
    if (!placed) {
      placed = host._swoofRootChildren = Object.create(null);
      // Arm after the eager placements. addChildAt during this pass would
      // otherwise pull the unnamed sprites in before they are lazy.
      armIndexedChildren = !avm1 && typeof __swoof_swflib !== 'undefined';
    }
    var retainedAliases = null;
    if (!materializingIndexed) for (var oldDepth in placed) {
      var oldClip = placed[oldDepth], current = displayList[oldDepth];
      if (current && !current._avm1Dynamic && (avm1 || current.clipDepth == null) &&
          matchesAuthoredPlacement(oldClip, current)) continue;
      oldClip._swoofTimelineBitmapEffects = false;
      if (avm1 && typeof ${bridge}_avm1RetainSwappedClip === 'function' &&
          ${call('_avm1RetainSwappedClip')}(oldClip, oldClip._swoofLastAuthoredPlacement)) {
        delete placed[oldDepth];
        continue;
      }
      if (oldClip.parent === host) {
        if (avm1 && typeof ${bridge}_removeMovieClipImpl === 'function') ${call('_removeMovieClipImpl')}(oldClip);
        else if (typeof host.removeChild === 'function') host.removeChild(oldClip);
      }
      var oldName = authoredPlacementName(oldClip, avm1);
      if (oldName && Object.prototype.hasOwnProperty.call(host, oldName) && host[oldName] === oldClip) {
        try {
          if (avm1) delete host[oldName];
          else {
            if (!retainedAliases) {
              retainedAliases = new Map();
              for (var retainedDepth in placed) {
                var entry = displayList[retainedDepth], retained = placed[retainedDepth];
                if (entry?.name && !entry._avm1Dynamic && entry.clipDepth == null && retained?.parent === host &&
                    matchesAuthoredPlacement(retained, entry)) retainedAliases.set(entry.name, retained);
              }
            }
            var sibling = retainedAliases.get(oldName);
            host[oldName] = sibling?.parent === host ? sibling : null;
          }
        } catch (_) {}
      }
      delete placed[oldDepth];
    }
    var depths = sortedDepths(displayList);
    var indexedOrder = null;
    for (var i = 0; i < depths.length; i++) {
      var rootDepth = depths[i];
      var e = displayList[rootDepth];
      if (!e || e.characterId == null || e._avm1Dynamic) continue;
      var linked = symbolClassNameFor(e.characterId);
      var info = CHARACTERS[String(e.characterId)];
      var eager = e.name || placed[rootDepth] || indexedInteractivePlace(e, info) ||
        (avm1 && (info?.type === 'sprite' || info?.type === 'text' || info?.type === 'button')) ||
        (linked && (e.characterId | 0) !== 0);
      var indexedOnly = !eager && indexedRootParents.has(host) &&
        (indexedLeaf(info) || info?.type === 'sprite' && !spriteNeedsPlacementInstance(info));
      if (!indexedOnly && (materializingIndexed || !eager)) continue;
      if (indexedOnly && !indexedOrder) {
        indexedOrder = indexedAuthoredPaintOrder(host, depths, function (depth) { return placed[depth]; });
      }
      var clip = placed[rootDepth] || (!avm1 && (e.name ? host[e.name] : e._clip));
      if (!avm1 && clip && clip._swoofDepth !== rootDepth && placed[clip._swoofDepth] === clip) {
        // The name can identify another live placement at a different depth.
        clip = null;
      }
      if (avm1 && clip?._swoofDetached) {
        e._clip = clip;
        continue;
      }
      if (!avm1 && authoredPlacementDetached(clip, host)) {
        e._clip = clip;
        continue;
      }
      var authoredTextField = info && info.type === 'text' && clip &&
        typeof clip.setSelection === 'function' && typeof clip.selectionBeginIndex === 'number';
      if (!clip || (!clip._swoofNamed && !authoredTextField)) {
        clip = createInstanceForPlace(e, host, indexedOnly && indexedLeaf(info));
        if (e.name) host[e.name] = clip;
      } else if (!authoredTextField && !clip._swoofHasImage &&
          (typeof clip.gotoAndStop !== 'function' || typeof clip.play !== 'function')) {
        attachTimelineMethods(clip, e.characterId);
      }
      clip._swoofPlacementBirthFrame = e.birthFrame;
      syncPlacementName(host, clip, e, avm1);
      if (avm1) {
        syncAvm1PlaceMatrix(clip, e.authoredMatrix);
        clip._swoofLastAuthoredPlacement = e;
      } else {
        syncAs3PlaceMatrix(clip, e.authoredMatrix);
        syncAs3PlacementColor(clip, e.colorTransform);
      }
      syncPlacementVisibility(clip, e);
      clip._swoofDepth = depths[i];
      syncPlacementBitmapEffects(clip, e);
      syncPlacementTabIndex(clip, e, info, avm1);
      clip._swoofClipDepth = e.clipDepth;
      clip._swoofMaskRatio = e.ratio;
      if (clip._swoofAuthoredLeaf && info?.morph) seedIndexedLeafArtwork(clip, info, e.characterId, e.ratio);
      clip._swoofCharacterId = e.characterId;
      clip._swoofDisplayDepth = depths[i];
      placed[rootDepth] = clip;
      e._clip = clip;
      attachAuthoredChild(host, clip, avm1, indexedOnly ? indexedOrder : null, materializingIndexed);
      if (materializingIndexed) continue;
      if (info && info.type === 'sprite') {
        syncSpriteChildren(clip, e.characterId, 0);
      }
      // The placement is addressable before the root frame script. Its frame
      // script runs from runPlacedSpriteFrames after that script returns.
    }
    if (armIndexedChildren) {
      __swoof_swflib.registerIndexedAuthoredChildren?.(host, function () {
        indexedRootParents.add(host);
        syncNamedInstances(host, true);
      });
    }
  }

  function symbolForConstructor(ctor) {
    // A concrete SymbolClass wins over inherited library artwork regardless
    // of the order in which the SWF lists its symbols.
    for (var type = ctor; typeof type === 'function' && type !== Function.prototype; type = Object.getPrototypeOf(type)) {
      var qualifiedName = Object.hasOwn(type, '__swoofQualifiedName') && type.__swoofQualifiedName;
      for (var symbol of SYMBOL_CLASSES) {
        if (!symbol?.id || !symbol.name) continue;
        if (qualifiedName ? symbol.name === qualifiedName : resolveSymbolClass(symbol.name) === type) return symbol;
      }
    }
    return null;
  }

  /** Bind frame children before the AS3 constructor body uses them. */
  function bindAs3SymbolInstance(instance) {
    if (typeof ${bridge}bindConstructingDocument === 'function' && ${call('bindConstructingDocument')}(instance)) {
      if (!instance._swoofRootChildren) syncNamedInstances(instance);
      return;
    }
    if (!instance || instance._swoofCharacterId != null || typeof SYMBOL_CLASSES === 'undefined' || !SYMBOL_CLASSES?.length) return;
    var ctor = instance.constructor;
    if (!ctor) return;
    var place = constructingSpritePlace;
    if (place && !place.instance && place.ctor === ctor && place.parent) {
      place.instance = instance;
      if (place.bitmapDataType && instance instanceof place.bitmapDataType) {
        seedPlacedBitmapData(instance, place.image);
        return;
      }
      if (place.name) instance.name = place.name;
      instance._swoofPlacementName = place.name;
      instance._swoofPlacementNameTag = place.nameTag;
      instance.stage = place.parent.stage;
      instance.loaderInfo = place.parent.loaderInfo;
      instance.root = place.parent.root;
    }
    var symbol = symbolForConstructor(ctor);
    if (!symbol) return;
    var info = CHARACTERS[String(symbol.id)];
    if (info?.type === 'bitmap' && typeof __swoof_swflib !== 'undefined' &&
        instance instanceof __swoof_swflib.builtins.Bitmap) {
      var image = loaded[info.assetId ?? symbol.id];
      if (image) {
        instance._swoofCharacterId = symbol.id | 0;
        instance.bitmapData = __swoof_swflib.bitmapDataFromImage(image);
        instance.width = instance.bitmapData.width;
        instance.height = instance.bitmapData.height;
      }
      return;
    }
    if (!info || info.type !== 'sprite') return;
    instance._swoofCharacterId = symbol.id | 0;
    instance._swoofSpriteId = symbol.id | 0;
    if (place?.instance !== instance && place?.ctor !== ctor) {
      instance._swoofStandaloneArtworkId = ++nextStandaloneArtworkId;
    }
    instance.totalFrames = instance.framesLoaded = info.frames.length;
    if (typeof __swoof_swflib !== 'undefined') {
      __swoof_swflib.registerAuthoredMaskSource?.(instance, authoredMaskSource);
      syncAuthoredSpriteSizing(instance, symbol.id, info.scalingGrid);
    }
    attachTimelineMethods(instance, symbol.id);
    syncSpriteChildren(instance, symbol.id | 0, 0);
  }
  if (typeof globalThis !== 'undefined') globalThis.__swoof_bindAs3SymbolInstance = bindAs3SymbolInstance;

  /** Run MovieClip.addFrameScript handlers (0-based frame index). */
  function runAs3FrameScripts(mc, fi) {
    if (!mc || !mc._frameScripts) return;
    var list = mc._frameScripts[fi | 0];
    if (!list || !list.length) return;
    for (var i = 0; i < list.length; i++) {
      try {
        list[i].call(mc);
      } catch (err) {
        if (typeof console !== 'undefined') console.warn('swoof: frameScript', fi, err);
      }
    }
  }

  function instanceDrawState(entry) {
    var alpha = 1;
    var clip = entry && entry._clip;
    var main = (typeof window !== 'undefined' && window.__swoof && window.__swoof.main) || null;
    if (!clip && entry && entry.name && main && main[entry.name]) clip = main[entry.name];
    var vis = authoredPlacementVisible(entry, clip) && !authoredPlacementDetached(clip, main);
    if (clip) {
      if (clip._swoofMovieUnloaded) vis = false;
      if (typeof ${bridge}_clipWorldMatrix === 'function' && clip.parent) entry.matrix = ${call('_clipWorldMatrix')}(clip);
      else writeBackClipMatrix(entry, clip);
      // AVM1 dynamic branches composite their ancestor visibility and alpha.
      var seen = new Set();
      for (var owner = clip; owner && !seen.has(owner); owner = entry._avm1Dynamic ? owner.parent : null) {
        seen.add(owner);
        if (owner.visible === false || isAvm1Mask(owner)) vis = false;
        if (owner !== clip && (owner._swoofMovieUnloaded || owner._swoofLoadedImage)) vis = false;
        if (owner._swoofAs3Color) {
          alpha *= as3CanvasAlpha(owner, entry) ?? 1;
        } else if (owner.alpha != null) {
          var a = +owner.alpha;
          alpha *= typeof ${bridge}createMovieClip === 'function' && !owner._swoofAvm1TextField ? a / 100 : a;
        }
      }
    }
    return { visible: vis, alpha: alpha };
  }

  var inlineAvm1Children = null;
  var avm1BitmapCapture = null;
  var avm1BitmapRaster = null;
  var avm1PaintPaths = new WeakMap();

  function hasAvm1SpriteAncestor(clip) {
    for (var owner = clip.parent, depth = 0; owner && owner.parent && depth < 24; owner = owner.parent, depth++) {
      var placed = owner._swoofAuthoredAttached || displayList[owner._swoofDisplayDepth]?._clip === owner;
      if (placed && CHARACTERS[String(owner._swoofCharacterId ?? owner._swoofSpriteId)]?.type === 'sprite') return true;
    }
    return false;
  }

  function paintInlineAvm1Entry(ctx, item, nest, masks, interactionMasks, parentMatrix) {
    var entry = item.entry, clip = entry._clip;
    if (nest > 24 || !clip || clip._swoofDetached || clip._swoofMovieUnloaded) return;
    var captureRoot = avm1BitmapCapture === clip;
    if (!captureRoot && (clip.visible === false || isAvm1Mask(clip))) return;
    var alpha = captureRoot || clip.alpha == null ? 1 : Number(clip.alpha) / (clip._swoofAvm1TextField ? 1 : 100);
    if (!(alpha > 0)) return;
    var matrix = captureRoot ? entry.matrix : parentMatrix ? mulMatrix(parentMatrix, ${call('_clipMatrix')}(clip)) : ${call('_clipWorldMatrix')}(clip);
    var effects = Object.assign({}, entry, { matrix: matrix, maskInstances: masks.concat(entry.maskInstances || []) });
    var parentAlpha = ctx.globalAlpha;
    var isSprite = CHARACTERS[String(entry.characterId)]?.type === 'sprite';
    var scriptPaint = entry._avm1TextField || entry._dynamicDraws && !isSprite && !clip._swoofLoadedImage;
    if (scriptPaint) {
      if (!captureRoot && clip._swoofMask) effects.maskInstances.push({ avm1Clip: clip._swoofMask });
      if (avm1BitmapCapture && !captureRoot && !entry._avm1TextField) {
        var filters = Array.isArray(clip.filters) ? clip.filters : null;
        var blend = swfBlendMode(clip.blendMode);
        var colorTransform = clip._swoofAvm1ColorTransform;
        if (filters?.length || blend || colorTransform) {
          ctx.globalAlpha = parentAlpha * alpha;
          try {
            paintMaskedTimelineItem(ctx, effects.maskInstances, function (surface) {
              drawDynamicMovieClip(surface, effects, { alpha: 1 });
              for (var child of inlineAvm1Children.get(clip) || []) {
                paintInlineAvm1Entry(surface, child, nest + 1, [], interactionMasks, matrix);
              }
            }, { filters: filters, blend: blend, colorTransform: colorTransform });
          } finally { ctx.globalAlpha = parentAlpha; }
          return;
        }
      }
      if (entry._avm1TextField && !effects.maskInstances.length && !interactionMasks?.length &&
          ctx === _textOcclusionContext && clip.type === 'input' && registerProgrammaticTextOverlay(clip, matrix, alpha * parentAlpha)) return;
      paintMaskedTimelineItem(ctx, effects.maskInstances, function (surface) {
        if (entry._avm1TextField) {
          if (typeof __swoof_swflib === 'undefined' || !__swoof_swflib.renderDisplayTree) return;
          surface.save();
          try {
            surface.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx / 20, matrix.ty / 20);
            __swoof_swflib.renderDisplayTree(surface, clip, 0, false, null, true);
          } finally { surface.restore(); }
        } else drawDynamicMovieClip(surface, effects, { alpha: alpha });
      });
      if (entry._avm1TextField) trackCanvasText(clip, matrix,
        { x: 0, y: 0, w: clip.width, h: clip.height }, effects.maskInstances.concat(interactionMasks || []));
    } else {
      ctx.globalAlpha = parentAlpha * alpha;
      try {
        drawCharacter(ctx, entry.characterId, matrix, nest, entry.name || '', effects,
          item.instancePath || item.key + ':' + entry.characterId, clip, clip.parent, interactionMasks);
      } finally { ctx.globalAlpha = parentAlpha; }
    }
    if (clip._swoofLoadedImage || isSprite) return;
    // Empty and graphics-only instances can own script-created children too.
    var nested = inlineAvm1Children.get(clip);
    if (nested?.length) {
      ctx.globalAlpha = parentAlpha * alpha;
      var branchMasks = captureRoot || scriptPaint || !clip._swoofMask ? effects.maskInstances : effects.maskInstances.concat({ avm1Clip: clip._swoofMask });
      try {
        for (var child of nested) paintInlineAvm1Entry(ctx, child, nest + 1, branchMasks, interactionMasks, avm1BitmapCapture ? matrix : null);
      } finally { ctx.globalAlpha = parentAlpha; }
    }
    if (scriptPaint && !entry._avm1TextField && !avm1BitmapCapture) {
      registerAvm1DrawingInteraction(entry, matrix, nest, effects.maskInstances.concat(interactionMasks || []));
    }
  }

  function drawAvm1BitmapSource(ctx, source, matrix) {
    var movieRoot = typeof ${bridge}root === 'undefined' ? null : ${bridge}root;
    if ((!source.parent && source !== movieRoot) || source._swoofDetached ||
        typeof ${bridge}_clipDepthPath !== 'function') return;
    var previousSource = avm1BitmapCapture, previousRaster = avm1BitmapRaster, previousChildren = inlineAvm1Children;
    var previousStencils = stencilSurfaces, previousCounts = _stubCounts;
    var worldToCapture = null;
    if (source !== movieRoot) {
      var world = ${call('_clipWorldMatrix')}(source);
      var det = world.a * world.d - world.b * world.c;
      if (Number.isFinite(det) && det !== 0) {
        worldToCapture = mulMatrix(matrix, {
          a: world.d / det, b: -world.b / det, c: -world.c / det, d: world.a / det,
          tx: (world.c * world.ty - world.d * world.tx) / det,
          ty: (world.b * world.tx - world.a * world.ty) / det,
        });
      }
    }
    avm1BitmapCapture = source;
    avm1BitmapRaster = { matrix: matrix, root: movieRoot, worldToCapture: worldToCapture,
      width: ctx.canvas.width, height: ctx.canvas.height };
    inlineAvm1Children = new Map();
    stencilSurfaces = new Map();
    _stubCounts = Object.create(null);
    try {
      var entries = sortedDisplayEntries();
      for (var item of entries) {
        var child = item.entry?._avm1Dynamic && item.entry._clip;
        if (!child?.parent) continue;
        var siblings = inlineAvm1Children.get(child.parent);
        if (!siblings) inlineAvm1Children.set(child.parent, siblings = []);
        siblings.push({ key: item.key, depth: item.depthPath.at(-1), entry: item.entry });
      }
      if (source === movieRoot) paintAvm1RootBitmapSource(ctx, source, matrix, entries);
      else {
        var entry = { _clip: source, name: source._swoofPlacementName || source.name, characterId: source._swoofCharacterId ?? source._swoofSpriteId,
          matrix: matrix, _dynamicDraws: source._swoofDraws, paintSourceOnly: true };
        paintInlineAvm1Entry(ctx, { key: 'bitmapSource', instancePath: avm1PaintPaths.get(source), entry: entry }, 0, [], null);
      }
    } finally {
      for (var stencil of stencilSurfaces.values()) recycleTimelineSurface(stencil);
      stencilSurfaces = previousStencils;
      inlineAvm1Children = previousChildren;
      avm1BitmapCapture = previousSource;
      avm1BitmapRaster = previousRaster;
      _stubCounts = previousCounts;
    }
  }

  function paintAvm1RootBitmapSource(ctx, source, matrix, entries) {
    if (source._swoofMovieUnloaded) return;
    if (source._swoofLoadedImage) {
      drawCharacter(ctx, null, matrix, 0, '', { paintSourceOnly: true }, null, source);
      return;
    }
    if (source._swoofDraws?.length) {
      drawDynamicMovieClip(ctx, { matrix: matrix, _dynamicDraws: source._swoofDraws }, { alpha: 1 });
    }
    var maskPlacements = clipMaskPlacements(displayList);
    for (var item of entries) {
      var entry = item.entry, clip = entry?._clip;
      if (!entry || entry.visible === false || (entry.clipDepth != null && !clip?._swoofTimelineMaskOverridden)) continue;
      if (entry._avm1Dynamic && clip?.parent !== source) continue;
      var masks = maskPlacements ? clipDepthMasks(item.depthPath[0] + 16384, maskPlacements, matrix, null, ${bridge}_clipMatrix) : [];
      if (clip) paintInlineAvm1Entry(ctx, item, 0, masks, null, matrix);
      else if (entry.characterId != null) {
        var effects = Object.assign({}, entry, { maskInstances: masks.concat(entry.maskInstances || []) });
        drawCharacter(ctx, entry.characterId, mulMatrix(matrix, entry.matrix || identityMatrix()), 0, entry.name, effects,
          item.key + ':' + entry.characterId);
      }
    }
  }

  // Offscreen buffer: paint a full frame then blit once (reduces tear/blink vs
  // clearing the visible canvas mid-paint).
  var _paintBuf = null;
  var _paintCtx = null;
  function ensurePaintBuffer() {
    if (_paintBuf && _paintBuf.width === STAGE_WIDTH && _paintBuf.height === STAGE_HEIGHT) {
      return _paintCtx;
    }
    _paintBuf = (typeof document !== 'undefined') ? document.createElement('canvas') : null;
    if (!_paintBuf) return null;
    _paintBuf.width = STAGE_WIDTH;
    _paintBuf.height = STAGE_HEIGHT;
    _paintCtx = _paintBuf.getContext('2d');
    return _paintCtx;
  }

  function renderDisplayList(ctx) {
    if (!ctx) return;
    if (!EMBEDDED_TIMELINE && typeof __swoof_swflib !== 'undefined') __swoof_swflib.dispatchPendingStageRender?.();
    var dest = ctx;
    var buf = EMBEDDED_TIMELINE ? null : ensurePaintBuffer();
    var draw = buf || ctx;
    _stubCounts = Object.create(null);
    _overlayItems = [];
    avm1CanvasTextHits.length = 0;
    authoredAs3CanvasTextHits = new WeakMap();
    for (var branch of timelinePaintedBranches) {
      if (branch._swoofTimelinePaintOwner === timeline) {
        delete branch._swoofTimelinePaintOwner;
        delete branch._swoofTimelinePaintParent;
        delete branch._swoofTimelinePointerAllowed;
      }
    }
    timelinePaintedBranches.clear();
    _textOccluders = [];
    _textOcclusionContext = draw;
    _hasEditableOverlay = false;
    var previousStencils = stencilSurfaces;
    buttonVisualRender++;
    var previousInlineChildren = inlineAvm1Children;
    stencilSurfaces = new Map();
    inlineAvm1Children = typeof ${bridge}_clipDepthPath === 'function' ? new Map() : null;
    var previousTextFields = paintedAvm1TextFields;
    var textFields = inlineAvm1Children ? new Set() : null;
    paintedAvm1TextFields = textFields;
    try {
      draw.setTransform(1, 0, 0, 1, 0, 0);
      draw.globalAlpha = 1;
      if (EMBEDDED_TIMELINE) draw.clearRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      else {
        draw.fillStyle = BACKGROUND;
        draw.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      }
      var avm1Root = typeof ${bridge}root === 'undefined' ? null : ${bridge}root;
      var localMaskMatrix = typeof ${bridge}_clipMatrix === 'function' ? ${bridge}_clipMatrix : null;
      var rootMatrix = avm1Root && localMaskMatrix ? localMaskMatrix(avm1Root) : null;
      var rootReplacement = avm1Root && (avm1Root._swoofLoadedImage || avm1Root._swoofMovieUnloaded);
      if (rootReplacement) drawCharacter(draw, null, rootMatrix, 0, '', null, null, avm1Root);
      var entries = rootReplacement ? [] : sortedDisplayEntries();
      var maskPlacements = rootReplacement ? null : clipMaskPlacements(displayList);
      var as3Main = typeof ${bridge}createMovieClip !== 'function' &&
        typeof window !== 'undefined' && window.__swoof?.main;
      var stageNode = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage;
      var stageKids = stageNode && stageNode._children;
      var documentIndex = as3Main && stageKids ? stageKids.indexOf(as3Main) : -1;
      function paintStageSlice(from, to) {
        if (!stageKids || typeof __swoof_swflib === 'undefined' || !__swoof_swflib.renderDisplayTree) return;
        var renderStage = __swoof_swflib.renderTimelineStage || __swoof_swflib.renderDisplayTree;
        for (var stageIndex = from; stageIndex < to && stageIndex < stageKids.length; stageIndex++) {
          draw.setTransform(1, 0, 0, 1, 0, 0);
          renderStage(draw, stageKids[stageIndex], 0, false, null, false, false, false, collectStageTextOverlay,
            undefined, undefined, collectStageTextCover);
        }
      }
      if (documentIndex > 0) paintStageSlice(0, documentIndex);
      if (as3Main) entries = mixedChildOrder(entries, as3Main, function (item) { return item.entry?._clip; });
      var inlineEntries = inlineAvm1Children && new Set();
      for (var item of inlineEntries ? entries : []) {
        var clip = item.entry?._avm1Dynamic && item.entry._clip;
        if (!clip?.parent || !hasAvm1SpriteAncestor(clip)) continue;
        var siblings = inlineAvm1Children.get(clip.parent);
        if (!siblings) inlineAvm1Children.set(clip.parent, siblings = []);
        siblings.push({ key: item.key, depth: item.depthPath[item.depthPath.length - 1], entry: item.entry });
        inlineEntries.add(item);
      }
      for (var i = 0; i < entries.length; i++) {
        var item = entries[i], e = item.entry;
        if (item.scriptChild) {
          var mainMatrix = as3Main.transform?.matrix;
          var matrix = mainMatrix ? { a: mainMatrix.a, b: mainMatrix.b, c: mainMatrix.c, d: mainMatrix.d,
            tx: mainMatrix.tx * 20, ty: mainMatrix.ty * 20 } : identityMatrix();
          paintMixedChild(draw, item.scriptChild, matrix, as3Main.alpha ?? 1);
          continue;
        }
        if (inlineEntries?.has(item)) continue;
        if (!e || (e.clipDepth != null && !e._clip?._swoofTimelineMaskOverridden)) continue;
        var scriptPaint = e._avm1TextField || (e._dynamicDraws && !e._clip?._swoofLoadedImage &&
          CHARACTERS[String(e.characterId)]?.type !== 'sprite');
        if (!scriptPaint && e.characterId == null && !e._clip?._swoofLoadedImage) continue;
        var st = instanceDrawState(e);
        if (!st.visible || st.alpha <= 0) continue;
        var maskDepth = typeof ${bridge}_clipDepthPath === 'function' ? item.depthPath[0] + 16384 : Number(item.key);
        var masks = maskPlacements && Number.isFinite(maskDepth) ?
          clipDepthMasks(maskDepth, maskPlacements, rootMatrix, null, localMaskMatrix) : [];
        var maskAncestor = e._avm1Dynamic ? (scriptPaint ? e._clip : e._clip?.parent) : avm1Root;
        if (e.maskInstances?.length) masks.push(...e.maskInstances);
        if (e._avm1Dynamic || maskAncestor?._swoofMask) masks.push(...avm1BranchMasks(maskAncestor));
        if (e._avm1TextField) {
          var field = e._clip;
          var matrix = ${call('_clipWorldMatrix')}(field);
          if (!masks.length && field.type === 'input' && registerProgrammaticTextOverlay(field, matrix, st.alpha)) continue;
          if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.renderDisplayTree) {
            paintMaskedTimelineItem(draw, masks, function (surface) {
              surface.save();
              surface.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx / 20, matrix.ty / 20);
              surface.globalAlpha = st.alpha / (Number(field.alpha) || 1);
              try { __swoof_swflib.renderDisplayTree(surface, field, 0, false, null, true); }
              finally { surface.restore(); }
            });
            trackCanvasText(field, matrix, { x: 0, y: 0, w: field.width, h: field.height }, masks);
          }
          continue;
        }
        if (scriptPaint) {
          paintMaskedTimelineItem(draw, masks, function (surface) { drawDynamicMovieClip(surface, e, st); });
          registerAvm1DrawingInteraction(e, e.matrix, 0, masks);
          continue;
        }
        draw.globalAlpha = st.alpha;
        var rootEffects = masks.length ? Object.assign({}, e, { maskInstances: masks }) : e;
        var instancePath = item.key + ':' + e.characterId;
        var placedMatrix = rootMatrix && !e._clip ? mulMatrix(rootMatrix, e.matrix || identityMatrix()) : e.matrix;
        drawCharacter(draw, e.characterId, placedMatrix, 0, e.name || '', rootEffects, instancePath, e._clip);
        draw.globalAlpha = 1;
      }
      // Stage children behind the document paint first. The document and anything
      // added above it paint after the authored timeline.
      try {
        if (documentIndex > 0) paintStageSlice(documentIndex, stageKids.length);
        else if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage && __swoof_swflib.renderDisplayTree) {
          draw.setTransform(1, 0, 0, 1, 0, 0);
          var renderStage = __swoof_swflib.renderTimelineStage || __swoof_swflib.renderDisplayTree;
          renderStage(draw, __swoof_swflib.stage, 0, false, null, false, false, false, collectStageTextOverlay,
            undefined, undefined, collectStageTextCover);
        }
      } catch (_) {}
    } finally {
      for (var [key, visual] of buttonVisualInstances) {
        if (visual.seen !== buttonVisualRender) buttonVisualInstances.delete(key);
      }
      for (var stencil of stencilSurfaces.values()) recycleTimelineSurface(stencil);
      stencilSurfaces = previousStencils;
      inlineAvm1Children = previousInlineChildren;
      paintedAvm1TextFields = previousTextFields;
    }
    if (!EMBEDDED_TIMELINE && refreshCanvasHover) refreshCanvasHover();
    forgetRetiredButtonStates();

    if (EMBEDDED_TIMELINE) {
      commitAvm1CanvasTextViewports(textFields);
      return;
    }

    var focused = typeof ${bridge}_avm1KeyboardFocusBounds === 'function' && ${call('_avm1KeyboardFocusBounds')}();
    if (focused && typeof draw.strokeRect === 'function') {
      draw.save();
      draw.setTransform(1, 0, 0, 1, 0, 0);
      draw.globalAlpha = 1;
      draw.strokeStyle = '#ff0';
      draw.lineWidth = 2;
      draw.strokeRect(focused.left, focused.top, focused.right - focused.left, focused.bottom - focused.top);
      draw.restore();
    }

    if (typeof window !== 'undefined' && window.__swoof && window.__swoof.debugHud) paintDebugHud(draw);
    if (buf && dest !== draw) {
      dest.setTransform(1, 0, 0, 1, 0, 0);
      dest.globalAlpha = 1;
      dest.clearRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      dest.drawImage(_paintBuf, 0, 0);
    }
    bindCanvasPointer();
    try { syncOverlayDom(_overlayItems); } catch (_) {}
    commitAvm1CanvasTextViewports(textFields);
  }

  function paintDebugHud(draw) {
    var shapes = _stubCounts.shape || 0;
    var bitmaps = _stubCounts.bitmap || 0;
    var bmpFills = _stubCounts.bmpFill || 0;
    var other = _stubCounts.other || 0;
    var hudN = _overlayItems.length;
    var label = (FRAMES[timeline.frame] && FRAMES[timeline.frame].label) || '';
    var stageKids = 0;
    try {
      if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage) {
        stageKids = __swoof_swflib.stage.numChildren | 0;
      }
    } catch (_) {}
    draw.setTransform(1, 0, 0, 1, 0, 0);
    draw.globalAlpha = 1;
    draw.fillStyle = 'rgba(0,0,0,0.65)';
    draw.fillRect(0, 0, STAGE_WIDTH, 22);
    draw.fillStyle = '#c8c8c8';
    draw.font = '12px monospace';
    draw.textBaseline = 'middle';
    draw.fillText(
      't' + (timeline._ticks | 0) +
        '  scene ' + ((timeline.frame | 0) + 1) + '/' + FRAME_COUNT +
        (label ? (' \"' + label + '\"') : '') +
        (timeline.playing ? ' play' : ' stop') +
        '  draws ' + shapes +
        '  bmp ' + bitmaps +
        (bmpFills ? ('  bmpFill ' + bmpFills) : '') +
        '  stageKids ' + stageKids +
        (hudN ? ('  hud ' + hudN) : '') +
        (other ? ('  miss ' + other) : ''),
      8,
      11
    );
  }

  function playFrameSounds(fr) {
    if (!fr || !fr.sounds || !fr.sounds.length) return;
    for (var i = 0; i < fr.sounds.length; i++) playTimelineEventSound(fr.sounds[i]);
  }

  function playTimelineEventSound(sound) {
    var play = (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.playSound) || null;
    var soundId = typeof sound === 'number' ? sound : sound.soundId;
    var soundInfo = typeof sound === 'number' ? null : sound.soundInfo;
    if (soundId == null && sound.soundClassName && typeof SYMBOL_CLASSES !== 'undefined') {
      var name = sound.soundClassName.replace('::', '.');
      var linked = SYMBOL_CLASSES.find(function (symbol) { return symbol.name.replace('::', '.') === name; });
      if (linked) soundId = linked.id;
    }
    if (soundId == null) return;
    try {
      if (play) play(soundId, 1, soundInfo);
      else if (loaded[soundId]) {
        var a = loaded[soundId].cloneNode ? loaded[soundId].cloneNode(true) : loaded[soundId];
        var p = a.play && a.play();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (_) {}
  }

  var hasSpriteEventSounds = Object.keys(CHARACTERS).some(function (id) {
    var info = CHARACTERS[id];
    return info && info.type === 'sprite' && info.frames && info.frames.some(function (frame) {
      return frame.sounds && frame.sounds.length;
    });
  });
  function visitLiveSprites(visitSprite) {
    function visit(entry, clip, owner, path, depth) {
      if (depth > 24 || !entry || entry.characterId == null) return;
      var id = entry.characterId;
      var info = CHARACTERS[id];
      if (!info || info.type !== 'sprite' || !info.frames || !info.frames.length) return;
      var frames = info.frames;
      var linkedHead = clip && clip._swoofTimelinePlayhead;
      var head = linkedHead || clip?._swoofClonePlayhead || ensureSpritePlay(id, frames.length);
      var index = ((head.frame | 0) % frames.length + frames.length) % frames.length;
      var placementPath = path + ':' + id + ':' + (entry.birthFrame || 0);
      visitSprite(placementPath, id, info, head, index, frames[index], linkedHead);

      var placements = spritePlacementsAtFrame(frames, index);
      var nestedOwner = clip || owner;
      for (var key of sortedDepths(placements)) {
        var child = placements[key];
        var childClip = authoredClipForDraw(nestedOwner, id, key, child);
        visit(child, childClip, nestedOwner, placementPath + '/' + key, depth + 1);
      }
    }
    for (var placed of sortedDisplayEntries()) {
      var entry = placed.entry;
      visit(entry, entry && entry._clip, null, placed.key, 0);
    }
  }

  var activeVisualSoundFrames = new Map();
  function syncSpriteEventSounds() {
    if (!hasSpriteEventSounds) return;
    var previous = activeVisualSoundFrames;
    activeVisualSoundFrames = new Map();
    visitLiveSprites(function (path, id, info, head, index, frame, linkedHead) {
      // Linked AS3 instances dispatch sound with their own frame scripts.
      if ((!linkedHead || typeof ${bridge}createMovieClip === 'function') && frame && frame.sounds) {
        activeVisualSoundFrames.set(path, index);
        if (previous.get(path) !== index) playFrameSounds(frame);
      }
    });
  }

  var _streamPlaybackSuspended = EMBEDDED_TIMELINE;
  var _rootStreamTrack = null;
  var _spriteStreamTracks = new Map();
  var hasSpriteStreams = Object.keys(CHARACTERS).some(function (id) {
    return CHARACTERS[id]?.type === 'sprite' && CHARACTERS[id].hasStream;
  });
  function syncStreamAudioPosition(audio, state, targetTime) {
    if (!audio) return;
    var current = Number(audio.currentTime);
    if (state.primed && isFinite(current) && Math.abs(current - targetTime) <= 0.12) return;
    try {
      audio.currentTime = targetTime;
      var updated = Number(audio.currentTime);
      if (isFinite(updated) && Math.abs(updated - targetTime) <= 0.06) state.primed = true;
    } catch (_) {}
  }
  function streamFrameTime(assetId, frame) {
    var manifest = typeof ASSETS !== 'undefined' ? ASSETS : [];
    for (var i = 0; i < manifest.length; i++) {
      if (manifest[i].id === assetId && manifest[i].streamSync) {
        return resolveStreamAudioTime(manifest[i].streamSync, frame, FRAME_RATE);
      }
    }
    return (frame | 0) / Math.max(1, FRAME_RATE || 30);
  }
  var segmentedStreams = new Map();
  for (var asset of (typeof ASSETS === 'undefined' ? [] : ASSETS)) {
    if (asset.streamStart == null) continue;
    var key = asset.spriteStream ?? -1;
    var segments = segmentedStreams.get(key);
    if (!segments) segmentedStreams.set(key, segments = []);
    segments.push(asset);
  }
  function streamAssetAtFrame(spriteId, frame) {
    var segments = segmentedStreams.get(spriteId);
    if (!segments) return spriteId === -1 ? -1 : -1000000 - spriteId;
    for (var segment of segments) {
      if (frame >= segment.streamStart && (segment.streamEnd == null || frame < segment.streamEnd)) return segment.id;
    }
    return null;
  }
  function syncStreamAudio() {
    var rootFrame = timeline.frame | 0;
    var rootAsset = streamAssetAtFrame(-1, rootFrame);
    var audio = rootAsset == null ? null : loaded[rootAsset];
    if (_rootStreamTrack && _rootStreamTrack.audio !== audio) {
      pauseStreamTrack(_rootStreamTrack);
      _rootStreamTrack = null;
    }
    if (audio) {
      if (!_rootStreamTrack) _rootStreamTrack = { audio: audio };
      var rootTime = streamFrameTime(rootAsset, rootFrame);
      if (_streamPlaybackSuspended || !timeline.playing || rootTime == null) pauseStreamTrack(_rootStreamTrack);
      else syncPlayingStream(_rootStreamTrack, rootFrame, rootTime);
    }

    if (!hasSpriteStreams) return;

    var active = new Map();
    visitLiveSprites(function (path, id, info, head, frame) {
      var assetId = streamAssetAtFrame(id | 0, frame);
      var source = info.hasStream && assetId != null && loaded[assetId];
      if (source) active.set(path, { source: source, assetId: assetId, head: head, frame: frame });
    });

    var claimed = new Set();
    for (var [path, track] of _spriteStreamTracks) {
      var placement = active.get(path);
      if (!placement || placement.source !== track.source || placement.head !== track.head) {
        pauseStreamTrack(track);
        _spriteStreamTracks.delete(path);
      } else claimed.add(track.audio);
    }
    for (var [path, placement] of active) {
      var track = _spriteStreamTracks.get(path);
      var targetTime = streamFrameTime(placement.assetId, placement.frame);
      if (_streamPlaybackSuspended || !placement.head.playing || targetTime == null) {
        if (track) pauseStreamTrack(track);
        continue;
      }
      if (!track) {
        var source = placement.source;
        var media = source;
        if (claimed.has(source)) {
          try { media = source.cloneNode(true); } catch (_) { continue; }
        }
        if (!media || claimed.has(media)) continue;
        claimed.add(media);
        track = { audio: media, source: source, head: placement.head };
        _spriteStreamTracks.set(path, track);
      }
      var revision = placement.head.streamSeekRevision;
      if (track.seekRevision !== revision) {
        track.seekRevision = revision;
        track.primed = false;
      }
      syncPlayingStream(track, placement.frame, targetTime);
    }
  }

  function syncPlayingStream(track, frame, targetTime) {
    if (track.mixerStoppedFrame === frame) return;
    track.mixerStoppedFrame = null;
    var duration = track.audio.duration;
    if (Number.isFinite(duration) && duration > 0 && targetTime >= duration) {
      pauseStreamTrack(track);
      return;
    }
    if ((track.frame != null && track.frame !== frame && track.frame + 1 !== frame) || targetTime < track.targetTime) {
      track.primed = false;
    }
    track.frame = frame;
    track.targetTime = targetTime;
    syncStreamAudioPosition(track.audio, track, targetTime);
    playStreamTrack(track);
  }

  function pauseStreamTrack(track) {
    if (track.releaseMixer) { track.releaseMixer(); track.releaseMixer = null; }
    if (track.unrouteMixer) { track.unrouteMixer(); track.unrouteMixer = null; }
    track.primed = false;
    var pending = track.pending;
    track.pending = null;
    try { if (pending || !track.audio.paused) track.audio.pause(); } catch (_) {}
  }

  function playStreamTrack(track) {
    if (!track.audio.paused || track.blocked || track.pending) return;
    var attempt = {};
    track.pending = attempt;
    if (!track.unrouteMixer && typeof __swoof_swflib !== 'undefined' && __swoof_swflib.routeMixerMedia) {
      track.unrouteMixer = __swoof_swflib.routeMixerMedia(track.audio);
    }
    if (!track.releaseMixer && typeof __swoof_swflib !== 'undefined' && __swoof_swflib.registerMixerSound) {
      track.releaseMixer = __swoof_swflib.registerMixerSound(function () {
        track.mixerStoppedFrame = track.frame;
        pauseStreamTrack(track);
      }, function () { return track.audio; });
    }
    try {
      var result = track.audio.play();
      if (!result || typeof result.then !== 'function') track.pending = null;
      else result.then(function () {
        if (track.pending === attempt) track.pending = null;
      }, function () {
        if (track.pending !== attempt) return;
        pauseStreamTrack(track);
        track.blocked = true;
      });
    } catch (_) {
      pauseStreamTrack(track);
      track.blocked = true;
    }
  }

  function resetSpriteStreamBlocks() {
    for (var track of _spriteStreamTracks.values()) {
      track.blocked = false;
      track.pending = null;
    }
  }

  function runRootAvm1Scripts(list) {
    if (!list || !list.length) return;
    for (var i = 0; i < list.length; i++) {
      if (typeof ${bridge}runClipScript === 'function') ${call('runClipScript')}(${bridge}root, list[i]);
      else {
        try { list[i].call(${bridge}root); } catch (_) {}
      }
    }
  }

  function runFrameScripts(fi) {
    playFrameSounds(FRAMES[fi]);
    runRootAvm1Scripts(FRAME_SCRIPTS[fi]);
  }

  // Re-entrancy guard: gotoAndPlay from inside a frame script must not
  // infinitely re-enter the same sprite's scripts (label→frame0 bugs, loops).
  var _spriteScriptDepth = 0;
  var _spriteScriptRunning = new WeakMap();

  function runSpriteFrameScripts(spriteId, fi, instance, mode) {
    if (instance && mode !== 'scripts') {
      if (!timeline._entered) return;
      var head = instance._swoofTimelinePlayhead || instance._swoofClonePlayhead;
      if (!head.booted) head.startedTick = timeline._ticks;
      head.booted = true;
      instance.currentFrame = fi + 1;
      syncSpriteChildren(instance, spriteId, 0);
    }
    if (mode === 'playhead') return;
    if (instance && !timeline._entered) return;
    var byFrame = SPRITE_FRAME_SCRIPTS[spriteId];
    if (!byFrame) return;
    var list = byFrame[fi];
    if (!list || !list.length) return;
    var mc = instance || (typeof ${bridge}_clip === 'function' ? ${call('_clip')}(spriteId) : ${bridge}root);
    var running = _spriteScriptRunning.get(mc);
    if (!running) _spriteScriptRunning.set(mc, running = new Set());
    if (running.has(fi) || _spriteScriptDepth > 8) return;
    running.add(fi);
    _spriteScriptDepth++;
    try {
      for (var i = 0; i < list.length; i++) {
        if (typeof ${bridge}runClipScript === 'function') ${call('runClipScript')}(mc, list[i]);
        else {
          try { list[i].call(mc); } catch (_) {}
        }
      }
    } finally {
      _spriteScriptDepth--;
      running.delete(fi);
    }
  }

  /** Flash frame numbers are 1-based; internal index is 0-based. */
  function resolveFrame(f, sceneName, sceneBias) {
    var avm1 = typeof ${bridge}createMovieClip === 'function';
    return resolveTimelineFrameOperand(f, sceneName, sceneBias, SCENES, FRAME_COUNT, timeline.frame, FRAMES, avm1);
  }

  function jumpScene(delta) {
    timeline.gotoAndStop(sceneNavigationFrame(timeline.frame, delta, SCENES) + 1);
  }

  var _publishedScenes = null;
  function publishedScenes() {
    if (_publishedScenes) return _publishedScenes;
    var Scene = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.builtins && __swoof_swflib.builtins.Scene;
    _publishedScenes = SCENES.map(function (scene) {
      var labels = frameLabelsFor(FRAMES, scene.offset | 0, scene.numFrames | 0);
      return Scene ? new Scene(scene.name, labels, scene.numFrames, scene.offset) :
        { name: scene.name, labels: labels, numFrames: scene.numFrames, offset: scene.offset };
    });
    return _publishedScenes;
  }

  function labelOnFrame(frame) {
    var start = 0;
    for (var s = 0; s < SCENES.length; s++) {
      if (frame >= SCENES[s].offset && frame < SCENES[s].offset + SCENES[s].numFrames) { start = SCENES[s].offset | 0; break; }
    }
    var name = null;
    for (var i = start; i <= frame && i < FRAMES.length; i++) {
      if (FRAMES[i] && FRAMES[i].label != null) name = FRAMES[i].label;
    }
    return name;
  }

  function timelineSceneLocked(clip) {
    for (var proto = Object.getPrototypeOf(clip); proto; proto = Object.getPrototypeOf(proto)) {
      var desc = Object.getOwnPropertyDescriptor(proto, 'scenes');
      if (desc && (desc.get || desc.set)) return true;
    }
    return false;
  }

  function publishSceneState(clip, scenes, active, labels, frameLabel) {
    if (!clip) return;
    clip._swoofScenes = scenes;
    clip._swoofCurrentScene = active;
    clip._swoofCurrentLabels = labels;
    clip.currentLabel = frameLabel;
    // MovieClip.scenes is read-only. A document subclass inherits that setter
    // from MovieClip, so the player updates the backing fields only. A plain
    // AVM1 root has no setter and still receives the public properties.
    if (!timelineSceneLocked(clip)) {
      clip.scenes = scenes;
      clip.currentScene = active;
      clip.currentLabels = labels;
    }
  }

  function syncRootFrame() {
    var scenes = publishedScenes();
    var index = 0;
    for (var i = 0; i < SCENES.length; i++) {
      if (timeline.frame >= SCENES[i].offset && timeline.frame < SCENES[i].offset + SCENES[i].numFrames) { index = i; break; }
    }
    var activeScene = scenes[index] || scenes[0];
    var labels = activeScene.labels || [];
    var frameLabel = labelOnFrame(timeline.frame | 0);
    if (typeof ${bridge}root !== 'undefined' && ${bridge}root) {
      ${bridge}root.currentFrame = (timeline.frame | 0) - (activeScene.offset | 0) + 1;
      ${bridge}root.totalFrames = activeScene.numFrames || FRAME_COUNT;
      publishSceneState(${bridge}root, scenes, activeScene, labels, frameLabel);
    }
    var main = (typeof window !== 'undefined' && window.__swoof && window.__swoof.main) || null;
    if (main) {
      if (main._swoofHostTimeline) main._swoofTimeline = timeline;
      main.currentFrame = (timeline.frame | 0) - (activeScene.offset | 0) + 1;
      main.totalFrames = activeScene.numFrames || FRAME_COUNT;
      publishSceneState(main, scenes, activeScene, labels, frameLabel);
      if (main.framesLoaded < (activeScene.numFrames || FRAME_COUNT)) main.framesLoaded = activeScene.numFrames || FRAME_COUNT;
    }
  }

  // A frame script may request another landing. Finish the current frame
  // first and apply its last request without recursively running scripts.
  var _landingRootFrame = false;
  var _pendingRootGoto = null;
  function landRootFrame(frame, playing, initial) {
    if (_landingRootFrame) {
      _pendingRootGoto = { frame: frame, playing: playing };
      return;
    }
    _landingRootFrame = true;
    try {
      var remaining = 100;
      var next = { frame: frame, playing: playing };
      while (next && remaining-- > 0) {
        _pendingRootGoto = null;
        if (next.playing != null) timeline.setPlayback(next.playing);
        if (initial || timeline.frame !== next.frame) {
          initial = false;
          timeline.frame = next.frame;
          syncRootFrame();
          timeline.rebuild();
          if (typeof ${bridge}onRootFrameEntered === 'function') ${call('onRootFrameEntered')}(timeline.frame);
          timeline.enterFrameScripts();
          if (!_pendingRootGoto && typeof ${bridge}createMovieClip === 'function') {
            // A chained jump may replace this display list before it reaches the stage.
            advanceAvm1Sprites(${bridge}root, false, 0);
          }
        }
        next = _pendingRootGoto;
      }
      if (next) {
        timeline.stop();
        if (typeof console !== 'undefined') console.warn('swoof: root frame navigation limit exceeded');
      }
    } finally {
      _pendingRootGoto = null;
      _landingRootFrame = false;
    }
  }

  var timeline = {
    scenes: SCENES,
    frameCount: FRAME_COUNT,
    registerRootInitializer: function (frame, script) {
      (rootInitializers[frame] || (rootInitializers[frame] = [])).push(script);
    },
    drawAvm1BitmapSource: drawAvm1BitmapSource,
    pickAvm1CanvasText: pickAvm1CanvasText,
    pickAuthoredPointer: function (x, y, touch, stagePoint, secondary) {
      return buttonAt(x, y, touch, stagePoint, secondary)?.clip || null;
    },
    frame: 0,
    // playing = main *scene* timeline advances. Games call stop() on menu/game scenes —
    // that must NOT kill the heartbeat (sprites + onEnterFrame keep running).
    // A SWF root timeline plays and loops by default. Frame scripts and calls to
    // stop() can pause it; play() and gotoAndPlay() resume from the current frame.
    playing: true,
    loop: true,
    // The player's Loop command may override a final stop. Ordinary timeline playback
    // always honors frame scripts, including a game that runs on its last frame.
    overrideFinalStop: false,
    _timer: null,
    _ticks: 0,
    /** Start FPS heartbeat (sprites + enterFrame + optional main advance). */
    start: function () {
      var self = this;
      if (self._timer) return;
      // Paint stays aligned with rAF while updates follow the live stage cadence.
      var acc = 0;
      var last = null;
      function pump(now) {
        self._timer = requestAnimationFrame(pump);
        var stageRate = !EMBEDDED_TIMELINE && typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage?.frameRate;
        var rate = Number.isFinite(stageRate) && stageRate > 0 ? stageRate : FRAME_RATE;
        var frameMs = Math.max(1, 1000 / (rate || 30));
        var dt = last == null ? 0 : now - last;
        last = now;
        // Discard excess elapsed time and present only the last catch-up tick.
        acc += Math.min(dt, frameMs * 3);
        var steps = Math.min(3, Math.floor(acc / frameMs));
        acc -= steps * frameMs;
        for (var i = 0; i < steps; i++) self.tick(i < steps - 1);
        if (steps === 0 && self._needPaint) {
          self._needPaint = false;
          try { self.render(); } catch (_) {}
        }
      }
      self._timer = requestAnimationFrame(pump);
    },
    setPlayback: function (playing) {
      // A play/stop issued after a frame script queues a goto also applies at the landing.
      if (_pendingRootGoto) _pendingRootGoto.playing = playing;
      this.playing = playing;
      if (playing) {
        if (_rootStreamTrack) _rootStreamTrack.blocked = false;
        resetSpriteStreamBlocks();
      }
      var main = typeof window !== 'undefined' && window.__swoof && window.__swoof.main;
      if (main) main._playing = playing;
    },
    setStreamPlaybackSuspended: function (suspended) {
      _streamPlaybackSuspended = suspended;
      if (!suspended) {
        if (_rootStreamTrack) _rootStreamTrack.blocked = false;
        resetSpriteStreamBlocks();
      }
      syncStreamAudio();
    },
    play: function () {
      this.setPlayback(true);
      syncStreamAudio();
      this.start();
    },
    stop: function () {
      this.setPlayback(false);
      syncStreamAudio();
      this.start();
    },
    goto: function (f, scene, sceneBias, playing) {
      // Explicit seeks align audio even when they land on the same or next frame.
      if (_rootStreamTrack) _rootStreamTrack.primed = false;
      var queued = _landingRootFrame;
      landRootFrame(resolveFrame(f, scene, sceneBias), playing, false);
      if (!queued) {
        this.start();
        syncStreamAudio();
        this.render();
      }
    },
    gotoAndPlay: function (f) {
      this.goto(f, arguments[1], arguments[2], true);
    },
    gotoAndStop: function (f) {
      this.goto(f, arguments[1], arguments[2], false);
    },
    nextFrame: function () { this.gotoAndStop(Math.min(this.frame + 2, FRAME_COUNT)); },
    prevFrame: function () { this.gotoAndStop(Math.max(this.frame, 1)); },
    nextScene: function () { jumpScene(1); },
    prevScene: function () { jumpScene(-1); },
    gotoScene: function (name) {
      for (var i = 0; i < SCENES.length; i++) if (SCENES[i].name === String(name)) {
        this.gotoAndStop(SCENES[i].offset + 1); return;
      }
    },
    rebuild: function () {
      // Reconstruct authored placements without resetting AVM1 script-owned clips.
      var dynamicEntries = [];
      for (var k in displayList) {
        if (displayList[k] && displayList[k]._avm1Dynamic) dynamicEntries.push([k, displayList[k]]);
        delete displayList[k];
      }
      var target = this.frame | 0;
      for (var i = 0; i <= target && i < FRAMES.length; i++) applyFrame(FRAMES[i], i);
      for (var entry of dynamicEntries) {
        var key = entry[0];
        if (displayList[key] && entry[1]._clip) {
          key = 'avm1:root:' + key;
          entry[1]._clip._swoofDisplayDepth = key;
        }
        displayList[key] = entry[1];
      }
      if (typeof ${bridge}createMovieClip === 'function') return;
      // Ensure on-stage sprites have playheads (and frame-0 scripts once)
      var entries = sortedDisplayEntries();
      for (var d = 0; d < entries.length; d++) {
        var e = entries[d].entry;
        if (!e || e.characterId == null || e._clip?._swoofClonePlayhead) continue;
        var info = CHARACTERS[String(e.characterId)];
        if (!info || info.type !== 'sprite') continue;
        var sp = ensureSpritePlay(e.characterId, (info.frames && info.frames.length) || 1);
        if (sp._booted) continue;
        sp._booted = true;
        try { runSpriteFrameScripts(e.characterId, sp.frame | 0); } catch (_) {}
      }
    },
    /** Run root DoAction + AS3 addFrameScript for the current scene frame. */
    enterFrameScripts: function () {
      // Forward seeks reconstruct intermediate placements. Their library
      // initializers must also be available before creating those instances.
      while (nextRootInitializerFrame < rootInitializers.length && nextRootInitializerFrame <= (this.frame | 0)) {
        runRootAvm1Scripts(rootInitializers[nextRootInitializerFrame++]);
      }
      // One host only: document class (AS3) wins when present — never sync onto the
      // plain timeline root first or SymbolClass scripts call root.register_glow
      // before MainTimeline exists.
      var main = (typeof window !== 'undefined' && window.__swoof && window.__swoof.main) || null;
      var host = main || ((typeof ${bridge}root !== 'undefined' && ${bridge}root) ? ${bridge}root : null);
      try {
        if (host) syncNamedInstances(host);
        // Root DoAction sees initialized, constructed placements. Their frame
        // actions and load events still wait for sprite entry.
        if (!main && typeof ${bridge}_avm1ConstructRootClasses === 'function') {
          ${call('_avm1ConstructRootClasses')}(FRAME_SCRIPTS[this.frame | 0]);
        }
        syncSpriteEventSounds();
      } catch (_) {}
      try {
        runFrameScripts(this.frame | 0);
      } catch (err) {
        if (typeof console !== 'undefined') console.warn('swoof: frame scripts', err && err.message ? err.message : err);
      }
      if (main) {
        constructPlacedChildren(main, timeline);
        try { runAs3FrameScripts(main, this.frame | 0); } catch (_) {}
        runPlacedSpriteFrames(main);
      }
    },
    /** Boot/land helper: scripts then paint. */
    enter: function () {
      this._entered = true;
      landRootFrame(this.frame, null, true);
      syncStreamAudio();
      try {
        if (typeof ${bridge}_enterFrameAll === 'function') ${call('_enterFrameAll')}();
      } catch (err3) {
        if (typeof console !== 'undefined') console.warn('swoof: enterFrame', err3 && err3.message ? err3.message : err3);
      }
      try { this.render(); } catch (err4) {
        if (typeof console !== 'undefined') console.warn('swoof: render', err4 && err4.message ? err4.message : err4);
      }
    },
    tick: function (skipPaint) {
      this._ticks = (this._ticks | 0) + 1;
      if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.beginFrameConstruction) {
        __swoof_swflib.beginFrameConstruction();
      }
      // 1) Advance main scene timeline only while playing
      if (this.playing) {
        if (this.frame < FRAME_COUNT - 1) {
          landRootFrame(this.frame + 1, null, false);
          if (this.loop && this.overrideFinalStop && this.frame === FRAME_COUNT - 1) this.setPlayback(true);
        }
        else if (!this.loop) this.setPlayback(false);
        else if (FRAME_COUNT > 1) landRootFrame(0, null, false);
      }
      // 2) Always: sprite animations + onEnterFrame + AS3 beacon + paint
      try {
        advanceSprites();
        syncSpriteEventSounds();
      } catch (_) {}
      try {
        if (typeof ${bridge}_enterFrameAll === 'function') ${call('_enterFrameAll')}();
      } catch (_) {}
      try {
        if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.pulseFrameEvents) {
          __swoof_swflib.pulseFrameEvents();
        }
      } catch (_) {}
      syncStreamAudio();
      if (!skipPaint) {
        try { this.render(); } catch (_) {}
      }
    },
    hasAvm1ButtonKeyPress: function (keyPress) {
      return _overlayItems.some(function (item) {
        return item.kind === 'button' && !isDisabledAvm1Control(item.clip) && BUTTON_ACTIONS[String(item.characterId)]?.actions.some(function (action) {
          return (action.conditions.keyPress | 0) === keyPress;
        });
      });
    },
    activateAvm1FocusedButton: function (clip) {
      if (isDisabledAvm1Control(clip)) return false;
      var item = _overlayItems.find(function (candidate) {
        return candidate.kind === 'button' && candidate.clip === clip && candidate.info?.type === 'button';
      });
      if (!item) return false;
      var state = _buttonInputStates[itemButtonKey(item)] || 'idle';
      if (state === 'overDown' || state === 'outDown') return false;
      fireHudEvent(item, 'press', { name: 'overUpToOverDown', to: 'overDown' });
      fireHudEvent(item, 'release', { name: 'overDownToOverUp', from: 'overDown', to: state });
      return true;
    },
    render: function () {
      this._needPaint = false;
      renderDisplayList(ctx);
    }
  };

  // Prime frame 1 placements for constructors without booting its scripts.
  applyFrame(FRAMES[0], 0);
`;
}

export function emitButtonActionTable(characters) {
  const entries = [];
  for (const [id, info] of Object.entries(characters || {})) {
    if (!info || (info.type !== 'button' && !info.studioControl)) continue;
    const actions = (info.actions || []).map((action) => {
      const conditions = JSON.stringify(action.conditions || {});
      const script = action.script || '';
      return `{conditions:${conditions},run:function(){\n${script}\n}}`;
    });
    entries.push(`${JSON.stringify(id)}:{trackAsMenu:${!!info.trackAsMenu},actions:[${actions.join(',')}]}`);
  }
  return `{${entries.join(',')}}`;
}
