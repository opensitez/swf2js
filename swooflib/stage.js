import { cursorFlag, setCursorFlagChange } from './cursor-flag.js';
export { cursorFlag };
import { BitmapData } from './bitmap.js';
import { DisplayObjectContainer, childrenBeingRemoved, displayBoundsInTarget, displayObjectMatrix, displayTreePixelBounds, isStageDescendant, mapBounds } from './display.js';
import { Event, FocusEvent, KeyboardEvent, MouseEvent, dispatchStageBroadcast } from './events.js';
import { MouseCursor } from './filters.js';
import { Point } from './geom.js';
import { isSprite } from './marks.js';
import { global } from './host.js';
import { stageRef } from './stage-ref.js';
import { _keyboardButtonCapture, dispatchButtonEvent, dispatchEmbeddedAvm1Key, setKeyboardButtonCapture } from './input.js';
import { LoaderInfo, MovieClip, SimpleButton } from './loader.js';

export var mouseCursorCanvas = null;
export var mouseCursorStageWrap = null;
export function setMouseCursorCanvas(value) { mouseCursorCanvas = value; }
export function setMouseCursorStageWrap(value) { mouseCursorStageWrap = value; }
export var mouseCursorTarget = null;
export var mouseCursorLegacyControl = false;
export var registeredMouseCursors = new Map();
export var mouseCursorAnimation = null;
export class MouseCursorData {
  constructor() {
    this.data = null;
    this.frameRate = 0;
    this.hotSpot = new Point();
  }
}
export function mouseCursorFrameStyle(bitmap, hotSpot) {
  if (!(bitmap instanceof BitmapData) || bitmap._disposed || !bitmap.width || !bitmap.height) {
    throw new TypeError('A mouse cursor frame requires a live BitmapData');
  }
  if (bitmap.width > 32 || bitmap.height > 32) throw new RangeError('Mouse cursor frames are limited to 32 by 32 pixels');
  var image = bitmap._getDisplayImage();
  var url = image?.toDataURL?.('image/png') || image?.currentSrc || image?.src;
  if (!url || url === 'data:,') throw new TypeError('Mouse cursor frame has no browser image');
  var x = Math.max(0, Math.min(bitmap.width - 1, Math.trunc(Number(hotSpot?.x) || 0)));
  var y = Math.max(0, Math.min(bitmap.height - 1, Math.trunc(Number(hotSpot?.y) || 0)));
  return 'url(' + JSON.stringify(url) + ') ' + x + ' ' + y + ', auto';
}
export function syncMouseCursorAnimation(cursor) {
  if (mouseCursorAnimation?.cursor === cursor) return;
  if (mouseCursorAnimation) {
    clearInterval(mouseCursorAnimation.timer);
    mouseCursorAnimation = null;
  }
  if (!cursor || cursor.frames.length < 2 || !(cursor.frameRate > 0)) return;
  var animation = { cursor: cursor, frame: 0 };
  mouseCursorAnimation = animation;
  animation.timer = setInterval(function () {
    if (mouseCursorAnimation !== animation) return;
    animation.frame = (animation.frame + 1) % cursor.frames.length;
    updateMouseCursor();
  }, Math.max(1, 1000 / cursor.frameRate));
}
setCursorFlagChange(function (target) {
  if (target === mouseCursorTarget) updateMouseCursor();
});

export function cssMouseCursor() {
  if (Mouse._hidden) return 'none';
  var custom = registeredMouseCursors.get(Mouse._cursor);
  if (custom) return custom.frames[mouseCursorAnimation?.frame ?? 0];
  switch (Mouse._cursor) {
    case MouseCursor.ARROW: return 'default';
    case MouseCursor.BUTTON: return 'pointer';
    case MouseCursor.HAND: return 'grab';
    case MouseCursor.IBEAM: return 'text';
    default: return Mouse._cursor;
  }
}
export function updateMouseCursor() {
  if (!mouseCursorCanvas?.style) return;
  syncMouseCursorAnimation(Mouse._hidden ? null : registeredMouseCursors.get(Mouse._cursor));
  var cursor = cssMouseCursor();
  if (mouseCursorStageWrap?.style && mouseCursorStageWrap.style.cursor !== cursor) {
    mouseCursorStageWrap.style.cursor = cursor;
  }
  if (cursor === 'auto') {
    var usesHandCursor = mouseCursorLegacyControl
      ? (!mouseCursorTarget || mouseCursorTarget.useHandCursor) && (mouseCursorTarget?.enabled ?? true)
      : mouseCursorTarget?.useHandCursor &&
        (mouseCursorTarget instanceof SimpleButton ? mouseCursorTarget.enabled : mouseCursorTarget.buttonMode);
    if (usesHandCursor) cursor = 'pointer';
  }
  if (mouseCursorCanvas.style.cursor !== cursor) mouseCursorCanvas.style.cursor = cursor;
}
export function setMouseCursorTarget(target, legacyControl = false) {
  mouseCursorTarget = target;
  mouseCursorLegacyControl = legacyControl;
  updateMouseCursor();
}
export var Mouse = {
  _cursor: 'auto',
  _hidden: false,
  _isDown: false,
  get cursor() { return this._cursor; },
  set cursor(v) {
    this._cursor = v || 'auto';
    updateMouseCursor();
  },
  get supportsCursor() {
    return typeof document !== 'undefined' && (global.matchMedia?.('(any-hover: hover)').matches ?? true);
  },
  get supportsNativeCursor() {
    return this.supportsCursor && !!global.CSS?.supports('cursor', 'url("data:image/png;base64,") 0 0, auto');
  },
  registerCursor: function (name, cursor) {
    name = String(name ?? '');
    if (!name || !(cursor instanceof MouseCursorData) || !Array.isArray(cursor.data) || !cursor.data.length) {
      throw new TypeError('Expected a named MouseCursorData with at least one frame');
    }
    var frames = Array.from(cursor.data, function (bitmap) { return mouseCursorFrameStyle(bitmap, cursor.hotSpot); });
    var frameRate = Number(cursor.frameRate);
    registeredMouseCursors.set(name, { frames: frames, frameRate: Number.isFinite(frameRate) ? frameRate : 0 });
    updateMouseCursor();
  },
  unregisterCursor: function (name) {
    name = String(name ?? '');
    if (!registeredMouseCursors.delete(name)) return;
    if (this._cursor === name) this._cursor = MouseCursor.AUTO;
    updateMouseCursor();
  },
  hide: function () {
    this._hidden = true;
    updateMouseCursor();
  },
  show: function () {
    this._hidden = false;
    updateMouseCursor();
  },
};

export var Keyboard = {
  BACKSPACE: 8, TAB: 9, ENTER: 13, SHIFT: 16, CONTROL: 17, ALT: 18, ESCAPE: 27,
  SPACE: 32, PAGE_UP: 33, PAGE_DOWN: 34, END: 35, HOME: 36,
  LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, INSERT: 45, DELETE: 46,
  NUMBER_0: 48, NUMBER_1: 49, NUMBER_2: 50, NUMBER_3: 51, NUMBER_4: 52,
  NUMBER_5: 53, NUMBER_6: 54, NUMBER_7: 55, NUMBER_8: 56, NUMBER_9: 57,
  A: 65, B: 66, C: 67, D: 68, E: 69, F: 70, G: 71, H: 72, I: 73, J: 74,
  K: 75, L: 76, M: 77, N: 78, O: 79, P: 80, Q: 81, R: 82, S: 83, T: 84,
  U: 85, V: 86, W: 87, X: 88, Y: 89, Z: 90,
  F1: 112, F2: 113, F3: 114, F4: 115, F5: 116, F6: 117,
  F7: 118, F8: 119, F9: 120, F10: 121, F11: 122, F12: 123,
  NUMPAD_0: 96, NUMPAD_1: 97, NUMPAD_2: 98, NUMPAD_3: 99, NUMPAD_4: 100,
  NUMPAD_5: 101, NUMPAD_6: 102, NUMPAD_7: 103, NUMPAD_8: 104, NUMPAD_9: 105,
  NUMPAD_MULTIPLY: 106, NUMPAD_ADD: 107, NUMPAD_SUBTRACT: 109, NUMPAD_DECIMAL: 110, NUMPAD_DIVIDE: 111,
  SEMICOLON: 186, EQUAL: 187, COMMA: 188, MINUS: 189, PERIOD: 190, SLASH: 191,
  BACKQUOTE: 192, LEFTBRACKET: 219, BACKSLASH: 220, RIGHTBRACKET: 221, QUOTE: 222,
  capsLock: false, numLock: false,
};
export var keyboardDown = Object.create(null);
export var keyboardLastCode = 0;
export var keyboardLastChar = 0;
export var Key = {
  _down: keyboardDown,
  _last: 0,
  isDown: function (code) { return !!keyboardDown[code | 0]; },
  isToggled: function (code) {
    code = code | 0;
    return !!((code === 20 && Keyboard.capsLock) || (code === 144 && Keyboard.numLock));
  },
  getCode: function () { return keyboardLastCode; },
  getAscii: function () { return keyboardLastChar; },
  BACKSPACE: Keyboard.BACKSPACE, END: Keyboard.END, HOME: Keyboard.HOME,
  CAPSLOCK: 20, SPACE: 32, ENTER: 13, UP: 38, DOWN: 40, LEFT: 37, RIGHT: 39,
};
export var namedKeyboardCodes = Object.assign(Object.create(null), {
  CapsLock: Key.CAPSLOCK, NumLock: 144,
  Backspace: Keyboard.BACKSPACE, Tab: Keyboard.TAB, Enter: Keyboard.ENTER, NumpadEnter: Keyboard.ENTER,
  Shift: Keyboard.SHIFT, ShiftLeft: Keyboard.SHIFT, ShiftRight: Keyboard.SHIFT,
  Control: Keyboard.CONTROL, ControlLeft: Keyboard.CONTROL, ControlRight: Keyboard.CONTROL,
  Alt: Keyboard.ALT, AltLeft: Keyboard.ALT, AltRight: Keyboard.ALT,
  Escape: Keyboard.ESCAPE, Esc: Keyboard.ESCAPE,
  ' ': Keyboard.SPACE, Space: Keyboard.SPACE, Spacebar: Keyboard.SPACE,
  PageUp: Keyboard.PAGE_UP, PageDown: Keyboard.PAGE_DOWN, End: Keyboard.END, Home: Keyboard.HOME,
  ArrowLeft: Keyboard.LEFT, ArrowUp: Keyboard.UP, ArrowRight: Keyboard.RIGHT, ArrowDown: Keyboard.DOWN,
  Insert: Keyboard.INSERT, Delete: Keyboard.DELETE,
  F1: Keyboard.F1, F2: Keyboard.F2, F3: Keyboard.F3, F4: Keyboard.F4, F5: Keyboard.F5, F6: Keyboard.F6,
  F7: Keyboard.F7, F8: Keyboard.F8, F9: Keyboard.F9, F10: Keyboard.F10, F11: Keyboard.F11, F12: Keyboard.F12,
  NumpadMultiply: Keyboard.NUMPAD_MULTIPLY, NumpadAdd: Keyboard.NUMPAD_ADD,
  NumpadSubtract: Keyboard.NUMPAD_SUBTRACT, NumpadDecimal: Keyboard.NUMPAD_DECIMAL,
  NumpadDivide: Keyboard.NUMPAD_DIVIDE,
  Semicolon: Keyboard.SEMICOLON, Equal: Keyboard.EQUAL, Comma: Keyboard.COMMA, Minus: Keyboard.MINUS,
  Period: Keyboard.PERIOD, Slash: Keyboard.SLASH, Backquote: Keyboard.BACKQUOTE,
  BracketLeft: Keyboard.LEFTBRACKET, Backslash: Keyboard.BACKSLASH,
  BracketRight: Keyboard.RIGHTBRACKET, Quote: Keyboard.QUOTE,
});
export function keyboardCode(e) {
  if (!e) return 0;
  var legacy = e.keyCode | 0;
  if (legacy <= 0) legacy = e.which | 0;
  if (legacy > 0) return legacy;
  var key = typeof e.key === 'string' ? e.key : '';
  // This keeps the layout's letter for Key.getCode while allowing shifted
  // punctuation to fall back to its physical key.
  if (/^[a-z]$/i.test(key)) return key.toUpperCase().charCodeAt(0);
  var code = typeof e.code === 'string' ? e.code : '';
  var named = namedKeyboardCodes[key] || namedKeyboardCodes[code];
  if (named) return named;
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  if (/^Numpad[0-9]$/.test(code)) return Keyboard.NUMPAD_0 + Number(code[6]);
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  return key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
}
export function keyboardCharCode(e) {
  if (!e) return 0;
  if (e.charCode) return e.charCode | 0;
  if (e.key === 'Space' || e.key === 'Spacebar') return Keyboard.SPACE;
  return typeof e.key === 'string' && e.key.length === 1 ? e.key.charCodeAt(0) : 0;
}
export function updateKeyboardLocks(e) {
  if (typeof e.getModifierState !== 'function') return;
  Keyboard.capsLock = !!e.getModifierState('CapsLock');
  Keyboard.numLock = !!e.getModifierState('NumLock');
}
export function clearKeyboardState() {
  Object.keys(keyboardDown).forEach(function (code) { delete keyboardDown[code]; });
  releaseKeyboardButton(false);
}
export function releaseKeyboardButton(activate, nativeEvent) {
  var capture = _keyboardButtonCapture;
  if (!capture) return;
  setKeyboardButtonCapture(null);
  var button = capture.button, x = stageSingleton.mouseX, y = stageSingleton.mouseY;
  setMovieClipButtonState(button, mouseCursorTarget === button ? '_over' : '_up');
  dispatchButtonEvent(button, MouseEvent.MOUSE_UP, x, y, nativeEvent);
  if (activate && buttonIsKeyboardTarget(button)) dispatchButtonEvent(button, MouseEvent.CLICK, x, y, nativeEvent);
}
export function setMovieClipButtonState(clip, label) {
  if (clip instanceof MovieClip && clip.buttonMode && clip.enabled !== false) {
    clip._swoofLocalTimeline?.gotoButtonState?.(label);
  }
}
export function buttonIsKeyboardTarget(button) {
  var buttonMode = button instanceof SimpleButton || isSprite(button) && button.buttonMode;
  if (!buttonMode || button.enabled === false || keyboardFocusTarget() !== button) return false;
  for (var node = button; node; node = node.parent) {
    if (node.visible === false) return false;
  }
  return true;
}
// One capture listener feeds both AVM1 Key and AS3 stage keyboard events.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  Key._swoofBound = true;
  window.addEventListener('keydown', function (e) {
    var code = keyboardCode(e), charCode = keyboardCharCode(e);
    updateKeyboardLocks(e);
    keyboardDown[code] = true;
    keyboardLastCode = Key._last = code;
    keyboardLastChar = charCode;
    var event = new KeyboardEvent(KeyboardEvent.KEY_DOWN, true, false, charCode, code);
    event.ctrlKey = !!e.ctrlKey; event.altKey = !!e.altKey; event.shiftKey = !!e.shiftKey;
    event.keyLocation = e.location | 0;
    var target = keyboardFocusTarget();
    try { target?.dispatchEvent(event); } catch (_) {}
    if (code === 9) advanceStageFocus(!!e.shiftKey, e);
    dispatchEmbeddedAvm1Key('keyDown', e);
    if ((code === Keyboard.ENTER || code === Keyboard.SPACE) && buttonIsKeyboardTarget(target)) {
      if (!_keyboardButtonCapture && !e.repeat && !e.defaultPrevented) {
        setKeyboardButtonCapture({ button: target, code: code });
        setMovieClipButtonState(target, '_down');
        dispatchButtonEvent(target, MouseEvent.MOUSE_DOWN, stageSingleton.mouseX, stageSingleton.mouseY, e);
      }
      if (e.preventDefault) e.preventDefault();
    }
  }, true);
  window.addEventListener('keyup', function (e) {
    var code = keyboardCode(e), charCode = keyboardCharCode(e);
    updateKeyboardLocks(e);
    keyboardDown[code] = false;
    keyboardLastCode = Key._last = code;
    keyboardLastChar = charCode;
    var event = new KeyboardEvent(KeyboardEvent.KEY_UP, true, false, charCode, code);
    event.ctrlKey = !!e.ctrlKey; event.altKey = !!e.altKey; event.shiftKey = !!e.shiftKey;
    event.keyLocation = e.location | 0;
    var target = keyboardFocusTarget();
    try { target?.dispatchEvent(event); } catch (_) {}
    dispatchEmbeddedAvm1Key('keyUp', e);
    if (_keyboardButtonCapture && code === _keyboardButtonCapture.code) {
      releaseKeyboardButton(!e.defaultPrevented, e);
      if (e.preventDefault) e.preventDefault();
    }
  }, true);
  window.addEventListener('blur', clearKeyboardState, true);
}

export class StageClass extends DisplayObjectContainer {
  constructor() {
    super();
    this._swoofIsStage = true;
    this.name = 'stage';
    this.stage = this;
    this.root = this;
    this.frameRate = 30;
    this.stageWidth = 0;
    this.stageHeight = 0;
    this._scaleMode = 'showAll';
    this._align = '';
    this.quality = 'high';
    this.showMenu = false;
    this.stageFocusRect = true;
    this.loaderInfo = new LoaderInfo();
  }

  invalidate() { stageRenderPending = true; }
}
Object.defineProperty(StageClass.prototype, 'focus', {
  get: function () { return this._focus || null; },
  set: function (target) {
    if (target === this._focus) return;
    if (target != null && !isStageDescendant(this, target)) throw new Error('Focus target must be on the stage.');
    for (var ancestor = target; ancestor; ancestor = ancestor.parent) {
      if (childrenBeingRemoved.has(ancestor)) return;
    }
    var previous = this._focus || null;
    this._focus = target || null;
    if (this === stageSingleton && _keyboardButtonCapture && _keyboardButtonCapture.button !== target) {
      releaseKeyboardButton(false);
    }
    if (!this._focus && previous && previous._swoofOverlayElement &&
        typeof previous._swoofOverlayElement.blur === 'function') {
      try { previous._swoofOverlayElement.blur(); } catch (_) {}
    }
    var next = this._focus;
    if (previous && typeof previous.dispatchEvent === 'function') previous.dispatchEvent(new FocusEvent(FocusEvent.FOCUS_OUT, true, false, next));
    if (this._focus !== next) return;
    if (this._focus && typeof this._focus.dispatchEvent === 'function') this._focus.dispatchEvent(new FocusEvent(FocusEvent.FOCUS_IN, true, false, previous));
    if (this._focus && this._focus._swoofOverlayElement && typeof this._focus._swoofOverlayElement.focus === 'function') {
      try { this._focus._swoofOverlayElement.focus(); } catch (_) {}
    } else if (this._focus && typeof document !== 'undefined') {
      var canvas = document.getElementById && document.getElementById('stage');
      if (canvas && typeof canvas.focus === 'function') { try { canvas.focus(); } catch (_) {} }
    }
  },
});


export function stageTabOrder(stage) {
  var order = [], sequence = 0;
  function visit(node) {
    if (node?.tabChildren === false) return;
    var kids = node && node._children;
    if (!kids) return;
    for (var i = 0; i < kids.length; i++) {
      var child = kids[i];
      if (!child || child.visible === false || child.enabled === false) continue;
      if (child.tabEnabled && child.mouseEnabled !== false) {
        order.push({ target: child, tabIndex: child.tabIndex | 0, sequence: sequence++ });
      }
      visit(child);
    }
  }
  visit(stage);
  if (order.some(function (entry) { return entry.tabIndex >= 0; })) {
    order = order.filter(function (entry) { return entry.tabIndex >= 0; });
    order.sort(function (a, b) { return a.tabIndex - b.tabIndex || a.sequence - b.sequence; });
  } else {
    var used = new Set();
    for (var entry of order) {
      var target = entry.target;
      var bounds = displayTreePixelBounds(target);
      var hitState = target instanceof SimpleButton && target.hitTestState;
      if (hitState) {
        var stateBounds = displayBoundsInTarget(hitState, hitState, true);
        if (stateBounds.width || stateBounds.height) {
          var matrix = displayObjectMatrix(hitState);
          bounds = mapBounds(stateBounds, function (point) {
            return target.localToGlobal(matrix.transformPoint(point));
          });
        }
      }
      // Flash ranks the top-left corner of the focus bounds in twips.
      entry.position = bounds ? Math.round(bounds.x * 20) + 6 * Math.round(bounds.y * 20) : Infinity;
    }
    order.sort(function (a, b) { return a.position - b.position || a.sequence - b.sequence; });
    order = order.filter(function (entry) {
      if (!Number.isFinite(entry.position)) return true;
      if (used.has(entry.position)) return false;
      used.add(entry.position);
      return true;
    });
  }
  return order.map(function (entry) { return entry.target; });
}
Object.defineProperty(StageClass.prototype, 'width', {
  get: function () { return this.stageWidth; },
  set: function (v) { this.stageWidth = Math.max(0, +v || 0); },
});
Object.defineProperty(StageClass.prototype, 'height', {
  get: function () { return this.stageHeight; },
  set: function (v) { this.stageHeight = Math.max(0, +v || 0); },
});

export var stageRenderPending = false, dispatchingStageRender = false;
export function dispatchPendingStageRender() {
  if (!stageRenderPending || dispatchingStageRender) return;
  stageRenderPending = false;
  dispatchingStageRender = true;
  try { dispatchStageBroadcast(Event.RENDER); }
  finally { dispatchingStageRender = false; }
}

export var stageSingleton = null;
export function installStage() {
  if (stageSingleton) return stageSingleton;
  stageSingleton = new StageClass();
  stageRef.current = stageSingleton;
  stageSingleton._mouseX = 0;
  stageSingleton._mouseY = 0;
  Object.defineProperty(stageSingleton, 'mouseX', {
    get: function () { return this._mouseX; },
    configurable: true,
  });
  Object.defineProperty(stageSingleton, 'mouseY', {
    get: function () { return this._mouseY; },
    configurable: true,
  });
  try { global.stage = stageSingleton; } catch (_) {}
  return stageSingleton;
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  var stagePage = typeof document !== 'undefined' ? document : null;
  var stageWindowFocused = stagePage?.hasFocus?.() ?? true;
  var stageWindowActive = stageWindowFocused && !stagePage?.hidden;
  function updateStageActivation() {
    installStage();
    var active = stageWindowFocused && !stagePage?.hidden;
    if (active === stageWindowActive) return;
    stageWindowActive = active;
    dispatchStageBroadcast(active ? Event.ACTIVATE : Event.DEACTIVATE);
  }
  window.addEventListener('focus', function () {
    stageWindowFocused = true;
    updateStageActivation();
  });
  window.addEventListener('blur', function () {
    stageWindowFocused = false;
    updateStageActivation();
  });
  stagePage?.addEventListener?.('visibilitychange', updateStageActivation);
}
export function keyboardFocusTarget() {
  var active = typeof document !== 'undefined' ? document.activeElement : null;
  var overlayTarget = active && active._swoofTextField;
  if (overlayTarget && typeof overlayTarget.dispatchEvent === 'function') {
    return overlayTarget.mouseEnabled === false ? stageSingleton : overlayTarget;
  }
  var focused = stageSingleton?.focus;
  if (focused && isStageDescendant(stageSingleton, focused)) {
    // Flash: mouseEnabled=false blocks mouse and keyboard delivery on that object.
    return focused.mouseEnabled === false ? stageSingleton : focused;
  }
  if (focused) stageSingleton.focus = null;
  return stageSingleton;
}
export function advanceStageFocus(reverse, nativeEvent) {
  var order = stageTabOrder(stageSingleton);
  if (!order.length) return;
  var previous = stageSingleton.focus;
  var index = order.indexOf(previous);
  var nextIndex = index < 0 ? (reverse ? order.length - 1 : 0)
    : (index + (reverse ? -1 : 1) + order.length) % order.length;
  var next = order[nextIndex];
  var event = new FocusEvent(FocusEvent.KEY_FOCUS_CHANGE, true, true, next, reverse, 9);
  try { (previous || stageSingleton).dispatchEvent(event); } catch (_) {}
  if (!event.defaultPrevented) stageSingleton.focus = next;
  if (nativeEvent && nativeEvent.preventDefault) nativeEvent.preventDefault();
}
export function allowStageMouseFocusChange(target) {
  var previous = stageSingleton.focus;
  if (previous === target) return true;
  var focusEvent = new FocusEvent(FocusEvent.MOUSE_FOCUS_CHANGE, true, true, target);
  try { (previous || stageSingleton).dispatchEvent(focusEvent); } catch (_) {}
  return !focusEvent.defaultPrevented;
}
export function focusCanvasPointerTarget(target) {
  var previous = stageSingleton.focus;
  target = target && target !== stageSingleton && isStageDescendant(stageSingleton, target) ? target : null;
  if (previous === target || (!target && !previous?.tabEnabled)) return;
  if (allowStageMouseFocusChange(target)) {
    stageSingleton.focus = target?.tabEnabled && isStageDescendant(stageSingleton, target) ? target : null;
  }
}
