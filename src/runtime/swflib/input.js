import { ContextMenu, openContextMenu } from './context-menu.js';
import { DisplayObject, authoredMaskSources, detachedAuthoredMaskBases, displayMaskOwners, displayMasks, isStageDescendant, pointPassesScrollRect, pointPassesScrollRects } from './display.js';
import { GestureEvent, GesturePhase, MouseEvent, PressAndTapGestureEvent, TextEvent, TextFieldType, TouchEvent, TouchEventIntent, TransformGestureEvent } from './events.js';
import { MultitouchInputMode, cancelActiveTouches, mapsPointerToMouse, normalizeFlashWheelDelta, setCancelActiveTouches, touchInputMode } from './filters.js';
import { Point, Rectangle } from './geom.js';
import { Sprite } from './graphics.js';
import { global } from './host.js';
import { pointerBridge } from './pointer-bridge.js';
import { SimpleButton } from './loader.js';
import { Mouse, cursorFlag, focusCanvasPointerTarget, installStage, mouseCursorTarget, setMouseCursorCanvas, setMouseCursorStageWrap, setMouseCursorTarget, setMovieClipButtonState, stageSingleton, updateMouseCursor } from './stage.js';
import { URLRequest, navigateToURL } from './system.js';
import { TextField } from './text-field.js';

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
export var activeCanvasTouches = new Map();
export var activeTouchDrag = null;
export var activeMouseDrag = null;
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
export function setActiveTouchDrag(value) { activeTouchDrag = value; }
export function setActiveMouseDrag(value) { activeMouseDrag = value; }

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
export function createSpriteDrag(sprite, x, y, lockCenter, bounds) {
  var parent = sprite.parent;
  if (!parent || !isStageDescendant(stageSingleton, sprite)) return null;
  var point = parent.globalToLocal(new Point(x, y));
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  return {
    sprite: sprite, parent: parent,
    offsetX: lockCenter ? 0 : sprite.x - point.x,
    offsetY: lockCenter ? 0 : sprite.y - point.y,
    bounds: bounds ? new Rectangle(bounds.x, bounds.y, bounds.width, bounds.height) : null,
  };
}
export function advanceTouchDrag(contact) {
  var drag = activeTouchDrag;
  if (drag?.contact === contact && !advanceSpriteDrag(drag, contact.x, contact.y)) activeTouchDrag = null;
}
export function advanceSpriteDrag(drag, stageX, stageY) {
  if (drag.parent !== drag.sprite.parent || !isStageDescendant(stageSingleton, drag.sprite)) return false;
  var local = drag.parent.globalToLocal(new Point(stageX, stageY));
  if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) return true;
  var x = local.x + drag.offsetX, y = local.y + drag.offsetY;
  var bounds = drag.bounds;
  if (bounds) {
    x = Math.max(bounds.x, Math.min(bounds.right, x));
    y = Math.max(bounds.y, Math.min(bounds.bottom, y));
  }
  drag.sprite.x = x;
  drag.sprite.y = y;
  return true;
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
  if (!(control instanceof Sprite) || control.mouseEnabled === false || control.visible === false) return false;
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
  return false;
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
export function topmostPointerTarget(node, x, y, contextMenu, touch, wheelHit, secondary) {
  if (!node || node.visible === false || !pointerPassesOwnMask(node, x, y)) return null;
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
  if (!contextMenu && canvasAuthoredTarget?.(node)) return wheelHit?.authoredButton === node ? node : null;
  if (wheelHit && node instanceof TextField && node.type === TextFieldType.DYNAMIC && node.multiline &&
      node.selectable !== false && (wheelHit.textContains(node, x, y) ?? node.hitTestPoint(x, y, false))) return node;
  if (contextMenu) {
    var source = authoredMaskSources.get(node);
    if (source && source.contains(node, x, y)) return node;
    if (node instanceof TextField && node.selectable !== false && node.hitTestPoint(x, y, false)) return node;
  }
  if (node instanceof SimpleButton) return buttonHitTest(node, x, y) ? node : null;
  if (node instanceof Sprite && !node._swoofHostTimeline && node.graphics && node.graphics._cmds.length &&
      DisplayObject.prototype.hitTestPoint.call(node, x, y, true)) return node;
  return null;
}
export function dispatchButtonEvent(button, type, x, y, nativeEvent, relatedObject, delta) {
  if (!button) return;
  var point = button.globalToLocal(new Point(x, y));
  var source = nativeEvent || {};
  var bubbles = type !== MouseEvent.ROLL_OVER && type !== MouseEvent.ROLL_OUT;
  var buttonDown = type === MouseEvent.MOUSE_DOWN || type === MouseEvent.MIDDLE_MOUSE_DOWN || type === MouseEvent.RIGHT_MOUSE_DOWN;
  if (type === MouseEvent.MOUSE_MOVE || type === MouseEvent.MOUSE_OVER || type === MouseEvent.MOUSE_OUT ||
      type === MouseEvent.ROLL_OVER || type === MouseEvent.ROLL_OUT || type === MouseEvent.MOUSE_WHEEL) {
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
  for (var current = target; current && current !== stageSingleton && !relatedAncestors.has(current); current = current.parent) {
    dispatchButtonEvent(current, type, x, y, nativeEvent, relatedObject);
  }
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
    function emitTouch(type, contact, picked, related, canceled) {
      var e = contact.event;
      var target = picked.target, local = picked.local;
      var touch = new TouchEvent(type, true, false, e.pointerId, contact.primary,
        local.x, local.y, e.width * contact.scaleX, e.height * contact.scaleY, touchPressure(e), related,
        e.ctrlKey || e.metaKey, e.altKey, e.shiftKey, e.metaKey, e.ctrlKey, e.timeStamp, contact.intent, null, canceled);
      touch._stagePoint = new Point(contact.x, contact.y);
      if (type === TouchEvent.TOUCH_MOVE) touch._touchSamples = collectTouchSamples(contact, touch);
      try { target.dispatchEvent(touch); } catch (_) {}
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
        emitTouch(TouchEvent.TOUCH_ROLL_OUT, contact, leaving, target);
      }
      if (next && contact.target === target) {
        emitTouch(TouchEvent.TOUCH_OVER, contact, next, previous);
        if (contact.target === target) emitTouch(TouchEvent.TOUCH_ROLL_OVER, contact, next, previous);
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
    function routeTouch(e, type, canceled) {
      var pen = e.pointerType === 'pen';
      if ((!pen && e.pointerType !== 'touch') || !Number.isInteger(e.pointerId)) return;
      var contact = touches.get(e.pointerId);
      if (type === TouchEvent.TOUCH_BEGIN) {
        if (touchInputMode === MultitouchInputMode.NONE || contact) return;
        // The W3C button mask distinguishes pen tip (1), barrel (2), and eraser (32).
        if (pen && (touchInputMode !== MultitouchInputMode.TOUCH_POINT || !(e.buttons & 33))) return;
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
        if (activeTouchDrag?.contact === contact) activeTouchDrag = null;
        touches.delete(e.pointerId);
      }
      if (contact.mode === MultitouchInputMode.GESTURE) routeGesture(type, contact, canceled);
      else dispatchTouch(type, contact, canceled);
    }
    setCancelActiveTouches(function () {
      var canceled = Array.from(touches.values());
      touches.clear();
      activeTouchDrag = null;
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
        if (activeTouchDrag?.contact === contact) activeTouchDrag = null;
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
      routeTouch(e, TouchEvent.TOUCH_MOVE, false);
      if (!mapsPointerToMouse(e)) return;
      if (unrelatedPointer(e)) return;
      update(e);
      var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
      if (activeMouseDrag && !advanceSpriteDrag(activeMouseDrag, x, y)) activeMouseDrag = null;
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
      var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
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
      if (!mapsPointerToMouse(e)) {
        if (_buttonPointerId == null || e.pointerId !== _buttonPointerId) return;
        cancelled = true;
      }
      if (unrelatedPointer(e) || (!cancelled && e.button !== 0)) return;
      if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) update(e);
      var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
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
      if (!mapsPointerToMouse(e)) return;
      if (unrelatedPointer(e)) return;
      update(e);
      updateButtonHover(null, stageSingleton.mouseX, stageSingleton.mouseY, e);
    };
    var pointerEvents = typeof window !== 'undefined' && typeof window.PointerEvent === 'function';
    var releaseTarget = typeof window !== 'undefined' && window.addEventListener ? window : canvas;
    if (pointerEvents) {
      if (canvas.style) canvas.style.touchAction = 'none';
      canvas.addEventListener('pointermove', onMove, true);
      canvas.addEventListener('pointerdown', onDown, true);
      canvas.addEventListener('pointerleave', onLeave, true);
      canvas.addEventListener('lostpointercapture', function (e) {
        if (_buttonPointerId != null || touches.has(e.pointerId)) onUp(e, true);
      }, true);
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('pointerup', function (e) { onUp(e, false); }, true);
        window.addEventListener('pointercancel', function (e) { onUp(e, true); }, true);
      } else {
        canvas.addEventListener('pointerup', function (e) { onUp(e, false); }, true);
        canvas.addEventListener('pointercancel', function (e) { onUp(e, true); }, true);
      }
    } else {
      canvas.addEventListener('mousemove', onMove, true);
      canvas.addEventListener('mouseleave', onLeave, true);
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
      if (!Number.isFinite(e.deltaY) || e.deltaY === 0) return;
      update(e);
      var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
      var delta = normalizeFlashWheelDelta(e, e.deltaMode === 2 ? canvas.getBoundingClientRect().height : 0);
      dispatchButtonEvent(secondaryPointerTarget(x, y, 'wheel'), MouseEvent.MOUSE_WHEEL, x, y, e, null, delta);
      canvas._swoofAs3CanvasWheel?.(e, delta, x, y);
      canvas._swoofAvm1Wheel?.(e, delta);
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
  if (child._swoofTimelineCanvas) cancelLoadedPointerInput?.(child);
};
pointerBridge.maskContains = function (mask, x, y) {
  return pointerMaskContains(mask, x, y);
};
Sprite.prototype.startDrag = function (lockCenter, bounds) {
  var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
  var drag = createSpriteDrag(this, x, y, lockCenter, bounds);
  if (!drag) return;
  setActiveMouseDrag(drag);
  if (lockCenter) advanceSpriteDrag(drag, x, y);
};
Sprite.prototype.stopDrag = function () {
  if (activeMouseDrag?.sprite === this) setActiveMouseDrag(null);
};
Sprite.prototype.startTouchDrag = function (id, lockCenter, bounds) {
  var contact = activeCanvasTouches.get(id | 0);
  if (contact?.mode !== MultitouchInputMode.TOUCH_POINT) return;
  var drag = createSpriteDrag(this, contact.x, contact.y, lockCenter, bounds);
  if (!drag) return;
  drag.contact = contact;
  setActiveTouchDrag(drag);
  if (lockCenter) advanceTouchDrag(contact);
};
Sprite.prototype.stopTouchDrag = function (id) {
  if (activeTouchDrag?.sprite === this && activeTouchDrag.contact === activeCanvasTouches.get(id | 0)) {
    setActiveTouchDrag(null);
  }
};
Object.defineProperties(Sprite.prototype, {
  buttonMode: cursorFlag('_buttonMode', false),
  useHandCursor: cursorFlag('_useHandCursor', true),
});

