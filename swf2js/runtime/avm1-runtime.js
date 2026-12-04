import { createXMLNodeClass } from '../../swooflib/xml-node.js';
import { avm1KeyPressCode, buttonRecordsFor as getButtonRecords, compareDisplayDepthPaths, drawPathBounds, findTimelineLabel, frameHasLabel, hasAvm1ButtonHandlers, morphBoundsFor, morphDrawsFor as getMorphDraws, pixelHintPath, pointInStrokePlan as mapStrokePoint, pointOnStroke as strokeContainsPoint, prepareStrokeOutput as planStrokeOutput, transformFillToOutputPixels, transformPathToOutputPixels } from '../transpiler/timeline/timeline-codegen.js';

// Keep these local names stable when the hit-test functions are emitted as source.
const buttonRecordsFor = getButtonRecords;
const pointOnStroke = strokeContainsPoint;
const pointInStrokePlan = mapStrokePoint;
const prepareStrokeOutput = planStrokeOutput;
const morphDrawsFor = getMorphDraws;

/** CLIPEVENTFLAGS bit → AVM1 handler property name */
export const CLIP_EVENT_HANDLERS = [
  [0x00001, 'onLoad'],
  [0x00002, 'onEnterFrame'],
  [0x00004, 'onUnload'],
  [0x00008, 'onMouseMove'],
  [0x00010, 'onMouseDown'],
  [0x00020, 'onMouseUp'],
  [0x00040, 'onKeyDown'],
  [0x00080, 'onKeyUp'],
  [0x00100, 'onData'],
  [0x00200, 'onInitialize'],
  [0x00400, 'onPress'],
  [0x00800, 'onRelease'],
  [0x01000, 'onReleaseOutside'],
  [0x02000, 'onRollOver'],
  [0x04000, 'onRollOut'],
  [0x08000, 'onDragOver'],
  [0x10000, 'onDragOut'],
  [0x20000, 'onKeyPress'],
  [0x40000, 'onConstruct'],
];

// ---- AVM1 built-in object stubs ----
// The same source supports standalone scripts and the shared player factory.

function composeAvm1HitMatrix(a, b) {
  if (!a) return b;
  if (!b) return a;
  return {
    a: a.a * b.a + a.c * b.b, b: a.b * b.a + a.d * b.b,
    c: a.a * b.c + a.c * b.d, d: a.b * b.c + a.d * b.d,
    tx: a.a * (b.tx || 0) + a.c * (b.ty || 0) + (a.tx || 0),
    ty: a.b * (b.tx || 0) + a.d * (b.ty || 0) + (a.ty || 0),
  };
}

function avm1ClipMatrixFromScalars(clip) {
  var tx = (+clip.x || 0) * 20, ty = (+clip.y || 0) * 20;
  var unit = clip._swoofAvm1TextField ? 1 : 100;
  var scaleX = Number(clip.scaleX ?? unit), scaleY = Number(clip.scaleY ?? unit);
  var rotation = +clip.rotation || 0;
  var authored = clip._swoofAuthoredMatrix;
  if (authored && scaleX === clip._swoofAuthoredScaleX && scaleY === clip._swoofAuthoredScaleY &&
      rotation === clip._swoofAuthoredRotation) {
    return { a: authored.a, b: authored.b, c: authored.c, d: authored.d, tx: tx, ty: ty };
  }
  var angle = rotation * Math.PI / 180;
  if (authored) {
    var originalX = clip._swoofAuthoredScaleX ?? Math.hypot(authored.a, authored.b) * unit;
    var originalY = clip._swoofAuthoredScaleY ?? Math.hypot(authored.c, authored.d) * unit;
    var originalAngle = clip._swoofAuthoredRotation ?? Math.atan2(authored.b, authored.a) * 180 / Math.PI;
    var delta = (rotation - originalAngle) * Math.PI / 180;
    var deltaCos = Math.cos(delta), deltaSin = Math.sin(delta);
    // Each authored column carries its orientation, even when the axes aren't perpendicular.
    var xRatio = scaleX / originalX, yRatio = scaleY / originalY;
    return {
      a: originalX ? (authored.a * deltaCos - authored.b * deltaSin) * xRatio : Math.cos(angle) * scaleX / unit,
      b: originalX ? (authored.a * deltaSin + authored.b * deltaCos) * xRatio : Math.sin(angle) * scaleX / unit,
      c: originalY ? (authored.c * deltaCos - authored.d * deltaSin) * yRatio : -Math.sin(angle) * scaleY / unit,
      d: originalY ? (authored.c * deltaSin + authored.d * deltaCos) * yRatio : Math.cos(angle) * scaleY / unit,
      tx: tx, ty: ty,
    };
  }
  var sx = scaleX / unit, sy = scaleY / unit;
  var cos = Math.cos(angle), sin = Math.sin(angle);
  return { a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy, tx: tx, ty: ty };
}

function avm1HitLocalMatrix(clip, fallback) {
  return clip ? avm1ClipMatrixFromScalars(clip) : fallback;
}

function avm1HitPointInLocal(matrix, point) {
  if (!matrix) return point;
  var det = matrix.a * matrix.d - matrix.b * matrix.c;
  if (!det) return null;
  var x = point.x - (matrix.tx || 0) / 20, y = point.y - (matrix.ty || 0) / 20;
  return { x: (matrix.d * x - matrix.c * y) / det, y: (-matrix.b * x + matrix.a * y) / det };
}

export function hitTestAvm1ShapeGeometry(characters, characterId, point, dynamicDraws, spritePlay, instance, depth = 0, matrix, fillsOnly = false, stagePoint, morphRatio, draggedClip, visibleOnly = !!draggedClip) {
  if (!point || depth > 24) return null;
  if (instance && (instance._swoofMovieUnloaded || instance === draggedClip || (visibleOnly && instance.visible === false))) return false;
  if (depth && instance && stagePoint && typeof _avm1IsMask === 'function' &&
      (_avm1IsMask(instance) || (instance._swoofMask && !_avm1MaskContains(instance._swoofMask, stagePoint.x, stagePoint.y)))) return false;
  var info = characters && characters[String(characterId)];
  function bitmapImageHit(image) {
    if (!image) return false;
    var width = image.naturalWidth || image.width;
    var height = image.naturalHeight || image.height;
    var inside = point.x >= 0 && point.y >= 0 && point.x < width && point.y < height;
    var bitmapRuntime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    return inside && (!fillsOnly || !bitmapRuntime?.bitmapStencilHasPixel ||
      bitmapRuntime.bitmapStencilHasPixel(image, point.x, point.y, width));
  }
  if (instance?._swoofAttachedBitmap || instance?._swoofLoadedImage) return bitmapImageHit(instance._swoofLoadedImage);
  function contoursFor(commands) {
    var contours = [], contour = null, x = 0, y = 0;
    function begin(px, py) { contour = [[px, py]]; contours.push(contour); x = px; y = py; }
    function flatten(x0, y0, cx, cy, x1, y1, level) {
      var dx = x1 - x0, dy = y1 - y0, len = Math.sqrt(dx * dx + dy * dy);
      var flat = len ? Math.abs(dy * cx - dx * cy + dx * y0 - dy * x0) / len : Math.hypot(cx - x0, cy - y0);
      if (flat <= 0.05 || level >= 12) { contour.push([x1, y1]); return; }
      var x01 = (x0 + cx) / 2, y01 = (y0 + cy) / 2;
      var x12 = (cx + x1) / 2, y12 = (cy + y1) / 2;
      var xm = (x01 + x12) / 2, ym = (y01 + y12) / 2;
      flatten(x0, y0, x01, y01, xm, ym, level + 1);
      flatten(xm, ym, x12, y12, x1, y1, level + 1);
    }
    for (var i = 0; i < (commands || []).length; i++) {
      var cmd = commands[i];
      if (!cmd || !cmd.length) continue;
      if (cmd[0] === 'M') begin(+cmd[1], +cmd[2]);
      else if (cmd[0] === 'L') {
        if (!contour) begin(x, y);
        x = +cmd[1]; y = +cmd[2]; contour.push([x, y]);
      } else if (cmd[0] === 'Q') {
        if (!contour) begin(x, y);
        var x0 = x, y0 = y, cx = +cmd[1], cy = +cmd[2], x1 = +cmd[3], y1 = +cmd[4];
        flatten(x0, y0, cx, cy, x1, y1, 0); x = x1; y = y1;
      } else if (cmd[0] === 'Z' && contour && contour.length) {
        var start = contour[0];
        if (x !== start[0] || y !== start[1]) contour.push([start[0], start[1]]);
        contour.closed = true;
        x = start[0]; y = start[1]; contour = null;
      }
    }
    return contours;
  }
  function drawHit(draw, evenOdd) {
    if (!draw || !Array.isArray(draw.path) || !draw.path.length) return null;
    for (var c = 0; c < draw.path.length; c++) {
      var op = draw.path[c] && draw.path[c][0];
      if (op !== 'M' && op !== 'L' && op !== 'Q' && op !== 'Z') return null;
    }
    var contours = contoursFor(draw.path), crossings = 0, winding = 0;
    for (var ci = 0; draw.fill && ci < contours.length; ci++) {
      var pts = contours[ci];
      if (pts.length < 2) continue;
      var first = pts[0], last = pts[pts.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) pts = pts.concat([[first[0], first[1]]]);
      for (var i = 1; i < pts.length; i++) {
        var a = pts[i - 1], b = pts[i];
        var dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
        var t = len2 ? Math.max(0, Math.min(1, ((point.x - a[0]) * dx + (point.y - a[1]) * dy) / len2)) : 0;
        var ex = a[0] + t * dx - point.x, ey = a[1] + t * dy - point.y;
        if (ex * ex + ey * ey < 0.0001) return true;
        if ((a[1] > point.y) !== (b[1] > point.y)) {
          var crossX = a[0] + (point.y - a[1]) * dx / dy;
          if (crossX > point.x) crossings++;
        }
        if (a[1] <= point.y && b[1] > point.y && dx * (point.y - a[1]) - (point.x - a[0]) * dy > 0) winding++;
        else if (a[1] > point.y && b[1] <= point.y && dx * (point.y - a[1]) - (point.x - a[0]) * dy < 0) winding--;
      }
    }
    if (draw.fill && (draw.evenOdd || evenOdd ? crossings % 2 === 1 : winding !== 0)) return true;
    if (!fillsOnly && draw.stroke) {
      var plan = prepareStrokeOutput(draw.stroke, draw.path, matrix, dynamicDraws == null);
      var strokePoint = pointInStrokePlan(plan, point);
      var radius = (plan.width || 1) / 2;
      return pointOnStroke(plan.commands === draw.path ? contours : contoursFor(plan.commands),
        strokePoint.x, strokePoint.y, draw.stroke, radius);
    }
    return false;
  }
  function drawsHit(draws, evenOdd, emptyResult) {
    if (!Array.isArray(draws)) return null;
    if (!draws.length) return emptyResult === undefined ? null : emptyResult;
    var unsupported = false;
    for (var i = 0; i < draws.length; i++) {
      var hit = drawHit(draws[i], evenOdd);
      if (hit === true) return true;
      if (hit == null) unsupported = true;
    }
    return unsupported ? null : false;
  }
  var dynamicHit = drawsHit(dynamicDraws, false, false);
  if (dynamicHit === true || (fillsOnly && dynamicDraws != null)) return dynamicHit;
  var hasDynamicChildren = false, unknownDynamicGeometry = false;
  function hitsDynamicChildren(excludedAtDepth) {
    if (fillsOnly || !instance?._swoofChildren) return false;
    for (var dynamicChild of Object.values(instance._swoofChildren)) {
      if (dynamicChild.parent !== instance || dynamicChild._swoofDetached) continue;
      var effectiveDepth = (dynamicChild._swoofSwappedDepth ?? (dynamicChild._swoofDepth | 0)) + 16384;
      if (excludedAtDepth?.(effectiveDepth)) {
        hasDynamicChildren = true;
        continue;
      }
      var childMatrix = avm1HitLocalMatrix(dynamicChild);
      var dynamicPoint = avm1HitPointInLocal(childMatrix, point);
      if (!dynamicPoint) continue;
      var dynamicChildHit = hitTestAvm1ShapeGeometry(characters, dynamicChild._swoofCharacterId ?? dynamicChild._swoofSpriteId,
        dynamicPoint, dynamicChild._swoofDraws, spritePlay, dynamicChild, depth + 1,
        composeAvm1HitMatrix(matrix, childMatrix), false, stagePoint, undefined, draggedClip, visibleOnly);
      if (dynamicChildHit === true) return true;
      if (dynamicChildHit == null) unknownDynamicGeometry = true;
      else hasDynamicChildren = true;
    }
    return false;
  }
  var authoredSprite = info?.type === 'sprite' && Array.isArray(info.frames);
  if (!authoredSprite && hitsDynamicChildren()) return true;
  if (!info) return unknownDynamicGeometry ? null : hasDynamicChildren ? false : dynamicHit;
  if (info.type === 'bitmap' && typeof _avm1Host !== 'undefined' && _avm1Host.loaded) {
    return dynamicHit === true || bitmapImageHit(_avm1Host.loaded[info.assetId ?? characterId]);
  }
  if (info.type === 'shape') return drawsHit(morphDrawsFor(info, morphRatio ?? instance?._swoofMaskRatio), !!info.evenOdd);
  if (info.type === 'button') {
    var unsupportedButtonRecord = false;
    for (var record of buttonRecordsFor(info, fillsOnly ? 'up' : 'hit')) {
      var result = hitTestAvm1ShapeGeometry(characters, record.characterId, avm1HitPointInLocal(record.matrix, point), null,
        fillsOnly ? spritePlay : null, null, depth + 1, composeAvm1HitMatrix(matrix, record.matrix), fillsOnly);
      if (result === true) return true;
      if (result == null) unsupportedButtonRecord = true;
    }
    return unsupportedButtonRecord ? null : false;
  }
  if (authoredSprite) {
    var playhead = instance?._swoofTimelinePlayhead || instance?._swoofClonePlayhead || (spritePlay && spritePlay[String(characterId)]);
    var frameIndex = playhead ? playhead.frame | 0 : instance && instance.currentFrame != null ? (instance.currentFrame | 0) - 1 : 0;
    frameIndex = Math.max(0, Math.min(info.frames.length - 1, frameIndex));
    var entries = Object.create(null);
    for (var fi = 0; fi <= frameIndex; fi++) {
      var frame = info.frames[fi];
      if (!frame) continue;
      for (var ri = 0; ri < (frame.removes || []).length; ri++) delete entries[frame.removes[ri]];
      for (var pi = 0; pi < (frame.places || []).length; pi++) {
        var place = frame.places[pi], prior = entries[place.depth];
        if (place.remove) {
          if (place.removeCharacterId == null || place.removeCharacterId === prior?.characterId) delete entries[place.depth];
          continue;
        }
        if (place.tabIndex != null || (place.move && !prior && place.characterId == null)) continue;
        if (place.move && prior) {
          if (place.characterId != null) prior.characterId = place.characterId;
          if (place.matrix) prior.matrix = place.matrix;
          if (place.name != null) prior.name = place.name;
          if (place.visible != null) prior.visible = place.visible;
          if (place.clipDepth != null) prior.clipDepth = place.clipDepth || undefined;
          if (place.ratio != null) prior.ratio = place.ratio;
        } else {
          entries[place.depth] = {
            characterId: place.characterId != null ? place.characterId : prior && prior.characterId,
            matrix: place.matrix || prior && prior.matrix,
            name: place.name ?? prior?.name ?? '',
            visible: place.visible ?? prior?.visible,
            clipDepth: place.clipDepth != null ? place.clipDepth || undefined : prior?.clipDepth,
            ratio: place.ratio ?? prior?.ratio,
          };
        }
      }
    }
    var depths = Object.keys(entries).map(Number).sort(function (a, b) { return b - a; });
    var maskDepths = depths.filter(function (d) {
      return entries[d].clipDepth != null && !instance?._swoofSpriteChildren?.[characterId + ':' + d]?._swoofTimelineMaskOverridden;
    });
    function excludedByMask(effectiveDepth) {
      return maskDepths.some(function (maskDepth) {
        var mask = entries[maskDepth];
        if (maskDepth >= effectiveDepth || effectiveDepth > mask.clipDepth) return false;
        var maskClip = instance?._swoofSpriteChildren?.[characterId + ':' + maskDepth];
        var local = avm1HitLocalMatrix(maskClip, mask.matrix);
        var localPoint = avm1HitPointInLocal(local, point);
        return !localPoint || hitTestAvm1ShapeGeometry(characters, mask.characterId, localPoint, null,
          spritePlay, maskClip, depth + 1, composeAvm1HitMatrix(matrix, local), true, undefined, mask.ratio) === false;
      });
    }
    if (hitsDynamicChildren(excludedByMask)) return true;
    var hasGeometry = hasDynamicChildren || dynamicHit === false, hasUnsupportedGeometry = unknownDynamicGeometry;
    for (var di = 0; di < depths.length; di++) {
      var childDepth = depths[di], entry = entries[childDepth];
      var child = instance?._swoofSpriteChildren?.[characterId + ':' + childDepth] ||
        (entry.name && instance ? instance[entry.name] : null);
      if (entry.characterId == null || entry.visible === false ||
          (entry.clipDepth != null && !child?._swoofTimelineMaskOverridden)) continue;
      // Script hitTest still includes a child that hid itself. Pointer tests opt into visibleOnly.
      if (visibleOnly && child && child.visible === false) continue;
      var effectiveDepth = child?._swoofSwappedDepth == null ? childDepth : child._swoofSwappedDepth + 16384;
      if (excludedByMask(effectiveDepth)) continue;
      var localMatrix = avm1HitLocalMatrix(child, entry.matrix);
      var childPoint = avm1HitPointInLocal(localMatrix, point);
      if (!childPoint) continue;
      var childDraws = child && child._swoofDraws;
      var childHit = hitTestAvm1ShapeGeometry(characters, entry.characterId, childPoint, childDraws, spritePlay, child, depth + 1,
        composeAvm1HitMatrix(matrix, localMatrix), fillsOnly, stagePoint, entry.ratio, draggedClip, visibleOnly);
      if (childHit === true) return true;
      if (childHit == null) hasUnsupportedGeometry = true;
      else hasGeometry = true;
    }
    if (hasUnsupportedGeometry) return null;
    if (hasGeometry || depths.length) return false;
    return null;
  }
  return null;
}

export function hitTestAvm1ClipGeometry(characters, clip, x, y, spritePlay, draggedClip, visibleOnly) {
  if (!clip) return null;
  if (!Number.isFinite(+x) || !Number.isFinite(+y) || clip._swoofDetached) return false;
  var stagePoint = { x: +x, y: +y };
  if (typeof _avm1PassesMasks === 'function' && !_avm1PassesMasks(clip, stagePoint.x, stagePoint.y)) return false;
  var matrix;
  if (typeof _clipWorldMatrix === 'function') matrix = _clipWorldMatrix(clip);
  else {
    matrix = avm1HitLocalMatrix(clip);
    var seen = new Set([clip]);
    for (var owner = clip.parent; owner && !seen.has(owner); owner = owner.parent) {
      seen.add(owner);
      matrix = composeAvm1HitMatrix(avm1HitLocalMatrix(owner), matrix);
    }
  }
  var point = avm1HitPointInLocal(matrix, stagePoint);
  if (!point) return false;
  var id = clip._swoofCharacterId != null ? clip._swoofCharacterId : clip._swoofSpriteId;
  return hitTestAvm1ShapeGeometry(characters, id, point, clip._swoofDraws,
    spritePlay, clip, 0, matrix, false, stagePoint, undefined, draggedClip, visibleOnly);
}

export function dispatchAvm1ClipKeyEvent(rootClip, clips, eventName, keyCode, onKeyPress, reportError,
  invoke = (clip, handler) => handler.call(clip), seen = new Set()) {
  if (!rootClip || !clips || (eventName !== 'onKeyDown' && eventName !== 'onKeyUp')) return 0;
  var delivered = 0;
  function avm1ClipDepth(clip) {
    if (clip && typeof clip.getDepth === 'function') {
      var depth = clip.getDepth();
      if (Number.isFinite(depth)) return depth;
    }
    return 0;
  }
  function orderedAvm1Children(clip) {
    var listed = new Set();
    var children = [];
    for (var group of [clip._swoofRootChildren, clip._swoofSpriteChildren, clip._swoofChildren]) {
      for (var child of Object.values(group || {})) {
        if (!child || child.parent !== clip || listed.has(child)) continue;
        listed.add(child);
        children.push(child);
      }
    }
    children.sort(function (a, b) { return avm1ClipDepth(a) - avm1ClipDepth(b) || 0; });
    return children;
  }
  function visit(clip) {
    if (!clip || (typeof clip !== 'object' && typeof clip !== 'function') || clip._swoofDetached || seen.has(clip)) return;
    seen.add(clip);
    var handler = clip[eventName];
    if (typeof handler === 'function') {
      try { invoke(clip, handler); delivered++; }
      catch (err) {
        if (reportError) reportError('swoof: ' + eventName, err, 'message');
        else if (typeof console !== 'undefined' && console.warn) console.warn('swoof: ' + eventName, err && err.message ? err.message : err);
      }
    }
    if (eventName === 'onKeyDown' && keyCode) {
      var keyHandlers = clip._swoofKeyPressHandlers;
      var prefix = String(keyCode | 0) + ':';
      if (keyHandlers) {
        Object.keys(keyHandlers).forEach(function (key) {
          if (key.indexOf(prefix) !== 0 || typeof keyHandlers[key] !== 'function') return;
          if (onKeyPress) onKeyPress();
          try { invoke(clip, keyHandlers[key]); delivered++; }
          catch (err) {
            if (reportError) reportError('swoof: onKeyPress', err, 'message');
            else if (typeof console !== 'undefined' && console.warn) console.warn('swoof: onKeyPress', err && err.message ? err.message : err);
          }
        });
      }
    }
    for (var child of orderedAvm1Children(clip)) visit(child);
  }
  visit(rootClip);
  if (!rootClip._swoofRootChildren) {
    Object.keys(rootClip).forEach(function (key) { visit(rootClip[key]); });
    Object.keys(clips).forEach(function (key) { visit(clips[key]); });
  }
  return delivered;
}

const standaloneTimelineHelpers = {
  buttonRecordsFor, compareDisplayDepthPaths, drawPathBounds, frameHasLabel, findTimelineLabel, morphBoundsFor, morphDrawsFor, pixelHintPath, pointOnStroke, pointInStrokePlan, prepareStrokeOutput,
  transformFillToOutputPixels, transformPathToOutputPixels,
};
const standaloneTimelineHelperSource = Object.entries(standaloneTimelineHelpers)
  .map(([name, helper]) => `var ${name} = ${helper.toString()};`).join('\n');

export function _avm1Substring(string, index, count, multibyte) {
  index = Number(index);
  count = Number(count);
  if (!Number.isInteger(index) || !Number.isInteger(count)) return '';
  const start = Math.max(0, index - 1);
  const end = count < 0 ? undefined : start + count;
  return multibyte
    ? Array.from(string).slice(start, end).join('')
    : string.slice(start, end);
}

export function _avm1RandomNumber(maximum) {
  const bound = Math.min(Math.trunc(maximum), 0x7fffffff);
  return bound > 0 ? Math.floor(Math.random() * bound) : 0;
}

export function _avm1CharToCode(value) {
  return String(value).codePointAt(0) || 0;
}

export function _avm1CodeToChar(value) {
  return String.fromCodePoint(Math.max(0, Math.min(0x10ffff, Math.trunc(Number(value) || 0))));
}

const avm1RuntimeBody = `
var composeAvm1HitMatrix = ${composeAvm1HitMatrix.toString()};
var avm1ClipMatrixFromScalars = ${avm1ClipMatrixFromScalars.toString()};
var avm1HitLocalMatrix = ${avm1HitLocalMatrix.toString()};
var avm1HitPointInLocal = ${avm1HitPointInLocal.toString()};
var hitTestAvm1ShapeGeometry = ${hitTestAvm1ShapeGeometry.toString()};
var hitTestAvm1ClipGeometry = ${hitTestAvm1ClipGeometry.toString()};
var _dispatchAvm1ClipKeyEvent = ${dispatchAvm1ClipKeyEvent.toString()};
var avm1ClipKeyPressCode = ${avm1KeyPressCode.toString()};
function avm1ClipDepth(clip) {
  if (clip && typeof clip.getDepth === 'function') {
    var depth = clip.getDepth();
    if (Number.isFinite(depth)) return depth;
  }
  return 0;
}
function orderedAvm1Children(clip) {
  var listed = new Set();
  var children = [];
  for (var group of [clip._swoofRootChildren, clip._swoofSpriteChildren, clip._swoofChildren]) {
    for (var child of Object.values(group || {})) {
      if (!child || child.parent !== clip || listed.has(child)) continue;
      listed.add(child);
      children.push(child);
    }
  }
  children.sort(function (a, b) { return avm1ClipDepth(a) - avm1ClipDepth(b) || 0; });
  return children;
}
// swoof AVM1 clip runtime — player APIs come from swflib.js
var Color = (typeof As2Color !== 'undefined') ? As2Color : (typeof Color !== 'undefined' ? Color : function () {});
function ContextMenu(callback) {
  this.customItems = [];
  this.builtInItems = { zoom: true, quality: true, play: true, loop: true, rewind: true, forward_back: true, print: true };
  this.onSelect = callback;
}
ContextMenu.prototype.hideBuiltInItems = function () {
  for (var name in this.builtInItems) this.builtInItems[name] = false;
};
ContextMenu.prototype.copy = function () {
  var menu = new ContextMenu(this.onSelect);
  Object.assign(menu.builtInItems, this.builtInItems);
  menu.customItems = this.customItems.map(function (item) { return item && typeof item.copy === 'function' ? item.copy() : item; });
  return menu;
};
function ContextMenuItem(caption, callback, separatorBefore, enabled, visible) {
  if (typeof caption === 'function') { var original = caption; caption = callback; callback = original; }
  this.onSelect = callback;
  this.caption = caption == null ? '' : String(caption);
  this.enabled = enabled === undefined || !!enabled;
  this.visible = visible === undefined || !!visible;
  this.separatorBefore = !!separatorBefore;
}
ContextMenuItem.prototype.copy = function () {
  return new ContextMenuItem(this.caption, this.onSelect, this.separatorBefore, this.enabled, this.visible);
};
// Prefer live swflib Key (keydown listeners). Capture-at-load stub always returned false.
var _KeyImpl = (typeof Key !== 'undefined' && Key && typeof Key.isDown === 'function')
  ? Key
  : {
      _down: Object.create(null),
      _toggled: Object.create(null),
      _last: 0,
      isDown: function (code) { return !!this._down[code | 0]; },
      isToggled: function (code) { return !!this._toggled[code | 0]; },
      getCode: function () { return this._last; },
      getAscii: function () { return this._last; },
      BACKSPACE: 8, END: 35, HOME: 36, CAPSLOCK: 20, SPACE: 32, ENTER: 13, UP: 38, DOWN: 40, LEFT: 37, RIGHT: 39
    };
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !_KeyImpl._swoofBound) {
  _KeyImpl._swoofBound = true;
  if (!_KeyImpl._down) _KeyImpl._down = Object.create(null);
  function recordKey(e, pressed) {
    _KeyImpl._down[e.keyCode] = pressed;
    _KeyImpl._last = e.keyCode;
    if (_KeyImpl._toggled && typeof e.getModifierState === 'function') {
      _KeyImpl._toggled[20] = e.getModifierState('CapsLock');
      _KeyImpl._toggled[144] = e.getModifierState('NumLock');
    }
  }
  window.addEventListener('keydown', function (e) { recordKey(e, true); }, true);
  window.addEventListener('keyup', function (e) { recordKey(e, false); }, true);
  window.addEventListener('blur', function () {
    for (var code of Object.keys(_KeyImpl._down)) delete _KeyImpl._down[code];
  }, true);
}
try { if (typeof globalThis !== 'undefined') globalThis.Key = _KeyImpl; } catch (_) {}

// AS2 MovieClip used as class prototype base (mx.core.UIObject extends MovieClip).
// Must support addProperty — Flash getter/setter install used by component framework.
var _avm1MovieClips = new WeakSet();
var _avm1ClipRaw = new WeakMap();
var avm1AutoClipDimension = Symbol('authored clip dimension');
var avm1AttachedClipSizes = new WeakMap();
var avm1AttachedClipDimensions = {
  width: avm1AttachedClipDimension('width'),
  height: avm1AttachedClipDimension('height'),
};
var _avm1ScriptX = Symbol('x');
var _avm1ScriptY = Symbol('y');
var avm1NameMember = Symbol('name');
function _avm1InstanceName(clip) {
  var raw = _avm1ClipRaw.get(clip);
  return raw ? raw.name : clip?.name;
}
function Avm1MovieClip() {
  _avm1MovieClips.add(this);
  if (this.parent && this._swoofChildren) return;
  this.x = 0; this.y = 0; this.scaleX = 100; this.scaleY = 100;
  this.width = 0; this.height = 0; this.alpha = 100; this.visible = true;
  this.rotation = 0;
  // Leave name undefined — mx UIObject.constructObject bails when name == undefined
  // so prototype = new UIObject() does not run init/getters (would stack-overflow).
  this.parent = null;
  this.currentFrame = 1; this.totalFrames = 1; this.framesLoaded = 1;
  this._swoofDepth = 0; this._swoofChildren = Object.create(null);
}
function _avm1ObjectAddProperty(name, getter, setter) {
  // CallMethod arg order is now [name, getter, setter]; also accept reversed.
  var n = name, g = getter, s = setter;
  if (typeof n !== 'string' && typeof s === 'string') { n = setter; g = getter; s = name; }
  if (typeof n !== 'string') return false;
  var key = _avm1MemberKey(this, n, true);
  if (_avm1MovieClips.has(this) || Object.prototype.isPrototypeOf.call(Avm1MovieClip.prototype, this)) {
    // Component properties such as scaleX can delegate to the native _xscale.
    key = _avm1DisplayMemberSlot(n) ?? key;
  }
  // Keep fallback values separate from ActionScript fields such as __dataProvider.
  var backing = Symbol(n);
  try {
    Object.defineProperty(this, backing, {
      configurable: true, writable: true,
      value: Object.getOwnPropertyDescriptor(this, key)?.value,
    });
  } catch (_) {}
  try {
    Object.defineProperty(this, key, {
      configurable: true,
      enumerable: true,
      get: typeof g === 'function'
        ? function () {
            try { return g.call(this); }
            catch (err) {
              if (err && err.name === 'RangeError') return this[backing];
              throw err;
            }
          }
        : function () { return this[backing]; },
      set: typeof s === 'function'
        ? function (v) { s.call(this, v); this[backing] = v; }
        : function (v) { this[backing] = v; }
    });
  } catch (_) {
    this[key] = typeof g === 'function' ? g.call(this) : undefined;
  }
  return true;
}
Avm1MovieClip.prototype.addProperty = _avm1ObjectAddProperty;
var avm1HandCursorProperty = {
  configurable: true, writable: true, value: true,
};
Object.defineProperty(Avm1MovieClip.prototype, 'useHandCursor', avm1HandCursorProperty);
Avm1MovieClip.prototype.createEmptyMovieClip = function (a, b) {
  return _mcCreateEmptyMovieClip.call(this, a, b);
};
Avm1MovieClip.prototype.createTextField = _mcCreateTextField;
Avm1MovieClip.prototype.attachBitmap = _mcAttachBitmap;
Avm1MovieClip.prototype.beginFill = _mcBeginFill;
Avm1MovieClip.prototype.beginGradientFill = _mcBeginGradientFill;
Avm1MovieClip.prototype.beginBitmapFill = _mcBeginBitmapFill;
Avm1MovieClip.prototype.lineStyle = _mcLineStyle;
Avm1MovieClip.prototype.lineGradientStyle = _mcLineGradientStyle;
Avm1MovieClip.prototype.lineBitmapStyle = _mcLineBitmapStyle;
Avm1MovieClip.prototype.drawRect = _mcDrawRect;
Avm1MovieClip.prototype.drawRoundRect = _mcDrawRoundRect;
Avm1MovieClip.prototype.drawRoundRectComplex = _mcDrawRoundRectComplex;
Avm1MovieClip.prototype.drawCircle = _mcDrawCircle;
Avm1MovieClip.prototype.drawEllipse = _mcDrawEllipse;
Avm1MovieClip.prototype.moveTo = _mcMoveTo;
Avm1MovieClip.prototype.lineTo = _mcLineTo;
Avm1MovieClip.prototype.curveTo = _mcCurveTo;
Avm1MovieClip.prototype.endFill = _mcEndFill;
Avm1MovieClip.prototype.clear = _mcClear;
Avm1MovieClip.prototype.createClassObject = function (classObj, instanceName, depth, initObj) {
  // Flash UIObject.createClassObject(className, instanceName, depth, initObject)
  var Ctor = classObj;
  if (typeof classObj === 'string') Ctor = _resolveLinkage(classObj);
  var child = typeof Ctor === 'function' ? new Ctor() : createMovieClip(String(instanceName));
  child.name = String(instanceName || '');
  child.parent = this;
  child._swoofDepth = depth | 0;
  if (initObj && typeof initObj === 'object') {
    for (var k in initObj) {
      if (Object.prototype.hasOwnProperty.call(initObj, k)) child[k] = initObj[k];
    }
  }
  this[instanceName] = child;
  if (typeof child.createChildren === 'function') {
    try { child.createChildren(); } catch (_) {}
  }
  if (typeof child.constructObject === 'function') {
    try { child.constructObject(); } catch (_) {}
  }
  if (typeof child.init === 'function') {
    try { child.init(); } catch (_) {}
  }
  return child;
};
Avm1MovieClip.prototype.createObject = function (linkage, instanceName, depth, initObj) {
  return this.attachMovie(linkage, instanceName, depth, initObj);
};
Avm1MovieClip.prototype.attachMovie = function (id, newName, depth, initObj) {
  return _attachMovieImpl(this, id, newName, depth, initObj);
};
Avm1MovieClip.prototype.gotoAndPlay = _mcGotoAndPlay;
Avm1MovieClip.prototype.gotoAndStop = _mcGotoAndStop;
Avm1MovieClip.prototype.play = _mcPlay;
Avm1MovieClip.prototype.stop = _mcStop;
Avm1MovieClip.prototype.nextFrame = _mcNextFrame;
Avm1MovieClip.prototype.prevFrame = _mcPrevFrame;
Avm1MovieClip.prototype.loadMovie = _mcLoadMovie;
Avm1MovieClip.prototype.loadVariables = _mcLoadVariables;
Avm1MovieClip.prototype.unloadMovie = _mcUnloadMovie;
Avm1MovieClip.prototype.duplicateMovieClip = _duplicateMovieClip;
Avm1MovieClip.prototype.startDrag = _startMovieClipDrag;
Avm1MovieClip.prototype.stopDrag = _avm1StopDrag;
Avm1MovieClip.prototype.removeMovieClip = _mcRemoveMovieClip;
Avm1MovieClip.prototype.setMask = function (mask) { _setClipMask(this, mask); };
Avm1MovieClip.prototype.swapDepths = function (other) { _swapClipDepths(this, other); };
Avm1MovieClip.prototype.getDepth = _mcGetDepth;
Avm1MovieClip.prototype.getInstanceAtDepth = _mcGetInstanceAtDepth;
Avm1MovieClip.prototype.getNextHighestDepth = _mcGetNextHighestDepth;
Avm1MovieClip.prototype.localToGlobal = function (pt) {
  return _localToGlobalImpl(this, pt);
};
Avm1MovieClip.prototype.globalToLocal = function (pt) {
  return _globalToLocalImpl(this, pt);
};
Avm1MovieClip.prototype.hitTest = function (a, b, c) {
  return _hitTestImpl(this, a, b, c);
};
Avm1MovieClip.prototype.getBounds = _mcGetBounds;
// Built-in clip members are not listed by for…in in Flash, which lists child clips and script
// variables only (Pacman hides its ghosts with \`for (g in Ghost) Ghost[g]._visible = false\`).
// The names are kept on the prototype (\`_swoofNativeKeys\`) when the first clip is made, once the
// prototype is complete, so for…in can read them from the clip whichever runtime copy enumerates it.
function _avm1RecordNativeClipKeys(raw) {
  if (Object.prototype.hasOwnProperty.call(Avm1MovieClip.prototype, '_swoofNativeKeys')) return;
  var keys = new Set(Object.getOwnPropertyNames(raw).concat(Object.getOwnPropertyNames(Avm1MovieClip.prototype)));
  for (var key in Avm1MovieClip.prototype) keys.add(key);
  Object.defineProperty(Avm1MovieClip.prototype, '_swoofNativeKeys', { value: keys });
}

var _linkageByName = Object.create(null); // symbolName → constructor or characterId
var _linkageById = Object.create(null);   // characterId → constructor
var _exportedCharacterByName = Object.create(null);
var _registerClassAliases = Object.create(null);
var nextAvm1DisplayKey = 0;

// Seed from ExportAssets (name → character id) before DoInitAction registerClass runs
if (typeof EXPORT_ASSETS !== 'undefined' && EXPORT_ASSETS && EXPORT_ASSETS.length) {
  for (var _ei = 0; _ei < EXPORT_ASSETS.length; _ei++) {
    var _ea = EXPORT_ASSETS[_ei];
    if (!_ea || !_ea.name) continue;
    _linkageByName[String(_ea.name)] = _ea.id | 0;
    _exportedCharacterByName[String(_ea.name)] = _ea.id | 0;
    _linkageById[_ea.id | 0] = _ea.id | 0;
  }
}

function _resolveLinkage(id) {
  if (id == null) return null;
  if (typeof id === 'function') return id;
  if (typeof id === 'number' || (typeof id === 'string' && /^\\d+$/.test(id))) {
    var num = id | 0;
    if (_linkageById[num]) return _linkageById[num];
    return num; // bare character id
  }
  var name = String(id);
  if (_linkageByName[name]) return _linkageByName[name];
  // dotted package path
  if (name.indexOf('.') >= 0) {
    var cur = globals;
    var parts = name.split('.');
    for (var i = 0; i < parts.length && cur != null; i++) cur = cur[parts[i]];
    if (typeof cur === 'function') return cur;
  }
  if (typeof globals[name] === 'function') return globals[name];
  return null;
}

function _registerClass(symbolName, theClass) {
  // Accept reversed args if a caller still passes (class, name)
  var name = symbolName, cls = theClass;
  if (typeof name === 'function' && (typeof cls === 'string' || cls == null)) {
    cls = symbolName; name = theClass;
  }
  if (name == null) return false;
  name = String(name);
  _linkageByName[name] = cls;
  if (cls && cls.symbolName) _linkageByName[String(cls.symbolName)] = cls;
  // Preserve authored globals while maintaining aliases made by earlier registrations.
  try {
    var key = _avm1PropertyKey(globals, name);
    var ownsAlias = Object.prototype.hasOwnProperty.call(_registerClassAliases, key);
    if (!(key in globals) || (ownsAlias && globals[key] === _registerClassAliases[key])) {
      globals[key] = cls;
      _registerClassAliases[key] = cls;
    } else if (ownsAlias) {
      delete _registerClassAliases[key];
    }
  } catch (_) {}
  return true;
}

function Avm1Object(value) {
  return Object(value);
}
Avm1Object.prototype = Object.prototype;
Object.setPrototypeOf(Avm1Object, Object);
Avm1Object.registerClass = _registerClass;
// Standalone scripts have historically been able to call the global constructor.
if (typeof _avm1Host === 'undefined' && typeof Object.registerClass !== 'function') {
  Object.registerClass = _registerClass;
}

function ASSetPropFlags(obj, props, flags, allowFalse) {
  // Flash ASSetPropFlags(object, properties, flags[, allowFalse]) — used by mx install.
  // We honor a minimal subset: hide/lock via defineProperty when flags request it.
  if (obj == null) return;
  var list;
  if (props == null) {
    list = [];
    for (var k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) list.push(k);
    }
  } else if (typeof props === 'string') {
    list = props.split(',');
  } else if (Array.isArray(props)) {
    list = props;
  } else {
    list = [];
  }
  var hide = (flags | 0) & 1;
  var lock = (flags | 0) & 2;
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    if (!p || !Object.prototype.hasOwnProperty.call(obj, p)) continue;
    try {
      var desc = Object.getOwnPropertyDescriptor(obj, p) || { value: obj[p], writable: true, enumerable: true, configurable: true };
      if (hide) desc.enumerable = false;
      if (lock) { desc.writable = false; desc.configurable = !!allowFalse; }
      Object.defineProperty(obj, p, desc);
    } catch (_) {}
  }
}

function _pkg(name) {
  name = String(name || '');
  if (!globals[name] || typeof globals[name] !== 'object') globals[name] = {};
  return globals[name];
}

var avm1Focus = null;
var avm1SelectionListeners = new Set();
var avm1ScriptClip = null;
var avm1CanvasWheelText = null;

var _avm1ButtonMode = ${hasAvm1ButtonHandlers.toString()};

function _avm1AuthoredButton(clip) {
  return typeof CHARACTERS !== 'undefined' && CHARACTERS[String(clip._swoofCharacterId)]?.type === 'button';
}

function _avm1FocusTimeline() {
  if (typeof _avm1Host !== 'undefined' && _avm1Host.timeline) return _avm1Host.timeline;
  if (typeof timeline !== 'undefined') return timeline;
  if (typeof window !== 'undefined' && window.__swoof?.root === root) return window.__swoof.timeline;
}

function _avm1FocusVisible(clip, excluded) {
  if (!clip || clip === root || !clip.parent) return false;
  var seen = new Set();
  for (var owner = clip; owner; owner = owner.parent) {
    if (owner === excluded || owner.visible === false || owner._swoofDetached || _avm1IsMask(owner) || seen.has(owner)) return false;
    if (owner === root) return true;
    seen.add(owner);
  }
  return false;
}

function _avm1IsTextFocus(clip) {
  return clip?._swoofAvm1TextField && clip.type === 'input' && clip.selectable !== false;
}

function _avm1CanSetFocus(clip) {
  if (!_avm1FocusVisible(clip)) return false;
  if (clip._swoofAvm1TextField) return _avm1IsTextFocus(clip);
  return typeof clip.gotoAndStop === 'function' && (Boolean(clip.focusEnabled) || _avm1ButtonMode(clip) || _avm1AuthoredButton(clip));
}

function _avm1TextFocusChanged(field, focused) {
  if (!field || !field._swoofAvm1TextField) return;
  if (focused) _changeAvm1Focus(field);
  else if (avm1Focus === field) _changeAvm1Focus(null);
}

function _changeAvm1Focus(field) {
  if (field) avm1CanvasWheelText = null;
  if (avm1Focus === field) return;
  var old = avm1Focus;
  avm1Focus = field;
  if (old) old._swoofFocusPending = false;
  try { if (old && typeof old.onKillFocus === 'function') old.onKillFocus(field); } catch (_) {}
  try { if (field && typeof field.onSetFocus === 'function') field.onSetFocus(old); } catch (_) {}
  for (var listener of Array.from(avm1SelectionListeners)) {
    try { if (typeof listener.onSetFocus === 'function') listener.onSetFocus(old, field); } catch (_) {}
  }
}

function _avm1SetFocus(target) {
  var old = avm1Focus;
  _changeAvm1Focus(target || null);
  if (old && old !== avm1Focus && typeof old._swoofOverlayElement?.blur === 'function') {
    try { old._swoofOverlayElement.blur(); } catch (_) {}
  }
  if (target && avm1Focus === target) {
    if (_avm1IsTextFocus(target)) {
      target._swoofFocusPending = true;
      var el = target._swoofOverlayElement;
      if (el && el.isConnected !== false && typeof el.focus === 'function') {
        try { el.focus(); } catch (_) {}
      }
    } else if (typeof document !== 'undefined') {
      document.getElementById('stage')?.focus?.();
    }
  }
}

function _avm1FocusBounds(clip) {
  var bounds = _clipWorldBounds(clip);
  if (_avm1AuthoredButton(clip)) {
    var matrix = _clipWorldMatrix(clip);
    var hitBounds = null;
    for (var record of buttonRecordsFor(CHARACTERS[String(clip._swoofCharacterId)], 'hit')) {
      var localBounds = CHARACTERS[String(record.characterId)]?.bounds ||
        (typeof authoredSpriteBounds === 'function' && authoredSpriteBounds(record.characterId));
      if (!localBounds) continue;
      var extent = _avm1TransformBounds(localBounds, composeAvm1HitMatrix(matrix, record.matrix));
      if (hitBounds) {
        hitBounds.left = Math.min(hitBounds.left, extent.left);
        hitBounds.top = Math.min(hitBounds.top, extent.top);
        hitBounds.right = Math.max(hitBounds.right, extent.right);
        hitBounds.bottom = Math.max(hitBounds.bottom, extent.bottom);
      } else hitBounds = extent;
    }
    if (hitBounds) bounds = hitBounds;
  }
  return bounds;
}

function _avm1KeyboardFocusBounds() {
  if (!_avm1FocusVisible(avm1Focus) || _avm1IsTextFocus(avm1Focus) || avm1Focus.focusRect === false) return null;
  var bounds = _avm1FocusBounds(avm1Focus);
  return bounds.right > bounds.left && bounds.bottom > bounds.top ? bounds : null;
}

var Selection = {
  setFocus: function (target) {
    if (typeof target === 'string') {
      target = _avm1ResolvePath(avm1ScriptClip || root, target);
      if (!target) return false;
    }
    if (target != null && !_avm1CanSetFocus(target)) return false;
    if (target == null) avm1CanvasWheelText = null;
    _avm1SetFocus(target);
    return true;
  },
  getFocus: function () {
    if (!avm1Focus) return null;
    return (_avm1TargetPath(avm1Focus) ?? avm1Focus.variable) || null;
  },
  getBeginIndex: function () { return _avm1IsTextFocus(avm1Focus) ? avm1Focus.selectionBeginIndex : -1; },
  getEndIndex: function () { return _avm1IsTextFocus(avm1Focus) ? avm1Focus.selectionEndIndex : -1; },
  getCaretIndex: function () { return _avm1IsTextFocus(avm1Focus) ? avm1Focus.caretIndex : -1; },
  setSelection: function (begin, end) {
    if (_avm1IsTextFocus(avm1Focus)) avm1Focus.setSelection(begin, end);
  },
  addListener: function (listener) { if (listener) avm1SelectionListeners.add(listener); },
  removeListener: function (listener) { return avm1SelectionListeners.delete(listener); },
};

function _avm1TabTargets() {
  var seen = new Set(), automatic = [], explicit = [];
  function visit(parent, autoChildren) {
    for (var map of [parent._swoofRootChildren, parent._swoofSpriteChildren, parent._swoofChildren]) {
      for (var child of Object.values(map || {})) {
        if (seen.has(child) || child.parent !== parent || !_avm1FocusVisible(child)) continue;
        seen.add(child);
        var tabIndex = child.tabIndex;
        var authoredZero = tabIndex === 0 && child._swoofTabIndexTag?.tabIndex === 0;
        tabIndex = Number(tabIndex);
        var hasIndex = authoredZero || Number.isInteger(tabIndex) && tabIndex > 0;
        var eligible = child._swoofAvm1TextField ? _avm1IsTextFocus(child) :
          typeof child.gotoAndStop === 'function' && (child.tabEnabled === true || _avm1ButtonMode(child) || _avm1AuthoredButton(child) || hasIndex);
        if (eligible && child.tabEnabled !== false && child.enabled !== false) {
          if (hasIndex) explicit.push({ clip: child, tabIndex: tabIndex });
          if (autoChildren) automatic.push({ clip: child, bounds: _avm1FocusBounds(child) });
        }
        visit(child, autoChildren && child.tabChildren !== false);
      }
    }
  }
  visit(root, root.tabChildren !== false);
  var order = explicit.length ? explicit.sort(function (a, b) { return a.tabIndex - b.tabIndex; }) :
    automatic.sort(function (a, b) { return a.bounds.top - b.bounds.top || a.bounds.left - b.bounds.left; });
  return order.map(function (item) { return item.clip; });
}

var avm1FlashPackages = typeof __swoof_swflib !== 'undefined' && __swoof_swflib?.packages;
var sharedAvm1BitmapData = avm1FlashPackages?.display?.BitmapData;
var avm1BitmapRectangle = Symbol.for('swoof.avm1.BitmapData.rectangle');
var Avm1BitmapData = sharedAvm1BitmapData && function BitmapData(width, height, transparent, fillColor) {
  return Reflect.construct(sharedAvm1BitmapData, [width, height, transparent, fillColor], new.target || BitmapData);
};
if (Avm1BitmapData) {
  Avm1BitmapData.prototype = sharedAvm1BitmapData.prototype;
  // AVM1 exposes rectangle even on bitmaps cloned or loaded by the shared runtime.
  // Use an internal key to keep the public AS3 members independent.
  if (!Object.prototype.hasOwnProperty.call(Avm1BitmapData.prototype, avm1BitmapRectangle)) {
    Object.defineProperty(Avm1BitmapData.prototype, avm1BitmapRectangle, {
      get: function () { return this.rect; },
      set: function () {},
    });
  }
  Avm1BitmapData.loadBitmap = function (linkageId) {
    var movie = typeof _avm1Host !== 'undefined' ? _avm1Host : null;
    var name = String(linkageId);
    var symbol = movie?.exportAssets?.find(function (asset) { return asset.name === name; });
    var info = symbol ? movie.characters?.[symbol.id] : null;
    if (info?.type !== 'bitmap') return undefined;
    var image = movie.loaded?.[info.assetId ?? symbol.id];
    var fromImage = movie.runtime?.bitmapDataFromImage;
    if (image && fromImage) return fromImage(image);
  };
  if (typeof _avm1Host !== 'undefined' && _avm1Host) _avm1Host.BitmapData = Avm1BitmapData;
}
// Keep ActionScript overrides local to this movie. Native rounding takes an
// AVM1 Number, so a supplied argument uses the movie's conversion rules.
var avm1Math = Object.create(Object.getPrototypeOf(Math), Object.getOwnPropertyDescriptors(Math));
var avm1NativeRound = Math.round;
Object.defineProperty(avm1Math, 'round', {
  value: function round(value) {
    return avm1NativeRound(arguments.length && _avm1Version ? _avm1ObjectToNumber(value) : value);
  },
});
var avm1HostMouse = typeof Mouse !== 'undefined' ? Mouse : null;
var avm1MouseListeners = new Map();
var avm1KeyListeners = new Map();
var avm1BlurKey = null;
function _addAvm1Listener(listeners, listener) {
  if (listener && (typeof listener === 'object' || typeof listener === 'function') && !listeners.has(listener)) {
    listeners.set(listener, avm1ScriptClip || root);
  }
}
var avm1Key = Object.assign(Object.create(_KeyImpl), {
  isDown: function (code) { return (code | 0) === 1 ? !!avm1HostMouse?._isDown : _KeyImpl.isDown.call(this, code); },
  getCode: function () { return avm1BlurKey?.code ?? _KeyImpl.getCode.call(this); },
  getAscii: function () { return avm1BlurKey?.ascii ?? _KeyImpl.getAscii.call(this); },
  addListener: function (listener) { _addAvm1Listener(avm1KeyListeners, listener); },
  removeListener: function (listener) { return avm1KeyListeners.delete(listener); },
});
var avm1Mouse = {
  get cursor() { return avm1HostMouse?.cursor; },
  set cursor(value) { if (avm1HostMouse) avm1HostMouse.cursor = value; },
  hide: function () { return avm1HostMouse?.hide?.(); },
  show: function () { return avm1HostMouse?.show?.(); },
  addListener: function (listener) { _addAvm1Listener(avm1MouseListeners, listener); },
  removeListener: function (listener) { return avm1MouseListeners.delete(listener); },
};
var avm1Stage = typeof Stage !== 'undefined' ? Stage : {};
if (typeof STAGE_WIDTH === 'number' && typeof STAGE_HEIGHT === 'number') {
  // Embedded movies have no native stage of their own.
  var avm1NativeStage = typeof __swoof_swflib !== 'undefined' ? __swoof_swflib.stage : null;
  var avm1HostStage = avm1Stage && typeof avm1Stage === 'object' ? avm1Stage : Object.prototype;
  var avm1StageListeners = new Map();
  avm1Stage = Object.create(avm1HostStage, {
    width: { get: function () { return avm1NativeStage?.scaleMode === 'noScale' ? avm1NativeStage.stageWidth : STAGE_WIDTH; }, enumerable: true },
    height: { get: function () { return avm1NativeStage?.scaleMode === 'noScale' ? avm1NativeStage.stageHeight : STAGE_HEIGHT; }, enumerable: true },
  });
  avm1Stage.addListener = function (listener) { _addAvm1Listener(avm1StageListeners, listener); };
  avm1Stage.removeListener = function (listener) { return avm1StageListeners.delete(listener); };
  if (avm1NativeStage) {
    var avm1StageWidth = avm1NativeStage.stageWidth, avm1StageHeight = avm1NativeStage.stageHeight;
    Object.defineProperties(avm1Stage, {
      scaleMode: {
        get: function () { return avm1NativeStage.scaleMode; },
        set: function (mode) {
          avm1NativeStage.scaleMode = mode;
          avm1StageWidth = avm1NativeStage.stageWidth;
          avm1StageHeight = avm1NativeStage.stageHeight;
        },
        enumerable: true,
      },
      align: {
        get: function () { return avm1NativeStage.align; },
        set: function (value) { avm1NativeStage.align = value; },
        enumerable: true,
      },
    });
    if (typeof window !== 'undefined' && window.addEventListener) {
      // The shared stage layout has already applied the browser's new size.
      window.addEventListener('resize', function () {
        var width = avm1NativeStage.stageWidth, height = avm1NativeStage.stageHeight;
        var resized = width !== avm1StageWidth || height !== avm1StageHeight;
        avm1StageWidth = width;
        avm1StageHeight = height;
        if (resized && avm1NativeStage.scaleMode === 'noScale') {
          _broadcastAvm1Listeners(avm1StageListeners, 'onResize', []);
        }
      });
    }
  }
}
var Avm1XMLNode = (${createXMLNodeClass.toString()})();
function avm1TextFieldClass(builtins) {
  if (!builtins?.TextField || !builtins.StyleSheet) return builtins?.TextField;
  function LegacyTextField(...args) { return Reflect.construct(builtins.TextField, args); }
  LegacyTextField.prototype = builtins.TextField.prototype;
  Object.setPrototypeOf(LegacyTextField, builtins.TextField);
  LegacyTextField.StyleSheet = class extends builtins.StyleSheet {
    getStyleNames() { return this.styleNames; }
    parseCSS(source) { return this._parseCSSRules(source); }
    load(url) {
      if (url == null || String(url) === '') return false;
      return requestAvm1Xml(this, _avm1URLRequest(String(url), 0));
    }
    onData(source) {
      this.loaded = source !== undefined && this.parseCSS(source);
      this.onLoad?.(this.loaded);
    }
  };
  return LegacyTextField;
}
function avm1MoviePackages() {
  var library = avm1FlashPackages && typeof avm1FlashPackages === 'object' ? avm1FlashPackages : null;
  var swoof = library ? Object.create(library) : {};
  if (typeof Avm1BitmapData === 'function') {
    var display = library?.display && typeof library.display === 'object' ? Object.create(library.display) : {};
    display.BitmapData = Avm1BitmapData;
    swoof.display = display;
  }
  return swoof;
}
var globals = {
  Math: avm1Math, String: String, Array: Array, Object: Avm1Object, Number: Avm1Number, Boolean: Boolean, Date: Date,
  isNaN: function (value) {
    return Number.isNaN(_avm1Version && arguments.length ? _avm1ObjectToNumber(value) : Number(value));
  },
  Mouse: avm1Mouse,
  Key: avm1Key,
  Stage: avm1Stage,
  SharedObject: typeof SharedObject !== 'undefined' ? SharedObject : { getLocal: function () { return { data: {}, flush: function () {} }; } },
  LocalConnection: typeof __swoof_swflib !== 'undefined' ? __swoof_swflib.Avm1LocalConnection : undefined,
  setInterval: function (...args) { return _avm1ScheduleTimer(true, args); },
  clearInterval: function (id) { _avm1ClearTimer(true, id); },
  setTimeout: function (...args) { return _avm1ScheduleTimer(false, args); },
  clearTimeout: function (id) { _avm1ClearTimer(false, id); },
  System: typeof System !== 'undefined' ? System : { security: { allowDomain: function () {}, allowInsecureDomain: function () {}, sandboxType: 'remote' }, capabilities: { version: 'LNX 32,0,0,465' } },
  getVersion: function () { return globals.System.capabilities.version; },
  targetPath: _avm1TargetPath,
  Color: Color,
  ColorTransform: typeof ColorTransform !== 'undefined' ? ColorTransform : undefined,
  MovieClip: Avm1MovieClip,
  TextField: typeof __swoof_swflib !== 'undefined' ? avm1TextFieldClass(__swoof_swflib.builtins) : undefined,
  MovieClipLoader: MovieClipLoader,
  XML: Avm1XML,
  XMLNode: Avm1XMLNode,
  LoadVars: LoadVars,
  ContextMenu: ContextMenu,
  ContextMenuItem: ContextMenuItem,
  Selection: Selection,
  ASSetPropFlags: ASSetPropFlags,
  mx: {},
  swoof: avm1MoviePackages(),
  Sound: typeof Sound !== 'undefined' ? Sound : function () {
    this._id = null;
    this.attachSound = function (id) { this._id = id; };
    this.start = function (offset, loops) {
      if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.playSound) {
        return __swoof_swflib.playSound(this._id, loops);
      }
      return null;
    };
    this.stop = function () {};
    this.play = this.start;
  },
};
// Movies compiled against the flash package still look that name up dynamically.
globals.flash = globals.swoof;
// Do not clobber swflib's AS3 MovieClip on globalThis — AVM1 uses globals.MovieClip.
try { if (typeof globalThis !== 'undefined') globalThis.ASSetPropFlags = ASSetPropFlags; } catch (_) {}
var _clips = Object.create(null);
var _stack = [];
var _enterFrameErrorCount = 0;
var CLIP_DEFAULTS = {
  x: 0, y: 0, scaleX: 100, scaleY: 100, width: 0, height: 0,
  alpha: 100, visible: true, rotation: 0,
  currentFrame: 1, totalFrames: 1, framesLoaded: 1,
  name: '', target: '', url: '', dropTarget: '',
  mouseX: 0, mouseY: 0, highQuality: 1, focusRect: true,
  soundBufTime: 0, quality: 'high', parent: null,
  text: '', htmlText: '', textColor: 0xffffff
};
var FLASH_PROP_ALIAS = {
  _x: 'x', _y: 'y', _xscale: 'scaleX', _yscale: 'scaleY', _alpha: 'alpha',
  _visible: 'visible', _width: 'width', _height: 'height', _rotation: 'rotation',
  _name: 'name', _currentframe: 'currentFrame', _totalframes: 'totalFrames',
  _framesloaded: 'framesLoaded', _url: 'url',
  _xmouse: 'mouseX', _ymouse: 'mouseY', _parent: 'parent', _root: 'root',
  _highquality: 'highQuality', _focusrect: 'focusRect',
  _soundbuftime: 'soundBufTime', _quality: 'quality', _droptarget: 'dropTarget'
};

function _normProp(prop) {
  if (typeof prop === 'string' && prop[0] === '_') {
    var key = _legacyAvm1Names ? prop.toLowerCase() : prop;
    if (Object.prototype.hasOwnProperty.call(FLASH_PROP_ALIAS, key)) return FLASH_PROP_ALIAS[key];
  }
  return prop;
}

var _avm1Version = typeof SWF_VERSION === 'number' ? SWF_VERSION : 0;
var _legacyAvm1Names = _avm1Version > 0 && _avm1Version < 7;
var avm1HasMovieClipEnabled = _avm1Version === 0 || _avm1Version >= 6;
if (avm1HasMovieClipEnabled) {
  Object.defineProperty(Avm1MovieClip.prototype, 'enabled', {
    configurable: true, writable: true, value: true
  });
}
var _avm1DisplayMemberSlots = new Map(Object.values(FLASH_PROP_ALIAS).map(function (name) {
  var slot = name === 'x' ? _avm1ScriptX : name === 'y' ? _avm1ScriptY :
    name === 'name' ? avm1NameMember : Symbol(name);
  return [_legacyAvm1Names ? name.toLowerCase() : name, slot];
}));
function _avm1DisplayMemberSlot(name) {
  if (typeof name !== 'string') return undefined;
  return _avm1DisplayMemberSlots.get(_legacyAvm1Names ? name.toLowerCase() : name);
}
function _avm1WrappingDigits(value, radix) {
  var result = 0;
  for (var i = 0; i < value.length; i++) result = (result * radix + parseInt(value[i], radix)) | 0;
  return result;
}
function _avm1DecimalShift(value, exponent) {
  var power = 10, remaining = Math.abs(exponent);
  while (remaining) {
    if (remaining % 2) value = exponent < 0 ? value / power : value * power;
    remaining = Math.floor(remaining / 2);
    power *= power;
  }
  return value;
}
function _avm1StringToNumber(value) {
  if (_avm1Version >= 6) {
    // Radix inference precedes whitespace handling. A signed hex prefix is invalid.
    if (/^[+-]?0[xX]/.test(value)) {
      var hex = /^0[xX][0-9a-fA-F]+/.exec(value);
      return hex?.[0].length === value.length ? _avm1WrappingDigits(value.slice(2), 16) : NaN;
    }
    var octalPrefix = /^[+-]?0[0-7]*/.exec(value);
    if (octalPrefix?.[0].length === value.length) {
      var octal = _avm1WrappingDigits(value.replace(/^[+-]/, ''), 8);
      return value[0] === '-' ? -octal | 0 : octal;
    }
  }
  value = value.trimStart();
  var decimal = /^([+-]?)(?:([0-9]+)(?:[.][0-9]*)?|[.][0-9]*)(?:[eE]([+-]?[0-9]*))?/.exec(value);
  if (!decimal || _avm1Version >= 5 && decimal[0].length !== value.length) {
    return _avm1Version < 5 ? 0 : NaN;
  }
  var integerLength = (decimal[2] || '').length;
  // SWF 4 accumulates digits through additional dots in a decimal prefix.
  var digits = /^[0-9.]+/.exec(value.slice(decimal[1].length))[0].replace(/[.]/g, '');
  var exponent = decimal[3] || '';
  var shift = _avm1WrappingDigits(exponent.replace(/^[+-]/, ''), 10);
  if (exponent[0] === '-') shift = -shift;
  shift = (shift + integerLength - 1) | 0;
  var result = 0;
  for (var i = 0; i < digits.length; i++) {
    var digit = digits.charCodeAt(i) - 48;
    if (digit) result += _avm1DecimalShift(digit, (shift - i) | 0);
  }
  return decimal[1] === '-' ? -result : result;
}
function _avm1ToNumber(value) {
  if (value === undefined || value === null) {
    if (_avm1Version > 0 && _avm1Version < 7) return 0;
    if (_avm1Version >= 7) return NaN;
  }
  if (_avm1Version && typeof value === 'string') return _avm1StringToNumber(value);
  return Number(value);
}
function _avm1ToBoolean(value) {
  if (typeof value === 'string' && _avm1Version > 0 && _avm1Version < 7) {
    return Boolean(_avm1StringToNumber(value));
  }
  return Boolean(value);
}
function _avm1Logical(left, right, op) {
  var first = _avm1ToBoolean(left);
  var result = op === 'not' ? !first
    : op === 'and' ? first && _avm1ToBoolean(right)
    : first || _avm1ToBoolean(right);
  return _avm1Version > 0 && _avm1Version < 5 ? Number(result) : result;
}
function Avm1Number(value) {
  var number = arguments.length ? (_avm1Version ? _avm1ObjectToNumber(value) : Number(value)) : 0;
  return new.target ? Reflect.construct(Number, [number], new.target) : number;
}
Avm1Number.prototype = Object.defineProperties(new Number(0), {
  constructor: { value: Avm1Number, writable: true, configurable: true },
  valueOf: { value: Number.prototype.valueOf, writable: true },
  toString: { value: Number.prototype.toString, writable: true },
});
Object.setPrototypeOf(Avm1Number, Number);
for (var numberConstant of ['MAX_VALUE', 'MIN_VALUE', 'NaN', 'NEGATIVE_INFINITY', 'POSITIVE_INFINITY']) {
  Object.defineProperty(Avm1Number, numberConstant, Object.getOwnPropertyDescriptor(Number, numberConstant));
}
function _avm1IsObject(value) {
  return value != null && (typeof value === 'object' || typeof value === 'function');
}
function _avm1ConversionMethod(value, name) {
  if (_legacyAvm1Names) {
    for (var owner = value; owner; owner = Object.getPrototypeOf(owner)) {
      var key = _avm1PropertyKey(owner, name, true);
      if (Object.prototype.hasOwnProperty.call(owner, key)) {
        name = key;
        break;
      }
    }
  }
  var method = value[name];
  return typeof method === 'function' ? Reflect.apply(method, value, []) : undefined;
}
function _avm1AddPrimitive(value) {
  if (!_avm1IsObject(value)) return value;
  var primitive = _avm1ConversionMethod(value, _avm1Version > 5 && value instanceof Date ? 'toString' : 'valueOf');
  return _avm1IsObject(primitive) ? value : primitive;
}
function _avm1AddString(value) {
  if (value === undefined && _avm1Version < 7) return '';
  if (typeof value === 'boolean' && _avm1Version < 5) return value ? '1' : '0';
  if (!_avm1IsObject(value)) return String(value);
  var string = _avm1ConversionMethod(value, 'toString');
  return typeof string === 'string' ? string : typeof value === 'function' ? '[type Function]' : '[type Object]';
}
function _avm1NumericPrimitive(value) {
  return _avm1IsObject(value) ? _avm1ConversionMethod(value, 'valueOf') : value;
}
function _avm1ObjectToNumber(value) {
  value = _avm1NumericPrimitive(value);
  return _avm1IsObject(value) ? (_avm1Version < 5 ? 0 : NaN) : _avm1ToNumber(value);
}
function _avm1Bitwise(left, right, op) {
  // Flash coerces the top operand before coercing the value beneath it.
  var b = _avm1ObjectToNumber(right) | 0;
  var a = _avm1ObjectToNumber(left) | 0;
  switch (op) {
    case '&': return a & b;
    case '|': return a | b;
    case '^': return a ^ b;
    case '<<': return a << b;
    case '>>': return a >> b;
    case '>>>': {
      var result = a >>> b;
      return _avm1Version === 8 || _avm1Version === 9 ? result | 0 : result;
    }
  }
}
function _avm1Add2(left, right) {
  if (!_avm1Version || typeof left === 'number' && typeof right === 'number' ||
      typeof left === 'string' && typeof right === 'string') return left + right;
  // AVM1 converts the top stack entry first, then adds in source order.
  var a = _avm1AddPrimitive(right), b = _avm1AddPrimitive(left);
  if (typeof a === 'string' || typeof b === 'string') return _avm1AddString(b) + _avm1AddString(a);
  return _avm1ObjectToNumber(b) + _avm1ObjectToNumber(a);
}
function _avm1LegacyCompare(left, right, less) {
  if (!_avm1Version) return less ? left < right : left == right;
  if (less) return _avm1ObjectToNumber(left) < _avm1ObjectToNumber(right);
  var rightNumber = _avm1ObjectToNumber(right);
  return rightNumber === _avm1ObjectToNumber(left);
}
function _avm1Less2(left, right, greater) {
  if (!_avm1Version) return greater ? left > right : left < right;
  var a = _avm1NumericPrimitive(greater ? right : left);
  if (_avm1IsObject(a)) return false;
  var b = _avm1NumericPrimitive(greater ? left : right);
  if (_avm1IsObject(b)) return false;
  if (typeof a === 'string' && typeof b === 'string') return a < b;
  a = _avm1ToNumber(a);
  b = _avm1ToNumber(b);
  return Number.isNaN(a) || Number.isNaN(b) ? undefined : a < b;
}
function _avm1Equals2(left, right) {
  if (!_avm1Version) return left == right;
  if (_avm1Version < 6) {
    right = _avm1NumericPrimitive(right);
    left = _avm1NumericPrimitive(left);
  }
  if (_avm1IsObject(left) && _avm1IsObject(right)) return left === right;
  left = _avm1NumericPrimitive(left);
  right = _avm1NumericPrimitive(right);
  if (_avm1IsObject(left) || _avm1IsObject(right)) return false;
  if (left === right || (left == null && right == null)) return true;
  // Numeric NaN pairs compare equal in modern Flash's AVM1.
  if (Number.isNaN(left) && Number.isNaN(right)) return true;
  if (typeof left === 'boolean') left = +left;
  if (typeof right === 'boolean') right = +right;
  if (typeof left === 'number' && typeof right === 'string') right = _avm1ToNumber(right);
  else if (typeof right === 'number' && typeof left === 'string') left = _avm1ToNumber(left);
  return left === right;
}
var _avm1ClipPropertyKeys = new WeakMap();
function _avm1PropertyKey(object, key, own) {
  if (key === 'rectangle' && sharedAvm1BitmapData && object instanceof sharedAvm1BitmapData) return avm1BitmapRectangle;
  if (!_legacyAvm1Names || typeof key !== 'string' || object == null || key.startsWith('_swoof')) return key;
  object = Object(object);
  var clipKeys = _avm1ClipPropertyKeys.get(object);
  if (clipKeys) return clipKeys(key, own);
  if (own ? Object.prototype.hasOwnProperty.call(object, key) : key in object) return key;
  var folded = key.toLowerCase();
  if (folded === 'rectangle' && sharedAvm1BitmapData && object instanceof sharedAvm1BitmapData) return avm1BitmapRectangle;
  for (; object; object = own ? null : Object.getPrototypeOf(object)) {
    for (var candidate of Object.getOwnPropertyNames(object)) {
      if (candidate.toLowerCase() === folded) return candidate;
    }
  }
  return key;
}

function _avm1MemberKey(object, name, own) {
  if (_avm1ClipRaw.has(object) && _avm1NamesMatch(name, '_name')) return '_name';
  // Script variables use separate slots from the host display fields.
  var slot = _avm1DisplayMemberSlot(name);
  if (slot && object != null) {
    if (slot in Object(object)) return slot;
    if ((slot === _avm1ScriptX || slot === _avm1ScriptY) && _avm1MovieClips.has(object)) return slot;
    if (slot === avm1NameMember && _avm1MovieClips.has(object)) return slot;
    if ((slot === _avm1DisplayMemberSlots.get('width') || slot === _avm1DisplayMemberSlots.get('height')) &&
        _avm1HasDrawingSize(_avm1ClipRaw.get(object))) return slot;
  }
  return _avm1PropertyKey(object, _normProp(name), own);
}

var _avm1TimelineVariableOwners = new WeakMap();
var _avm1SpriteFrameOwners = new WeakMap();
function _avm1DefineLocal(locals, name, get, set) {
  Object.defineProperty(locals, String(name), {
    configurable: true, enumerable: true, get: get, set: set
  });
}
function _avm1DefineLocalValue(locals, name, value) {
  var cell = { value: value };
  _avm1DefineLocal(locals, name, function () { return cell.value; }, function (next) { cell.value = next; });
}
function _avm1LocalOwner(locals, name) {
  for (; locals; locals = Object.getPrototypeOf(locals)) {
    var key = _avm1PropertyKey(locals, name, true);
    var binding = Object.getOwnPropertyDescriptor(locals, key);
    if (!binding) continue;
    var owner = _avm1TimelineVariableOwners.get(binding.get);
    if (!owner) return { object: locals, key: key };
    if (Object.prototype.hasOwnProperty.call(owner.object, owner.key)) return owner;
  }
  return null;
}
function _avm1CreateLocalScope(parent) {
  return Object.create(_avm1Version > 0 && _avm1Version < 6 ? null : parent);
}
function _avm1CreateSpriteFrameScope(clip) {
  var locals = Object.create(null);
  _avm1SpriteFrameOwners.set(locals, clip);
  return locals;
}

function _avm1Enumerate(object, stack) {
  stack = stack || [];
  stack.push(null);
  var clip = _avm1MovieClips.has(object);
  var drawingSize = _avm1HasDrawingSize(_avm1ClipRaw.get(object));
  var raw = clip ? _avm1ClipRaw.get(object) : null;
  var natives = clip ? object._swoofNativeKeys : null;
  for (var key in (object || {})) {
    if (clip && key === 'x' && !(_avm1ScriptX in object)) continue;
    if (clip && key === 'y' && !(_avm1ScriptY in object)) continue;
    if (drawingSize && (key === 'width' || key === 'height') && !(_avm1DisplayMemberSlot(key) in object)) continue;
    if (clip && key !== 'x' && key !== 'y' && !(drawingSize && (key === 'width' || key === 'height'))) {
      if (key.startsWith('_swoof')) continue;
      if (key === 'name') { if (raw && avm1NameMember in raw) stack.push(key); continue; }
      if (natives && natives.has(key)) continue;
    }
    stack.push(key);
  }
  return stack;
}

${_avm1Substring}
${_avm1RandomNumber}
${_avm1CharToCode}
${_avm1CodeToChar}

function _avm1FrameLoaded(clip, frame, stackForm) {
  if (stackForm) {
    var number = frame;
    if (typeof frame !== 'number') {
      var text = _avm1AddString(frame);
      var decimal = /^[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(text);
      number = decimal?.[0].length === text.length ? Number(text) : NaN;
    }
    // Flash treats unresolved labels as loaded. The stack form accepts one
    // more frame than the immediate form (including the 16001 limit).
    frame = Number.isInteger(number) ? number | 0 : 0;
    if (frame === -2147483648) frame = 2147483647;
  }
  var allowance = stackForm ? 1 : 0;
  if (frame > 16000 + allowance) return false;
  if (!clip || typeof clip.framesLoaded !== 'number') return true;
  var total = typeof clip.totalFrames === 'number' ? clip.totalFrames : 0xffff;
  return clip.framesLoaded + allowance >= Math.min(frame & 0xffff, total);
}

function _avm1ActionArgs(stack, count) {
  var size = Math.min(Math.max(0, Number(count) | 0), stack.length);
  var args = [];
  while (size-- > 0) args.push(stack.pop());
  return args;
}

function _avm1FSCommand2(args, locals, clip, scopes, base) {
  if (!args.length) return -1;
  var command = String(args[0]);
  var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
  if (runtime && typeof runtime.fsCommand2 === 'function') {
    var result = runtime.fsCommand2(command, args.slice(1));
    if (result !== undefined) return result;
  }
  if (command === 'GetLanguage') {
    if (args[1] == null) return -1;
    var locale = String(globalThis.navigator?.language || '').toLowerCase();
    var language = locale.split('-')[0];
    if (language === 'en') language = locale === 'en-us' ? 'en-US' : 'en-UK';
    else if (language === 'zh') language = /^zh-(?:tw|hk|hant)(?:-|$)/.test(locale) ? 'zh-TW' : 'zh-CN';
    else if (language === 'ja') language = 'jp';
    else if (!['cs', 'da', 'de', 'es', 'fi', 'fr', 'hu', 'it', 'ko', 'nl', 'no',
      'pl', 'pt', 'ru', 'sv', 'tr'].includes(language)) language = 'xu';
    if (scopes) _avm1SetWithVariable(scopes, locals, args[1], language, clip, base);
    else _avm1SetVariable(locals, args[1], language, clip, base);
    return 0;
  }
  var now = new Date();
  switch (command) {
    case 'GetTimeHours': return now.getHours();
    case 'GetTimeMinutes': return now.getMinutes();
    case 'GetTimeSeconds': return now.getSeconds();
    case 'GetDateYear': return now.getFullYear();
    case 'GetDateMonth': return now.getMonth() + 1;
    case 'GetDateDay': return now.getDate();
    case 'GetDateWeekday': return now.getDay();
    default: return -1;
  }
}

function _avm1SendMethod(method) {
  method = String(method).toUpperCase();
  return method === 'POST' ? 2 : method === 'GET' ? 1 : 0;
}

function _avm1ReservedURLKey(key) {
  return key.indexOf('_swoof') === 0 || key === '$version' || key === '__proto__' ||
    key === 'constructor' || key === 'prototype';
}

function _avm1FormEntries(clip, locals) {
  var form = new Map();
  for (var source of [clip, locals]) {
    for (var key of Object.keys(source || {})) {
      if (_avm1ReservedURLKey(key) || source === clip && Object.prototype.hasOwnProperty.call(CLIP_DEFAULTS, key)) continue;
      var value = source[key];
      if (typeof value !== 'function' && (value == null || typeof value !== 'object')) form.set(key, String(value));
    }
  }
  return form;
}

function _avm1URLRequest(url, method, entries) {
  if (!method) return { url: url, method: 'GET', body: null };
  var query = new globalThis.URLSearchParams(entries).toString();
  if (method === 2) return { url: url, method: 'POST', body: query };
  if (query) {
    var hash = url.indexOf('#'), suffix = hash < 0 ? '' : url.slice(hash);
    if (hash >= 0) url = url.slice(0, hash);
    url += (url.indexOf('?') < 0 ? '?' : /[?&]$/.test(url) ? '' : '&') + query + suffix;
  }
  return { url: url, method: 'GET', body: null };
}

var _avm1RequestPolicy = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.allowMovieRequest;
function _avm1AllowsRequest(url, kind) {
  return !_avm1RequestPolicy || _avm1RequestPolicy(url, kind);
}
function _avm1Fetch(request, signal, onStatus) {
  if (!_avm1AllowsRequest(request.url, 'data request')) {
    return Promise.resolve().then(function () {
      signal?.throwIfAborted?.();
      onStatus?.(200);
      return { ok: true, status: 200, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) };
    });
  }
  var options = { method: request.method };
  if (signal) options.signal = signal;
  if (request.body != null) {
    options.body = request.body;
    options.headers = { 'Content-Type': request.contentType || 'application/x-www-form-urlencoded' };
  }
  if (request.headers) options.headers = Object.assign({}, options.headers, request.headers);
  function send() {
    signal?.throwIfAborted?.();
    return globalThis.fetch(request.url, options);
  }
  var policy = typeof System !== 'undefined' && System?.security?._checkPolicyFiles?.(request.url);
  return (policy ? policy.then(send) : send()).then(function (response) {
    if (onStatus) onStatus(Number(response.status) || 0);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response;
  });
}

function Avm1XML(source) {
  Avm1XMLNode.call(this, 1, null);
  this.loaded = undefined;
  this.status = 0;
  this.xmlDecl = undefined;
  if (source != null) this.parseXML(source);
}
Avm1XML.prototype = Object.create(Avm1XMLNode.prototype);
Avm1XML.prototype.constructor = Avm1XML;
Avm1XML.prototype.ignoreWhite = false;
Avm1XML.prototype.createElement = function (name) { return new Avm1XMLNode(1, name); };
Avm1XML.prototype.createTextNode = function (text) { return new Avm1XMLNode(3, text); };
Avm1XML.prototype.toString = function () { return (this.xmlDecl || '') + Avm1XMLNode.prototype.toString.call(this); };
function appendAvm1XmlChildren(parent, source, ignoreWhite) {
  for (var child of source.childNodes) {
    if (child.nodeType === 1) {
      var node = new Avm1XMLNode(1, child.nodeName);
      for (var attr of child.attributes) node.attributes[attr.name] = attr.value;
      parent.appendChild(node);
      appendAvm1XmlChildren(node, child, ignoreWhite);
    } else if ((child.nodeType === 3 || child.nodeType === 4) && (!ignoreWhite || child.nodeValue.trim())) {
      parent.appendChild(new Avm1XMLNode(3, child.nodeValue));
    }
  }
}
Avm1XML.prototype.parseXML = function (source) {
  for (var child of this.childNodes) child.parentNode = null;
  this.childNodes.length = 0;
  this.status = 0;
  this.xmlDecl = undefined;
  source = String(source ?? '').replace(/^\\uFEFF/, '');
  if (!source) return;
  var declaration = source.match(/^<\\?xml\\s[^?]*\\?>/);
  if (declaration) {
    this.xmlDecl = declaration[0];
    source = source.slice(declaration[0].length);
  }
  var parser = typeof globalThis.DOMParser === 'function' && new globalThis.DOMParser();
  var document = parser && parser.parseFromString('<swoof-avm1-xml>' + source + '</swoof-avm1-xml>', 'application/xml');
  if (!document || document.documentElement?.nodeName !== 'swoof-avm1-xml' ||
      document.getElementsByTagNameNS('http://www.mozilla.org/newlayout/xml/parsererror.xml', 'parsererror').length ||
      document.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'parsererror').length) {
    this.status = -6;
    return;
  }
  appendAvm1XmlChildren(this, document.documentElement, this.ignoreWhite);
};
Avm1XML.prototype.onData = function (body) {
  var received = typeof body === 'string';
  if (received) {
    this.parseXML(body);
    this.loaded = true;
  }
  this.onLoad?.(received);
};
var avm1XmlLoads = new WeakMap();
Avm1XML.prototype.load = function (url) {
  if (url == null || String(url) === '') return false;
  return requestAvm1Xml(this, _avm1URLRequest(String(url), 0));
};
function requestAvm1Xml(xml, transport) {
  if (typeof globalThis.fetch !== 'function') return false;
  var previous = avm1XmlLoads.get(xml);
  if (previous?.controller) previous.controller.abort();
  var request = { controller: typeof globalThis.AbortController === 'function' ? new globalThis.AbortController() : null,
    statusSeen: false };
  avm1XmlLoads.set(xml, request);
  xml.loaded = false;
  function status(code) {
    if (avm1XmlLoads.get(xml) !== request) return;
    request.statusSeen = true;
    try { xml.onHTTPStatus?.(code); } catch (_) {}
  }
  function finish(body) {
    if (avm1XmlLoads.get(xml) !== request) return;
    avm1XmlLoads.delete(xml);
    try { xml.onData?.(body); } catch (_) {}
  }
  Promise.resolve().then(function () {
    return _avm1Fetch(transport, request.controller?.signal, status);
  }).then(function (response) { return response.text(); }).then(finish, function () {
    if (!request.statusSeen) status(0);
    finish(undefined);
  });
  return true;
}

var loadVarsState = new WeakMap();
function LoadVars() {
  loadVarsState.set(this, { headers: Object.create(null), active: null, bytesLoaded: undefined, bytesTotal: undefined });
  Object.defineProperties(this, {
    loaded: { value: undefined, writable: true, configurable: true },
    contentType: { value: 'application/x-www-form-urlencoded', writable: true, configurable: true },
  });
}
LoadVars.prototype.addRequestHeader = function (name, value) {
  var pairs = Array.isArray(name) ? name : [name, value];
  var headers = loadVarsState.get(this).headers;
  for (var i = 0; i + 1 < pairs.length; i += 2) headers[String(pairs[i])] = String(pairs[i + 1]);
};
LoadVars.prototype.getBytesLoaded = function () { return loadVarsState.get(this).bytesLoaded; };
LoadVars.prototype.getBytesTotal = function () { return loadVarsState.get(this).bytesTotal; };
LoadVars.prototype.decode = function (text) {
  if (text == null) return;
  for (var [key, value] of new globalThis.URLSearchParams(String(text))) {
    if (key && !_avm1ReservedURLKey(key)) this[_avm1PropertyKey(this, key)] = value;
  }
};
function loadVarsEntries(vars) {
  var entries = new Map();
  for (var key of Object.keys(vars)) {
    if (!_avm1ReservedURLKey(key) && typeof vars[key] !== 'function') entries.set(key, String(vars[key]));
  }
  return entries;
}
LoadVars.prototype.toString = function () {
  return new globalThis.URLSearchParams(loadVarsEntries(this)).toString();
};
LoadVars.prototype.onData = function (body) {
  this.loaded = body !== undefined;
  if (this.loaded) LoadVars.prototype.decode.call(this, body);
  if (typeof this.onLoad === 'function') this.onLoad(this.loaded);
};
LoadVars.prototype.load = function (url) {
  if (url == null || String(url) === '') return false;
  return requestLoadVars(this, _avm1URLRequest(String(url), 0));
};
LoadVars.prototype.sendAndLoad = function (url, target, method) {
  if (url == null || String(url) === '' || !(loadVarsState.has(target) || target instanceof Avm1XML)) return false;
  var request = _avm1URLRequest(String(url), _avm1SendMethod(method || 'POST'), loadVarsEntries(this));
  if (request.method === 'POST') {
    request.contentType = this.contentType;
    request.headers = Object.assign({}, loadVarsState.get(this).headers);
  }
  return target instanceof Avm1XML ? requestAvm1Xml(target, request) : requestLoadVars(target, request);
};
LoadVars.prototype.send = function (url, target, method) {
  if (url == null || String(url) === '') return false;
  var entries = loadVarsEntries(this);
  _avm1Navigate(_avm1URLRequest(String(url), _avm1SendMethod(method || 'POST'), entries), target, entries);
  return true;
};
function requestLoadVars(target, request) {
  if (typeof globalThis.fetch !== 'function') return false;
  var state = loadVarsState.get(target);
  state.active?.controller?.abort();
  var active = { controller: typeof globalThis.AbortController === 'function' ? new globalThis.AbortController() : null,
    statusSeen: false };
  state.active = active;
  state.bytesLoaded = 0;
  state.bytesTotal = undefined;
  target.loaded = false;
  function status(code) {
    if (state.active !== active) return;
    active.statusSeen = true;
    try { target.onHTTPStatus?.(code); } catch (err) { console.warn('swoof: LoadVars onHTTPStatus', err && err.message); }
  }
  function finish(body) {
    if (state.active !== active) return;
    state.active = null;
    if (typeof target.onData === 'function') target.onData(body);
  }
  Promise.resolve().then(function () {
    return _avm1Fetch(request, active.controller?.signal, status);
  }).then(function (response) {
    return readLoadVarsResponse(response, state, active);
  }).then(function (body) {
    if (state.active !== active) return;
    state.bytesTotal = state.bytesLoaded;
    finish(body);
  }, function () {
    if (!active.statusSeen) status(0);
    finish(undefined);
  }).catch(function (err) { console.warn('swoof: LoadVars', err && err.message); });
  return true;
}

async function readLoadVarsResponse(response, state, active) {
  if (state.active !== active) return undefined;
  var length = response.headers?.get('content-length');
  if (length != null && /^[0-9]+$/.test(length)) state.bytesTotal = Number(length);
  var decoder = new globalThis.TextDecoder();
  var reader = response.body?.getReader();
  if (!reader) {
    var bytes = await response.arrayBuffer();
    if (state.active !== active) return undefined;
    state.bytesLoaded = bytes.byteLength;
    return decoder.decode(bytes);
  }
  var parts = [];
  try {
    while (true) {
      var chunk = await reader.read();
      if (state.active !== active) { await reader.cancel(); return undefined; }
      if (chunk.done) break;
      state.bytesLoaded += chunk.value.byteLength;
      parts.push(decoder.decode(chunk.value, { stream: true }));
    }
  } finally { reader.releaseLock(); }
  parts.push(decoder.decode());
  return parts.join('');
}

function _avm1Navigate(request, target, entries) {
  if (typeof window === 'undefined' || !window) return;
  target = target || '_self';
  if (request.method !== 'POST') {
    var navigate = typeof __swoof_swflib !== 'undefined' && __swoof_swflib?.builtins?.navigateToURL;
    if (typeof navigate === 'function') navigate(request, target);
    else if (typeof window.open === 'function' && _avm1AllowsRequest(request.url, 'navigation')) window.open(request.url, target);
    return;
  }
  if (typeof document === 'undefined' || !document?.body || !_avm1AllowsRequest(request.url, 'form submission')) return;
  if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.requestMovieNavigation) {
    __swoof_swflib.requestMovieNavigation(request.url, function (href) { _avm1SubmitForm(href, '_blank', entries); });
  } else _avm1SubmitForm(request.url, target, entries);
}
function _avm1SubmitForm(url, target, entries) {
  var form = document.createElement('form');
  form.rel = 'noopener noreferrer';
  form.method = 'post'; form.action = url; form.target = target; form.hidden = true;
  for (var [name, value] of entries) {
    var input = document.createElement('input');
    input.type = 'hidden'; input.name = name; input.value = value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  try {
    var submit = globalThis.HTMLFormElement?.prototype.submit || form.submit;
    if (typeof submit === 'function') submit.call(form);
  } finally {
    form.remove();
  }
}

function _avm1LoadVariables(clip, request) {
  if (!clip || typeof globalThis.fetch !== 'function') return;
  _avm1Fetch(request).then(function (response) { return response.text(); }).then(function (body) {
    if (clip._swoofDetached) return;
    for (var [key, value] of new globalThis.URLSearchParams(body)) {
      if (key && !_avm1ReservedURLKey(key)) clip[key] = value;
    }
    if (typeof clip.onData === 'function') runClipScript(clip, clip.onData);
  }).catch(function () {});
}

var avm1MovieLoads = new WeakMap();
var avm1MovieProgress = new WeakMap();
var avm1CompanionMovies = new Map();
var movieClipLoaderListeners = new WeakMap();

function MovieClipLoader() {
  movieClipLoaderListeners.set(this, new Set([this]));
  this.checkPolicyFile = false;
}
MovieClipLoader.prototype.addListener = function (listener) {
  if (!listener || (typeof listener !== 'object' && typeof listener !== 'function')) return false;
  var listeners = movieClipLoaderListeners.get(this);
  if (listeners.has(listener)) return false;
  listeners.add(listener);
  return true;
};
MovieClipLoader.prototype.removeListener = function (listener) {
  return movieClipLoaderListeners.get(this).delete(listener);
};
function movieClipLoaderTarget(target, createLevel) {
  var level = typeof target === 'number' ? Math.floor(target) :
    typeof target === 'string' ? Number(/^_level(\\d+)$/.exec(target)?.[1]) : NaN;
  if (!Number.isInteger(level) || level < 0 || level > 65535) {
    return _avm1ResolveTarget(root, target);
  }
  if (!level) return root;
  var name = '_level' + level;
  return _avm1ResolveTarget(root, name) || (createLevel && _mcCreateEmptyMovieClip.call(root, name, 0x10000000 + level));
}
MovieClipLoader.prototype.loadClip = function (url, target) {
  if (url == null || target == null) return false;
  url = String(url);
  if (!url || _avm1IsScriptURL(url)) return false;
  var clip = movieClipLoaderTarget(target, true);
  if (!clip) return false;
  var listeners = movieClipLoaderListeners.get(this);
  return _avm1LoadMovie(clip, _avm1URLRequest(url, 0), function (event, args) {
    for (var listener of Array.from(listeners)) {
      runClipScript(listener, function () {
        _callMethod(this, event, [clip].concat(args));
      });
    }
  });
};
MovieClipLoader.prototype.getProgress = function (target) {
  var clip = movieClipLoaderTarget(target, false);
  if (clip) return { bytesLoaded: _clipBytesLoaded.call(clip), bytesTotal: _clipBytesTotal.call(clip) };
};
MovieClipLoader.prototype.unloadClip = function (target) {
  var clip = movieClipLoaderTarget(target, false);
  if (!clip) return false;
  return _avm1LoadMovie(clip, { url: '' });
};

function _avm1CancelMovieLoad(clip) {
  var active = avm1MovieLoads.get(clip);
  if (!active) return;
  avm1MovieLoads.delete(clip);
  if (active.controller) active.controller.abort();
  if (active.loader) active.loader.unloadAndStop();
  if (active.image) active.image.onload = active.image.onerror = null;
  if (active.objectURL) globalThis.URL.revokeObjectURL(active.objectURL);
}

function _avm1ReplaceMovie(clip, image, url) {
  _avm1UnloadCompanion(clip);
  clip._swoofLoadedImage = image;
  clip._swoofMovieUnloaded = !image;
  clip.url = url;
  clip.currentFrame = clip.totalFrames = clip.framesLoaded = 1;
  clip.width = image ? image.naturalWidth || image.width : 0;
  clip.height = image ? image.naturalHeight || image.height : 0;
  if (clip === root && typeof clip.stop === 'function') clip.stop();
  if (!image || clip === root || clip._swoofCharacterId != null || clip._swoofSpriteId != null || _avm1DisplayEntry(clip)) return;
  if (clip.parent?._swoofChildren?.[clip._swoofDepth] === clip) {
    _registerAvm1DisplayEntry(clip, { name: _avm1InstanceName(clip), _clip: clip, matrix: _clipWorldMatrix(clip) });
  }
}

function _avm1UnloadCompanion(clip) {
  var movie = avm1CompanionMovies.get(clip);
  if (!movie) return;
  avm1CompanionMovies.delete(clip);
  movie.loader.unloadAndStop();
}

function _avm1AdvanceCompanions() {
  for (var [clip, movie] of avm1CompanionMovies) {
    if (clip._swoofDetached) {
      _avm1UnloadCompanion(clip);
      continue;
    }
    var timeline = movie.loader.content._swoofTimeline;
    if (!timeline) continue;
    var parentRate = typeof _avm1Host !== 'undefined' ? _avm1Host.frameRate :
      typeof FRAME_RATE !== 'undefined' ? FRAME_RATE : 0;
    movie.elapsed += movie.frameRate / (parentRate || movie.frameRate);
    var steps = Math.min(3, Math.floor(movie.elapsed));
    movie.elapsed %= 1;
    for (var i = 0; i < steps && avm1CompanionMovies.get(clip) === movie; i++) timeline.tick();
    if (avm1CompanionMovies.get(clip) === movie) clip.currentFrame = timeline.frame + 1;
  }
}

function _avm1LoadMovie(clip, request, notify) {
  if (!clip) return false;
  _avm1CancelMovieLoad(clip);
  if (!request.url) {
    avm1MovieProgress.set(clip, { bytesLoaded: 0, bytesTotal: 0 });
    _avm1ReplaceMovie(clip, null, '');
    return true;
  }
  var path = request.url.split(/[?#]/, 1)[0];
  try { path = decodeURIComponent(path); } catch (_) {}
  var companion = /\\.swf$/i.test(path.replace(/[\\t\\n\\r]/g, '').trim());
  if (!companion && typeof globalThis.Image !== 'function') return false;
  var active = { image: null, controller: null, objectURL: null, loader: null, status: 0, started: false };
  var progress = { bytesLoaded: 0, bytesTotal: 0 };
  avm1MovieLoads.set(clip, active);
  avm1MovieProgress.set(clip, progress);
  function statusArgs() { return !_avm1Version || _avm1Version >= 8 ? [active.status] : []; }
  function current() { return avm1MovieLoads.get(clip) === active && !clip._swoofDetached; }
  function start() {
    if (active.started) return;
    active.started = true;
    notify?.('onLoadStart', []);
  }
  function fail() {
    if (!current()) return;
    _avm1CancelMovieLoad(clip);
    notify?.('onLoadError', [active.started ? 'LoadNeverCompleted' : 'URLNotFound'].concat(statusArgs()));
  }
  if (companion) {
    var LoaderClass = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.builtins?.Loader;
    if (typeof LoaderClass !== 'function') {
      Promise.resolve().then(fail);
      return true;
    }
    var loader = active.loader = new LoaderClass();
    var info = loader.contentLoaderInfo;
    info.addEventListener('ioError', fail);
    info.addEventListener('progress', function () {
      if (!current()) return;
      start();
      if (!current()) return;
      progress.bytesLoaded = info.bytesLoaded;
      progress.bytesTotal = info.bytesTotal;
      notify?.('onLoadProgress', [progress.bytesLoaded, progress.bytesTotal]);
    });
    info.addEventListener('complete', function () {
      if (!current()) return;
      var content = loader.content;
      var canvas = content?._swoofTimelineCanvas;
      if (!canvas) { fail(); return; }
      notify?.('onLoadComplete', statusArgs());
      if (!current()) return;
      active.loader = null;
      _avm1CancelMovieLoad(clip);
      _avm1ReplaceMovie(clip, canvas, request.url);
      avm1CompanionMovies.set(clip, { loader: loader, elapsed: 0, frameRate: info.frameRate || 24 });
      clip.currentFrame = (content._swoofTimeline?.frame || 0) + 1;
      clip.framesLoaded = clip.totalFrames = content.totalFrames || 1;
      if (typeof clip.onData === 'function') runClipScript(clip, clip.onData);
      if (avm1CompanionMovies.get(clip)?.loader === loader) notify?.('onLoadInit', []);
    });
    loader.load(request);
    return true;
  }
  function load(src) {
    if (!current()) return;
    var image = active.image = new globalThis.Image();
    if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.needsMovieAssetCors?.(src)) image.crossOrigin = 'anonymous';
    image.onload = function () {
      if (!current()) return;
      start();
      if (!current()) return;
      notify?.('onLoadComplete', statusArgs());
      if (!current()) return;
      _avm1CancelMovieLoad(clip);
      _avm1ReplaceMovie(clip, image, request.url);
      if (typeof clip.onData === 'function') runClipScript(clip, clip.onData);
      if (avm1MovieProgress.get(clip) === progress && !clip._swoofDetached) notify?.('onLoadInit', []);
    };
    image.onerror = fail;
    image.src = src;
  }
  async function readImage(response) {
    if (!current()) return;
    progress.bytesTotal = Number(response.headers?.get('Content-Length')) || 0;
    start();
    if (!current()) return;
    var blob;
    if (notify && response.body?.getReader) {
      var parts = [];
      var reader = response.body.getReader();
      try {
        for (var result = await reader.read(); current() && !result.done; result = await reader.read()) {
          parts.push(result.value);
          progress.bytesLoaded += result.value.byteLength;
          notify('onLoadProgress', [progress.bytesLoaded, Math.max(progress.bytesTotal, progress.bytesLoaded)]);
          if (!current()) return;
        }
      } finally {
        reader.releaseLock();
      }
      if (!current()) return;
      blob = new globalThis.Blob(parts, { type: response.headers?.get('Content-Type') || '' });
    } else {
      blob = await response.blob();
    }
    if (!current()) return;
    var reportFinal = blob.size !== progress.bytesLoaded || progress.bytesTotal !== blob.size;
    progress.bytesLoaded = progress.bytesTotal = blob.size;
    if (reportFinal) notify?.('onLoadProgress', [blob.size, blob.size]);
    if (current()) load(active.objectURL = globalThis.URL.createObjectURL(blob));
  }
  // A native image request also works under file://, where fetch cannot
  // expose the response bytes. Use fetch once for observed HTTP downloads.
  var http = /^(?:https?:)?\\/\\//i.test(request.url) ||
    !/^[a-z][a-z\\d+.-]*:/i.test(request.url) && /^https?:$/.test(globalThis.location?.protocol);
  var fetchBytes = request.method !== 'GET' || notify && http;
  if (!_avm1AllowsRequest(request.url, 'image')) {
    Promise.resolve().then(function () {
      if (!current()) return;
      start();
      if (!current()) return;
      active.status = 200;
      notify?.('onLoadProgress', [0, 0]);
      if (!current()) return;
      var canvas = globalThis.document.createElement('canvas');
      canvas.width = canvas.height = 1;
      notify?.('onLoadComplete', statusArgs());
      if (!current()) return;
      _avm1CancelMovieLoad(clip);
      _avm1ReplaceMovie(clip, canvas, request.url);
      if (typeof clip.onData === 'function') runClipScript(clip, clip.onData);
      if (avm1MovieProgress.get(clip) === progress) notify?.('onLoadInit', []);
    });
  } else if (fetchBytes && typeof globalThis.fetch === 'function' && globalThis.URL?.createObjectURL) {
    if (typeof globalThis.AbortController === 'function') active.controller = new globalThis.AbortController();
    _avm1Fetch(request, active.controller?.signal, function (status) { active.status = status; })
      .then(readImage).catch(fail);
  } else if (request.method === 'GET') {
    load(request.url);
  } else {
    _avm1CancelMovieLoad(clip);
    return false;
  }
  return true;
}

function _avm1IsScriptURL(url) {
  return /^[\\x00-\\x20]*(?:javascript|vbscript):/i.test(url.replace(/[\\t\\n\\r]/g, ''));
}

function _avm1GetURL(base, operand, target, flags, locals) {
  var url = operand == null ? '' : String(operand);
  var targetName = target == null ? '' : String(target);
  if (/^fscommand:/i.test(url)) {
    if (typeof __swoof_swflib !== 'undefined' && typeof __swoof_swflib?.fsCommand === 'function') {
      __swoof_swflib.fsCommand(url.slice(10), targetName);
    }
    return;
  }
  if (_avm1IsScriptURL(url)) return;
  var method = flags & 3;
  if (method === 3) method = 0;
  var level = /^_level(\\d+)$/.exec(targetName);
  var clipTarget = (flags & 0xc0) || level;
  if (!url && !clipTarget) return;
  var entries = method && url ? _avm1FormEntries(base, locals) : null;
  var request = _avm1URLRequest(url, entries ? method : 0, entries);
  if (!clipTarget) { _avm1Navigate(request, targetName, entries); return; }
  var clip = level && level[1] === '0' ? root : _avm1ResolveTarget(level ? root : base, target == null ? '' : target);
  if (!clip && level && url && !(flags & 0x80)) {
    var number = Number(level[1]);
    if (number <= 65535) clip = _mcCreateEmptyMovieClip.call(root, targetName, 0x10000000 + number);
  }
  if (flags & 0x80) {
    if (url) _avm1LoadVariables(clip, request);
  } else {
    _avm1LoadMovie(clip, request);
  }
}

function _mcLoadMovie(url, method) { _avm1GetURL(this, url, this, 0x40 | _avm1SendMethod(method)); }
function _mcLoadVariables(url, method) { _avm1GetURL(this, url, this, 0xc0 | _avm1SendMethod(method)); }
function _mcUnloadMovie() { _avm1LoadMovie(this, { url: '' }); }

var avm1Interfaces = new WeakMap();
function _avm1Prototype(ctor) {
  var prototype = ctor == null ? null : ctor.prototype;
  return (typeof prototype === 'object' || typeof prototype === 'function') ? prototype : null;
}

function _avm1Extend(subclass, superclass) {
  if (typeof subclass !== 'function' || typeof superclass !== 'function') return;
  var prototype = _avm1Prototype(superclass);
  if (!prototype) return;
  subclass.prototype = Object.create(prototype, {
    __constructor__: { value: superclass, writable: true, configurable: true },
  });
}

var avm1SuperReceivers = new WeakMap();
var avm1ConstructedBy = new WeakMap();
function _avm1Super(receiver, method) {
  if (receiver == null) return undefined;
  // The constructor's own prototype takes precedence over descendant
  // __constructor__ links back to that function.
  var owner = _avm1Prototype(method);
  if (!owner || !Object.prototype.isPrototypeOf.call(owner, receiver)) {
    for (owner = Object.getPrototypeOf(receiver); owner; owner = Object.getPrototypeOf(owner)) {
      var descriptors = Object.getOwnPropertyDescriptors(owner);
      if (Object.entries(descriptors).some(function ([name, property]) {
        return name !== '__constructor__' && name !== 'constructor' &&
          (property.value === method || property.get === method || property.set === method);
      })) break;
    }
  }
  var base = owner && Object.getPrototypeOf(owner);
  if (!base) return undefined;
  var reference = Object.create(base);
  // Older bytecode can set Subclass.prototype to an instance of Superclass.
  var constructor = Object.getOwnPropertyDescriptor(owner, '__constructor__')?.value ??
    avm1ConstructedBy.get(owner) ?? base.constructor;
  avm1SuperReceivers.set(reference, { receiver: receiver, base: base, constructor: constructor });
  return reference;
}

function _avm1Implements(ctor, interfaces) {
  var prototype = _avm1Prototype(ctor);
  if (prototype && interfaces.length) {
    avm1Interfaces.set(prototype, interfaces.map(_avm1Prototype).filter(Boolean));
  }
}
function _avm1InstanceOf(value, ctor) {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return false;
  var target = _avm1Prototype(ctor);
  if (!target) return false;
  var pending = [Object.getPrototypeOf(value)];
  var seen = new Set();
  while (pending.length) {
    var prototype = pending.pop();
    if (!prototype || seen.has(prototype)) continue;
    if (prototype === target) return true;
    seen.add(prototype);
    pending.push(Object.getPrototypeOf(prototype));
    var interfaces = avm1Interfaces.get(prototype);
    if (interfaces) pending.push.apply(pending, interfaces);
  }
  return false;
}
function _avm1Cast(ctor, value) {
  return _avm1InstanceOf(value, ctor) ? value : null;
}

var avm1BytecodeFunctions = new WeakMap();
var avm1CallbackWriteScope = null;
var avm1ConstructorWarnings = 0;
function _avm1MarkBytecodeFunction(fn) {
  var definingClip = avm1CallbackWriteScope?.receiver === avm1ScriptClip ? avm1CallbackWriteScope.clip : avm1ScriptClip;
  avm1BytecodeFunctions.set(fn, _avm1MovieClips.has(definingClip) ? definingClip : null);
  return fn;
}
/** DefineFunction2 preload_arguments — array copy that keeps Flash arguments.callee. */
function _avm1PreloadArguments(args, callee) {
  var copy = Array.prototype.slice.call(args);
  copy.callee = callee;
  return copy;
}
function _avm1Construct(ctor, args) {
  if (typeof ctor !== 'function') return undefined;
  if (!avm1BytecodeFunctions.has(ctor)) return Reflect.construct(ctor, args);
  var instance = Object.create(_avm1Prototype(ctor) || Object.prototype);
  avm1ConstructedBy.set(instance, ctor);
  Reflect.apply(ctor, instance, args);
  return instance;
}
function _avm1NewObject(name, args, scopes, locals, clip, base) {
  if (typeof name === 'function') return _avm1Construct(name, args);
  name = String(name);
  var ctor;
  if (name.includes('.') && !name.includes(':') && !name.includes('/')) {
    var parts = name.split('.');
    ctor = _avm1GetWithVariable(scopes, locals, parts[0], clip, base);
    for (var i = 1; i < parts.length && ctor != null; i++) ctor = _member(ctor, parts[i]);
  } else {
    ctor = _avm1GetWithVariable(scopes, locals, name, clip, base);
    if (ctor === undefined && !name.includes(':') && !name.includes('/') &&
        !_avm1WithOwner(scopes, name, false, base) &&
        !_avm1LocalOwner(locals, name) &&
        ![clip, root, globals].some(function (owner) {
          return owner && _avm1MemberKey(owner, name) in Object(owner);
        })) ctor = _member(globalThis, name);
  }
  return _avm1Construct(ctor, args);
}
function _avm1NewMethod(receiver, name, args) {
  // Flash pushes undefined for an absent receiver, then continues the script.
  if (receiver == null) return undefined;
  name = name === undefined ? '' : String(name);
  if (!name) return _avm1Construct(receiver, args);
  var ctor = _member(receiver, name);
  if (typeof ctor !== 'function' && avm1ConstructorWarnings < 8) {
    avm1ConstructorWarnings++;
    if (typeof console !== 'undefined' && console.warn) console.warn('swoof: invalid AVM1 constructor member', name);
  }
  return _avm1Construct(ctor, args);
}

var avm1Quality = 'high';
var avm1BestQuality = false;
function _avm1GetQuality() {
  var stage = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage;
  return stage?.quality == null ? avm1Quality : String(stage.quality).toLowerCase();
}
function _avm1SetQuality(quality) {
  quality = String(quality).toLowerCase();
  if (['low', 'medium', 'high', 'best'].indexOf(quality) < 0) return;
  avm1Quality = quality;
  if (typeof __swoof_swflib !== 'undefined') {
    if (__swoof_swflib.stage) __swoof_swflib.stage.quality = quality;
    else __swoof_swflib.avm1Quality = quality;
  }
  avm1BestQuality = quality === 'best';
}
function _avm1ToggleQuality() {
  var quality = _avm1GetQuality();
  var best = quality === 'best' || (quality === 'low' && avm1BestQuality);
  _avm1SetQuality(quality === 'high' || quality === 'best' ? 'low' : best ? 'best' : 'high');
  avm1BestQuality = best;
}
var avm1QualityProperties = {
  quality: {
    configurable: true, get: function () { return _avm1GetQuality().toUpperCase(); }, set: _avm1SetQuality
  },
  highQuality: {
    configurable: true,
    get: function () { var quality = _avm1GetQuality(); return quality === 'low' ? 0 : quality === 'best' ? 2 : 1; },
    set: function (value) { _avm1SetQuality(value > 1 ? 'best' : value > 0 ? 'high' : 'low'); }
  }
};
Object.defineProperties(Avm1MovieClip.prototype, avm1QualityProperties);

function _avm1PathSegment(clip) {
  var name = _avm1InstanceName(clip);
  if (name) return name;
  // Unnamed timeline/dynamic clips keep a stable depth segment so Selection.getFocus
  // and relative paths still round-trip after scene changes.
  var depth = typeof clip.getDepth === 'function' ? clip.getDepth()
    : (clip._swoofSwappedDepth ?? ((clip._swoofDepth | 0) - (clip._swoofAuthoredAttached ? 16384 : 0)));
  return Number.isFinite(depth) ? '#' + (depth | 0) : null;
}
function _avm1TargetParts(clip) {
  if (!clip || !(clip === root || clip instanceof Avm1MovieClip || clip._swoofAvm1TextField || typeof clip.gotoAndStop === 'function')) return null;
  var names = [], seen = new Set();
  while (clip !== root) {
    var name = _avm1PathSegment(clip);
    if (!clip || clip._swoofDetached || !clip.parent || !name || seen.has(clip)) return null;
    seen.add(clip);
    names.push(name);
    clip = clip.parent;
  }
  return names.reverse();
}

function _avm1TargetPath(clip) {
  var names = _avm1TargetParts(clip);
  return names ? ['_level0'].concat(names).join('.') : undefined;
}

function _avm1SlashTarget() {
  var names = _avm1TargetParts(this);
  return names ? '/' + names.join('/') : undefined;
}

var avm1TargetProperty = { configurable: true, get: _avm1SlashTarget, set: function () {} };
Object.defineProperty(Avm1MovieClip.prototype, '_target', avm1TargetProperty);

function _avm1PathMember(object, name, slash) {
  var member = _member(object, name);
  if (member != null && !member._swoofDetached &&
      (!slash || member.parent !== object || _avm1NamesMatch(_avm1InstanceName(member), name))) return member;
  // Some display implementations only expose renamed children in their placement registry.
  for (var children of [object._swoofChildren, object._swoofSpriteChildren, object._swoofRootChildren]) {
    for (var child of Object.values(children || {})) {
      if (child.parent === object && !child._swoofDetached && _avm1NamesMatch(_avm1InstanceName(child), name)) return child;
    }
  }
  return null;
}
function _avm1NamesMatch(left, right) {
  return left === right || _legacyAvm1Names && typeof left === 'string' && left.toLowerCase() === right.toLowerCase();
}

function _avm1PathKeyword(name) {
  return _legacyAvm1Names ? name.toLowerCase() : name;
}

function _avm1ResolvePath(base, path) {
  var slash = path[0] === '/';
  var object = slash ? root : base;
  for (var i = slash ? 1 : 0; i < path.length;) {
    if (object == null || object._swoofDetached) return null;
    var start = i;
    var parentStep = path.slice(i, i + 2) === '..' &&
      (i + 2 === path.length || path[i + 2] === '/' || path[i + 2] === ':');
    if (parentStep) i += 2;
    else while (i < path.length && path[i] !== '/' && path[i] !== ':' && (slash || path[i] !== '.')) i++;
    var name = path.slice(start, i), separator = path[i++];
    var keyword = _avm1PathKeyword(name);
    if (keyword === '_root' || name === 'root' || keyword === '_level0') object = root;
    else if (parentStep || keyword === '_parent' || name === 'parent') object = object.parent;
    else if (name && name.charAt(0) === '#') object = _avm1ClipAtDepth(object, name.slice(1) | 0) || null;
    else if (name && keyword !== 'this') object = _avm1PathMember(object, name, slash);
    if (separator === '/') slash = true;
  }
  return object != null && !object._swoofDetached ? object : null;
}
function _avm1ResolveTarget(base, target) {
  var clip = target == null || _avm1IsObject(target) ? target : _avm1ResolvePath(base, _avm1AddString(target));
  return clip && !clip._swoofDetached && typeof clip.gotoAndStop === 'function' ? clip : null;
}
function _avm1ClosureTargetBase(definingClip, receiver) {
  return _avm1Version >= 6 && definingClip != null ? definingClip : receiver;
}
function _avm1VariableSeparator(name) {
  var colon = name.lastIndexOf(':');
  return name.includes('/') || name === '..' ? colon : Math.max(colon, name.lastIndexOf('.'));
}
function _avm1PathVariableOwner(clip, name, separator, base) {
  var path = name.slice(0, separator);
  var first = path.split(/[.:/]/, 1)[0];
  return _avm1ResolvePath(base !== undefined && _avm1PathKeyword(first) === 'this' ? base : clip, path);
}
function _avm1TextVariableBinding(owner, name) {
  var separator = _avm1VariableSeparator(name);
  var key = name.slice(separator + 1);
  if (separator < 0 || !key) return null;
  var receiver = _avm1PathVariableOwner(owner, name, separator, owner);
  if (receiver == null || typeof receiver !== 'object' && typeof receiver !== 'function') return null;
  return { object: receiver, key: _avm1MemberKey(receiver, key, true) };
}
function _avm1GetVariable(locals, name, clip, base, clipActionScope, spriteFrameScope) {
  name = String(name);
  var local = _avm1LocalOwner(locals, name);
  if (local) return local.object[local.key];
  if (base !== undefined) {
    var keyword = _avm1PathKeyword(name);
    if (keyword === 'this') return base;
    if (keyword === '_root' || keyword === '_level0') return root;
    if (keyword === '_parent') return clip?.parent || root;
    if (keyword === '_global') return globals;
    var separator = _avm1VariableSeparator(name);
    if (separator >= 0) {
      var receiver = _avm1PathVariableOwner(clip, name, separator, base);
      if (receiver != null) return _member(receiver, name.slice(separator + 1));
      if (name.indexOf(':') >= 0) return undefined;
    }
    var key = _avm1MemberKey(clip, name);
    if (clip != null && key in Object(clip)) return clip[key];
    if (!clipActionScope) {
      key = _avm1MemberKey(root, name);
      if (clip !== root && key in root) return root[key];
    }
  }
  var result = _scope.call(clip, name, clipActionScope);
  if (!spriteFrameScope || result !== undefined || _avm1MemberKey(globals, name) in globals) return result;
  for (var scope = locals; scope; scope = Object.getPrototypeOf(scope)) {
    var owner = _avm1SpriteFrameOwners.get(scope);
    if (!owner || owner === clip || owner._swoofDetached) continue;
    var member = _avm1MemberKey(owner, name);
    if (member in owner) return owner[member];
  }
  return undefined;
}
function _avm1SetVariable(locals, name, value, clip, base, receiverOnly) {
  name = String(name);
  var local = _avm1LocalOwner(locals, name);
  if (local) local.object[local.key] = value;
  else if (name.indexOf(':') >= 0) {
    var separator = _avm1VariableSeparator(name);
    var receiver = _avm1PathVariableOwner(clip, name, separator, base);
    if (receiver != null) _setMember(receiver, name.slice(separator + 1), value);
  } else if (receiverOnly) {
    var owner = clip || root;
    var scope = avm1CallbackWriteScope;
    if (!(_avm1MemberKey(owner, name) in owner)) {
      if (owner === scope?.receiver && (!scope.existingOnly || _avm1MemberKey(scope.clip, name) in scope.clip)) {
        owner = scope.clip;
      } else if (owner !== root && Object.prototype.hasOwnProperty.call(root, _avm1MemberKey(root, name))) {
        for (var activation = locals; activation; activation = Object.getPrototypeOf(activation)) {
          if (_avm1SpriteFrameOwners.get(activation) === root) {
            owner = root;
            break;
          }
        }
      }
    }
    _setMember(owner, name, value);
  } else _setScope.call(clip, name, value);
  return value;
}

function _avm1EnterWith(scopes, value, end, target, pool, playbackTarget) {
  if (value == null) return false;
  scopes.push({ object: Object(value), end: end, target: target, pool: pool, playbackTarget: playbackTarget });
  return true;
}
class Avm1ThrownValue extends Error {
  constructor(value) {
    super('AVM1 ActionThrow');
    this.value = value;
  }
}

function _avm1ReportScriptError(label, error, hostDetail) {
  if (typeof console === 'undefined' || !console.warn) return;
  var detail = error instanceof Avm1ThrownValue ? error.value
    : hostDetail && error && error[hostDetail] || error;
  console.warn(label, detail);
}
function _avm1CaptureWith(scopes) {
  if (_avm1Version < 6) return [];
  return scopes.map(function (scope) {
    return { object: scope.object, end: Infinity, captured: true };
  });
}

function _avm1WithOwner(scopes, name, assignment, base) {
  var separator = _avm1VariableSeparator(name);
  var key = separator < 0 ? name : name.slice(separator + 1);
  for (var i = scopes.length - 1; i >= 0; i--) {
    var object = scopes[i].object;
    if (separator >= 0) object = _avm1PathVariableOwner(object, name, separator, base);
    var resolved = _avm1MemberKey(object, key);
    if (object != null && (resolved in Object(object) || (assignment && separator >= 0))) {
      return { object: object, key: resolved, captured: scopes[i].captured };
    }
  }
  return null;
}

function _avm1GetWithVariable(scopes, locals, name, clip, base, clipActionScope) {
  name = String(name);
  var keyword = _avm1PathKeyword(name);
  if (keyword === 'this') return base;
  if (name === 'root' || keyword === '_root' || keyword === '_level0') return root;
  if (name === 'globals' || keyword === '_global') return globals;
  var owner = _avm1WithOwner(scopes, name, false, base);
  if (owner?.captured && Object.prototype.hasOwnProperty.call(locals, _avm1PropertyKey(locals, name, true))) {
    return _avm1GetVariable(locals, name, clip, base, clipActionScope);
  }
  if (owner) return owner.object[owner.key];
  if (name === 'parent' || keyword === '_parent') return clip.parent || root;
  return _avm1GetVariable(locals, name, clip, base, clipActionScope);
}

function _avm1SetWithVariable(scopes, locals, name, value, clip, base) {
  name = String(name);
  var owner = _avm1WithOwner(scopes, name, true, base);
  if (owner?.captured && Object.prototype.hasOwnProperty.call(locals, _avm1PropertyKey(locals, name, true))) {
    owner = null;
  }
  if (owner) owner.object[owner.key] = value;
  else _avm1SetVariable(locals, name, value, clip, base);
}

function _avm1DefineInWith(scopes, key, value, onlyAbsent) {
  for (var i = scopes.length - 1; i >= 0; i--) {
    if (scopes[i].captured) break;
    var object = scopes[i].object, resolved = _avm1MemberKey(object, key);
    if (onlyAbsent && resolved in object) return true;
    if (Object.prototype.hasOwnProperty.call(object, resolved)) {
      object[resolved] = value;
      return true;
    }
  }
  return false;
}

function _avm1DefineTimelineVariable(scopes, locals, clip, name, value, onlyAbsent) {
  name = String(name);
  if (scopes && _avm1DefineInWith(scopes, name, value, onlyAbsent)) return;
  if (onlyAbsent && _avm1LocalOwner(locals, name)) return;
  var key = _avm1MemberKey(clip, name);
  if (!onlyAbsent || !(key in clip)) clip[key] = value;
  // Keep declaration precedence in this activation and in its closures, while
  // reads, writes, and deletion operate on the same persistent clip member.
  var get = function () { return clip[key]; };
  _avm1TimelineVariableOwners.set(get, { object: clip, key: key });
  _avm1DefineLocal(locals, name, get, function (next) { clip[key] = next; });
}

function _avm1DefineWithLocal(scopes, locals, name, value, onlyAbsent, get, set) {
  if (_avm1DefineInWith(scopes, String(name), value, onlyAbsent)) return;
  if (onlyAbsent && Object.prototype.hasOwnProperty.call(locals, _avm1PropertyKey(locals, name, true))) return;
  if (get) {
    set(value);
    _avm1DefineLocal(locals, name, get, set);
  } else {
    _avm1DefineLocalValue(locals, name, value);
  }
}

function _avm1DeleteWithVariable(scopes, locals, name, clip, base) {
  name = String(name);
  var separator = _avm1VariableSeparator(name);
  if (separator >= 0) {
    var object = _avm1GetWithVariable(scopes, locals, name.slice(0, separator), clip, base);
    return _avm1DeleteMember(object, name.slice(separator + 1));
  }
  var owner = _avm1WithOwner(scopes, name, false);
  if (owner) return _avm1DeleteMember(owner.object, owner.key);
  var local = _avm1LocalOwner(locals, name);
  if (local) return Reflect.deleteProperty(local.object, local.key);
  var key = _avm1MemberKey(clip, name);
  if (clip && key in clip) return _avm1DeleteMember(clip, name);
  return _avm1DeleteMember(globals, name);
}

function _avm1CallWithFunction(scopes, locals, name, args, clip, base) {
  var owner = _avm1WithOwner(scopes, String(name), false);
  if (!owner && typeof name === 'string' && name.includes(':') && !_avm1LocalOwner(locals, name)) {
    return _avm1CallQualifiedFunction(name, args, clip, base);
  }
  var receiver = owner ? owner.object : clip;
  var fn = owner ? receiver[owner.key] : _avm1GetWithVariable(scopes, locals, name, clip, base);
  return typeof fn === 'function' ? fn.apply(receiver, args) : undefined;
}

function _spriteHead(mc) {
  if (!mc || mc._swoofSpriteId == null) return null;
  if (mc._swoofTimelinePlayhead || mc._swoofClonePlayhead) return mc._swoofTimelinePlayhead || mc._swoofClonePlayhead;
  if (typeof ensureSpritePlay !== 'function' || typeof spritePlay === 'undefined') return null;
  var id = mc._swoofSpriteId;
  var info = (typeof CHARACTERS !== 'undefined') ? CHARACTERS[String(id)] : null;
  var len = (info && info.frames && info.frames.length) || (mc.totalFrames | 0) || 1;
  return ensureSpritePlay(id, len);
}

function _resolveClipFrame(mc, f) {
  var len = Math.max(1, mc.totalFrames | 0);
  if (typeof f === 'string') {
    // Frame labels live on the sprite's timeline.
    var sid = mc && mc._swoofSpriteId;
    var info = (sid != null && typeof CHARACTERS !== 'undefined')
      ? CHARACTERS[String(sid)] : null;
    var frames = info && info.frames;
    if (frames && frames.length) {
      var index = findTimelineLabel(frames, f, true);
      if (index >= 0) return index;
    }
    // Unknown label — stay put (do not snap to 0; that re-enters frame-0 scripts forever).
    var cur = mc && mc.currentFrame != null ? (mc.currentFrame | 0) - 1 : 0;
    if (cur < 0) cur = 0;
    if (cur >= len) cur = len - 1;
    return cur;
  }
  var n = f | 0;
  if (n >= 1 && n <= len) return n - 1; // Flash 1-based
  if (n < 0) return 0;
  return n % len; // 0-based ActionGotoFrame / internal
}

function _mcGotoFrame(clip, frame, playing) {
  var head = _spriteHead(clip);
  if (!head) return;
  var instance = clip._swoofTimelinePlayhead || clip._swoofClonePlayhead ? clip : undefined;
  var canRunScripts = typeof runSpriteFrameScripts === 'function';
  // A placement's sibling can seek it before the regular sprite advance boots
  // it. Land its initial frame so the destination keeps its initial state.
  if (instance && !head.booted && canRunScripts) {
    _avm1ConstructAuthoredClass(clip);
    if (clip._swoofDetached) return;
    if (!head.booted) runSpriteFrameScripts(clip._swoofSpriteId, head.frame | 0, clip);
    if (clip._swoofDetached) return;
    _avm1LoadAuthoredClass(clip);
    if (clip._swoofDetached) return;
  }

  var previous = head.frame | 0;
  head.frame = _resolveClipFrame(clip, frame);
  head.streamSeekRevision = (head.streamSeekRevision | 0) + 1;
  head.playing = playing;
  clip.currentFrame = (head.frame | 0) + 1;
  if ((head.frame | 0) === previous || !canRunScripts) return;
  try { runSpriteFrameScripts(clip._swoofSpriteId, head.frame | 0, instance); } catch (_) {}
}

function _mcGotoAndPlay(frame) { _mcGotoFrame(this, frame, true); }
function _mcGotoAndStop(frame) { _mcGotoFrame(this, frame, false); }

function _mcPlay() {
  var head = _spriteHead(this);
  if (head) head.playing = true;
}

function _mcStop() {
  var head = _spriteHead(this);
  if (head) head.playing = false;
}

function _mcNextFrame() {
  var head = _spriteHead(this);
  if (!head) return;
  if (this._swoofTimelinePlayhead || this._swoofClonePlayhead) {
    this.gotoAndStop(Math.min(head.frame + 2, head.len));
    return;
  }
  head.frame = Math.min((head.frame | 0) + 1, head.len - 1);
  this.currentFrame = (head.frame | 0) + 1;
}

function _mcPrevFrame() {
  var head = _spriteHead(this);
  if (!head) return;
  if (this._swoofTimelinePlayhead || this._swoofClonePlayhead) {
    this.gotoAndStop(Math.max(1, head.frame));
    return;
  }
  head.frame = Math.max((head.frame | 0) - 1, 0);
  this.currentFrame = (head.frame | 0) + 1;
}

var avm1ClipRegistrations = new WeakMap();
var avm1FrameCallDepth = 0;
function _avm1MarkClipRegistration(script, flags, depth) {
  avm1ClipRegistrations.set(script, { flags: flags, depth: depth });
  return script;
}

function _avm1CallFrame(clip, operand) {
  if (operand == null || !clip) return;
  if (typeof operand !== 'number') {
    operand = String(operand);
    var separator = operand.lastIndexOf(':');
    if (separator >= 0) {
      clip = _avm1ResolveTarget(clip, operand.slice(0, separator));
      operand = operand.slice(separator + 1);
    }
  }
  if (!clip) return;

  var frames, scripts;
  if (clip === root) {
    frames = typeof FRAMES === 'undefined' ? null : FRAMES;
    scripts = typeof FRAME_SCRIPTS === 'undefined' ? null : FRAME_SCRIPTS;
  } else {
    var id = clip._swoofSpriteId;
    frames = typeof CHARACTERS === 'undefined' ? null : CHARACTERS[id]?.frames;
    scripts = typeof SPRITE_FRAME_SCRIPTS === 'undefined' ? null : SPRITE_FRAME_SCRIPTS[id];
  }
  if (!scripts) return;
  var index = typeof operand === 'string' && frames
    ? frames.findIndex(function (frame) { return frameHasLabel(frame, operand); })
    : -1;
  if (index < 0) {
    var number = Number(operand);
    if (Number.isFinite(number)) index = (number >>> 0) - 1;
  }
  if (index < 0 || index >= (frames ? frames.length : scripts.length) || !scripts[index]) return;
  if (avm1FrameCallDepth >= 128) throw new Error('AVM1 frame call recursion limit exceeded');
  avm1FrameCallDepth++;
  try {
    for (var script of scripts[index]) {
      if (!avm1ClipRegistrations.has(script)) script.call(clip);
      if (clip._swoofDetached) break;
    }
  } finally {
    avm1FrameCallDepth--;
  }
}

function _clipStoredDimension(mc, key) {
  var raw = _avm1ClipRaw.get(mc);
  var value;
  if (raw) value = Reflect.get(raw, key, mc);
  else {
    var size = avm1AttachedClipSizes.get(mc);
    var native = size && Object.getOwnPropertyDescriptor(mc, key)?.get === avm1AttachedClipDimensions[key].get;
    value = native ? size[key] : mc[key];
  }
  return value === avm1AutoClipDimension ? undefined : value;
}

function avm1AttachedClipDimension(key) {
  return {
    configurable: true, enumerable: true,
    get: function () {
      var size = avm1AttachedClipSizes.get(this);
      if (!size) return 0;
      if (key in size) return size[key];
      if (!this.parent) return 0;
      var bounds = _avm1GeometryBounds(this, _clipMatrix(this));
      if (!bounds) return 0;
      return key === 'width' ? bounds.xMax - bounds.xMin : bounds.yMax - bounds.yMin;
    },
    set: function (value) {
      var size = avm1AttachedClipSizes.get(this);
      if (!size) avm1AttachedClipSizes.set(this, size = Object.create(null));
      size[key] = value;
    },
  };
}

function _avm1HasSpriteArtwork(clip) {
  return clip._swoofCharacterId != null && !clip._swoofLoadedImage && !clip._swoofMovieUnloaded &&
    typeof CHARACTERS !== 'undefined' && CHARACTERS[clip._swoofCharacterId]?.type === 'sprite';
}

function _avm1HasDrawingSize(clip) {
  return clip?.parent != null && Array.isArray(clip._swoofDraws) && clip._swoofCharacterId == null &&
    !clip._swoofLoadedImage && !clip._swoofMovieUnloaded && !clip._swoofAttachedBitmap;
}

function _clipBounds(mc, includeBitmapChildren = true, mode = 'shape') {
  if (!mc) return { x: 0, y: 0, w: 0, h: 0 };
  var w = +_clipStoredDimension(mc, 'width') || 0;
  var h = +_clipStoredDimension(mc, 'height') || 0;
  var x = 0, y = 0;
  if ((!w || !h) && mc._swoofCharacterId != null && typeof CHARACTERS !== 'undefined') {
    var id = mc._swoofCharacterId;
    var info = CHARACTERS[String(id)];
    var bounds = info?.morph && mode === 'live' ? morphBoundsFor(info, mc._swoofMaskRatio) :
      info?.bounds || (typeof authoredSpriteBounds === 'function' && authoredSpriteBounds(id, mc, 0, undefined, undefined, mode));
    if (bounds) {
      if (!w) w = bounds.w;
      if (!h) h = bounds.h;
      x = bounds.x;
      y = bounds.y;
    }
  }
  for (var child of includeBitmapChildren ? Object.values(mc._swoofChildren || {}) : []) {
    if (child.parent !== mc || child._swoofDetached || !child._swoofAttachedBitmap) continue;
    var width = child.width, height = child.height;
    if (!width || !height) continue;
    w = Math.max(w + x, width) - Math.min(0, x);
    h = Math.max(h + y, height) - Math.min(0, y);
    x = Math.min(0, x);
    y = Math.min(0, y);
  }
  return { x: x, y: y, w: w, h: h };
}

function _mcGetBounds(coordinateSpace) {
  var target = coordinateSpace == null ? this : _avm1ResolveTarget(this, coordinateSpace);
  if (!target) return undefined;
  var matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  if (target !== this) {
    var m = _clipWorldMatrix(target);
    var det = m.a * m.d - m.b * m.c;
    if (!det) return undefined;
    matrix = composeAvm1HitMatrix({ a: m.d / det, b: -m.b / det, c: -m.c / det, d: m.a / det,
      tx: (m.c * m.ty - m.d * m.tx) / det, ty: (m.b * m.tx - m.a * m.ty) / det }, _clipWorldMatrix(this));
  }
  return _avm1GeometryBounds(this, matrix) || { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
}

function _avm1GeometryBounds(clip, matrix, mode = 'shape') {
  var xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  function include(bounds, transform) {
    if (!bounds || !(bounds.w || bounds.h)) return;
    var edges = _avm1TransformBounds(bounds, transform);
    xMin = Math.min(xMin, edges.left); yMin = Math.min(yMin, edges.top);
    xMax = Math.max(xMax, edges.right); yMax = Math.max(yMax, edges.bottom);
  }
  function visit(clip, transform, includeSymbol, depth) {
    if (depth > 24) return;
    if (includeSymbol) include(_clipBounds(clip, false, mode), transform);
    for (var draw of clip._swoofDraws || []) include(drawPathBounds(draw), transform);
    for (var child of Object.values(clip._swoofChildren || {})) {
      if (child?.parent === clip && !child._swoofDetached) visit(child, composeAvm1HitMatrix(transform, _clipMatrix(child)), true, depth + 1);
    }
    // Authored sprite bounds already include the timeline children. Visit them for their script drawings.
    for (var child of Object.values(clip._swoofSpriteChildren || clip._swoofRootChildren || {})) {
      if (child?.parent === clip && !child._swoofDetached) visit(child, composeAvm1HitMatrix(transform, _clipMatrix(child)), clip === root, depth + 1);
    }
  }
  visit(clip, matrix, true, 0);
  return Number.isFinite(xMin) ? { xMin: xMin, yMin: yMin, xMax: xMax, yMax: yMax } : null;
}

function _localToGlobalImpl(mc, pt) {
  var x = pt && pt.x != null ? +pt.x : 0;
  var y = pt && pt.y != null ? +pt.y : 0;
  if (mc) {
    var matrix = _clipWorldMatrix(mc);
    var stageX = matrix.a * x + matrix.c * y + matrix.tx / 20;
    y = matrix.b * x + matrix.d * y + matrix.ty / 20;
    x = stageX;
  }
  if (pt && typeof pt === 'object') { pt.x = x; pt.y = y; return pt; }
  return { x: x, y: y };
}

function _globalToLocalImpl(mc, pt) {
  var x = pt && pt.x != null ? +pt.x : 0;
  var y = pt && pt.y != null ? +pt.y : 0;
  var local = avm1HitPointInLocal(mc && _clipWorldMatrix(mc), { x: x, y: y });
  if (local) {
    x = local.x;
    y = local.y;
  } else {
    // Keep the previous scalar fallback for matrices without an inverse.
    var chain = [];
    var cur = mc;
    while (cur) { chain.push(cur); cur = cur.parent; }
    for (var i = chain.length - 1; i >= 0; i--) {
      var c = chain[i];
      x -= +c.x || 0;
      y -= +c.y || 0;
      var rot = ((-(+c.rotation || 0)) * Math.PI) / 180;
      var cos = Math.cos(rot), sin = Math.sin(rot);
      var rx = x * cos - y * sin, ry = x * sin + y * cos;
      var sx = (+c.scaleX || 100) / 100, sy = (+c.scaleY || 100) / 100;
      x = sx ? rx / sx : 0;
      y = sy ? ry / sy : 0;
    }
  }
  if (pt && typeof pt === 'object') { pt.x = x; pt.y = y; return pt; }
  return { x: x, y: y };
}

function _avm1RootPointToStage(x, y) {
  // hitTest(x, y) is in the main timeline's coordinates. Moving _root does not move those points.
  if (typeof root === 'undefined' || !root) return { x: x, y: y };
  var m = _clipMatrix(root);
  return {
    x: m.a * x + m.c * y + (m.tx || 0) / 20,
    y: m.b * x + m.d * y + (m.ty || 0) / 20,
  };
}

function _hitTestImpl(mc, a, b, c, visibleOnly, pointIsStage) {
  // Flash overloads:
  //   hitTest(x, y, shapeFlag?)
  //   hitTest(target)
  // Some call sites arrive as (shapeFlag, y, x) when args were historically reversed —
  // detect boolean-first and swap.
  if (a != null && typeof a === 'object' && b == null && c == null) {
    var A = _clipHitBounds(mc), B = _clipHitBounds(a);
    return A.right >= B.left && B.right >= A.left && A.bottom >= B.top && B.bottom >= A.top;
  }
  var x = a, y = b, shapeFlag = c;
  if (typeof a === 'boolean' || typeof a === 'number' && typeof c === 'number' && Math.abs(a) <= 1 && arguments.length >= 3 && typeof b === 'number') {
    // (flag, y, x) legacy reversed form
    if (typeof a === 'boolean') { shapeFlag = a; y = b; x = c; }
  }
  if (!pointIsStage && Number.isFinite(+x) && Number.isFinite(+y)) {
    var stagePoint = _avm1RootPointToStage(+x, +y);
    x = stagePoint.x;
    y = stagePoint.y;
  }
  if (shapeFlag && typeof hitTestAvm1ClipGeometry === 'function') {
    var shapeHit = hitTestAvm1ClipGeometry(
      typeof CHARACTERS !== 'undefined' ? CHARACTERS : null,
      mc, x, y, typeof spritePlay !== 'undefined' ? spritePlay : null, null, visibleOnly
    );
    if (shapeHit != null) return shapeHit;
  }
  var bounds = _clipHitBounds(mc, 'live');
  return bounds.right > bounds.left && bounds.bottom > bounds.top &&
    x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
}

function _clipHitBounds(clip, mode = 'shape') {
  var matrix = _clipWorldMatrix(clip);
  var bounds = _avm1GeometryBounds(clip, matrix, mode);
  return bounds ? { left: bounds.xMin, top: bounds.yMin, right: bounds.xMax, bottom: bounds.yMax } :
    _avm1TransformBounds(_clipBounds(clip, true, mode), matrix);
}

function _clipWorldBounds(mc) {
  return _avm1TransformBounds(_clipBounds(mc), _clipWorldMatrix(mc));
}

function _avm1TransformBounds(bounds, matrix) {
  var left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (var x of [bounds.x, bounds.x + bounds.w]) {
    for (var y of [bounds.y, bounds.y + bounds.h]) {
      var px = matrix.a * x + matrix.c * y + matrix.tx / 20;
      var py = matrix.b * x + matrix.d * y + matrix.ty / 20;
      left = Math.min(left, px); right = Math.max(right, px);
      top = Math.min(top, py); bottom = Math.max(bottom, py);
    }
  }
  return { left: left, top: top, right: right, bottom: bottom };
}

var avm1AuthoredClipActions = new WeakMap();
var avm1ClipEventHandlers = ${JSON.stringify(CLIP_EVENT_HANDLERS)};
var avm1LoadActions = null;
var avm1LoadActionDepth = 0;

function _avm1RunLoadAction(clip, handler, reportErrors) {
  // Timeline navigation installs the new placements immediately. Their load
  // handlers run after the active load handler has finished setting up state.
  if (avm1LoadActionDepth >= 128) throw new Error('AVM1 load action recursion limit exceeded');
  var action = { clip: clip, handler: handler, reportErrors: reportErrors, depth: avm1LoadActionDepth + 1 };
  if (avm1LoadActions) {
    avm1LoadActions.push(action);
    return;
  }
  avm1LoadActions = [action];
  try {
    for (var pending of avm1LoadActions) {
      if (pending.clip._swoofDetached) continue;
      avm1LoadActionDepth = pending.depth;
      runClipScript(pending.clip, pending.handler, pending.reportErrors);
    }
  } finally {
    avm1LoadActions = null;
    avm1LoadActionDepth = 0;
  }
}

var avm1InitializeEvent = 0x0200;
function _avm1InstallClipAction(clip, flags, handlerKey, handler, initializeOnly) {
  var actions = avm1AuthoredClipActions.get(clip);
  if (flags & avm1InitializeEvent) {
    var initializeKey = handlerKey + ':initialize';
    if (initializeOnly) {
      if (!avm1PendingAuthoredClasses.has(clip) || actions?.has(initializeKey)) return;
      flags = avm1InitializeEvent;
      handlerKey = initializeKey;
    } else if (actions?.has(initializeKey)) {
      flags &= ~avm1InitializeEvent;
      handler = actions.get(initializeKey).handler;
    }
  }
  if (!flags) return;
  if (!actions) avm1AuthoredClipActions.set(clip, actions = new Map());
  actions.set(handlerKey, { flags: flags, handler: handler });
  for (var entry of avm1ClipEventHandlers) {
    if (!(flags & entry[0])) continue;
    var event = entry[1];
    if (event === 'onKeyPress') {
      var keys = clip._swoofKeyPressHandlers || (clip._swoofKeyPressHandlers = Object.create(null));
      keys[handlerKey] = handler;
      continue;
    }
    clip[event] = handler;
    if (event === 'onLoad') _avm1RunLoadAction(clip, handler, false);
    else if (event === 'onInitialize' || event === 'onConstruct') runClipScript(clip, handler, false);
  }
}

function _inheritAvm1ClipActions(source, child) {
  var actions = avm1AuthoredClipActions.get(source);
  if (actions) {
    for (var [key, action] of actions) {
      if (child._swoofDetached) break;
      _avm1InstallClipAction(child, action.flags, key, action.handler);
    }
    return;
  }
  // A parent's onLoad can clone a placed child before the parent's first
  // frame installs that child's ClipActions. Bind those records to the clone.
  var owner = source.parent;
  var head = owner?._swoofTimelinePlayhead || owner?._swoofClonePlayhead;
  if (!source._swoofLastAuthoredPlacement || !head || head.booted ||
      source._swoofPlacementBirthFrame !== head.frame || typeof SPRITE_FRAME_SCRIPTS === 'undefined') return;
  for (var script of SPRITE_FRAME_SCRIPTS[owner._swoofSpriteId]?.[head.frame] || []) {
    if (child._swoofDetached) break;
    if (avm1ClipRegistrations.get(script)?.depth === source._swoofDepth) {
      script.call(owner, false, source, child);
    }
  }
}

function avm1RegisteredClipClass(linkage) {
  var ctor = typeof linkage === 'function' ? linkage : _linkageByName[String(linkage)];
  return typeof ctor === 'function' ? ctor : null;
}

function avm1ClipInitializer(ctor) {
  var prototype = ctor?.prototype;
  return prototype && (typeof prototype === 'object' || typeof prototype === 'function') &&
    !/^class[\\s{]/.test(Function.prototype.toString.call(ctor)) ? ctor : null;
}

var avm1PendingAuthoredClasses = new WeakMap();
var avm1PendingAuthoredLoads = new WeakSet();
var avm1PendingDynamicLoads = new Set();
function _avm1ConstructRootClasses(frameScripts) {
  for (var script of frameScripts || []) {
    if (avm1ClipRegistrations.get(script)?.flags & avm1InitializeEvent) script.call(root, true);
  }
  for (var clip of Object.values(root._swoofRootChildren || {})) {
    if (clip.parent === root && !clip._swoofDetached) _avm1ConstructAuthoredClass(clip);
  }
}

function _avm1PrepareAuthoredClass(clip, characterId) {
  if (!_linkageById[characterId]) return;
  for (var exported of EXPORT_ASSETS || []) {
    if (!exported || exported.id !== characterId) continue;
    var initialize = avm1ClipInitializer(avm1RegisteredClipClass(exported.name));
    if (!initialize) continue;
    Object.setPrototypeOf(clip, initialize.prototype);
    avm1PendingAuthoredClasses.set(clip, initialize);
    break;
  }
}
function _avm1ConstructAuthoredClass(clip) {
  var ctor = avm1PendingAuthoredClasses.get(clip);
  if (!ctor) return;
  avm1PendingAuthoredClasses.delete(clip);
  runClipScript(clip, ctor);
  avm1PendingAuthoredLoads.add(clip);
}

function _avm1LoadAuthoredClass(clip) {
  if (avm1PendingAuthoredLoads.delete(clip)) _avm1RunClassLoad(clip);
}

function _avm1RunClassLoad(clip) {
  var onLoad = _member(clip, 'onLoad');
  if (typeof onLoad !== 'function') return;
  var actions = avm1AuthoredClipActions.get(clip);
  for (var action of actions?.values() || []) {
    if ((action.flags & 1) && action.handler === onLoad) return;
  }
  _avm1RunLoadAction(clip, onLoad, true);
}

function _attachMovieImpl(parent, id, newName, depth, initObj, cloneSource) {
  // Flash: attachMovie(id, name, depth[, initObject])
  var linkage = id, name = newName, dep = depth, init = initObj;
  // Tolerate reversed (depth, name, id) if id looks like a linkage string in 3rd slot
  if (typeof id === 'number' && typeof depth === 'string' && (typeof newName === 'string' || typeof newName === 'number')) {
    dep = id; name = newName; linkage = depth; init = initObj;
  }
  if (linkage == null || name == null || dep == null || parent._swoofDetached) return undefined;
  var linkageName = String(linkage);
  var Ctor = avm1RegisteredClipClass(linkage);
  var charId = _exportedCharacterByName[linkageName];
  if (charId == null && !Ctor && (typeof linkage === 'number' || /^\\d+$/.test(linkageName))) charId = linkage | 0;
  var symbol = charId == null || typeof CHARACTERS === 'undefined' ? null : CHARACTERS[String(charId)];
  if (charId != null ? !symbol || !['sprite', 'shape', 'button', 'bitmap', 'text'].includes(symbol.type) : !Ctor) return undefined;
  var childDepth = dep | 0;
  if (childDepth < -16384 || childDepth > 0x7effbffb) return undefined;

  // AVM1 constructors are ordinary functions and can initialize the placed
  // receiver. JS host classes need native construction before placement.
  var initialize = avm1ClipInitializer(Ctor);
  var child;
  if (initialize) {
    child = Object.create(Ctor.prototype);
    if (child instanceof Avm1MovieClip) {
      Avm1MovieClip.call(child);
      if (symbol?.type === 'sprite' && !symbol.frames?.some(function (frame) { return frame.places?.length; })) {
        avm1AttachedClipSizes.set(child, Object.create(null));
        Object.defineProperties(child, avm1AttachedClipDimensions);
      }
    }
  }
  else if (Ctor) {
    try { child = new Ctor(); } catch (_) { child = null; }
  }
  if (!child && charId == null) return undefined;
  if (!child) child = createMovieClip(String(name));
  _avm1MovieClips.add(child);
  var replacedAtDepth = _avm1ClipAtDepth(parent, childDepth);
  if (replacedAtDepth && replacedAtDepth !== child) _removeMovieClipImpl(replacedAtDepth);
  child.name = String(name);
  child.parent = parent;
  child._swoofDepth = childDepth;
  if (charId != null) {
    child._swoofCharacterId = charId | 0;
    child._swoofSpriteId = charId | 0;
    if (symbol.frames && symbol.frames.length) {
      child.totalFrames = symbol.frames.length;
      child.framesLoaded = symbol.frames.length;
      if (typeof ensureSpritePlay === 'function') ensureSpritePlay(charId | 0, child.totalFrames | 0);
    }
    if (symbol.bounds) {
      child.width = symbol.bounds.w || child.width;
      child.height = symbol.bounds.h || child.height;
    }
  }
  if (init && typeof init === 'object') {
    for (var k in init) {
      if (Object.prototype.hasOwnProperty.call(init, k)) child[_normProp(k)] = init[k];
    }
  }
  if (!parent._swoofChildren) parent._swoofChildren = Object.create(null);
  parent._swoofChildren[childDepth] = child;
  parent[_avm1InstanceName(child)] = child;

  if (charId != null) {
    _registerAvm1DisplayEntry(child, {
      characterId: charId | 0,
      matrix: _clipWorldMatrix(child),
      name: _avm1InstanceName(child),
      _clip: child,
    });
    if (symbol?.type === 'sprite' && _avm1DisplayEntry(child)) {
      child._swoofClonePlayhead = { frame: 0, len: child.totalFrames, playing: true };
    }
  }
  if (initialize) {
    if (symbol?.type === 'sprite' && child._swoofClonePlayhead && typeof syncSpriteChildren === 'function') {
      // Bind the first frame's placements without running its actions before the constructor.
      syncSpriteChildren(child, charId, 0);
    }
    try { Ctor.call(child); } catch (_) {}
  }
  if (cloneSource && !child._swoofDetached) _inheritAvm1ClipActions(cloneSource, child);
  if (symbol?.type === 'sprite' && _avm1DisplayEntry(child) && typeof runSpriteFrameScripts === 'function') {
    // The caller often assigns id and other fields after attachMovie returns.
    // Running this frame now would read those names before they exist.
    _scheduleAttachedSpriteFrame(charId, child);
  }
  if (initialize && symbol?.type === 'sprite' && !child._swoofDetached && typeof _member(child, 'onLoad') === 'function') {
    avm1PendingDynamicLoads.add(child);
  }
  return child;
}

function _avm1DisplayEntry(mc) {
  if (mc._swoofDisplayDepth == null || typeof displayList === 'undefined' || !displayList) return null;
  var entry = displayList[mc._swoofDisplayDepth];
  return entry && entry._clip === mc ? entry : null;
}

function _duplicateMovieClip(name, depth, init) {
  var source = this, parent = source.parent;
  if (!parent || source._swoofDetached) return undefined;
  var numericDepth = depth | 0;
  if (numericDepth < -16384 || numericDepth > 0x7effbffb) return undefined;
  var sourceEntry = _avm1DisplayEntry(source);
  var properties = ['x', 'y', 'scaleX', 'scaleY', 'rotation', 'alpha', 'visible'];
  var initial = Object.create(null);
  for (var key of properties) initial[key] = source[key];
  for (var key of ['width', 'height']) {
    var size = _clipStoredDimension(source, key);
    if (size !== undefined) initial[key] = size;
  }
  if (init && typeof init === 'object') Object.assign(initial, init);
  var charId = source._swoofCharacterId ?? source._swoofSpriteId;
  var child = charId == null ? _mcCreateEmptyMovieClip.call(parent, name, depth)
    : _attachMovieImpl(parent, charId, name, depth, initial, source);
  if (!child || child._swoofDetached) return child;
  if (charId == null) {
    Object.assign(child, initial);
    _inheritAvm1ClipActions(source, child);
  }
  if (source._swoofDraws) {
    child._swoofDraws = source._swoofDraws.map(function (draw) {
      return Object.assign({}, draw, { path: draw.path.map(function (command) { return command.slice(); }) });
    });
    child._swoofFill = source._swoofFill;
    child._swoofStroke = source._swoofStroke;
    _syncDynamicMovieClip(child);
  }
  var cloneEntry = _avm1DisplayEntry(child);
  if (sourceEntry && cloneEntry) {
    cloneEntry.colorTransform = sourceEntry.colorTransform && Object.assign({}, sourceEntry.colorTransform);
    cloneEntry.blendMode = sourceEntry.blendMode;
    cloneEntry.filters = sourceEntry.filters;
  }
  return child;
}

function _avm1CloneSprite(base, source, name, depth) {
  var clip = _avm1ResolveTarget(base || root, source);
  var rawDepth = depth | 0;
  if (clip && rawDepth >= 0 && rawDepth <= 0x7efffffb) {
    // ActionCloneSprite can use a hidden timeline template to make visible instances.
    _duplicateMovieClip.call(clip, String(name), rawDepth - 16384, { visible: true });
  }
}

var avm1PendingDisplay = [];
function _avm1ChainReachesRoot(mc) {
  var seen = new Set();
  for (var owner = mc; owner && owner !== root; owner = owner.parent) {
    if (owner._swoofDetached || seen.has(owner)) return false;
    seen.add(owner);
  }
  return owner === root;
}
function _commitAvm1DisplayEntry(mc, entry) {
  if (mc._swoofDisplayDepth != null && displayList[mc._swoofDisplayDepth]?._clip === mc) return;
  var key = mc.parent === root ? _avm1RootDisplayKey(mc._swoofDepth) : 'avm1:' + (++nextAvm1DisplayKey);
  mc._swoofDisplayDepth = key;
  entry._avm1Dynamic = true;
  displayList[key] = entry;
}
function _flushPendingDisplay() {
  var pending = avm1PendingDisplay;
  avm1PendingDisplay = [];
  for (var i = 0; i < pending.length; i++) {
    var item = pending[i];
    if (item.mc._swoofDetached) continue;
    if (_avm1ChainReachesRoot(item.mc)) _commitAvm1DisplayEntry(item.mc, item.entry);
    else avm1PendingDisplay.push(item);
  }
}
function _registerAvm1DisplayEntry(mc, entry) {
  if (typeof displayList === 'undefined' || !displayList) return;
  if (!_avm1ChainReachesRoot(mc)) {
    avm1PendingDisplay.push({ mc: mc, entry: entry });
    return;
  }
  _commitAvm1DisplayEntry(mc, entry);
  _flushPendingDisplay();
}

function _avm1RootDisplayKey(depth) {
  return displayList[depth] && !displayList[depth]._avm1Dynamic ? 'avm1:root:' + depth : depth;
}

var avm1PendingUnloads = [];

function _removeMovieClipImpl(mc) {
  if (!mc || !mc.parent) return;
  var pending = [mc];
  while (pending.length) {
    var clip = pending.pop();
    var parent = clip.parent;
    if (!parent) continue;
    if (parent._swoofChildren && parent._swoofChildren[clip._swoofDepth] === clip) {
      delete parent._swoofChildren[clip._swoofDepth];
    }
    var name = _avm1InstanceName(clip);
    if (name && parent[name] === clip) delete parent[name];
    if (_avm1DisplayEntry(clip)?._avm1Dynamic) delete displayList[clip._swoofDisplayDepth];
    _setClipMask(clip, null);
    var masked = avm1MaskOwners.get(clip);
    if (masked) _setClipMask(masked, null);
    _avm1CancelMovieLoad(clip);
    _avm1UnloadCompanion(clip);
    if (avm1Drag && avm1Drag.clip === clip) avm1Drag = null;
    if (avm1CanvasWheelText === clip) avm1CanvasWheelText = null;
    clip._swoofDisplayDepth = null;
    clip._swoofDetached = true;
    clip.parent = null;
    clip.visible = false;
    if (_avm1MovieClips.has(clip) && _avm1MemberKey(clip, 'onUnload') in clip) {
      avm1PendingUnloads.push(clip);
    }
    if (avm1Focus === clip) Selection.setFocus(null);
    for (var children of [clip._swoofChildren, clip._swoofSpriteChildren]) {
      for (var child of Object.values(children || {})) if (child.parent === clip) pending.push(child);
    }
  }
}

function _clipMatrix(mc) {
  return avm1ClipMatrixFromScalars(mc);
}

function _clipWorldMatrix(mc) {
  var world = _clipMatrix(mc);
  if (mc === root) return world;
  var parent = mc && mc.parent;
  var seen = new Set([mc]);
  while (parent && !seen.has(parent)) {
    if (parent.parent == null && parent !== root) break;
    seen.add(parent);
    world = composeAvm1HitMatrix(_clipMatrix(parent), world);
    if (parent === root) break;
    parent = parent.parent;
  }
  return world;
}

var avm1Drag = null, avm1MouseX = 0, avm1MouseY = 0;

function _avm1ClipMouse(clip, axis) {
  var point = avm1HitPointInLocal(_clipWorldMatrix(clip), { x: avm1MouseX, y: avm1MouseY });
  return point?.[axis] ?? 0;
}

var avm1MouseProperties = {
  mouseX: { configurable: true, get: function () { return _avm1ClipMouse(this, 'x'); }, set: function () {} },
  mouseY: { configurable: true, get: function () { return _avm1ClipMouse(this, 'y'); }, set: function () {} },
};
Object.defineProperties(Avm1MovieClip.prototype, avm1MouseProperties);

function _startMovieClipDrag(lockCenter, xMin, yMin, xMax, yMax) {
  if (!this.parent || this._swoofDetached) return;
  var bounds = null;
  if (arguments.length > 1) {
    var values = [xMin, yMin, xMax, yMax].map(function (value) {
      var n = Number(value);
      return Number.isFinite(n) ? n : 0;
    });
    bounds = {
      left: Math.min(values[0], values[2]), right: Math.max(values[0], values[2]),
      top: Math.min(values[1], values[3]), bottom: Math.max(values[1], values[3]),
    };
  }
  avm1Drag = { clip: this, lock: !!lockCenter, bounds: bounds, x: avm1MouseX, y: avm1MouseY };
  _updateAvm1Drag();
}

function _avm1StartDrag(base, target, lockCenter, constrained, bounds) {
  var args = [!!(lockCenter | 0)];
  if (constrained | 0) {
    var yMax = bounds.pop(), xMax = bounds.pop(), yMin = bounds.pop(), xMin = bounds.pop();
    args.push(xMin, yMin, xMax, yMax);
  }
  var clip = _avm1ResolveTarget(base || root, target);
  if (clip) _startMovieClipDrag.apply(clip, args);
}

function _avm1StopDrag() {
  _updateAvm1Drag();
  avm1Drag = null;
}

function _avm1RemoveSprite(base, target) {
  var clip = _avm1ResolveTarget(base || root, target);
  if (clip) _mcRemoveMovieClip.call(clip);
}

function _updateAvm1Drag() {
  var drag = avm1Drag;
  if (!drag) return;
  var clip = drag.clip;
  if (!clip.parent || clip._swoofDetached) { avm1Drag = null; return; }
  var parent = _clipWorldMatrix(clip.parent);
  var determinant = parent.a * parent.d - parent.b * parent.c;
  if (!determinant) return;
  var x = avm1MouseX - (drag.lock ? parent.tx / 20 : drag.x);
  var y = avm1MouseY - (drag.lock ? parent.ty / 20 : drag.y);
  var oldX = +clip.x || 0, oldY = +clip.y || 0;
  var nextX = (parent.d * x - parent.c * y) / determinant + (drag.lock ? 0 : oldX);
  var nextY = (parent.a * y - parent.b * x) / determinant + (drag.lock ? 0 : oldY);
  if (drag.bounds) {
    var b = drag.bounds;
    nextX = Math.max(b.left, Math.min(b.right, nextX));
    nextY = Math.max(b.top, Math.min(b.bottom, nextY));
  }
  clip.x = nextX; clip.y = nextY;
  if (!drag.lock) {
    drag.x += parent.a * (nextX - oldX) + parent.c * (nextY - oldY);
    drag.y += parent.b * (nextX - oldX) + parent.d * (nextY - oldY);
  }
}

function _clipDepthPath(mc) {
  var path = [], seen = new Set();
  for (; mc && mc.parent && !seen.has(mc); mc = mc.parent) {
    seen.add(mc);
    var depth = _mcGetDepth.call(mc);
    var name = _avm1InstanceName(mc);
    if (!mc._swoofAuthoredAttached && mc.parent === root && root._swoofChildren[depth] !== mc &&
        name && typeof displayList !== 'undefined' && displayList) {
      for (var key in displayList) {
        var entry = displayList[key];
        if (entry && !entry._avm1Dynamic && entry.name === name) {
          depth = Number(key) - 16384;
          break;
        }
      }
    }
    path.push(depth);
  }
  return path.reverse();
}

function _syncDynamicMovieClip(mc) {
  if (!mc || !mc._swoofDraws || typeof displayList === 'undefined' || !displayList) return;
  var entry = _avm1DisplayEntry(mc);
  if (!entry) {
    entry = { name: _avm1InstanceName(mc), _clip: mc };
    _registerAvm1DisplayEntry(mc, entry);
  }
  entry.matrix = _clipWorldMatrix(mc);
  entry._dynamicDraws = mc._swoofDraws;
}

function _dynamicDrawColor(color, alpha) {
  var rgb = (color == null ? 0 : color) >>> 0;
  var rawAlpha = alpha == null ? 100 : +alpha;
  var a = Math.max(0, Math.min(1, rawAlpha > 1 ? rawAlpha / 100 : rawAlpha));
  return 'rgba(' + ((rgb >>> 16) & 255) + ',' + ((rgb >>> 8) & 255) + ',' + (rgb & 255) + ',' + a + ')';
}

function _dynamicPath(mc) {
  if (!mc._swoofDraws) mc._swoofDraws = [];
  var path = { path: [], fill: mc._swoofFill || null, stroke: mc._swoofStroke || null };
  mc._swoofDraws.push(path);
  _syncDynamicMovieClip(mc);
  return path;
}

function _mcBeginFill(color, alpha) {
  this._swoofFill = _dynamicDrawColor(color, alpha);
}
function _dynamicFillMatrix(matrix) {
  if (!matrix) return { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  return {
    a: matrix.a == null ? 1 : +matrix.a,
    b: +matrix.b || 0,
    c: +matrix.c || 0,
    d: matrix.d == null ? 1 : +matrix.d,
    tx: +matrix.tx || 0,
    ty: +matrix.ty || 0,
  };
}
function _dynamicGradientFill(type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio) {
  var stops = [], count = Array.isArray(colors) ? colors.length : 0;
  for (var i = 0; i < count; i++) {
    var alpha = alphas && alphas[i] != null ? alphas[i] : 1;
    var ratio = ratios && ratios[i] != null ? ratios[i] : (count > 1 ? i * 255 / (count - 1) : 0);
    stops.push({ ratio: +ratio || 0, color: _dynamicDrawColor(colors[i], alpha) });
  }
  var kind = String(type || 'linear').toLowerCase() === 'radial' ? 'radial' : 'linear';
  var spread = String(spreadMethod || 'pad').toLowerCase();
  var interpolation = String(interpolationMethod || 'rgb').toLowerCase();
  return {
    type: kind,
    stops: stops,
    matrix: _dynamicFillMatrix(matrix),
    spreadMode: spread === 'reflect' ? 1 : spread === 'repeat' ? 2 : 0,
    interpolationMode: interpolation === 'linearrgb' ? 1 : 0,
    focal: +focalPointRatio || 0,
  };
}
function _mcBeginGradientFill(type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio) {
  this._swoofFill = _dynamicGradientFill(type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio);
}
function _dynamicBitmapFill(bitmap, matrix, repeat, smoothing) {
  var source = bitmap && (bitmap.bitmapData || bitmap);
  var bitmapSource = source && (typeof source._getDisplayImage === 'function'
    ? source : source._canvas || source._img || source.canvas || source.image) || null;
  return {
    type: 'bitmap',
    bitmapId: typeof bitmap === 'number' ? bitmap : null,
    bitmapData: bitmapSource,
    matrix: _dynamicFillMatrix(matrix),
    repeat: repeat !== false,
    smoothing: smoothing !== false,
  };
}
function _mcBeginBitmapFill(bitmap, matrix, repeat, smoothing) {
  this._swoofFill = _dynamicBitmapFill(bitmap, matrix, repeat, smoothing);
}
function _mcLineStyle(thickness, color, alpha, pixelHinting, scaleMode, caps, joints, miterLimit) {
  var x = null, y = null;
  if (this._swoofActivePath && this._swoofActivePath.path.length) {
    var last = this._swoofActivePath.path[this._swoofActivePath.path.length - 1];
    x = last[last.length - 2]; y = last[last.length - 1];
    this._swoofActivePath = null;
  }
  var width = thickness == null ? NaN : Number(thickness);
  this._swoofStroke = !isNaN(width)
    ? {
      color: _dynamicDrawColor(color, alpha),
      width: Math.max(0, Math.min(255, width)),
      pixelHinting: !!pixelHinting,
      scaleMode: scaleMode || 'normal',
      startCap: caps === 'none' ? 1 : caps === 'square' ? 2 : 0,
      endCap: caps === 'none' ? 1 : caps === 'square' ? 2 : 0,
      joinStyle: joints === 'bevel' ? 1 : joints === 'miter' ? 2 : 0,
      miterLimit: miterLimit == null || isNaN(+miterLimit) ? 3 : Math.min(255, Math.max(1, +miterLimit)),
    }
    : null;
  if (x != null && y != null) _mcMoveTo.call(this, x, y);
}
function _mcLineGradientStyle(thickness, type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio) {
  var x = null, y = null;
  if (this._swoofActivePath && this._swoofActivePath.path.length) {
    var last = this._swoofActivePath.path[this._swoofActivePath.path.length - 1];
    x = last[last.length - 2]; y = last[last.length - 1];
    this._swoofActivePath = null;
  }
  var width = thickness == null ? NaN : Number(thickness);
  this._swoofStroke = !isNaN(width) ? Object.assign({}, this._swoofStroke, {
    width: Math.max(0, Math.min(255, width)),
    fill: _dynamicGradientFill(type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio),
  }) : null;
  if (x != null && y != null) _mcMoveTo.call(this, x, y);
}
function _mcLineBitmapStyle(bitmap, matrix, repeat, smoothing) {
  var x = null, y = null;
  if (this._swoofActivePath && this._swoofActivePath.path.length) {
    var last = this._swoofActivePath.path[this._swoofActivePath.path.length - 1];
    x = last[last.length - 2]; y = last[last.length - 1];
    this._swoofActivePath = null;
  }
  this._swoofStroke = Object.assign({}, this._swoofStroke, {
    width: this._swoofStroke ? this._swoofStroke.width : 1,
    fill: _dynamicBitmapFill(bitmap, matrix, repeat, smoothing),
  });
  if (x != null && y != null) _mcMoveTo.call(this, x, y);
}
function _mcMoveTo(x, y) {
  var p = _dynamicPath(this);
  p.stroke = this._swoofStroke || null;
  p.path.push(['M', +x || 0, +y || 0]);
  this._swoofActivePath = p;
}
function _mcLineTo(x, y) {
  if (!this._swoofActivePath) _mcMoveTo.call(this, 0, 0);
  this._swoofActivePath.path.push(['L', +x || 0, +y || 0]);
  _syncDynamicMovieClip(this);
}
function _mcCurveTo(controlX, controlY, anchorX, anchorY) {
  if (!this._swoofActivePath) _mcMoveTo.call(this, 0, 0);
  this._swoofActivePath.path.push(['Q', +controlX || 0, +controlY || 0, +anchorX || 0, +anchorY || 0]);
  _syncDynamicMovieClip(this);
}
function _rectNumbers(x, y, width, height) {
  x = +x || 0; y = +y || 0; width = +width || 0; height = +height || 0;
  if (width < 0) { x += width; width = -width; }
  if (height < 0) { y += height; height = -height; }
  return { x: x, y: y, width: width, height: height };
}
function _mcDrawRect(x, y, width, height) {
  var r = _rectNumbers(x, y, width, height);
  var right = r.x + r.width, bottom = r.y + r.height;
  var path = _dynamicPath(this);
  path.stroke = this._swoofStroke || null;
  path.path.push(['M', r.x, r.y], ['L', right, r.y], ['L', right, bottom], ['L', r.x, bottom], ['Z']);
  this._swoofActivePath = null;
  _syncDynamicMovieClip(this);
}
function _mcDrawRoundRect(x, y, width, height, ellipseWidth, ellipseHeight) {
  var r = _rectNumbers(x, y, width, height);
  var rx = Math.min(Math.abs(+ellipseWidth || 0) / 2, r.width / 2);
  var ry = Math.min(Math.abs(+(ellipseHeight == null ? ellipseWidth : ellipseHeight) || 0) / 2, r.height / 2);
  var left = r.x, top = r.y, right = left + r.width, bottom = top + r.height;
  var path = _dynamicPath(this);
  path.stroke = this._swoofStroke || null;
  if (!rx || !ry) {
    path.path.push(['M', left, top], ['L', right, top], ['L', right, bottom], ['L', left, bottom], ['Z']);
  } else {
    path.path.push(
      ['M', left + rx, top], ['L', right - rx, top], ['Q', right, top, right, top + ry],
      ['L', right, bottom - ry], ['Q', right, bottom, right - rx, bottom],
      ['L', left + rx, bottom], ['Q', left, bottom, left, bottom - ry],
      ['L', left, top + ry], ['Q', left, top, left + rx, top], ['Z']
    );
  }
  this._swoofActivePath = null;
  _syncDynamicMovieClip(this);
}
function _mcDrawRoundRectComplex(x, y, width, height, topLeftRadius, topRightRadius, bottomLeftRadius, bottomRightRadius) {
  var r = _rectNumbers(x, y, width, height);
  var radii = [topLeftRadius, topRightRadius, bottomRightRadius, bottomLeftRadius].map(function (value) {
    return Math.max(0, Math.abs(+value || 0));
  });
  var topLeft = radii[0], topRight = radii[1], bottomRight = radii[2], bottomLeft = radii[3];
  var factor = 1;
  function constrain(limit, sum) { if (sum > 0) factor = Math.min(factor, limit / sum); }
  constrain(r.width, topLeft + topRight);
  constrain(r.width, bottomLeft + bottomRight);
  constrain(r.height, topLeft + bottomLeft);
  constrain(r.height, topRight + bottomRight);
  topLeft *= factor; topRight *= factor; bottomRight *= factor; bottomLeft *= factor;
  var left = r.x, top = r.y, right = left + r.width, bottom = top + r.height;
  var path = _dynamicPath(this);
  path.stroke = this._swoofStroke || null;
  path.path.push(
    ['M', left + topLeft, top], ['L', right - topRight, top],
    ['Q', right, top, right, top + topRight], ['L', right, bottom - bottomRight],
    ['Q', right, bottom, right - bottomRight, bottom], ['L', left + bottomLeft, bottom],
    ['Q', left, bottom, left, bottom - bottomLeft], ['L', left, top + topLeft],
    ['Q', left, top, left + topLeft, top], ['Z']
  );
  this._swoofActivePath = null;
  _syncDynamicMovieClip(this);
}
function _ellipseCommands(x, y, width, height) {
  var r = _rectNumbers(x, y, width, height);
  var cx = r.x + r.width / 2, cy = r.y + r.height / 2;
  var rx = r.width / 2, ry = r.height / 2;
  if (!rx || !ry) return [['M', cx + rx, cy], ['L', cx - rx, cy], ['Z']];
  var commands = [['M', cx + rx, cy]];
  var segments = 8, step = Math.PI * 2 / segments;
  var controlScale = 1 / Math.cos(step / 2);
  for (var i = 0; i < segments; i++) {
    var start = i * step, end = (i + 1) * step, mid = (start + end) / 2;
    var controlX = cx + rx * Math.cos(mid) * controlScale;
    var controlY = cy + ry * Math.sin(mid) * controlScale;
    var endX = cx + rx * Math.cos(end), endY = cy + ry * Math.sin(end);
    commands.push(['Q', controlX, controlY, endX, endY]);
  }
  commands.push(['Z']);
  return commands;
}
function _mcDrawEllipse(x, y, width, height) {
  var path = _dynamicPath(this);
  path.stroke = this._swoofStroke || null;
  path.path.push.apply(path.path, _ellipseCommands(x, y, width, height));
  this._swoofActivePath = null;
  _syncDynamicMovieClip(this);
}
function _mcDrawCircle(x, y, radius) {
  radius = Math.abs(+radius || 0);
  _mcDrawEllipse.call(this, (+x || 0) - radius, (+y || 0) - radius, radius * 2, radius * 2);
}
function _mcEndFill() {
  if (this._swoofActivePath) this._swoofActivePath.path.push(['Z']);
  this._swoofActivePath = null;
  this._swoofFill = null;
  _syncDynamicMovieClip(this);
}
function _mcClear() {
  if (this._swoofDraws) this._swoofDraws.length = 0;
  this._swoofActivePath = null;
  this._swoofFill = null;
  this._swoofStroke = null;
  _syncDynamicMovieClip(this);
}
function _mcCreateEmptyMovieClip(a, b) {
  var name = a, depth = b;
  if (typeof a === 'number' && typeof b === 'string') { name = b; depth = a; }
  name = String(name == null ? '' : name);
  var childDepth = depth | 0;
  var replaced = _avm1ClipAtDepth(this, childDepth);
  if (replaced) _removeMovieClipImpl(replaced);
  var child = createMovieClip(name);
  child.parent = this;
  child._swoofDepth = childDepth;
  child._swoofDraws = [];
  if (!this._swoofChildren) this._swoofChildren = Object.create(null);
  this._swoofChildren[childDepth] = child;
  this[name] = child;
  _syncDynamicMovieClip(child);
  return child;
}

function _mcAttachBitmap(bitmap, depth, snapping, smoothing) {
  if (!sharedAvm1BitmapData || !(bitmap instanceof sharedAvm1BitmapData) ||
      !bitmap._getDisplayImage() || arguments.length < 2) return;
  var childDepth = depth | 0;
  var replaced = _avm1ClipAtDepth(this, childDepth);
  if (replaced) _removeMovieClipImpl(replaced);
  var child = createMovieClip('');
  child.parent = this;
  child._swoofDepth = childDepth;
  child._swoofAttachedBitmap = { snapping: snapping === 'never' || snapping === 'always' ? snapping : 'auto', smoothing: !!smoothing };
  Object.defineProperties(child, {
    width: { get: function () { return bitmap._getDisplayImage() ? bitmap.width : 0; } },
    height: { get: function () { return bitmap._getDisplayImage() ? bitmap.height : 0; } },
    _swoofLoadedImage: { get: function () { return bitmap._getDisplayImage(); } },
  });
  if (!this._swoofChildren) this._swoofChildren = Object.create(null);
  this._swoofChildren[childDepth] = child;
  _registerAvm1DisplayEntry(child, { _clip: child, matrix: _clipWorldMatrix(child) });
}

var avm1MaskOwners = new WeakMap();
function _setClipMask(mc, mask) {
  if (typeof mask === 'string' && mask) {
    mask = _avm1ResolveTarget(mc.parent || mc, mask) || _avm1ResolveTarget(mc, mask);
    if (!mask) return;
  }
  if (mask != null && (typeof mask !== 'object' || typeof mask.gotoAndStop !== 'function' || mask._swoofDetached)) return;
  for (var current = mask; current; current = current._swoofMask) if (current === mc) return;
  var previous = mc._swoofMask;
  if (previous === mask) return;
  if (previous) avm1MaskOwners.delete(previous);
  if (mask) {
    var owner = avm1MaskOwners.get(mask);
    if (owner) delete owner._swoofMask;
    avm1MaskOwners.set(mask, mc);
    if (mc._swoofClipDepth != null) mc._swoofTimelineMaskOverridden = true;
  }
  if (mask) mc._swoofMask = mask;
  else delete mc._swoofMask;
}

function _avm1IsMask(clip) { return avm1MaskOwners.has(clip); }

function _avm1MaskContains(mask, x, y, depth, authoredPainted) {
  var nest = depth | 0;
  if (!mask || mask._swoofDetached || nest > 24) return false;
  if (mask.visible === false && (nest || !_avm1IsMask(mask))) return false;
  var matrix = _clipWorldMatrix(mask);
  var det = matrix.a * matrix.d - matrix.b * matrix.c;
  if (!det) return false;
  var dx = x - matrix.tx / 20, dy = y - matrix.ty / 20;
  var point = { x: (matrix.d * dx - matrix.c * dy) / det, y: (matrix.a * dy - matrix.b * dx) / det };
  var id = mask._swoofCharacterId ?? mask._swoofSpriteId;
  var chars = typeof CHARACTERS === 'undefined' ? null : CHARACTERS;
  var heads = typeof spritePlay === 'undefined' ? null : spritePlay;
  if ((!authoredPainted && hitTestAvm1ShapeGeometry(chars, id, point, null, heads, mask, 0, matrix, true)) ||
      (mask._swoofDraws?.length && hitTestAvm1ShapeGeometry(chars, id, point, mask._swoofDraws, heads, mask, 0, matrix, true))) return true;
  if (mask._swoofLoadedImage || mask._swoofMovieUnloaded) return false;
  var nextDepth = nest + 1;
  return Object.values(mask._swoofChildren || {}).some(function (child) {
    return child.parent === mask && _avm1MaskContains(child, x, y, nextDepth, false);
  }) || Object.values(mask._swoofSpriteChildren || {}).some(function (child) {
    return child.parent === mask && _avm1MaskContains(child, x, y, nextDepth, true);
  });
}

function _avm1PassesMasks(clip, x, y) {
  for (var current = clip; current; current = current.parent) {
    if (_avm1IsMask(current) || (current._swoofMask && !_avm1MaskContains(current._swoofMask, x, y))) return false;
  }
  return true;
}

function _avm1HitAreaContains(clip, x, y) {
  if ((_avm1Version && _avm1Version < 6) || !_avm1MovieClips.has(clip) || _avm1AuthoredButton(clip)) return null;
  var area = clip.hitArea;
  if (area === clip || !_avm1MovieClips.has(area)) return null;
  return hitTestAvm1ClipGeometry(
    typeof CHARACTERS !== 'undefined' ? CHARACTERS : null,
    area, x, y, typeof spritePlay !== 'undefined' ? spritePlay : null
  ) === true;
}

function _mcGetDepth() {
  return this._swoofSwappedDepth ?? ((this._swoofDepth | 0) - (this._swoofAuthoredAttached ? 16384 : 0));
}

function _avm1AuthoredDepthChildren(parent) {
  return Object.values(parent._swoofRootChildren || parent._swoofSpriteChildren || {});
}

function _avm1ClipAtDepth(parent, depth) {
  var dynamic = parent._swoofChildren?.[depth];
  if (dynamic && dynamic.parent === parent && !dynamic._swoofDetached) return dynamic;
  for (var clip of _avm1AuthoredDepthChildren(parent)) {
    if (clip.parent === parent && !clip._swoofDetached && _mcGetDepth.call(clip) === depth) return clip;
  }
  return undefined;
}

function _mcGetInstanceAtDepth(depth) {
  var child = _avm1ClipAtDepth(this, depth | 0);
  return child?._swoofAttachedBitmap ? undefined : child;
}

function _mcGetNextHighestDepth() {
  var max = 0;
  for (var clip of [...Object.values(this._swoofChildren || {}), ..._avm1AuthoredDepthChildren(this)]) {
    if (clip.parent === this && !clip._swoofDetached) max = Math.max(max, _mcGetDepth.call(clip) + 1);
  }
  return max;
}

function _mcRemoveMovieClip() {
  var depth = _mcGetDepth.call(this);
  if (depth >= 0 && depth < 0x7effbff0) _removeMovieClipImpl(this);
}

function _avm1RetainSwappedClip(clip, placement) {
  var depth = clip._swoofSwappedDepth;
  if (!clip.parent || !placement || depth == null || depth < -16384 || depth > 0x7effbffc || clip._swoofDetached) return false;
  var parent = clip.parent;
  var children = parent._swoofChildren || (parent._swoofChildren = Object.create(null));
  if (children[depth] && children[depth] !== clip) return false;
  var displaced = children[(clip._swoofDepth | 0) - 16384];
  if (displaced && displaced.parent === parent) _removeMovieClipImpl(displaced);
  clip._swoofDepth = depth;
  clip._swoofSwappedDepth = null;
  clip._swoofAuthoredAttached = false;
  clip._swoofClipDepth = null;
  children[depth] = clip;
  var entry = Object.assign({}, placement, { _clip: clip, name: _avm1InstanceName(clip), clipDepth: null });
  _registerAvm1DisplayEntry(clip, entry);
  return true;
}

function _swapClipDepths(mc, other) {
  var parent = mc && mc.parent;
  if (!parent || mc._swoofDetached) return;
  var oldDepth = _mcGetDepth.call(mc);
  if (_avm1ClipAtDepth(parent, oldDepth) !== mc) return;
  if (typeof other === 'string') other = _avm1ResolveTarget(parent, other);
  var numeric = typeof other === 'number';
  if (!numeric && other?.parent !== parent) return;
  var newDepth = numeric ? other | 0 : _mcGetDepth.call(other);
  if (newDepth < -16384 || newDepth > 0x7effbffc || oldDepth === newDepth) return;
  var sibling = _avm1ClipAtDepth(parent, newDepth);
  if (!numeric && sibling !== other) return;

  var children = parent._swoofChildren;
  var entry = mc._swoofAuthoredAttached ? null : _avm1DisplayEntry(mc);
  var target = !sibling || sibling._swoofAuthoredAttached ? null : _avm1DisplayEntry(sibling);
  if (children?.[oldDepth] === mc) delete children[oldDepth];
  if (sibling && children?.[newDepth] === sibling) delete children[newDepth];
  if (parent === root) {
    if (entry) delete displayList[mc._swoofDisplayDepth];
    if (target) delete displayList[sibling._swoofDisplayDepth];
  }

  function move(clip, depth, dynamicEntry) {
    if (clip._swoofAuthoredAttached) {
      clip._swoofSwappedDepth = depth;
    } else {
      clip._swoofDepth = depth;
      children[depth] = clip;
      if (parent === root && dynamicEntry) {
        clip._swoofDisplayDepth = _avm1RootDisplayKey(depth);
        displayList[clip._swoofDisplayDepth] = dynamicEntry;
      }
    }
  }
  move(mc, newDepth, entry);
  if (sibling) move(sibling, oldDepth, target);
  if (mc._swoofAuthoredAttached) mc._swoofScriptDepthTransform = true;
  if (sibling && sibling._swoofAuthoredAttached) sibling._swoofScriptDepthTransform = true;
}

function _clipByteLength() {
  if (this === root) return root._swoofSourceBytes == null ? 1 : root._swoofSourceBytes;
  var info = typeof CHARACTERS !== 'undefined' && CHARACTERS[this._swoofSpriteId];
  return info && info.tagStreamBytes || 0;
}

function _clipBytesLoaded() {
  return avm1MovieProgress.get(this)?.bytesLoaded ?? _clipByteLength.call(this);
}

function _clipBytesTotal() {
  var progress = avm1MovieProgress.get(this);
  return progress ? Math.max(progress.bytesTotal, progress.bytesLoaded) : _clipByteLength.call(this);
}

function invokeAvm1TextFieldListener(field, listener, event) {
  var owner = _avm1MovieClips.has(listener) ? listener : field.parent;
  runClipScript(owner, function () { _callMethod(listener, event, [field]); }, false);
}

var avm1TextFieldDisplayProperties = {
  _target: avm1TargetProperty,
  html: { configurable: true, writable: true, value: false },
  password: {
    configurable: true,
    get: function () { return Boolean(this.displayAsPassword); },
    set: function (value) { this.displayAsPassword = _avm1ToBoolean(value); },
  },
  _swoofAvm1LocalMatrix: { value: function (clip) {
    if (!_avm1MovieClips.has(clip) &&
        !(clip._swoofAvm1TextField && clip._swoofAuthoredMatrix && !clip.transform?._matrixExplicit)) return;
    var matrix = _clipMatrix(clip);
    return { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, tx: matrix.tx / 20, ty: matrix.ty / 20 };
  } },
};

function _mcCreateTextField(name, depth, x, y, width, height) {
  var TextFieldClass = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.builtins && __swoof_swflib.builtins.TextField;
  if (typeof TextFieldClass !== 'function' || arguments.length < 6) return;
  var field = new TextFieldClass();
  if (typeof CHARACTERS !== 'undefined') {
    field._swoofEmbeddedFontDefinitions = CHARACTERS;
    field._swoofEmbeddedFontAliases = _exportedCharacterByName;
  }
  depth = depth | 0;
  var children = this._swoofChildren || (this._swoofChildren = Object.create(null));
  var replaced = _avm1ClipAtDepth(this, depth);
  if (replaced) _removeMovieClipImpl(replaced);
  field.name = String(name);
  field.parent = this;
  field.x = +x || 0;
  field.y = +y || 0;
  field.width = Math.max(0, +width || 0);
  field.height = Math.max(0, +height || 0);
  __swoof_swflib.bindTextFieldSize?.(field);
  __swoof_swflib.bindAvm1TextFieldScroll?.(field, invokeAvm1TextFieldListener);
  field.defaultTextFormat.font = 'Times New Roman';
  field._swoofAvm1TextField = true;
  Object.defineProperties(field, avm1TextFieldDisplayProperties);
  field._swoofDepth = depth;
  field.getDepth = _mcGetDepth;
  field.removeTextField = _mcRemoveMovieClip;
  __swoof_swflib.bindAvm1TextFieldFormat?.(field);
  children[depth] = field;
  this[field.name] = field;
  _registerAvm1DisplayEntry(field, { _clip: field, _avm1TextField: true, name: field.name });
  return field;
}

function createMovieClip(name) {
  var raw = {
    __proto__: Avm1MovieClip.prototype,
    name: name || '',
    x: 0, y: 0, scaleX: 100, scaleY: 100,
    width: avm1AutoClipDimension, height: avm1AutoClipDimension,
    alpha: 100, visible: true, rotation: 0,
    currentFrame: 1, totalFrames: 1, framesLoaded: 1,
    parent: null,
    _swoofDepth: 0,
    _swoofChildren: Object.create(null),
    beginFill: _mcBeginFill,
    beginGradientFill: _mcBeginGradientFill,
    beginBitmapFill: _mcBeginBitmapFill,
    lineStyle: _mcLineStyle,
    lineGradientStyle: _mcLineGradientStyle,
    lineBitmapStyle: _mcLineBitmapStyle,
    drawRect: _mcDrawRect,
    drawRoundRect: _mcDrawRoundRect,
    drawRoundRectComplex: _mcDrawRoundRectComplex,
    drawCircle: _mcDrawCircle,
    drawEllipse: _mcDrawEllipse,
    moveTo: _mcMoveTo,
    lineTo: _mcLineTo,
    curveTo: _mcCurveTo,
    endFill: _mcEndFill,
    clear: _mcClear,
    gotoAndPlay: _mcGotoAndPlay,
    gotoAndStop: _mcGotoAndStop,
    play: _mcPlay,
    stop: _mcStop,
    nextFrame: _mcNextFrame,
    prevFrame: _mcPrevFrame,
    removeMovieClip: _mcRemoveMovieClip,
    swapDepths: function (other) {
      _swapClipDepths(this, other);
    },
    setMask: function (mask) { _setClipMask(this, mask); },
    getDepth: _mcGetDepth,
    getInstanceAtDepth: _mcGetInstanceAtDepth,
    dropTarget: '',
    getBounds: _mcGetBounds,
    duplicateMovieClip: _duplicateMovieClip,
    startDrag: _startMovieClipDrag,
    stopDrag: _avm1StopDrag,
    hitTest: function (a, b, c) { return _hitTestImpl(this, a, b, c); },
    getBytesLoaded: _clipBytesLoaded,
    getBytesTotal: _clipBytesTotal,
    getNextHighestDepth: _mcGetNextHighestDepth,
    loadMovie: _mcLoadMovie, loadVariables: _mcLoadVariables, unloadMovie: _mcUnloadMovie,
    createTextField: _mcCreateTextField,
    attachBitmap: _mcAttachBitmap,
    addProperty: Avm1MovieClip.prototype.addProperty,
    localToGlobal: function (pt) { return _localToGlobalImpl(this, pt); },
    globalToLocal: function (pt) { return _globalToLocalImpl(this, pt); },
    toString: function () {
      try { return '[movieclip ' + String(_avm1InstanceName(this) || '') + ']'; }
      catch (_) { return '[movieclip]'; }
    },
    valueOf: function () { return 0; },
    [Symbol.toPrimitive]: function (hint) {
      if (hint === 'number') return 0;
      try { return '[movieclip ' + String(_avm1InstanceName(this) || '') + ']'; }
      catch (_) { return '[movieclip]'; }
    },
    attachMovie: function (id, newName, depth, initObj) {
      return _attachMovieImpl(this, id, newName, depth, initObj);
    },
    createEmptyMovieClip: _mcCreateEmptyMovieClip,
  };
  Object.defineProperties(raw, avm1QualityProperties);
  Object.defineProperties(raw, avm1MouseProperties);
  Object.defineProperty(raw, 'useHandCursor', avm1HandCursorProperty);
  Object.defineProperty(raw, '_target', avm1TargetProperty);
  _avm1RecordNativeClipKeys(raw);
  var knownNames = _legacyAvm1Names && new Map(Object.getOwnPropertyNames(raw).map(function (key) {
    return [key.toLowerCase(), key];
  }));
  function clipKey(key, own) {
    if (!knownNames || typeof key !== 'string' || key.startsWith('_swoof')) return key;
    if (own ? Object.prototype.hasOwnProperty.call(raw, key) : key in raw) return key;
    return knownNames.get(key.toLowerCase()) ??
      (own ? key : _avm1PropertyKey(Object.getPrototypeOf(raw), key));
  }
  function noteKey(key) {
    if (!knownNames || typeof key !== 'string' || key.startsWith('_swoof')) return;
    var folded = key.toLowerCase();
    if (!knownNames.has(folded) && Object.prototype.hasOwnProperty.call(raw, key)) knownNames.set(folded, key);
  }
  var proxy = new Proxy(raw, {
    get: function (t, p, recv) {
      if (typeof p === 'symbol') return Reflect.get(t, p, recv);
      var key = clipKey(_normProp(p));
      if (key === 'name' && avm1NameMember in t && !_avm1NamesMatch(p, '_name')) return t[avm1NameMember];
      if (key in t) {
        var value = Reflect.get(t, key, recv);
        if (value !== avm1AutoClipDimension) return value;
        if (_avm1HasDrawingSize(t)) {
          var artwork = _avm1GeometryBounds(recv, _clipMatrix(recv));
          if (!artwork) return 0;
          return key === 'width' ? artwork.xMax - artwork.xMin : artwork.yMax - artwork.yMin;
        }
        if (t._swoofCharacterId == null || (!t._swoofAuthoredAttached && !_avm1HasSpriteArtwork(t))) return 0;
        var bounds = _avm1TransformBounds(_clipBounds(recv), _clipMatrix(recv));
        return key === 'width' ? bounds.right - bounds.left : bounds.bottom - bounds.top;
      }
      if (avm1HasMovieClipEnabled && _avm1NamesMatch(key, 'enabled')) return true;
      if (Object.prototype.hasOwnProperty.call(CLIP_DEFAULTS, key)) return CLIP_DEFAULTS[key];
      return undefined;
    },
    set: function (t, p, v, recv) {
      if (typeof p === 'symbol') return Reflect.set(t, p, v, recv);
      var key = clipKey(_normProp(p));
      if (key === '_target') return true;
      if (key === 'name') {
        // A placed child named "name" shadows the host alias for "_name".
        if (!_avm1NamesMatch(p, '_name') && (avm1NameMember in t || v?.parent === recv)) {
          t[avm1NameMember] = v;
          return true;
        }
        var parent = t.parent, previous = t.name;
        var name = String(v);
        t.name = name;
        if (name !== previous && parent &&
            (t._swoofAuthoredAttached || parent._swoofChildren?.[t._swoofDepth] === recv)) {
          if (previous && Object.prototype.hasOwnProperty.call(parent, previous) && parent[previous] === recv) {
            delete parent[previous];
          }
          if (name) parent[name] = recv;
        }
        return true;
      }
      if ((key === 'width' || key === 'height') && t[key] === avm1AutoClipDimension && _avm1HasSpriteArtwork(t)) {
        var matrix = _clipMatrix(recv);
        if (!matrix.b && !matrix.c && matrix.a >= 0 && matrix.d >= 0) {
          var horizontal = key === 'width';
          var length = _clipBounds(recv)[horizontal ? 'w' : 'h'];
          var size = _avm1ObjectToNumber(v);
          if (v != null && length > 0 && Number.isFinite(size) && size >= 0) {
            recv[horizontal ? 'scaleX' : 'scaleY'] = size / length * 100;
          }
          return true;
        }
      }
      var transform = key === 'x' || key === 'y' || key === 'rotation' || key === 'scaleX' || key === 'scaleY';
      if (transform || key === 'alpha') {
        // Ignore failed numeric coercions before they can poison an authored matrix.
        if (v == null) return true;
        v = Number(v);
        if (!Number.isFinite(v)) return true;
        if (key === 'rotation') {
          v %= 360;
          if (v > 180) v -= 360;
          else if (v < -180) v += 360;
        }
        if (transform) t._swoofLiveTransform = true;
      } else if (key === 'visible') {
        v = _avm1ToBoolean(v);
      }
      // A script accessor must attach children to the same clip used by the display list.
      for (var owner = t; owner; owner = Object.getPrototypeOf(owner)) {
        var descriptor = Object.getOwnPropertyDescriptor(owner, key);
        if (!descriptor) continue;
        if (descriptor.set) return Reflect.set(t, key, v, recv);
        break;
      }
      t[key] = v;
      noteKey(key);
      return true;
    },
    has: function (t, p) {
      var key = clipKey(_normProp(p));
      return key in t || (avm1HasMovieClipEnabled && _avm1NamesMatch(key, 'enabled'));
    },
    deleteProperty: function (t, p) {
      var key = knownNames ? clipKey(_normProp(p), true) : p;
      if (key === 'name' && avm1NameMember in t && !_avm1NamesMatch(p, '_name')) return delete t[avm1NameMember];
      var deleted = Reflect.deleteProperty(t, key);
      if (deleted && knownNames && typeof key === 'string') knownNames.delete(key.toLowerCase());
      return deleted;
    },
    defineProperty: function (t, p, descriptor) {
      var defined = Reflect.defineProperty(t, p, descriptor);
      if (defined) noteKey(p);
      return defined;
    },
    ownKeys: function (t) { return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor: function (t, p) {
      if (typeof p === 'symbol') return Object.getOwnPropertyDescriptor(t, p);
      var key = clipKey(_normProp(p));
      if (key === '_target' || key === '__proto__' || key === 'mouseX' || key === 'mouseY' || key === 'useHandCursor') {
        return Object.getOwnPropertyDescriptor(t, key);
      }
      if (key in t) {
        var value = key === 'name' && avm1NameMember in t && !_avm1NamesMatch(p, '_name')
          ? t[avm1NameMember] : t[key];
        if (value === avm1AutoClipDimension) value = 0;
        return { configurable: true, enumerable: true, writable: true, value: value };
      }
      return undefined;
    },
  });
  if (knownNames) {
    _avm1ClipPropertyKeys.set(proxy, clipKey);
  }
  _avm1ClipRaw.set(proxy, raw);
  _avm1MovieClips.add(proxy);
  if (typeof __swoof_swflib !== 'undefined') __swoof_swflib?.registerAvm1BitmapSource?.(proxy, _drawAvm1BitmapSource);
  return proxy;
}

function _drawAvm1BitmapSource(context, source, matrix) {
  _avm1FocusTimeline()?.drawAvm1BitmapSource?.(context, source, matrix);
}

/** AVM1 member reads on an unresolved target produce undefined. */
function _member(obj, prop) {
  if (obj == null) return undefined;
  var parent = avm1SuperReceivers.get(obj);
  if (parent) return Reflect.get(parent.base, _avm1MemberKey(parent.base, prop), parent.receiver);
  var key = _avm1MemberKey(obj, prop);
  var value = obj[key];
  if (value === undefined && _avm1NamesMatch(key, 'addProperty') &&
      (typeof obj === 'object' || typeof obj === 'function') && !(key in obj)) {
    return _avm1ObjectAddProperty;
  }
  return value;
}

function _setMember(obj, prop, val, scope) {
  // AVM1 uses an empty target path to mean the current clip in several SWFs.
  if (obj === '') obj = scope || this;
  if (obj == null || typeof obj !== 'object' && typeof obj !== 'function') return val;
  obj[_avm1MemberKey(obj, prop)] = val;
  return val;
}

function _avm1DeleteMember(object, name) {
  if (object == null || typeof object !== 'object' && typeof object !== 'function') return false;
  var key = _avm1MemberKey(object, typeof name === 'symbol' ? name : String(name), true);
  return Reflect.ownKeys(object).includes(key) && Reflect.deleteProperty(object, key);
}

var root = createMovieClip('root');
root.$version = globals.getVersion();
if (typeof __swoof_root !== 'undefined' && __swoof_root) {
  // Preserve host timeline hooks on the proxied clip
  var _host = __swoof_root;
  if (_host.totalFrames != null) root.framesLoaded = root.totalFrames = _host.totalFrames;
  ['play', 'stop', 'gotoAndPlay', 'gotoAndStop', 'nextFrame', 'prevFrame'].forEach(function (k) {
    if (typeof _host[k] === 'function') root[k] = _host[k].bind(_host);
  });
  for (var _hk in _host) {
    if (!(_hk in root)) root[_hk] = _host[_hk];
  }
  __swoof_root = root;
  if (typeof window !== 'undefined' && window.__swoof) window.__swoof.root = root;
}

/** Named PlaceObject instance (playButton_mc, navi, …) for clip-action binding. */
function _resolveAvm1ActionClip(owner, spriteId, depth, name, characterId, cloneSource, clone) {
  var host = spriteId == null ? root : owner;
  var placements = spriteId == null ? host?._swoofRootChildren : host?._swoofSpriteChildren;
  if (depth != null && placements) {
    var clip = placements[spriteId == null ? depth : spriteId + ':' + depth];
    if (clip?.parent !== host || clip._swoofDetached ||
        characterId != null && clip._swoofCharacterId !== characterId) return null;
    if (cloneSource) return cloneSource === clip ? clone : null;
    return clip;
  }
  return !cloneSource && name ? _ensureNamedClip(name, characterId, host) : null;
}

function _ensureNamedClip(name, characterId, owner, newPlacement) {
  name = _normProp(name);
  var host = owner || root;
  var previous = name && Object.prototype.hasOwnProperty.call(host, name) ? host[name] : null;
  if (newPlacement && (previous?._swoofAuthoredAttached ||
      previous && host._swoofChildren?.[previous._swoofDepth] === previous)) previous = null;
  var info = typeof CHARACTERS !== 'undefined' && CHARACTERS[String(characterId)];
  var TextFieldClass = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.builtins && __swoof_swflib.builtins.TextField;
  if (info?.type === 'text' && (info.kind === 'edit' || info.editable) && typeof TextFieldClass === 'function') {
    if (previous && previous._swoofAvm1TextField && previous._swoofCharacterId === characterId) return previous;
    var field = new TextFieldClass();
    field.name = name;
    field.parent = host;
    field.type = info.editable ? 'input' : 'dynamic';
    field.selectable = info.selectable !== false;
    field.multiline = !!info.multiline;
    field.wordWrap = !!info.wordWrap;
    field.displayAsPassword = !!info.password;
    field.border = !!info.border;
    if (info.bounds) {
      field.width = info.bounds.w;
      field.height = info.bounds.h;
    }
    __swoof_swflib.bindTextFieldSize?.(field);
    __swoof_swflib.bindAvm1TextFieldScroll?.(field, invokeAvm1TextFieldListener);
    __swoof_swflib.applyCsmTextSettings?.(field, info.csmTextSettings);
    var format = field.defaultTextFormat;
    if (info.font) format.font = info.font;
    if (info.fontSize) format.size = info.fontSize;
    if (info.align) format.align = info.align;
    if (info.color) format.color = field.textColor = info.color;
    format.leftMargin = info.leftMargin || 0;
    format.rightMargin = info.rightMargin || 0;
    format.indent = info.indent || 0;
    format.leading = info.leading || 0;
    field.maxChars = info.maxLength || 0;
    field.variable = info.variableName || '';
    field._swoofCharacterId = characterId;
    field._swoofAvm1TextField = true;
    field.getDepth = _mcGetDepth;
    __swoof_swflib.bindAvm1TextFieldFormat?.(field);
    Object.defineProperties(field, avm1TextFieldDisplayProperties);
    field.html = Boolean(info.html);
    if (field.html) field.htmlText = info.text || '';
    else field.text = info.text || '';
    if (previous && typeof previous.restrict === 'string') field.restrict = previous.restrict;
    if (name) host[name] = field;
    return field;
  }
  var mc = previous;
  if (!mc || typeof mc !== 'object' || characterId != null && mc._swoofSpriteId != null && mc._swoofSpriteId !== characterId) {
    mc = createMovieClip(name);
    mc.parent = host;
    if (name) host[name] = mc;
  }
  if (characterId != null && mc._swoofSpriteId == null) {
    mc._swoofSpriteId = characterId | 0;
    var info = (typeof CHARACTERS !== 'undefined') ? CHARACTERS[String(characterId)] : null;
    if (info && info.frames && info.frames.length) {
      mc.totalFrames = info.frames.length;
      mc.framesLoaded = info.frames.length;
    }
    if (typeof ensureSpritePlay === 'function') {
      ensureSpritePlay(characterId | 0, mc.totalFrames | 0);
    }
  }
  return mc;
}

/** Update root/stage mouse + fire onPress/onRelease on named hit targets. */
function _bindAvm1Pointer() {
  var stageCanvas = typeof document !== 'undefined' && document.getElementById ? document.getElementById('stage') : null;
  var movieCanvas = typeof _avm1Host !== 'undefined' ? _avm1Host.canvas : null;
  var canvas = movieCanvas || stageCanvas;
  // A loaded movie paints on its own canvas. Listening on the host stage would
  // either steal the host's input or miss the movie entirely.
  var embeddedMovie = !!(movieCanvas && movieCanvas !== stageCanvas);
  if (!canvas || canvas._swoofAvm1Pointer) return;
  canvas._swoofAvm1Pointer = true;
  if (canvas.style) canvas.style.touchAction = 'none';
  if (!embeddedMovie) canvas.tabIndex = 0;
  function listen(target, type, handler, capture) {
    if (!embeddedMovie && target && target.addEventListener) target.addEventListener(type, handler, capture);
  }

  function stageCoords(e) {
    if (e && e._swoofLocalPoint) return e._swoofLocalPoint;
    var rect = canvas.getBoundingClientRect();
    var sx = canvas.width / Math.max(1, rect.width);
    var sy = canvas.height / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * sx,
      y: (e.clientY - rect.top) * sy
    };
  }

  function setMouse(x, y) {
    avm1MouseX = x;
    avm1MouseY = y;
    try {
      if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage) {
        __swoof_swflib.stage._mouseX = x;
        __swoof_swflib.stage._mouseY = y;
      }
    } catch (_) {}
    if (avm1Drag) {
      _updateAvm1Drag();
      if (avm1Drag) avm1Drag.clip.dropTarget = hitDropTarget(x, y, avm1Drag.clip);
    }
  }

  function hitDropTarget(x, y, draggedClip) {
    if (typeof displayList === 'undefined' || !displayList) return '';
    var characters = typeof CHARACTERS === 'undefined' ? null : CHARACTERS;
    var heads = typeof spritePlay === 'undefined' ? null : spritePlay;
    var target = '', bestDepth = null;
    for (var entry of Object.values(displayList)) {
      var clip = entry?._clip || (entry?.name && root[entry.name]);
      if (!_avm1MovieClips.has(clip) || !_avm1FocusVisible(clip, draggedClip) || _avm1AuthoredButton(clip)) continue;
      if (entry.clipDepth != null && !clip._swoofTimelineMaskOverridden) continue;
      var path = _avm1SlashTarget.call(clip);
      if (!path || hitTestAvm1ClipGeometry(characters, clip, x, y, heads, draggedClip) !== true) continue;
      var depth = _clipDepthPath(clip);
      if (!bestDepth || compareDisplayDepthPaths(depth, bestDepth) >= 0) {
        bestDepth = depth;
        target = path;
      }
    }
    return target;
  }

  function hitNamed(x, y) {
    // Prefer display-list named places with vector/sprite geometry, then AABB fallback.
    var best = null;
    var bestPath = null;
    var characters = typeof CHARACTERS !== 'undefined' ? CHARACTERS : null;
    var heads = typeof spritePlay !== 'undefined' ? spritePlay : null;
    if (typeof displayList !== 'undefined' && displayList) {
      for (var d in displayList) {
        if (!Object.prototype.hasOwnProperty.call(displayList, d)) continue;
        var e = displayList[d];
        if (!e || !e.name) continue;
        var clip = e._clip || (e.name in root && root[e.name]);
        if (clip?.enabled === false || clip?.visible === false) continue;
        if ((e.clipDepth != null && !clip?._swoofTimelineMaskOverridden) || !_avm1PassesMasks(clip || root, x, y)) continue;
        if (e._avm1Dynamic && (!e._clip || e._clip.visible === false ||
            typeof e._clip.onPress !== 'function' && typeof e._clip.onRelease !== 'function')) continue;
        var areaHit = _avm1HitAreaContains(clip, x, y);
        if (areaHit === false) continue;
        var geometryHit = areaHit === true ||
          (clip && hitTestAvm1ClipGeometry(characters, clip, x, y, heads) === true);
        if (!geometryHit) {
          var m = e._avm1Dynamic ? _clipWorldMatrix(e._clip) : e.matrix;
          if (!m) m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
          var px = (m.tx || 0) / 20;
          var py = (m.ty || 0) / 20;
          var info = characters ? characters[String(e.characterId)] : null;
          // Sprites without measurable fills still need a generous menu hit box.
          var b = (info && info.bounds) || { x: 0, y: 0, w: 160, h: 60 };
          var w = Math.max(40, (b.w || 160) * Math.abs(m.a || 1));
          var h = Math.max(24, (b.h || 60) * Math.abs(m.d || 1));
          var left = px + (b.x || 0);
          var top = py + (b.y || 0);
          if (!(x >= left && x <= left + w && y >= top && y <= top + h)) continue;
        }
        var path = e._avm1Dynamic || e._clip?._swoofSwappedDepth != null ? _clipDepthPath(e._clip) : [Number(d) - 16384];
        if (!bestPath || compareDisplayDepthPaths(path, bestPath) >= 0) {
          bestPath = path;
          best = e;
        }
      }
    }
    if (best) return best._clip || _ensureNamedClip(best.name);
    // Fallback: scan root children with handlers
    for (var key in root) {
      if (!Object.prototype.hasOwnProperty.call(root, key)) continue;
      var clip = root[key];
      if (!clip || typeof clip !== 'object' || clip.enabled === false || clip.visible === false ||
          (clip._swoofClipDepth != null && !clip._swoofTimelineMaskOverridden) ||
          !_avm1PassesMasks(clip, x, y)) continue;
      if (typeof clip.onPress !== 'function' && typeof clip.onRelease !== 'function') continue;
      var areaHit = _avm1HitAreaContains(clip, x, y);
      if (areaHit === true) return clip;
      if (areaHit === false) continue;
      if (hitTestAvm1ClipGeometry(characters, clip, x, y, heads) === true) return clip;
      var cx = +clip.x || 0, cy = +clip.y || 0;
      var cw = +clip.width || 120, ch = +clip.height || 40;
      // Flash scaleX is often 100-based on these stubs
      if (cw > 0 && ch > 0 && x >= cx && x <= cx + cw && y >= cy && y <= cy + ch) {
        return clip;
      }
    }
    return null;
  }

  var _pressed = null;
  var touchHitDelivered = false;
  function isTouchMouse(event) {
    var type = event && event.pointerType;
    return type === 'touch' || type === 'pen';
  }
  function selectWheelText(point) {
    avm1CanvasWheelText = _avm1FocusTimeline()?.pickAvm1CanvasText?.(point.x, point.y) || null;
  }
  function pointerPosition(e) {
    if (e.isPrimary === false) return;
    var p = stageCoords(e);
    setMouse(p.x, p.y);
    return p;
  }
  canvas._swoofAvm1TextPointerPosition = pointerPosition;
  function mouseMove(event) {
    if (event.isPrimary === false) return;
    pointerPosition(event);
    _enterFrameAll('onMouseMove');
  }
  var pointerEvents = typeof window !== 'undefined' && typeof window.PointerEvent === 'function';
  var keyTarget = typeof window !== 'undefined' && window.addEventListener ? window : canvas;
  var heldPointers = new Map(), cancelledPointers = new Map();
  var heldKeys = new Map(), blurredKeys = new Set();
  function finishPointer(event, outside, cancelled, hasPosition = true) {
    if (event.isPrimary === false) return;
    var id = event.pointerId ?? 0;
    var type = event.pointerType;
    if (!cancelled && event.button === 0 && cancelledPointers.get(type) === id) {
      cancelledPointers.delete(type);
      return;
    }
    if ((outside || cancelled) && !heldPointers.has(id)) return;
    if (hasPosition) pointerPosition(event);
    if (!cancelled && event.button !== 0) return;
    heldPointers.delete(id);
    if (cancelled) {
      cancelledPointers.set(type, id);
      if (avm1HostMouse && !heldPointers.size) avm1HostMouse._isDown = false;
    }
    if (outside || cancelled) _pressed = null;
    _enterFrameAll('onMouseUp');
    if (isTouchMouse(event)) {
      if (!outside && !cancelled && touchHitDelivered) onMouseUp(event);
      touchHitDelivered = false;
    }
  }
  listen(canvas, 'pointermove', mouseMove, true);
  if (!pointerEvents) listen(canvas, 'mousemove', mouseMove, true);
  // Flash keeps startDrag tracking while the pointer leaves the stage; without
  // Pointer Event capture (or after a scripted startDrag), canvas-only moves stop.
  if (keyTarget !== canvas) {
    listen(keyTarget, pointerEvents ? 'pointermove' : 'mousemove', function (event) {
      if (!avm1Drag || event.isPrimary === false) return;
      if (event.target === canvas) return;
      mouseMove(event);
    }, true);
    if (!pointerEvents) {
      listen(keyTarget, 'mouseup', function (event) {
        if (!avm1Drag && !_pressed) return;
        onMouseUp(event);
      }, true);
    }
  }
  function onPointerDown(event) {
    var point = pointerPosition(event);
    if (pointerEvents && point && event.button === 0) {
      var id = event.pointerId ?? 0;
      cancelledPointers.delete(event.pointerType);
      heldPointers.set(id, event.pointerType);
      selectWheelText(point);
      _enterFrameAll('onMouseDown');
      // Capture keeps the release when it lands outside the browser window.
      try { canvas.setPointerCapture?.(event.pointerId); } catch (_) {}
    }
  }
  listen(canvas, 'pointerdown', onPointerDown, true);
  // Bubble runs after the timeline's capture listener, which marks a button it already pressed.
  listen(canvas, 'pointerdown', function (event) {
    if (!isTouchMouse(event) || event._swoofTimelinePress || event.button !== 0 || event.isPrimary === false) return;
    touchHitDelivered = false;
    onMouseDown(event);
    try { canvas.setPointerCapture?.(event.pointerId); } catch (_) {}
    event.preventDefault?.();
  }, false);
  if (pointerEvents) {
    listen(canvas, 'pointerup', function (event) { finishPointer(event, false, false); }, true);
    listen(canvas, 'pointercancel', function (event) { finishPointer(event, false, true); }, true);
    listen(canvas, 'lostpointercapture', function (event) { finishPointer(event, false, true, false); }, true);
    if (keyTarget !== canvas) {
      listen(keyTarget, 'pointerup', function (event) {
        if (event.target !== canvas) finishPointer(event, true, false);
      }, true);
      listen(keyTarget, 'pointercancel', function (event) {
        if (event.target !== canvas) finishPointer(event, true, true);
      }, true);
    }
  }
  function dispatchKeyEvent(name, keyPress, onKeyPress) {
    var visited = new Set();
    // Snapshot before clip events so a listener added by one of them waits for the next key.
    var registered = Array.from(avm1KeyListeners);
    _dispatchAvm1ClipKeyEvent(root, _clips, name, keyPress, onKeyPress, _avm1ReportScriptError, callAvm1ClipScript, visited);
    _broadcastAvm1Listeners(avm1KeyListeners, name, [], visited, registered);
  }
  function onKeyDown(e) {
    var code = _KeyImpl.getCode();
    if (code > 0) {
      blurredKeys.delete(code);
      heldKeys.set(code, _KeyImpl.getAscii());
    }
    var keyPress = avm1ClipKeyPressCode(e), caught = false;
    dispatchKeyEvent('onKeyDown', keyPress, function () { caught = true; });
    var overlay = avm1Focus?._swoofOverlayElement;
    // Title screens often receive Space/Tab before the canvas is focused; treat the
    // idle document (body/html/null) as the game keyboard target.
    var active = typeof document !== 'undefined' ? document.activeElement : null;
    var canvasFocused = e.target === canvas || active === canvas ||
      (overlay && (e.target === overlay || active === overlay)) ||
      !active || active === document.body || active === document.documentElement;
    if (e.defaultPrevented || !canvasFocused) return;
    if ((keyPress === 18 || keyPress === 13 || keyPress === 32) &&
        (caught || _avm1FocusTimeline()?.hasAvm1ButtonKeyPress?.(keyPress))) { e.preventDefault?.(); return; }
    if (keyPress === 18 && !e.altKey && !e.ctrlKey && !e.metaKey) {
      var targets = _avm1TabTargets();
      if (!targets.length) return;
      var index = targets.indexOf(avm1Focus);
      var next = index < 0 ? (e.shiftKey ? targets.length - 1 : 0) :
        (index + (e.shiftKey ? -1 : 1) + targets.length) % targets.length;
      _avm1SetFocus(targets[next]);
      _avm1FocusTimeline()?.render?.();
      e.preventDefault?.();
    } else if ((keyPress === 13 || keyPress === 32) && _avm1FocusVisible(avm1Focus) &&
        !_avm1IsTextFocus(avm1Focus) && avm1Focus.focusRect !== false && avm1Focus.enabled !== false) {
      if (_avm1AuthoredButton(avm1Focus)) {
        if (_avm1FocusTimeline()?.activateAvm1FocusedButton?.(avm1Focus)) e.preventDefault?.();
      } else if (_avm1ButtonMode(avm1Focus)) {
        fireClick(avm1Focus);
        e.preventDefault?.();
      }
    }
  }
  listen(keyTarget, 'keydown', onKeyDown, true);
  function onKeyUp() {
    var code = _KeyImpl.getCode();
    if (blurredKeys.delete(code)) return;
    heldKeys.delete(code);
    dispatchKeyEvent('onKeyUp', 0);
  }
  listen(keyTarget, 'keyup', onKeyUp, true);
  if (keyTarget !== canvas) listen(keyTarget, 'blur', function () {
    if (heldPointers.size) {
      for (var [id, type] of heldPointers) cancelledPointers.set(type, id);
      heldPointers.clear();
      _pressed = null;
      _enterFrameAll('onMouseUp');
    }
    if (heldKeys.size) {
      var released = heldKeys;
      heldKeys = new Map();
      blurredKeys = new Set(released.keys());
      for (var [code, ascii] of released) {
        var previous = avm1BlurKey;
        avm1BlurKey = { code: code, ascii: ascii };
        try { dispatchKeyEvent('onKeyUp', 0); }
        finally { avm1BlurKey = previous; }
      }
    }
  }, true);
  function fireClick(target) {
    if (!target) return;
    if (typeof target.onPress === 'function') {
      try { callAvm1ClipScript(target, target.onPress); } catch (err) {
        _avm1ReportScriptError('swoof: onPress', err, 'message');
      }
    }
    if (typeof target.onRelease === 'function') {
      try { callAvm1ClipScript(target, target.onRelease); } catch (err) {
        _avm1ReportScriptError('swoof: onRelease', err, 'message');
      }
    } else if (_avm1InstanceName(target) === 'playButton_mc' || target === root.playButton_mc) {
      // Bubble Tanks: play button is a sprite with no PlaceObject clip actions;
      // the timeline defines ClickPlay() and the IDE wired it in the FLA.
      if (typeof root.ClickPlay === 'function') {
        try { callAvm1ClipScript(root, root.ClickPlay); } catch (_) {}
      }
    }
  }

  function onMouseDown(e) {
    if (e.button != null && e.button !== 0) return;
    if (touchHitDelivered && isTouchMouse(e)) return;
    var p = stageCoords(e);
    setMouse(p.x, p.y);
    canvas.focus();
    var hit = hitNamed(p.x, p.y);
    _pressed = hit;
    if (!pointerEvents) {
      selectWheelText(p);
      _enterFrameAll('onMouseDown');
    }
    if (hit && hit.enabled !== false && typeof hit.onPress === 'function') {
      try { callAvm1ClipScript(hit, hit.onPress); } catch (err) {
        _avm1ReportScriptError('swoof: onPress', err, 'message');
      }
    }
    if (isTouchMouse(e)) touchHitDelivered = true;
  }
  listen(canvas, 'mousedown', onMouseDown, true);
  function onMouseUp(e) {
    if (e.button != null && e.button !== 0) return;
    if (isTouchMouse(e) && !touchHitDelivered) return;
    var p = stageCoords(e);
    setMouse(p.x, p.y);
    if (!pointerEvents) _enterFrameAll('onMouseUp');
    var hit = hitNamed(p.x, p.y);
    var target = hit || _pressed;
    if (target?.enabled === false) {
      _pressed = null;
      return;
    }
    if (target && typeof target.onRelease === 'function') {
      try { callAvm1ClipScript(target, target.onRelease); } catch (err) {
        _avm1ReportScriptError('swoof: onRelease', err, 'message');
      }
    } else if (target && (_avm1InstanceName(target) === 'playButton_mc' || target === root.playButton_mc)) {
      if (typeof root.ClickPlay === 'function') {
        try { callAvm1ClipScript(root, root.ClickPlay); } catch (_) {}
      }
    }
    _pressed = null;
  }
  listen(canvas, 'mouseup', onMouseUp, true);
  function topmostClip(p, selectableOnly) {
    var target = root, bestPath = [];
    function visit(clip) {
      if (clip.visible === false || clip._swoofDetached || !_avm1PassesMasks(clip, p.x, p.y)) return;
      if (clip !== root && (!selectableOnly || !clip._swoofAvm1TextField || clip.selectable !== false) &&
          _hitTestImpl(clip, p.x, p.y, true, true, true)) {
        var path = _clipDepthPath(clip);
        if (compareDisplayDepthPaths(path, bestPath) >= 0) { target = clip; bestPath = path; }
      }
      for (var children of [clip._swoofRootChildren, clip._swoofSpriteChildren, clip._swoofChildren]) {
        for (var child of Object.values(children || {})) if (child.parent === clip) visit(child);
      }
    }
    visit(root);
    return target;
  }
  if (embeddedMovie || typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage) {
    canvas._swoofAvm1Wheel = function (event, delta) {
      if (!avm1MouseListeners.size && !avm1CanvasWheelText) return;
      var p = stageCoords(event);
      setMouse(p.x, p.y);
      var timeline = _avm1FocusTimeline();
      if (avm1CanvasWheelText && timeline?.pickAvm1CanvasText?.(p.x, p.y) === avm1CanvasWheelText &&
          __swoof_swflib.scrollCanvasText?.(avm1CanvasWheelText, delta)) {
        event.preventDefault?.();
        timeline.render();
      }
      if (avm1MouseListeners.size) _broadcastAvm1Listeners(avm1MouseListeners, 'onMouseWheel', [delta, topmostClip(p, false)]);
    };
  }
  listen(canvas, 'contextmenu', function (e) {
    var runtime = typeof __swoof_swflib !== 'undefined' && __swoof_swflib;
    if (!runtime?.openContextMenu) return;
    var p = stageCoords(e);
    setMouse(p.x, p.y);
    var target = topmostClip(p, true);
    for (var owner = target; owner; owner = owner.parent) {
      if (owner.menu instanceof ContextMenu) {
        runtime.openContextMenu(canvas, e, owner.menu, owner, target, true);
        return;
      }
    }
  }, true);
  if (embeddedMovie) {
    function localPointer(x, y, event) {
      return {
        _swoofLocalPoint: { x: x, y: y },
        isPrimary: !event || event.isPrimary !== false,
        button: event && event.button != null ? event.button : 0,
        pointerId: event && event.pointerId,
        pointerType: event && event.pointerType,
        target: canvas,
        preventDefault: function () { if (event && event.preventDefault) event.preventDefault(); },
        get defaultPrevented() { return !!(event && event.defaultPrevented); },
      };
    }
    canvas._swoofAvm1Embed = {
      move: function (x, y, event) { mouseMove(localPointer(x, y, event)); },
      down: function (x, y, event) {
        var e = localPointer(x, y, event);
        onPointerDown(e);
        onMouseDown(e);
      },
      up: function (x, y, event, cancelled) {
        var e = localPointer(x, y, event);
        finishPointer(e, false, !!cancelled);
        onMouseUp(e);
      },
      wheel: function (x, y, delta, event) {
        if (canvas._swoofAvm1Wheel) canvas._swoofAvm1Wheel(localPointer(x, y, event), delta);
      },
      // Host continues window moves while a scripted startDrag is active.
      isDragging: function () { return !!avm1Drag; },
      keyDown: onKeyDown,
      keyUp: onKeyUp,
    };
  }
}
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _bindAvm1Pointer);
  } else {
    _bindAvm1Pointer();
  }
}

function _clip(id) {
  var key = String(id);
  if (!_clips[key]) {
    var mc = createMovieClip('sprite_' + key);
    mc.parent = root;
    mc._swoofSpriteId = id | 0;
    var info = (typeof CHARACTERS !== 'undefined') ? CHARACTERS[key] : null;
    if (info && info.frames && info.frames.length) {
      mc.totalFrames = info.frames.length;
      mc.framesLoaded = info.frames.length;
    }
    _clips[key] = mc;
    root['sprite_' + key] = mc;
    // Register playhead so frame scripts' stop()/play() can control it.
    if (typeof ensureSpritePlay === 'function') {
      ensureSpritePlay(id | 0, mc.totalFrames | 0);
    }
  }
  return _clips[key];
}

function _avm1TimerHost(operation) {
  var utils = typeof __swoof_swflib !== 'undefined' && __swoof_swflib.packages?.utils;
  return typeof utils?.[operation] === 'function' ? utils : globalThis;
}

function _avm1ClearTimer(repeat, id) {
  var operation = repeat ? 'clearInterval' : 'clearTimeout';
  _avm1TimerHost(operation)[operation]?.(_avm1ToNumber(id) | 0);
}

function _avm1ScheduleTimer(repeat, args) {
  var target = args[0];
  if (target == null || (typeof target !== 'object' && typeof target !== 'function')) return;
  var method = typeof target !== 'function';
  var delay = args[method ? 2 : 1];
  if (delay === undefined) return;
  var name = method ? String(args[1]) : '';
  var params = args.slice(method ? 3 : 2);
  var operation = repeat ? 'setInterval' : 'setTimeout';
  var host = _avm1TimerHost(operation);
  var id = host[operation]?.(function () {
    if (method && target._swoofDetached) {
      _avm1ClearTimer(repeat, id);
      return;
    }
    runClipScript(method ? target : root, function () {
      if (method) _callMethod(target, name, params);
      else target.apply(undefined, params);
    });
  }, Math.max(1, _avm1ToNumber(delay) | 0));
  return id;
}

function _avm1ApplyCallback(handler, receiver, args, useDefiningClip = true, existingOnly = false) {
  var definingClip = useDefiningClip && _avm1Version >= 6 && avm1BytecodeFunctions.get(handler);
  var previous = avm1CallbackWriteScope;
  avm1CallbackWriteScope = definingClip ? { receiver: receiver, clip: definingClip, existingOnly: existingOnly } : null;
  try {
    return Reflect.apply(handler, receiver, args);
  } finally {
    avm1CallbackWriteScope = previous;
  }
}

var avm1ScriptDepth = 0;
var avm1PendingSpriteFrames = [];
function _scheduleAttachedSpriteFrame(charId, child) {
  if (typeof runSpriteFrameScripts !== 'function') return;
  if (avm1ScriptDepth > 0) {
    runSpriteFrameScripts(charId, 0, child, 'playhead');
    avm1PendingSpriteFrames.push([charId, child]);
  } else runSpriteFrameScripts(charId, 0, child);
}
function _flushAttachedSpriteFrames() {
  var guard = 0;
  while (avm1PendingSpriteFrames.length && guard++ < 64) {
    var batch = avm1PendingSpriteFrames;
    avm1PendingSpriteFrames = [];
    for (var i = 0; i < batch.length; i++) {
      avm1ScriptDepth++;
      try { runSpriteFrameScripts(batch[i][0], 0, batch[i][1], 'scripts'); }
      finally { avm1ScriptDepth--; }
    }
  }
}
function callAvm1ClipScript(mc, fn, isControlInput) {
  var previous = avm1ScriptClip;
  avm1ScriptClip = mc || root;
  avm1ScriptDepth++;
  try {
    if (_avm1AuthoredButton(avm1ScriptClip) ||
        (isControlInput && avm1ScriptClip._swoofAuthoredAttached && _avm1MovieClips.has(avm1ScriptClip))) {
      return _avm1ApplyCallback(fn, avm1ScriptClip, []);
    }
    return fn.call(avm1ScriptClip);
  } finally {
    avm1ScriptClip = previous;
    avm1ScriptDepth--;
    if (avm1ScriptDepth === 0) _flushAttachedSpriteFrames();
  }
}

function runClipScript(mc, fn, reportErrors = true) {
  try {
    callAvm1ClipScript(mc, fn);
  } catch (err) {
    if (reportErrors) {
      if (_enterFrameErrorCount < 8) _avm1ReportScriptError('swoof: script error', err);
      _enterFrameErrorCount++;
    }
  }
}

function _broadcastAvm1Listeners(listeners, event, args, dispatched, registered) {
  for (var [listener, clip] of registered || Array.from(listeners)) {
    if (dispatched?.has(listener) || listener._swoofDetached || !listeners.has(listener)) continue;
    runClipScript(clip, function () {
      var handler = _member(listener, event);
      if (typeof handler !== 'function') return;
      var receiver = avm1SuperReceivers.get(listener)?.receiver || listener;
      return _avm1ApplyCallback(handler, receiver, args, !_avm1MovieClips.has(receiver));
    });
  }
}

function _enterFrameAll(eventName) {
  eventName = eventName || 'onEnterFrame';
  var mouseEvent = eventName === 'onMouseDown' || eventName === 'onMouseMove' || eventName === 'onMouseUp';
  if (eventName === 'onEnterFrame') {
    // Reconcile the display list before unload callbacks can change it.
    if (avm1PendingUnloads.length) {
      var detached = avm1PendingUnloads;
      avm1PendingUnloads = [];
      for (var clip of detached) {
        runClipScript(clip, function () {
          var handler = _member(this, 'onUnload');
          if (typeof handler === 'function') handler.call(this);
        });
      }
    }
    if (avm1PendingDynamicLoads.size) {
      // Attachment callers can set clip properties after attachMovie returns.
      var attached = avm1PendingDynamicLoads;
      avm1PendingDynamicLoads = new Set();
      for (var clip of attached) {
        if (!clip._swoofDetached) _avm1RunClassLoad(clip);
      }
    }
    _avm1AdvanceCompanions();
  }
  var seen = new Set();
  var registeredMouseListeners = mouseEvent ? Array.from(avm1MouseListeners) : null;
  function visit(clip) {
    if (!clip || typeof clip !== 'object' || clip._swoofDetached || seen.has(clip)) return;
    seen.add(clip);
    var handler = eventName === 'onEnterFrame' && avm1PendingDynamicLoads.has(clip) ? null : clip[eventName];
    if (typeof handler === 'function') {
      try { callAvm1ClipScript(clip, handler); }
      catch (err) {
        if (_enterFrameErrorCount < 8) {
          _avm1ReportScriptError('swoof: ' + eventName, err, 'stack');
        }
        _enterFrameErrorCount++;
      }
    }
    var children = mouseEvent ? orderedAvm1Children(clip) : null;
    if (children) {
      for (var child of children) visit(child);
    } else {
      for (var group of [clip._swoofRootChildren, clip._swoofSpriteChildren, clip._swoofChildren]) {
        for (var nested of Object.values(group || {})) if (nested.parent === clip) visit(nested);
      }
    }
  }
  visit(root);
  // Named PlaceObjects (actions_mc, avatar, …) hold onEnterFrame from clip actions.
  for (var key in root) {
    if (!Object.prototype.hasOwnProperty.call(root, key)) continue;
    if (key.indexOf('sprite_') === 0) continue;
    var target = root[key];
    if (mouseEvent && !(target instanceof Avm1MovieClip) && !target?._swoofAvm1TextField) continue;
    visit(target);
  }
  if (mouseEvent) _broadcastAvm1Listeners(avm1MouseListeners, eventName, [], seen, registeredMouseListeners);
}

function _own(obj, name) {
  if (obj == null) return undefined;
  name = _avm1MemberKey(obj, name);
  if (Object.prototype.hasOwnProperty.call(obj, name)) return obj[name];
  if (Object.prototype.hasOwnProperty.call(Object.getPrototypeOf(obj) || {}, name)) return obj[name];
  var v = obj[name];
  return typeof v === 'function' ? v : (name in obj ? v : undefined);
}

function _scope(name, clipActionScope) {
  if (typeof name !== 'string') return name;
  var keyword = _avm1PathKeyword(name);
  if (keyword === '_root' || keyword === '_level0') return root;
  if (name.includes(':')) {
    var separator = _avm1VariableSeparator(name);
    var owner = _avm1PathVariableOwner(this, name, separator);
    return _member(owner, name.slice(separator + 1));
  }
  if (name.includes('/') || name === '..') return _avm1ResolvePath(this, name) ?? undefined;
  if (keyword === 'this') return this;
  if (name === 'globals' || keyword === '_global') return globals;
  // Dotted package / class paths: mx.core.UIObject → globals.mx.core.UIObject
  if (name.indexOf('.') >= 0) {
    var parts = name.split('.');
    var o = _scope.call(this, parts[0], clipActionScope);
    for (var i = 1; i < parts.length; i++) {
      if (o == null || o._swoofDetached) return undefined;
      o = _member(o, parts[i]);
    }
    return o?._swoofDetached ? undefined : o;
  }
  if (name === 'mx' || name === 'flash') return _pkg(name);
  var v, ownKey = _avm1MemberKey(this, name), globalKey = _avm1MemberKey(globals, name);
  // An explicitly registered package is available unless the clip shadows it.
  if (!clipActionScope && !Object.prototype.hasOwnProperty.call(this || {}, ownKey) &&
      Object.prototype.hasOwnProperty.call(globals, globalKey) &&
      globals[globalKey] && typeof globals[globalKey] === 'object') {
    return globals[globalKey];
  }
  if (this) {
    v = this[ownKey];
    if (typeof v === 'function') return v;
    if (Object.prototype.hasOwnProperty.call(this, ownKey)) return v;
  }
  if (root && !clipActionScope) {
    var rootKey = _avm1MemberKey(root, name);
    v = root[rootKey];
    if (typeof v === 'function') return v;
    if (Object.prototype.hasOwnProperty.call(root, rootKey)) return v;
  }
  if (Object.prototype.hasOwnProperty.call(globals, globalKey) || globalKey in globals) return globals[globalKey];
  return undefined;
}

function _setScope(name, value) {
  if (typeof name === 'string' && name.includes(':')) {
    var separator = _avm1VariableSeparator(name);
    var owner = _avm1PathVariableOwner(this, name, separator);
    if (owner != null) _setMember(owner, name.slice(separator + 1), value);
    return;
  }
  if (typeof name === 'string' && name.indexOf('.') >= 0) {
    var parts = name.split('.');
    var o = _scope.call(this, parts[0]);
    if (o == null && (parts[0] === 'mx' || parts[0] === 'flash')) o = _pkg(parts[0]);
    if (o == null || typeof o !== 'object' && typeof o !== 'function') return;
    for (var i = 1; i < parts.length - 1; i++) {
      var key = _avm1MemberKey(o, parts[i]);
      if (o[key] == null || typeof o[key] !== 'object') o[key] = {};
      o = o[key];
    }
    _setMember(o, parts[parts.length - 1], value);
    return;
  }
  if (name === 'mx' || name === 'flash') { globals[name] = value; return; }
  // Class constructors assigned at timeline scope → also publish on _global
  if (typeof value === 'function') {
    try { _setMember(globals, name, value); } catch (_) {}
  }
  if (this) { _setMember(this, name, value); return; }
  _setMember(root, name, value);
}

function _avm1CallQualifiedFunction(name, args, clip, base) {
  var separator = _avm1VariableSeparator(name);
  var receiver = _avm1PathVariableOwner(clip, name, separator, base);
  var fn = _member(receiver, name.slice(separator + 1));
  if (typeof fn === 'function') return fn.apply(receiver, args || []);
  return undefined;
}

function _callFunction(name, args) {
  'use strict';
  var receiver = this || root;
  if (typeof name === 'string' && name.includes(':')) {
    return _avm1CallQualifiedFunction(name, args, receiver);
  }
  var fn = _scope.call(receiver, name);
  if (typeof fn !== 'function') return undefined;
  // A plain script object can resolve this native function through the root's
  // scope. Attach the new clip to that timeline so it enters the display list.
  if (fn === _mcCreateEmptyMovieClip && !_avm1MovieClips.has(receiver)) receiver = root;
  return fn.apply(receiver, args || []);
}

var avm1ButtonMethods = ['onPress', 'onRelease', 'onReleaseOutside', 'onRollOver', 'onRollOut',
  'onDragOver', 'onDragOut', 'onKeyDown', 'onKeyUp'];

function _callMethod(obj, name, args) {
  if (obj == null) return undefined;
  var parent = avm1SuperReceivers.get(obj);
  if (parent) {
    var method = name == null || name === '' ? parent.constructor : _member(obj, name);
    return typeof method === 'function' ? Reflect.apply(method, parent.receiver, args || []) : undefined;
  }
  if (name == null || name === '') {
    if (typeof obj === 'function') return obj.apply(obj, args || []);
    return undefined;
  }
  var fn = _member(obj, name);
  if (typeof fn !== 'function') return undefined;
  if (_avm1AuthoredButton(obj) && avm1ButtonMethods.some(function (method) { return _avm1NamesMatch(method, name); })) {
    return _avm1ApplyCallback(fn, obj, args || []);
  }
  if (_avm1Version >= 6 && typeof obj === 'object' && avm1BytecodeFunctions.get(fn) && !avm1ConstructedBy.has(obj)) {
    var prototype = Object.getPrototypeOf(obj);
    if (prototype === Object.prototype || prototype === null) {
      return _avm1ApplyCallback(fn, obj, args || [], true, true);
    }
  }
  return fn.apply(obj, args || []);
}

var _avm1IndexedProperties = ['x','y','scaleX','scaleY','currentFrame','totalFrames',
  'alpha','visible','width','height','rotation','_target',
  'framesLoaded','name','dropTarget','url','highQuality',
  'focusRect','soundBufTime','quality','mouseX','mouseY'];

function _avm1PropertySlot(index) {
  var number = _avm1ObjectToNumber(index);
  if (!Number.isFinite(number) || number <= -1) return -1;
  var limit = _avm1Version > 0 && _avm1Version < 5 ? 19 : _avm1IndexedProperties.length;
  return number < limit ? Math.trunc(number) : -1;
}

function _getProperty(target, index) {
  var slot = _avm1PropertySlot(index);
  if (slot < 0) return 0;
  if (target === '' || target == null) target = this;
  else if (!_avm1IsObject(target)) target = _avm1ResolvePath(this, _avm1AddString(target));
  if (target == null) return 0;
  var v = slot === 13 ? _avm1InstanceName(target) : target[_avm1IndexedProperties[slot]];
  return v == null ? 0 : v;
}

function _setProperty(target, index, value) {
  var slot = _avm1PropertySlot(index);
  if (slot < 0) return;
  // These display properties are read-only even when their host fields can be assigned.
  if (slot === 4 || slot === 5 || slot === 11 || slot === 12 ||
      slot === 14 || slot === 15 || slot === 20 || slot === 21) return;
  if (target === '' || target == null) target = this;
  else if (!_avm1IsObject(target)) target = _avm1ResolvePath(this, _avm1AddString(target));
  if (target == null) return;
  var key = slot === 13 && _avm1ClipRaw.has(target) ? '_name' : _avm1IndexedProperties[slot];
  target[key] = value;
}
`.trim();

export const AVM1_RUNTIME_STUB = `${standaloneTimelineHelperSource}\n${avm1RuntimeBody}`;

const avm1RuntimeBindings = [
  'root', 'globals', 'Color', 'ContextMenu', 'ContextMenuItem', 'ASSetPropFlags', 'Selection',
  '_clip', '_clipMatrix', '_clipWorldMatrix', '_clipDepthPath', '_ensureNamedClip', '_avm1TextFocusChanged', '_avm1TextVariableBinding', '_avm1KeyboardFocusBounds', '_enterFrameAll', '_resolveClipFrame',
  '_spriteHead', 'createMovieClip', 'runClipScript', 'callAvm1ClipScript', '_removeMovieClipImpl', '_avm1RetainSwappedClip',
  '_avm1PrepareAuthoredClass', '_avm1ConstructRootClasses', '_avm1ConstructAuthoredClass', '_avm1LoadAuthoredClass',
  '_avm1IsMask', '_avm1MaskContains', '_avm1PassesMasks', '_avm1HitAreaContains', 'hitTestAvm1ClipGeometry',
  '_avm1DefineLocal', '_avm1DefineLocalValue', '_avm1DefineTimelineVariable', '_avm1CreateLocalScope', '_avm1CreateSpriteFrameScope', '_avm1GetVariable', '_avm1SetVariable', '_avm1ResolveTarget', '_avm1ClosureTargetBase', '_avm1TargetPath', '_avm1ToNumber', '_avm1ObjectToNumber', '_avm1Bitwise', '_avm1Add2',
  '_avm1LegacyCompare', '_avm1Less2', '_avm1Equals2', '_avm1ToBoolean', '_avm1Logical',
  '_avm1Enumerate', '_avm1Substring', '_avm1RandomNumber', '_avm1CharToCode', '_avm1CodeToChar',
  '_avm1FrameLoaded', '_avm1ActionArgs', '_avm1Implements', '_avm1InstanceOf', '_avm1Cast',
  '_avm1MarkBytecodeFunction', '_avm1PreloadArguments', '_avm1NewObject', '_avm1NewMethod', '_avm1Extend', '_avm1Super',
  '_avm1ToggleQuality', '_avm1FSCommand2',
  '_avm1GetURL',
  '_avm1CallFrame',
  '_avm1EnterWith', '_avm1CaptureWith', '_avm1GetWithVariable', '_avm1SetWithVariable', '_avm1DefineWithLocal', '_avm1DeleteWithVariable', '_avm1DeleteMember', '_avm1CallWithFunction',
  'Avm1ThrownValue', '_avm1ReportScriptError',
  '_member', '_setMember', '_scope', '_setScope', '_callFunction', '_callMethod',
  '_avm1CloneSprite', '_avm1StartDrag', '_avm1StopDrag', '_avm1RemoveSprite',
  '_getProperty', '_setProperty', '_pkg', '_avm1BudgetGuard',
  '_avm1FrameScript', '_avm1InitScript', '_avm1ClipAction',
].join(', ');

export const AVM1_RUNTIME_FACTORY_SOURCE = `function createAvm1Runtime(_avm1Host) {
  var globalThis = _avm1Host.global, window = _avm1Host.window, document = _avm1Host.document;
  var __swoof_root = _avm1Host.root, __swoof_swflib = _avm1Host.runtime;
  var SWF_VERSION = _avm1Host.swfVersion;
  var STAGE_WIDTH = _avm1Host.stageWidth, STAGE_HEIGHT = _avm1Host.stageHeight;
  var EXPORT_ASSETS = _avm1Host.exportAssets, CHARACTERS = _avm1Host.characters;
  var displayList = _avm1Host.displayList, spritePlay = _avm1Host.spritePlay;
  var FRAMES = _avm1Host.frames, FRAME_SCRIPTS = _avm1Host.frameScripts, SPRITE_FRAME_SCRIPTS = _avm1Host.spriteFrameScripts;
  var ensureSpritePlay = _avm1Host.ensureSpritePlay, runSpriteFrameScripts = _avm1Host.runSpriteFrameScripts;
  var syncSpriteChildren = _avm1Host.syncSpriteChildren, authoredSpriteBounds = _avm1Host.authoredSpriteBounds;
  var As2Color = globalThis.As2Color, ColorTransform = globalThis.ColorTransform;
  var Key = globalThis.Key, Mouse = globalThis.Mouse, Stage = globalThis.Stage;
  var SharedObject = globalThis.SharedObject, System = globalThis.System;
  var HostSound = globalThis.Sound;
  var activeAvm1Sounds = new Map();
  var Sound = typeof HostSound === 'function' ? function Sound(target) {
    // new Sound() builds a host instance. AS2 subclass super() applies into the
    // existing receiver (ES class constructors cannot be .call'd onto it).
    var self;
    if (new.target) {
      self = Reflect.construct(HostSound, [], new.target);
    } else {
      self = this;
      if (typeof __swoof_swflib.installSoundInstance === 'function') {
        __swoof_swflib.installSoundInstance(self);
      } else if (!(self._channels instanceof Set)) {
        self._channels = new Set();
        if (!self._listeners) self._listeners = Object.create(null);
      }
    }
    self._swoofSoundHost = _avm1Host;
    self._avm1SoundTarget = target == null ? null : _avm1ResolveTarget(root, target);
    self._avm1SoundInvalidTarget = target != null && self._avm1SoundTarget == null;
    return self;
  } : undefined;
  if (Sound) {
    Sound.prototype = Object.create(HostSound.prototype, { constructor: { value: Sound } });
    var avm1UrlSounds = new WeakSet();
    Sound.prototype.loadSound = function (url, streaming) {
      if (url == null || this._avm1SoundInvalidTarget || this._avm1SoundTarget?._swoofDetached) return;
      var sound = this;
      if (!avm1UrlSounds.has(sound)) {
        avm1UrlSounds.add(sound);
        sound.addEventListener('complete', function () { sound.onLoad?.(true); });
        sound.addEventListener('ioError', function () { sound.onLoad?.(false); });
      }
      sound.load({ url: String(url) });
      if (streaming) sound.start();
    };
    Sound.prototype.play = function () {
      if (this._avm1SoundInvalidTarget || this._avm1SoundTarget?._swoofDetached) return;
      var target = this._avm1SoundTarget, id = this._audio ? null : this._id;
      var channel = HostSound.prototype.play.apply(this, arguments);
      if (!channel || channel._stopped) return channel;
      activeAvm1Sounds.set(channel, { target: target, id: id });
      var release = channel._releaseMixerSound;
      channel._releaseMixerSound = function () {
        activeAvm1Sounds.delete(channel);
        if (release) release();
      };
      return channel;
    };
    Sound.prototype.stop = function (linkage) {
      if (this._avm1SoundInvalidTarget || this._avm1SoundTarget?._swoofDetached) return;
      var target = this._avm1SoundTarget;
      var named = arguments.length > 0;
      var id;
      if (named) {
        var name = String(linkage);
        var symbol = EXPORT_ASSETS?.find(function (asset) { return asset.name === name; });
        if (!symbol) return;
        id = symbol.id;
      }
      for (var [channel, playing] of activeAvm1Sounds) {
        if (named ? playing.target === target && playing.id === id : !target || playing.target === target) channel.stop();
      }
    };
  }

  var { ${Object.keys(standaloneTimelineHelpers).join(', ')} } = __swoof_swflib.timelineHelpers;

  function _avm1BudgetGuard() {
    var remaining = 100000;
    return function (pc) {
      if (--remaining < 0) {
        throw new Error('AVM1 execution limit exceeded at bytecode offset 0x' + pc.toString(16));
      }
    };
  }

  function _avm1FrameScript(spriteId, frameIndex, script) {
    var frames = _avm1Host.frameScripts;
    if (spriteId != null) {
      var spriteFrames = _avm1Host.spriteFrameScripts;
      frames = spriteFrames[spriteId] || (spriteFrames[spriteId] = []);
    }
    (frames[frameIndex] || (frames[frameIndex] = [])).push(script);
  }

  function _avm1InitScript(spriteId, script) {
    runClipScript(spriteId == null ? root : _clip(spriteId), script);
  }

  function _avm1ClipAction(spriteId, frameIndex, name, characterId, flags, keyCode, actionIndex, action, depth) {
    var handlerKey = keyCode + ':' + frameIndex + ':' + actionIndex;
    _avm1FrameScript(spriteId, frameIndex, _avm1MarkClipRegistration(function (initializeOnly, cloneSource, clone) {
      var mc = _resolveAvm1ActionClip(this, spriteId, depth, name, characterId, cloneSource, clone);
      if (!mc) return;
      // Each frame entry creates one callback shared by that record's events.
      var handler = function () {
        'use strict';
        return action.apply(this, arguments);
      };
      _avm1InstallClipAction(mc, flags, handlerKey, handler, initializeOnly);
    }, flags, depth));
  }

  ${avm1RuntimeBody}

  return { ${avm1RuntimeBindings} };
}`;

export const AVM1_RUNTIME_BOOTSTRAP = `var { ${avm1RuntimeBindings} } = __swoof_swflib.createAvm1Runtime({
  global: globalThis, window: typeof window === 'undefined' ? undefined : window,
  document: typeof document === 'undefined' ? undefined : document,
  timeline: typeof timeline === 'undefined' ? undefined : timeline,
  swfVersion: typeof SWF_VERSION === 'undefined' ? undefined : SWF_VERSION,
  frameRate: typeof FRAME_RATE === 'undefined' ? undefined : FRAME_RATE,
  stageWidth: typeof STAGE_WIDTH === 'undefined' ? undefined : STAGE_WIDTH,
  stageHeight: typeof STAGE_HEIGHT === 'undefined' ? undefined : STAGE_HEIGHT,
  root: __swoof_root, runtime: __swoof_swflib, canvas: typeof ctx !== 'undefined' && ctx ? ctx.canvas : undefined, exportAssets: EXPORT_ASSETS,
  assets: typeof ASSETS === 'undefined' ? undefined : ASSETS,
  loaded: typeof loaded === 'undefined' ? undefined : loaded,
  characters: CHARACTERS, displayList: displayList, spritePlay: spritePlay,
  ensureSpritePlay: ensureSpritePlay, runSpriteFrameScripts: runSpriteFrameScripts,
  syncSpriteChildren: typeof syncSpriteChildren === 'function' ? syncSpriteChildren : undefined,
  authoredSpriteBounds: typeof authoredSpriteBounds === 'undefined' ? undefined : authoredSpriteBounds,
  frames: typeof FRAMES === 'undefined' ? undefined : FRAMES,
  frameScripts: FRAME_SCRIPTS, spriteFrameScripts: SPRITE_FRAME_SCRIPTS,
});
__swoof_root = root;`;
