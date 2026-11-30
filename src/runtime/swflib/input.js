import { ContextMenu, openContextMenu } from './context-menu.js';
import { DisplayObject, InteractiveObject, authoredMaskSources, detachedAuthoredMaskBases, displayMaskOwners, displayMasks, hitAreaOwners, isStageDescendant, pointPassesScrollRect, pointPassesScrollRects } from './display.js';
import { GestureEvent, GesturePhase, MouseEvent, PressAndTapGestureEvent, TextEvent, TextFieldType, TouchEvent, TouchEventIntent, TransformGestureEvent } from './events.js';
import { MultitouchInputMode, cancelActiveTouches, mapsPointerToMouse, normalizeFlashWheelDelta, setCancelActiveTouches, touchInputMode } from './filters.js';
import { Point } from './geom.js';
import { global } from './host.js';
import { isSprite } from './marks.js';
import { pointerBridge } from './pointer-bridge.js';
import { SimpleButton } from './loader.js';
import {
  activeCanvasTouches, activeMouseDrag, activeTouchDrag, advanceSpriteDrag, advanceTouchDrag,
  setActiveMouseDrag, setActiveTouchDrag,
} from './sprite-drag.js';
import { Mouse, focusCanvasPointerTarget, installStage, mouseCursorTarget, setMouseCursorCanvas, setMouseCursorStageWrap, setMouseCursorTarget, setMovieClipButtonState, stageSingleton, updateMouseCursor } from './stage.js';
import { URLRequest, navigateToURL } from './system.js';
import { TextField } from './text-field.js';
import { scrollCanvasText, scrollCanvasTextHorizontal } from './text-paint.js';

export {
  activeCanvasTouches, activeMouseDrag, activeTouchDrag,
  advanceSpriteDrag, advanceTouchDrag,
  setActiveMouseDrag, setActiveTouchDrag,
};

export var _buttonCapture = null;
export var _textLinkCapture = null;
export var _keyboardButtonCapture = null;
export var _buttonPointerId = null;
export var _hoveredButton = null;
export var canvasAuthoredTarget = null;
export var stagePrimaryDispatches = new WeakSet();
export var lastPrimaryClick = null;
export var canvasAuthoredTouchPick = null;
export var canvasTimelineOrder = null;
export var cancelLoadedPointerInput = null;
export function setKeyboardButtonCapture(value) { _keyboardButtonCapture = value; }
export function setHoveredButton(value) { _hoveredButton = value; }
export function setCanvasAuthoredTarget(value) { canvasAuthoredTarget = value; }
export function setLastPrimaryClick(value) { lastPrimaryClick = value; }
export function setCanvasAuthoredTouchPick(value) { canvasAuthoredTouchPick = value; }
export function setCanvasTimelineOrder(value) { canvasTimelineOrder = value; }
export function hasStagePrimaryDispatch(event) { return stagePrimaryDispatches.has(event); }
export function cancelPrimaryClickSequence(target) {
  if (lastPrimaryClick?.button === target) setLastPrimaryClick(null);
}
export function setCanvasHoveredButton(button, cursorTarget, legacyControl) {
  setHoveredButton(button);
  setMouseCursorTarget(cursorTarget === undefined ? button : cursorTarget, legacyControl);
}
export function primaryClickType(button, e) {
  var previous = lastPrimaryClick;
  lastPrimaryClick = null;
  if (e.pointerType === 'touch') return MouseEvent.CLICK;
  var now = Number.isFinite(e.timeStamp) ? e.timeStamp : Date.now();
  // Pointer Events usually have detail=0. Use native MouseEvent counts
  // when provided, and a time and distance threshold for Pointer Events.
  var inSequence = previous && previous.button === button &&
    (e.detail > 0 ? e.detail % 2 === 0 : (
      now >= previous.time && now - previous.time <= 500 &&
      Math.abs(e.clientX - previous.x) <= 4 && Math.abs(e.clientY - previous.y) <= 4
    ));
  if (inSequence && button.doubleClickEnabled) return MouseEvent.DOUBLE_CLICK;
  if (!inSequence) lastPrimaryClick = { button: button, time: now, x: e.clientX, y: e.clientY };
  return MouseEvent.CLICK;
}
export function buttonHitTest(button, x, y) {
  if (!button || !button.enabled || button.visible === false) return false;
  var target = button.hitTestState || button.upState;
  var local = button.globalToLocal(new Point(x, y));
  var bounds = target && target.graphics && target.graphics.getBounds ? target.graphics.getBounds() : null;
  if (bounds) {
    if (!(local.x >= bounds.x && local.y >= bounds.y && local.x <= bounds.x + bounds.width && local.y <= bounds.y + bounds.height)) return false;
    if (target.graphics.containsPoint && typeof document !== 'undefined' && typeof Path2D !== 'undefined') {
      return target.graphics.containsPoint(local.x, local.y);
    }
    return true;
  }
  var w = +button.width || (target && +target.width) || 0;
  var h = +button.height || (target && +target.height) || 0;
  return local.x >= 0 && local.y >= 0 && local.x < w && local.y < h;
}
export var bitmapMaskBase64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function bitmapStencilHasPixel(image, x, y, width) {
  var coverage = image._swoofMaskCoverage;
  if (coverage == null) return true;
  if (!coverage) return false;
  var index = Math.floor(y) * width + Math.floor(x);
  var byteIndex = Math.floor(index / 8);
  var byteInGroup = byteIndex % 3;
  var charIndex = Math.floor(byteIndex / 3) * 4 + byteInGroup;
  // Resolve only the bit being queried, with no decoded raster allocation.
  var first = bitmapMaskBase64.indexOf(coverage[charIndex]);
  var second = bitmapMaskBase64.indexOf(coverage[charIndex + 1]);
  if (first < 0 || second < 0) return false;
  var byte = (first << (2 + 2 * byteInGroup)) | (second >> (4 - 2 * byteInGroup));
  return !!(byte & (1 << (index % 8)));
}

export function pointerMaskContains(mask, x, y) {
  if (!mask || mask.visible === false || typeof mask.globalToLocal !== 'function') return false;
  var detached = !mask.parent && detachedAuthoredMaskBases.get(mask);
  if (detached) {
    var parentPoint = detached.inverse.transformPoint(new Point(x, y));
    x = parentPoint.x;
    y = parentPoint.y;
  }
  if (!pointPassesScrollRects(mask, x, y)) return false;
  var authored = authoredMaskSources.get(mask);
  if (authored && authored.contains(mask, x, y)) return true;
  var graphics = mask.graphics, commands = graphics && graphics._cmds;
  if (commands && commands.length) {
    if (commands.some(function (command) { return command.op === 'fill'; })) {
      if (typeof document !== 'undefined' && typeof Path2D !== 'undefined') {
        var local = mask.globalToLocal(new Point(x, y));
        if (graphics.containsPoint(local.x, local.y, null, true)) return true;
      } else if (DisplayObject.prototype.hitTestPoint.call(mask, x, y, false)) return true;
    }
  } else if (!authored?.isBitmap?.(mask) && DisplayObject.prototype.hitTestPoint.call(mask, x, y, true)) return true;
  var children = mask._children || [];
  for (var i = children.length - 1; i >= 0; i--) {
    if (pointerMaskContains(children[i], x, y)) return true;
  }
  return false;
}
export function pointerPassesOwnMask(node, x, y) {
  var mask = displayMasks.get(node);
  return !displayMaskOwners.has(node) && pointPassesScrollRect(node, x, y) &&
    (!mask || pointerMaskContains(mask, x, y));
}
export function pointerPassesDisplayMasks(clip, x, y) {
  for (var node = clip; node; node = node.parent) {
    if (!pointerPassesOwnMask(node, x, y)) return false;
  }
  return true;
}
export function pointerHitsLinkedChildArtwork(control, x, y) {
  if (!isSprite(control) || control.mouseEnabled === false || control.visible === false) return false;
  for (var parent = control.parent; parent; parent = parent.parent) {
    if (parent.mouseChildren === false || parent.visible === false) return false;
  }
  return control._children.some(function (child) {
    return child.parent === control && child._swoofStandaloneArtworkId && !child._swoofAs3TimelineAttached &&
      child.visible !== false && pointerPassesOwnMask(child, x, y) &&
      (child._swoofTimelinePaintParent !== control || child._swoofTimelinePointerAllowed?.(x, y) !== false) &&
      authoredMaskSources.get(child)?.hitArtwork?.(child, x, y);
  });
}
export function timelineAuthoredAbove(authored, candidate, timeline) {
  if (!authored || !candidate) return false;
  for (var branch = candidate; branch?.parent; branch = branch.parent) {
    var parent = branch.parent;
    if (branch._swoofTimelinePaintOwner !== timeline || branch._swoofTimelinePaintParent !== parent) continue;
    for (var other = authored; other?.parent; other = other.parent) {
      if (other.parent !== parent) continue;
      return parent._children.indexOf(other) > parent._children.indexOf(branch);
    }
  }
  var stage = stageSingleton;
  var authoredBranch = authored, candidateBranch = candidate;
  while (authoredBranch?.parent && authoredBranch.parent !== stage) authoredBranch = authoredBranch.parent;
  while (candidateBranch?.parent && candidateBranch.parent !== stage) candidateBranch = candidateBranch.parent;
  var kids = stage?._children;
  if (!kids || authoredBranch?.parent !== stage || candidateBranch?.parent !== stage || authoredBranch === candidateBranch) return false;
  return kids.indexOf(authoredBranch) > kids.indexOf(candidateBranch);
}
export function canvasProgrammaticPointerAt(x, y, touch, secondary) {
  var target = topmostPointerTarget(stageSingleton, x, y, false, touch, null, secondary);
  return target && canvasTimelineOrder?.(x, y, touch, target, secondary) ? null : target;
}
export function canvasWheelTextAt(x, y, authoredTextContains) {
  var wheelHit = { textContains: authoredTextContains, authoredButton: canvasAuthoredTouchPick?.(x, y, false, 'wheel')?.target };
  var target = topmostPointerTarget(stageSingleton, x, y, false, false, wheelHit, 'wheel');
  return target instanceof TextField ? target : null;
}
var embeddedAvm1KeyOwner = null;
/** Pointer capture for Loader-hosted AVM1 so move/up/wheel continue off the child canvas. */
var embeddedAvm1PointerCapture = null;
function embeddedAvm1Hit(node, x, y) {
  if (!node || node.visible === false) return null;
  var kids = node._children;
  if (kids && node.mouseChildren !== false) {
    for (var i = kids.length - 1; i >= 0; i--) {
      var found = embeddedAvm1Hit(kids[i], x, y);
      if (found) return found;
    }
  }
  var embed = node._swoofTimelineCanvas && node._swoofTimelineCanvas._swoofAvm1Embed;
  if (!embed || node.mouseEnabled === false) return null;
  var local = node.globalToLocal(new Point(x, y));
  var canvas = node._swoofTimelineCanvas;
  if (local.x < 0 || local.y < 0 || local.x >= canvas.width || local.y >= canvas.height) return null;
  return { embed: embed, node: node, x: local.x, y: local.y };
}
function collectEmbeddedAvm1Embeds(node, out) {
  if (!node || node.visible === false) return out;
  var kids = node._children;
  if (kids) {
    for (var i = 0; i < kids.length; i++) collectEmbeddedAvm1Embeds(kids[i], out);
  }
  var embed = node._swoofTimelineCanvas && node._swoofTimelineCanvas._swoofAvm1Embed;
  if (embed && node.mouseEnabled !== false) out.push(embed);
  return out;
}
/** Last clicked embed, else the sole visible AVM1 embed on stage (title Space before click). */
export function resolveEmbeddedAvm1KeyOwner() {
  if (embeddedAvm1KeyOwner) return embeddedAvm1KeyOwner;
  var embeds = collectEmbeddedAvm1Embeds(stageSingleton, []);
  return embeds.length === 1 ? embeds[0] : null;
}
function localPointOnEmbedNode(node, x, y) {
  var local = node.globalToLocal(new Point(x, y));
  return { x: local.x, y: local.y };
}
function dispatchEmbeddedAvm1(type, x, y, event, extra) {
  var hit = embeddedAvm1Hit(stageSingleton, x, y);
  if (type === 'down') {
    embeddedAvm1KeyOwner = hit ? hit.embed : null;
    embeddedAvm1PointerCapture = hit ? { embed: hit.embed, node: hit.node } : null;
  } else if (type === 'move' && hit) {
    embeddedAvm1KeyOwner = hit.embed;
  }
  if (!hit && embeddedAvm1PointerCapture && (type === 'move' || type === 'up')) {
    var captured = embeddedAvm1PointerCapture;
    var local = localPointOnEmbedNode(captured.node, x, y);
    captured.embed[type](local.x, local.y, event, extra);
    if (type === 'up') embeddedAvm1PointerCapture = null;
    return { embed: captured.embed, node: captured.node, x: local.x, y: local.y };
  }
  if (type === 'up' || (type === 'down' && !hit)) {
    if (type === 'up') embeddedAvm1PointerCapture = null;
  }
  if (!hit) return null;
  hit.embed[type](hit.x, hit.y, event, extra);
  return hit;
}
export function dispatchEmbeddedAvm1Key(type, event) {
  var embed = resolveEmbeddedAvm1KeyOwner();
  if (embed && embed[type]) embed[type](event);
}
/**
 * Flash InteractiveObject.hitArea: geometry hits even when the Sprite is invisible
 * or off the display list; hitTestPoint alone rejects visible === false.
 */
export function pointerHitsAssignedHitArea(area, x, y) {
  if (!area || !isSprite(area)) return false;
  var stack = [area], saved = [];
  while (stack.length) {
    var node = stack.pop();
    if (!node) continue;
    saved.push(node, node.visible);
    node.visible = true;
    var kids = node._children;
    if (kids) for (var i = 0; i < kids.length; i++) stack.push(kids[i]);
  }
  try {
    return !!area.hitTestPoint(x, y, true);
  } catch (_) {
    return false;
  } finally {
    for (var j = 0; j < saved.length; j += 2) saved[j].visible = saved[j + 1];
  }
}
export function topmostPointerTarget(node, x, y, contextMenu, touch, wheelHit, secondary) {
  if (!node || node.visible === false || !pointerPassesOwnMask(node, x, y)) return null;
  // Flash: a Sprite used as another object's hitArea does not receive mouse events.
  if (hitAreaOwners.has(node)) return null;
  if (node._swoofTimelinePaintParent === node.parent && node._swoofTimelinePointerAllowed?.(x, y) === false) return null;
  var kids = node._children;
  var embedded = !contextMenu && node.mouseChildren !== false && node._swoofTimelineCanvas;
  var found = null;
  if (kids && node.mouseChildren !== false) {
    for (var i = kids.length - 1; i >= 0; i--) {
      found = topmostPointerTarget(kids[i], x, y, contextMenu, touch, wheelHit, secondary);
      if (found) break;
    }
  }
  if (embedded) {
    var stagePoint = new Point(x, y);
    var local = node.globalToLocal(stagePoint);
    var authored = node._swoofTimeline?.pickAuthoredPointer?.(local.x, local.y, touch, stagePoint, secondary);
    if (authored && isStageDescendant(node, authored) &&
        (!found || timelineAuthoredAbove(authored, found, node._swoofTimeline))) return authored;
  }
  if (!contextMenu && node._swoofStandaloneArtworkId) {
    var linked = authoredMaskSources.get(node)?.pickStandalonePointer?.(node, x, y, touch, secondary);
    if (linked && (!found || timelineAuthoredAbove(linked.target, found, linked.timeline))) return linked.target;
  }
  if (found) return found;
  if (!node.mouseEnabled) return null;
  if (node._hitArea && isSprite(node._hitArea)) {
    return pointerHitsAssignedHitArea(node._hitArea, x, y) ? node : null;
  }
  if (!contextMenu && canvasAuthoredTarget?.(node)) return wheelHit?.authoredButton === node ? node : null;
  if (wheelHit && node instanceof TextField && node.type === TextFieldType.DYNAMIC &&
      node.selectable !== false && (node.multiline || !node.wordWrap) &&
      ((typeof wheelHit.textContains === 'function' ? wheelHit.textContains(node, x, y) : null)
        ?? node.hitTestPoint(x, y, false))) return node;
  if (contextMenu) {
    var source = authoredMaskSources.get(node);
    if (source && source.contains(node, x, y)) return node;
    if (node instanceof TextField && node.selectable !== false && node.hitTestPoint(x, y, false)) return node;
  }
  if (node instanceof SimpleButton) return buttonHitTest(node, x, y) ? node : null;
  if (isSprite(node) && !node._swoofHostTimeline) {
    if (node.graphics && node.graphics._cmds.length &&
        DisplayObject.prototype.hitTestPoint.call(node, x, y, true)) return node;
    // Linked SymbolClass skins reuse the authored overlay helper.
    if (pointerHitsLinkedChildArtwork(node, x, y)) return node;
    // Shape skins and mouseEnabled=false children never win the InteractiveObject walk,
    // but their geometry still belongs to this Sprite's hit area.
    if (kids) {
      for (var si = kids.length - 1; si >= 0; si--) {
        var skin = kids[si];
        if (!skin || skin.visible === false || displayMaskOwners.has(skin)) continue;
        if (skin instanceof InteractiveObject && skin.mouseEnabled !== false) continue;
        if (skin.hitTestPoint(x, y, true)) return node;
      }
    }
  }
  return null;
}
export function dispatchButtonEvent(button, type, x, y, nativeEvent, relatedObject, delta) {
  if (!button) return;
  var point = button.globalToLocal(new Point(x, y));
  var source = nativeEvent || {};
  var bubbles = type !== MouseEvent.ROLL_OVER && type !== MouseEvent.ROLL_OUT;
  var buttonDown = type === MouseEvent.MOUSE_DOWN || type === MouseEvent.MIDDLE_MOUSE_DOWN || type === MouseEvent.RIGHT_MOUSE_DOWN;
  if (type === MouseEvent.MOUSE_MOVE || type === MouseEvent.MOUSE_OVER || type === MouseEvent.MOUSE_OUT ||
      type === MouseEvent.ROLL_OVER || type === MouseEvent.ROLL_OUT ||
      type === MouseEvent.MOUSE_WHEEL || type === MouseEvent.MOUSE_WHEEL_HORIZONTAL) {
    buttonDown = !!(source.buttons & 1);
  }
  var event = new MouseEvent(type, bubbles, false, point.x, point.y, relatedObject,
    source.ctrlKey || source.metaKey, source.altKey, source.shiftKey, buttonDown, delta || 0,
    source.metaKey, source.ctrlKey, source.detail);
  event.stageX = x; event.stageY = y;
  try { button.dispatchEvent(event); } catch (_) {}
}
export function topmostTextLinkAt(node, x, y) {
  if (!node || node.visible === false || !pointerPassesOwnMask(node, x, y)) return null;
  var kids = node._children;
  if (kids && node.mouseChildren !== false) {
    for (var i = kids.length - 1; i >= 0; i--) {
      var found = topmostTextLinkAt(kids[i], x, y);
      if (found) return found;
    }
  }
  if (!(node instanceof TextField) || node.mouseEnabled === false || !node._swoofLinkRegions || !node._swoofLinkRegions.length) return null;
  var local = node.globalToLocal(new Point(x, y));
  for (var ri = node._swoofLinkRegions.length - 1; ri >= 0; ri--) {
    var region = node._swoofLinkRegions[ri];
    if (local.x >= region.x && local.y >= region.y && local.x < region.x + region.width && local.y < region.y + region.height) {
      return { field: node, region: region };
    }
  }
  return null;
}
export function activateTextLink(hit) {
  if (!hit || !hit.field || !hit.region) return false;
  var href = String(hit.region.href || '');
  if (!href) return false;
  if (/^event:/i.test(href)) {
    var event = new TextEvent(TextEvent.LINK, true, false, href.slice(href.indexOf(':') + 1));
    try { hit.field.dispatchEvent(event); } catch (_) {}
    return true;
  }
  try { navigateToURL(new URLRequest(href), hit.region.target || '_blank'); } catch (_) {}
  return true;
}
export function dispatchButtonRoll(target, type, x, y, nativeEvent, relatedObject) {
  var relatedAncestors = new Set();
  for (var node = relatedObject; node; node = node.parent) relatedAncestors.add(node);
  var chain = [];
  for (var current = target; current && current !== stageSingleton && !relatedAncestors.has(current); current = current.parent) {
    chain.push(current);
  }
  // Enter from the outside in. Leave from the target back out.
  if (type === MouseEvent.ROLL_OVER) chain.reverse();
  for (var i = 0; i < chain.length; i++) dispatchButtonEvent(chain[i], type, x, y, nativeEvent, relatedObject);
}
export function updateButtonHover(next, x, y, nativeEvent, reportMove) {
  if (canvasAuthoredTarget) { _hoveredButton = next; return next; }
  setMouseCursorTarget(nativeEvent?.pointerType === 'touch' ? null : next);
  if (next === _hoveredButton) {
    if (reportMove) dispatchButtonEvent(next, MouseEvent.MOUSE_MOVE, x, y, nativeEvent);
    return next;
  }
  var previous = _hoveredButton;
  _hoveredButton = next;
  dispatchButtonEvent(previous, MouseEvent.MOUSE_OUT, x, y, nativeEvent, next);
  dispatchButtonRoll(previous, MouseEvent.ROLL_OUT, x, y, nativeEvent, next);
  dispatchButtonRoll(next, MouseEvent.ROLL_OVER, x, y, nativeEvent, previous);
  dispatchButtonEvent(next, MouseEvent.MOUSE_OVER, x, y, nativeEvent, previous);
  return next;
}
export function bindStagePointer() {
  if (typeof document === 'undefined' || bindStagePointer.bound) return;
  bindStagePointer.bound = true;
  var _bindMouse = function () {
    installStage();
    var canvas = document.getElementById('stage');
    if (!canvas) return;
    setMouseCursorCanvas(canvas);
    setMouseCursorStageWrap(document.getElementById('stage-wrap'));
    updateMouseCursor();
    if (canvas.tabIndex == null || canvas.tabIndex < 0) canvas.tabIndex = 0;
    if (canvas.style) canvas.style.touchAction = 'none';
    var secondaryCaptures = [];
    var secondaryEvents = [
      null,
      [MouseEvent.MIDDLE_MOUSE_DOWN, MouseEvent.MIDDLE_MOUSE_UP, MouseEvent.MIDDLE_CLICK],
      [MouseEvent.RIGHT_MOUSE_DOWN, MouseEvent.RIGHT_MOUSE_UP, MouseEvent.RIGHT_CLICK],
    ];
    var stagePrimaryPressed = false;
    function sampleStageMousePosition(e) {
      var rect = canvas.getBoundingClientRect();
      var sx = canvas.width / Math.max(1, rect.width);
      var sy = canvas.height / Math.max(1, rect.height);
      stageSingleton._mouseX = (e.clientX - rect.left) * sx;
      stageSingleton._mouseY = (e.clientY - rect.top) * sy;
    }
    canvas._swoofStageTextPointerPosition = function (e, field) {
      if (e.isPrimary === false || !mapsPointerToMouse(e)) return;
      sampleStageMousePosition(e);
      if ((e.type === 'pointermove' || e.type === 'mousemove') && field?.mouseEnabled !== false &&
          isStageDescendant(stageSingleton, field) && field.willTrigger?.(MouseEvent.MOUSE_MOVE)) {
        dispatchButtonEvent(field, MouseEvent.MOUSE_MOVE, stageSingleton.mouseX, stageSingleton.mouseY, e);
      }
    };
    var update = function (e) {
      sampleStageMousePosition(e);
      Mouse._isDown = !!(e.buttons & 1);
    };
    var containsCanvasPoint = function (x, y) {
      return x >= 0 && x < canvas.width && y >= 0 && y < canvas.height;
    };
    var hitButton = function (x, y, touch, secondary) {
      return containsCanvasPoint(x, y) ? canvasProgrammaticPointerAt(x, y, touch, secondary) : null;
    };
    function isBlankPrimaryPoint(x, y) {
      return !canvas._swoofAvm1Pointer && containsCanvasPoint(x, y) && !canvasAuthoredTouchPick?.(x, y, false);
    }
    function dispatchBlankPrimary(type, x, y, e) {
      stagePrimaryDispatches.add(e);
      if (stageSingleton.hasEventListener(type)) dispatchButtonEvent(stageSingleton, type, x, y, e);
    }
    function secondaryPointerTarget(x, y, secondary) {
      var hit = hitButton(x, y, false, secondary);
      if (hit || canvas._swoofAvm1Pointer || !containsCanvasPoint(x, y)) return hit;
      var authored = canvasAuthoredTouchPick?.(x, y, false, secondary)?.target;
      return isStageDescendant(stageSingleton, authored) ? authored : stageSingleton;
    }
    var touches = activeCanvasTouches;
    var gesture = null;
    var pendingGestureTap = null;
    function pickTouch(x, y, fixed) {
      var target = fixed || hitButton(x, y, true);
      var authored = target ? null : canvasAuthoredTouchPick?.(x, y);
      target = target || authored?.target || stageSingleton;
      return { target: target, local: authored?.local || target.globalToLocal(new Point(x, y)) };
    }
    function gestureSample(first, second) {
      return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2,
        distance: Math.hypot(second.x - first.x, second.y - first.y),
        angle: Math.atan2(second.y - first.y, second.x - first.x) };
    }
    function dispatchGesture(active, type, phase, sample, scale, rotation, dx, dy, source) {
      var local = active.target.globalToLocal(new Point(sample.x, sample.y));
      var event = new TransformGestureEvent(type, true, false, phase, local.x, local.y, scale, scale, rotation, dx, dy,
        source.ctrlKey || source.metaKey, source.altKey, source.shiftKey, source.metaKey, source.ctrlKey);
      event._stagePoint = new Point(sample.x, sample.y);
      try { active.target.dispatchEvent(event); } catch (_) {}
    }
    function endGesture() {
      var active = gesture;
      if (!active) return;
      gesture = null;
      for (var type of active.types) {
        dispatchGesture(active, type, GesturePhase.END, active.sample, 1, 0, 0, 0, active.source);
      }
    }
    function gestureEventTime(event) {
      return Number.isFinite(event.timeStamp) ? event.timeStamp : Date.now();
    }
    function gestureTapMoved(contact) {
      return Math.hypot(contact.event.clientX - contact.gestureStart.clientX,
        contact.event.clientY - contact.gestureStart.clientY) > 3;
    }
    function dispatchGestureSwipe(contact) {
      if (contact.swipeBlocked || !isStageDescendant(stageSingleton, contact.origin)) return;
      var start = contact.gestureStart, source = contact.event;
      var elapsed = gestureEventTime(source) - gestureEventTime(start);
      if (elapsed <= 0 || elapsed > 500) return;
      var dx = source.clientX - start.clientX, dy = source.clientY - start.clientY;
      var horizontal = Math.abs(dx) >= 40 && Math.abs(dx) >= Math.abs(dy) * 1.5;
      var vertical = Math.abs(dy) >= 40 && Math.abs(dy) >= Math.abs(dx) * 1.5;
      if (!horizontal && !vertical) return;
      var point = new Point(contact.x, contact.y);
      var local = contact.origin.globalToLocal(point);
      var speed = Math.hypot(dx * contact.scaleX, dy * contact.scaleY) * 1000 / elapsed;
      var event = new TransformGestureEvent(TransformGestureEvent.GESTURE_SWIPE, true, false, GesturePhase.ALL,
        local.x, local.y, 1, 1, 0, horizontal ? Math.sign(dx) : 0, vertical ? Math.sign(dy) : 0,
        source.ctrlKey || source.metaKey, source.altKey, source.shiftKey, source.metaKey, source.ctrlKey, speed);
      event._stagePoint = point;
      try { contact.origin.dispatchEvent(event); } catch (_) {}
    }
    function updateGestureTap(type, contact, canceled) {
      var tap = pendingGestureTap;
      if (!tap || !tap.pair.includes(contact)) return false;
      var elapsed = gestureEventTime(contact.event) - tap.startTime;
      if (canceled || elapsed < 0 || elapsed > (tap.press ? 350 : 500) || gestureTapMoved(contact) ||
          !isStageDescendant(stageSingleton, tap.target)) {
        pendingGestureTap = null;
        return false;
      }
      if (type !== TouchEvent.TOUCH_END) return true;
      if (!tap.press && ++tap.released < 2) return false;
      pendingGestureTap = null;
      if (tap.press && contact === tap.pair[0]) return false;
      var sample = tap.press ? tap.pair[0] : gestureSample(tap.pair[0], tap.pair[1]);
      var local = tap.target.globalToLocal(new Point(sample.x, sample.y));
      var source = contact.event;
      var event;
      if (tap.press) {
        var tapPoint = new Point(contact.x, contact.y);
        var tapLocal = tap.target.globalToLocal(tapPoint);
        event = new PressAndTapGestureEvent(PressAndTapGestureEvent.GESTURE_PRESS_AND_TAP, true, false,
          GesturePhase.ALL, local.x, local.y, tapLocal.x, tapLocal.y,
          source.ctrlKey || source.metaKey, source.altKey, source.shiftKey, source.metaKey, source.ctrlKey);
        event._tapStagePoint = tapPoint;
      } else {
        event = new GestureEvent(GestureEvent.GESTURE_TWO_FINGER_TAP, true, false, GesturePhase.ALL, local.x, local.y,
          source.ctrlKey || source.metaKey, source.altKey, source.shiftKey, source.metaKey, source.ctrlKey);
      }
      event._stagePoint = new Point(sample.x, sample.y);
      try { tap.target.dispatchEvent(event); } catch (_) {}
      return false;
    }
    function routeGesture(type, contact, canceled) {
      if (type === TouchEvent.TOUCH_BEGIN) {
        contact.origin = pickTouch(contact.x, contact.y).target;
        contact.gestureStart = contact.event;
        pendingGestureTap = null;
        if (touches.size > 1) {
          for (var activeContact of touches.values()) activeContact.swipeBlocked = true;
        }
        if (gesture || touches.size < 2) return;
        var pair = Array.from(touches.values()).slice(0, 2);
        var target = pair[0].origin;
        while (target && !isStageDescendant(target, pair[1].origin)) target = target.parent;
        gesture = { pair: pair, target: target || stageSingleton, sample: gestureSample(pair[0], pair[1]),
          source: contact.event, types: new Set() };
        var startTime = gestureEventTime(pair[0].gestureStart);
        var secondStart = gestureEventTime(contact.gestureStart);
        var separation = secondStart - startTime;
        var press = separation >= 300;
        if (touches.size === 2 && (press || separation >= 0 && separation <= 150) &&
            !pair.some(function (point) { return point.gestureMoved || gestureTapMoved(point); })) {
          pendingGestureTap = { pair: pair, startTime: press ? secondStart : startTime,
            target: gesture.target, released: 0, press: press };
        }
        return;
      }
      if (type === TouchEvent.TOUCH_MOVE && gestureTapMoved(contact)) contact.gestureMoved = true;
      if (type === TouchEvent.TOUCH_END && !canceled) dispatchGestureSwipe(contact);
      if (updateGestureTap(type, contact, canceled)) return;
      var active = gesture;
      if (!active?.pair.includes(contact)) return;
      if (type === TouchEvent.TOUCH_END || !isStageDescendant(stageSingleton, active.target)) {
        endGesture();
        return;
      }
      var next = gestureSample(active.pair[0], active.pair[1]);
      var previous = active.sample;
      var scale = previous.distance && next.distance ? next.distance / previous.distance : 1;
      var angle = next.angle - previous.angle;
      var rotation = previous.distance && next.distance ? Math.atan2(Math.sin(angle), Math.cos(angle)) * 180 / Math.PI : 0;
      var dx = next.x - previous.x, dy = next.y - previous.y;
      active.sample = next;
      active.source = contact.event;
      function emit(type, changed, scale, rotation, dx, dy) {
        if (!changed || gesture !== active) return;
        var phase = active.types.has(type) ? GesturePhase.UPDATE : GesturePhase.BEGIN;
        active.types.add(type);
        dispatchGesture(active, type, phase, next, scale, rotation, dx, dy, contact.event);
      }
      emit(TransformGestureEvent.GESTURE_PAN, !!(dx || dy), 1, 0, dx, dy);
      emit(TransformGestureEvent.GESTURE_ZOOM, Math.abs(scale - 1) > 1e-9, scale, 0, 0, 0);
      emit(TransformGestureEvent.GESTURE_ROTATE, Math.abs(rotation) > 1e-9, 1, rotation, 0, 0);
    }
    function touchPressure(source) {
      return Number.isFinite(source.pressure) ? Math.max(0, Math.min(1, source.pressure)) : 1;
    }
    function collectTouchSamples(contact, touch) {
      var e = contact.event, events = [];
      try { events = e.getCoalescedEvents?.() || []; } catch (_) {}
      var values = [];
      for (var sample of events) {
        if ((sample.pointerId != null && sample.pointerId !== e.pointerId) ||
            !Number.isFinite(sample.clientX) || !Number.isFinite(sample.clientY)) continue;
        values.push((sample.clientX - contact.left) * contact.scaleX,
          (sample.clientY - contact.top) * contact.scaleY, touchPressure(sample));
      }
      var final = values.length - 3;
      if (final < 0 || values[final] !== contact.x || values[final + 1] !== contact.y || values[final + 2] !== touch.pressure) {
        values.push(contact.x, contact.y, touch.pressure);
      }
      return new Float32Array(values);
    }
    function touchBubbles(type) {
      return type !== TouchEvent.TOUCH_ROLL_OVER && type !== TouchEvent.TOUCH_ROLL_OUT &&
        type !== TouchEvent.PROXIMITY_OVER && type !== TouchEvent.PROXIMITY_OUT;
    }
    var proximities = new Map();
    function emitTouch(type, contact, picked, related, canceled) {
      var e = contact.event;
      var target = picked.target, local = picked.local;
      var touch = new TouchEvent(type, touchBubbles(type), false, e.pointerId, contact.primary,
        local.x, local.y, e.width * contact.scaleX, e.height * contact.scaleY, touchPressure(e), related,
        e.ctrlKey || e.metaKey, e.altKey, e.shiftKey, e.metaKey, e.ctrlKey, e.timeStamp, contact.intent, null, canceled);
      touch._stagePoint = new Point(contact.x, contact.y);
      if (type === TouchEvent.TOUCH_MOVE || type === TouchEvent.PROXIMITY_MOVE) {
        touch._touchSamples = collectTouchSamples(contact, touch);
      }
      try { target.dispatchEvent(touch); } catch (_) {}
    }
    function emitTouchRoll(type, contact, start, related, expected) {
      var blocked = new Set();
      for (var node = related; node; node = node.parent) blocked.add(node);
      var chain = [];
      for (var current = start; current && current !== stageSingleton && !blocked.has(current); current = current.parent) {
        chain.push(current);
      }
      if (type === TouchEvent.TOUCH_ROLL_OVER) chain.reverse();
      for (var i = 0; i < chain.length; i++) {
        if (contact.target !== expected) return;
        var current = chain[i];
        var local = current.globalToLocal ? current.globalToLocal(new Point(contact.x, contact.y)) : { x: contact.x, y: contact.y };
        emitTouch(type, contact, { target: current, local: local }, related);
      }
    }
    function transitionTouch(contact, next) {
      var previous = contact.target;
      var target = next?.target || null;
      if (previous === target) return;
      contact.target = target;
      if (previous) {
        var leaving = pickTouch(contact.x, contact.y, previous);
        emitTouch(TouchEvent.TOUCH_OUT, contact, leaving, target);
        if (contact.target !== target) return;
        emitTouchRoll(TouchEvent.TOUCH_ROLL_OUT, contact, previous, target, target);
      }
      if (next && contact.target === target) {
        emitTouchRoll(TouchEvent.TOUCH_ROLL_OVER, contact, target, previous, target);
        if (contact.target === target) emitTouch(TouchEvent.TOUCH_OVER, contact, next, previous);
      }
    }
    function dispatchTouch(type, contact, canceled, cancelTarget) {
      var picked = pickTouch(contact.x, contact.y, cancelTarget);
      var e = contact.event;
      if (type === TouchEvent.TOUCH_BEGIN) {
        contact.origin = picked.target;
        contact.startX = e.clientX;
        contact.startY = e.clientY;
        contact.startTime = Number.isFinite(e.timeStamp) ? e.timeStamp : Date.now();
      }
      if (!canceled && (picked.target !== contact.origin ||
          Math.hypot(e.clientX - contact.startX, e.clientY - contact.startY) > 10)) contact.moved = true;
      if (!canceled) transitionTouch(contact, picked);
      if (type !== TouchEvent.TOUCH_END && !touches.has(e.pointerId)) return;
      emitTouch(type, contact, picked, null, canceled);
      if (type !== TouchEvent.TOUCH_END) return;
      var released = Number.isFinite(e.timeStamp) ? e.timeStamp : Date.now();
      if (!canceled && !contact.moved && touchInputMode === MultitouchInputMode.TOUCH_POINT &&
          released >= contact.startTime && released - contact.startTime <= 500 &&
          isStageDescendant(stageSingleton, picked.target)) {
        emitTouch(TouchEvent.TOUCH_TAP, contact, picked, null);
      }
      transitionTouch(contact, null);
    }
    function transitionProximity(contact, next) {
      var previous = contact.target;
      var target = next?.target || null;
      if (previous === target) return;
      contact.target = target;
      if (previous) {
        var leaving = pickTouch(contact.x, contact.y, previous);
        emitTouch(TouchEvent.PROXIMITY_OUT, contact, leaving, target);
      }
      if (next && contact.target === target) {
        emitTouch(TouchEvent.PROXIMITY_OVER, contact, next, previous);
      }
    }
    function endProximity(id, canceled) {
      var contact = proximities.get(id);
      if (!contact) return;
      proximities.delete(id);
      var picked = pickTouch(contact.x, contact.y, canceled ? contact.target : null);
      if (!canceled) transitionProximity(contact, picked);
      emitTouch(TouchEvent.PROXIMITY_END, contact, picked, null, canceled);
      transitionProximity(contact, null);
    }
    function routeProximity(e) {
      if (e.pointerType !== 'pen' || !Number.isInteger(e.pointerId)) return false;
      if (touchInputMode !== MultitouchInputMode.TOUCH_POINT) return false;
      // Tip (1) or eraser (32) contact is a real touch point, not hover proximity.
      if (e.buttons & 33) {
        endProximity(e.pointerId, false);
        return false;
      }
      if (touches.has(e.pointerId)) return false;
      var rect = canvas.getBoundingClientRect();
      var contact = proximities.get(e.pointerId);
      var began = !contact;
      if (!contact) {
        contact = {
          primary: e.isPrimary !== false, mode: touchInputMode, intent: TouchEventIntent.PEN,
          event: e, target: null,
        };
        proximities.set(e.pointerId, contact);
      }
      contact.left = rect.left;
      contact.top = rect.top;
      contact.scaleX = canvas.width / Math.max(1, rect.width);
      contact.scaleY = canvas.height / Math.max(1, rect.height);
      contact.x = (e.clientX - rect.left) * contact.scaleX;
      contact.y = (e.clientY - rect.top) * contact.scaleY;
      contact.event = e;
      var picked = pickTouch(contact.x, contact.y);
      if (began) {
        contact.origin = picked.target;
        transitionProximity(contact, picked);
        emitTouch(TouchEvent.PROXIMITY_BEGIN, contact, picked, null);
      } else {
        transitionProximity(contact, picked);
        emitTouch(TouchEvent.PROXIMITY_MOVE, contact, picked, null);
      }
      return true;
    }
    function routeTouch(e, type, canceled) {
      var pen = e.pointerType === 'pen';
      if ((!pen && e.pointerType !== 'touch') || !Number.isInteger(e.pointerId)) return;
      var contact = touches.get(e.pointerId);
      if (type === TouchEvent.TOUCH_BEGIN) {
        if (touchInputMode === MultitouchInputMode.NONE || contact) return;
        // The W3C button mask distinguishes pen tip (1), barrel (2), and eraser (32).
        if (pen && (touchInputMode !== MultitouchInputMode.TOUCH_POINT || !(e.buttons & 33))) return;
        endProximity(e.pointerId, false);
        var intent = pen ? (e.buttons & 32 ? TouchEventIntent.ERASER : TouchEventIntent.PEN) : TouchEventIntent.UNKNOWN;
        contact = { primary: e.isPrimary !== false, mode: touchInputMode, intent: intent };
        touches.set(e.pointerId, contact);
        if (touchInputMode === MultitouchInputMode.TOUCH_POINT) {
          try { canvas.setPointerCapture?.(e.pointerId); } catch (_) {}
          e.preventDefault?.();
        }
      } else if (!contact) return;
      if (!canceled) {
        var rect = canvas.getBoundingClientRect();
        contact.left = rect.left;
        contact.top = rect.top;
        contact.scaleX = canvas.width / Math.max(1, rect.width);
        contact.scaleY = canvas.height / Math.max(1, rect.height);
        contact.x = (e.clientX - rect.left) * contact.scaleX;
        contact.y = (e.clientY - rect.top) * contact.scaleY;
        contact.event = e;
      }
      if (!canceled && type !== TouchEvent.TOUCH_BEGIN) advanceTouchDrag(contact);
      if (type === TouchEvent.TOUCH_END) {
        if (activeTouchDrag?.contact === contact) setActiveTouchDrag(null);
        touches.delete(e.pointerId);
      }
      if (contact.mode === MultitouchInputMode.GESTURE) routeGesture(type, contact, canceled);
      else dispatchTouch(type, contact, canceled);
    }
    setCancelActiveTouches(function () {
      var canceled = Array.from(touches.values());
      touches.clear();
      for (var id of Array.from(proximities.keys())) endProximity(id, true);
      setActiveTouchDrag(null);
      pendingGestureTap = null;
      endGesture();
      for (var contact of canceled) {
        if (contact.mode === MultitouchInputMode.TOUCH_POINT) dispatchTouch(TouchEvent.TOUCH_END, contact, true);
      }
    });
    cancelLoadedPointerInput = function (root) {
      var pointerId = _buttonPointerId;
      var pressed = _buttonCapture;
      var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
      if (isStageDescendant(root, pressed) || isStageDescendant(root, _textLinkCapture?.field)) {
        _buttonCapture = _textLinkCapture = null;
        _buttonPointerId = null;
        Mouse._isDown = false;
        dispatchButtonEvent(pressed, MouseEvent.MOUSE_UP, x, y);
        try { if (pointerId != null) canvas.releasePointerCapture?.(pointerId); } catch (_) {}
      }
      for (var i = 0; i < secondaryCaptures.length; i++) {
        if (isStageDescendant(root, secondaryCaptures[i])) secondaryCaptures[i] = null;
      }
      if (isStageDescendant(root, lastPrimaryClick?.button)) lastPrimaryClick = null;
      if (isStageDescendant(root, _hoveredButton)) updateButtonHover(null, x, y);
      if (isStageDescendant(root, mouseCursorTarget)) setMouseCursorTarget(null);
      if (isStageDescendant(root, stageSingleton.focus)) stageSingleton.focus = null;
      for (var [id, contact] of touches) {
        if (!isStageDescendant(root, contact.origin) && !isStageDescendant(root, contact.target)) continue;
        touches.delete(id);
        if (activeTouchDrag?.contact === contact) setActiveTouchDrag(null);
        if (contact.mode === MultitouchInputMode.GESTURE) {
          routeGesture(TouchEvent.TOUCH_END, contact, true);
          continue;
        }
        var target = isStageDescendant(stageSingleton, contact.target) ? contact.target : contact.origin;
        dispatchTouch(TouchEvent.TOUCH_END, contact, true, target);
        try { canvas.releasePointerCapture?.(id); } catch (_) {}
      }
    };
    function secondaryButton(e, isDown) {
      var types = secondaryEvents[e.button];
      if (!types || e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) return;
      if (isDown) lastPrimaryClick = null;
      update(e);
      var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
      var secondary = e.button === 1 ? 'middle' : 'right';
      var hit = secondaryPointerTarget(x, y, secondary);
      if (isDown) {
        secondaryCaptures[e.button] = hit;
        dispatchButtonEvent(hit, types[0], x, y, e);
        return;
      }
      var pressed = secondaryCaptures[e.button];
      secondaryCaptures[e.button] = null;
      dispatchButtonEvent(hit, types[1], x, y, e);
      if (pressed && pressed === hit && secondaryPointerTarget(x, y, secondary) === pressed) dispatchButtonEvent(pressed, types[2], x, y, e);
    }
    var unrelatedPointer = function (e) {
      return e.isPrimary === false || (_buttonPointerId != null && e.pointerId != null && e.pointerId !== _buttonPointerId);
    };
    var onMove = function (e) {
      if (routeProximity(e)) {
        // Pen hover consumed as proximity; tip/eraser contact still routes below.
      } else routeTouch(e, TouchEvent.TOUCH_MOVE, false);
      if (!mapsPointerToMouse(e)) return;
      if (unrelatedPointer(e)) return;
      update(e);
      var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
      dispatchEmbeddedAvm1('move', x, y, e);
      if (activeMouseDrag && !advanceSpriteDrag(activeMouseDrag, x, y)) setActiveMouseDrag(null);
      var hit = hitButton(x, y);
      updateButtonHover(hit, x, y, e, true);
      if (!hit && stageSingleton.hasEventListener(MouseEvent.MOUSE_MOVE) && isBlankPrimaryPoint(x, y)) {
        dispatchBlankPrimary(MouseEvent.MOUSE_MOVE, x, y, e);
      }
    };
    var onDown = function (e) {
      routeTouch(e, TouchEvent.TOUCH_BEGIN, false);
      if (!mapsPointerToMouse(e)) return;
      if (unrelatedPointer(e) || e.button !== 0 || _buttonCapture || _textLinkCapture || stagePrimaryPressed) return;
      update(e);
      // Keyboard Tab/Enter/Space activation needs the stage canvas focused.
      if (typeof canvas.focus === 'function') {
        try {
          if (typeof document === 'undefined' || document.activeElement !== canvas) canvas.focus({ preventScroll: true });
        } catch (_) {
          try { canvas.focus(); } catch (_) {}
        }
      }
      var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
      dispatchEmbeddedAvm1('down', x, y, e);
      var textLink = topmostTextLinkAt(stageSingleton, x, y);
      if (textLink) {
        lastPrimaryClick = null;
        _textLinkCapture = textLink;
        stageSingleton.focus = textLink.field;
        if (e.pointerId != null) _buttonPointerId = e.pointerId;
        if (e.pointerType === 'touch' && e.preventDefault) e.preventDefault();
        try { if (canvas.setPointerCapture && e.pointerId != null) canvas.setPointerCapture(e.pointerId); } catch (_) {}
        return;
      }
      var button = updateButtonHover(hitButton(x, y), x, y, e);
      var authoredTarget = !button && canvasAuthoredTouchPick?.(x, y, false)?.target;
      if (lastPrimaryClick && lastPrimaryClick.button !== (button || authoredTarget || stageSingleton)) lastPrimaryClick = null;
      // The timeline listener handles its own authored hit after this listener.
      if (!button && !authoredTarget) focusCanvasPointerTarget(null);
      if (button) {
        _buttonCapture = button;
        if (e.pointerId != null) _buttonPointerId = e.pointerId;
        focusCanvasPointerTarget(button);
        if (_buttonCapture !== button) return;
        setMovieClipButtonState(button, '_down');
        dispatchButtonEvent(button, MouseEvent.MOUSE_DOWN, x, y, e);
        if (e.pointerType === 'touch' && e.preventDefault) e.preventDefault();
        try { if (_buttonCapture === button && e.pointerId != null) canvas.setPointerCapture?.(e.pointerId); } catch (_) {}
      } else if (isBlankPrimaryPoint(x, y)) {
        stagePrimaryPressed = true;
        if (e.pointerId != null) _buttonPointerId = e.pointerId;
        dispatchBlankPrimary(MouseEvent.MOUSE_DOWN, x, y, e);
      }
    };
    var onUp = function (e, cancelled) {
      routeTouch(e, TouchEvent.TOUCH_END, cancelled);
      if (!cancelled) routeProximity(e);
      if (!mapsPointerToMouse(e)) {
        if (_buttonPointerId == null || e.pointerId !== _buttonPointerId) return;
        cancelled = true;
      }
      if (unrelatedPointer(e) || (!cancelled && e.button !== 0)) return;
      if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) update(e);
      var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
      dispatchEmbeddedAvm1('up', x, y, e, cancelled);
      var pressedLink = _textLinkCapture;
      var pressed = _buttonCapture;
      var pressedStage = stagePrimaryPressed;
      stagePrimaryPressed = false;
      _textLinkCapture = null;
      _buttonCapture = null;
      _buttonPointerId = null;
      Mouse._isDown = false;
      if (cancelled) {
        secondaryCaptures.length = 0;
        lastPrimaryClick = null;
        updateButtonHover(null, x, y, e);
        setMovieClipButtonState(pressed, '_up');
        dispatchButtonEvent(pressed, MouseEvent.MOUSE_UP, x, y, e);
        return;
      }
      if (pressedLink) {
        var linkHit = topmostTextLinkAt(stageSingleton, x, y);
        if (linkHit && linkHit.field === pressedLink.field && linkHit.region.href === pressedLink.region.href && linkHit.region.target === pressedLink.region.target) activateTextLink(linkHit);
        return;
      }
      var hit = updateButtonHover(hitButton(x, y), x, y, e);
      var canvasRelease = !e.target || e.target === canvas;
      var blankRelease = !hit && (pressed || canvasRelease) && isBlankPrimaryPoint(x, y);
      setMovieClipButtonState(pressed, pressed === hit ? '_over' : '_up');
      if (hit) dispatchButtonEvent(hit, MouseEvent.MOUSE_UP, x, y, e);
      else if (blankRelease) dispatchBlankPrimary(MouseEvent.MOUSE_UP, x, y, e);
      if (pressedStage && blankRelease && !hitButton(x, y) &&
          isBlankPrimaryPoint(x, y) && !topmostTextLinkAt(stageSingleton, x, y)) {
        dispatchBlankPrimary(primaryClickType(stageSingleton, e), x, y, e);
      } else if (pressedStage) lastPrimaryClick = null;
      if (pressed && pressed !== hit) dispatchButtonEvent(pressed, MouseEvent.RELEASE_OUTSIDE, x, y, e);
      if (pressed && pressed === hit && hitButton(x, y) === pressed) {
        dispatchButtonEvent(pressed, primaryClickType(pressed, e), x, y, e);
      } else if (pressed || hit) lastPrimaryClick = null;
      if (e.pointerType === 'touch') updateButtonHover(null, x, y, e);
    };
    var onLeave = function (e) {
      if (e.pointerType === 'pen' && Number.isInteger(e.pointerId)) endProximity(e.pointerId, false);
      if (!mapsPointerToMouse(e)) return;
      if (unrelatedPointer(e)) return;
      update(e);
      updateButtonHover(null, stageSingleton.mouseX, stageSingleton.mouseY, e);
    };
    var pointerEvents = typeof window !== 'undefined' && typeof window.PointerEvent === 'function';
    var releaseTarget = typeof window !== 'undefined' && window.addEventListener ? window : canvas;
    // Keep Sprite.startDrag / touch-drag / embedded AVM1 drag updates when the
    // pointer leaves the canvas without Pointer Event capture (or after a scripted startDrag).
    var embeddedAvm1Dragging = function () {
      if (embeddedAvm1PointerCapture?.embed?.isDragging?.()) return true;
      var stack = stageSingleton ? [stageSingleton] : [];
      while (stack.length) {
        var node = stack.pop();
        var embed = node?._swoofTimelineCanvas?._swoofAvm1Embed;
        if (embed?.isDragging?.()) return true;
        var kids = node?._children;
        if (kids) for (var i = 0; i < kids.length; i++) stack.push(kids[i]);
      }
      return false;
    };
    var onWindowDragMove = function (e) {
      if (!activeMouseDrag && !activeTouchDrag && !embeddedAvm1PointerCapture && !embeddedAvm1Dragging()) return;
      if (e.target === canvas) return;
      onMove(e);
    };
    if (pointerEvents) {
      if (canvas.style) canvas.style.touchAction = 'none';
      canvas.addEventListener('pointermove', onMove, true);
      canvas.addEventListener('pointerdown', onDown, true);
      canvas.addEventListener('pointerleave', onLeave, true);
      canvas.addEventListener('lostpointercapture', function (e) {
        if (_buttonPointerId != null || touches.has(e.pointerId)) onUp(e, true);
      }, true);
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('pointermove', onWindowDragMove, true);
        window.addEventListener('pointerup', function (e) { onUp(e, false); }, true);
        window.addEventListener('pointercancel', function (e) { onUp(e, true); }, true);
      } else {
        canvas.addEventListener('pointerup', function (e) { onUp(e, false); }, true);
        canvas.addEventListener('pointercancel', function (e) { onUp(e, true); }, true);
      }
    } else {
      canvas.addEventListener('mousemove', onMove, true);
      canvas.addEventListener('mouseleave', onLeave, true);
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('mousemove', onWindowDragMove, true);
      }
    }
    // Compatibility mouse events report each button during a chord.
    // Pointer Events report pointerdown/up only at the first/last button.
    canvas.addEventListener('mousedown', function (e) {
      if (e.button !== 0) secondaryButton(e, true);
      else if (!pointerEvents || (e.buttons & 6)) onDown(e);
    }, true);
    releaseTarget.addEventListener('mouseup', function (e) {
      if (e.button !== 0) secondaryButton(e, false);
      else if (!pointerEvents || (e.buttons & 6)) onUp(e, false);
    }, true);
    canvas.addEventListener('contextmenu', function (e) {
      if (canvas._swoofAvm1Pointer || !e.preventDefault) return;
      update(e);
      var mouseTarget = e.button === 2 ? topmostPointerTarget(stageSingleton, stageSingleton.mouseX, stageSingleton.mouseY, true) : stageSingleton.focus;
      var target = mouseTarget || global.__swoof?.main || stageSingleton;
      for (var owner = target; owner; owner = owner.parent) {
        if (owner.contextMenu instanceof ContextMenu && openContextMenu(canvas, e, owner.contextMenu, owner, target, false)) return;
      }
      if (e.button !== 2) return;
      var hit = secondaryPointerTarget(stageSingleton.mouseX, stageSingleton.mouseY, 'right');
      if (hit && (hit.willTrigger(MouseEvent.RIGHT_CLICK) || hit.willTrigger(MouseEvent.RIGHT_MOUSE_DOWN) ||
          hit.willTrigger(MouseEvent.RIGHT_MOUSE_UP))) e.preventDefault();
    }, true);
    canvas.addEventListener('wheel', function (e) {
      var page = e.deltaMode === 2 ? canvas.getBoundingClientRect() : null;
      var vertical = normalizeFlashWheelDelta(e, page?.height || 0, 'y');
      var horizontal = normalizeFlashWheelDelta(e, page?.width || 0, 'x');
      if (!vertical && !horizontal) return;
      update(e);
      var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
      var target = secondaryPointerTarget(x, y, 'wheel');
      if (vertical) {
        dispatchButtonEvent(target, MouseEvent.MOUSE_WHEEL, x, y, e, null, vertical);
        if (canvas._swoofAs3CanvasWheel) canvas._swoofAs3CanvasWheel(e, vertical, x, y);
        else {
          var verticalText = canvasWheelTextAt(x, y);
          if (verticalText && scrollCanvasText(verticalText, vertical)) e.preventDefault?.();
        }
        canvas._swoofAvm1Wheel?.(e, vertical);
        var embeddedWheel = embeddedAvm1Hit(stageSingleton, x, y);
        if (!embeddedWheel && embeddedAvm1PointerCapture) {
          var wheelLocal = localPointOnEmbedNode(embeddedAvm1PointerCapture.node, x, y);
          embeddedWheel = {
            embed: embeddedAvm1PointerCapture.embed,
            x: wheelLocal.x,
            y: wheelLocal.y,
          };
        }
        if (embeddedWheel) embeddedWheel.embed.wheel(embeddedWheel.x, embeddedWheel.y, vertical, e);
      }
      if (horizontal) {
        dispatchButtonEvent(target, MouseEvent.MOUSE_WHEEL_HORIZONTAL, x, y, e, null, horizontal);
        if (canvas._swoofAs3CanvasWheelHorizontal) canvas._swoofAs3CanvasWheelHorizontal(e, horizontal, x, y);
        else {
          var horizontalText = canvasWheelTextAt(x, y);
          if (horizontalText && scrollCanvasTextHorizontal(horizontalText, horizontal)) e.preventDefault?.();
        }
      }
    }, true);
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('blur', function (e) {
        cancelActiveTouches();
        onUp(e || {}, true);
      }, true);
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _bindMouse);
  } else {
    _bindMouse();
  }
}
pointerBridge.childRemoved = function (child) {
  if (isStageDescendant(child, activeTouchDrag?.sprite)) setActiveTouchDrag(null);
  if (isStageDescendant(child, activeMouseDrag?.sprite)) setActiveMouseDrag(null);
  if (embeddedAvm1PointerCapture && isStageDescendant(child, embeddedAvm1PointerCapture.node)) {
    embeddedAvm1PointerCapture = null;
  }
  if (child._swoofTimelineCanvas) {
    if (embeddedAvm1KeyOwner && child._swoofTimelineCanvas._swoofAvm1Embed === embeddedAvm1KeyOwner) {
      embeddedAvm1KeyOwner = null;
    }
    cancelLoadedPointerInput?.(child);
  }
};
pointerBridge.maskContains = function (mask, x, y) {
  return pointerMaskContains(mask, x, y);
};
