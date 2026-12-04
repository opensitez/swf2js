import { ByteArray, Endian } from './bytearray.js';
import { Point } from './geom.js';
import { isDisplayObject } from './marks.js';

// ---- events ----
export class Event {
  static CAPTURING_PHASE = 1;
  static AT_TARGET = 2;
  static BUBBLING_PHASE = 3;
  static ENTER_FRAME = 'enterFrame';
  static ADDED = 'added';
  static ADDED_TO_STAGE = 'addedToStage';
  static REMOVED = 'removed';
  static REMOVED_FROM_STAGE = 'removedFromStage';
  static FRAME_CONSTRUCTED = 'frameConstructed';
  static EXIT_FRAME = 'exitFrame';
  static RENDER = 'render';
  static COMPLETE = 'complete';
  static INIT = 'init';
  static RESIZE = 'resize';
  static IO_ERROR = 'ioError';
  static OPEN = 'open';
  static ID3 = 'id3';
  static SOUND_COMPLETE = 'soundComplete';
  static CHANGE = 'change';
  static SCROLL = 'scroll';
  static TAB_CHILDREN_CHANGE = 'tabChildrenChange';
  static TAB_ENABLED_CHANGE = 'tabEnabledChange';
  static TAB_INDEX_CHANGE = 'tabIndexChange';
  static SELECT = 'select';
  static CANCEL = 'cancel';
  static CLOSE = 'close';
  static ACTIVATE = 'activate';
  static DEACTIVATE = 'deactivate';
  static FULLSCREEN = 'fullScreen';
  static MOUSE_LEAVE = 'mouseLeave';

  constructor(type, bubbles, cancelable) {
    this.type = type;
    this.bubbles = !!bubbles;
    this.cancelable = !!cancelable;
    this._eventTarget = null;
    this._eventCurrentTarget = null;
    this._eventPhase = 0;
    this.defaultPrevented = false;
    this._propagationStopped = false;
    this._immediatePropagationStopped = false;
  }

  get target() { return this._eventTarget; }
  get currentTarget() { return this._eventCurrentTarget; }
  get eventPhase() { return this._eventPhase; }

  clone() { return new Event(this.type, this.bubbles, this.cancelable); }
  stopPropagation() { this._propagationStopped = true; }
  stopImmediatePropagation() {
    this._immediatePropagationStopped = true;
    this._propagationStopped = true;
  }
  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }
  isDefaultPrevented() { return !!this.defaultPrevented; }
}

export class TextEvent extends Event {
  static LINK = 'link';
  static TEXT_INPUT = 'textInput';
  constructor(type, bubbles, cancelable, text) {
    super(type || TextEvent.LINK, bubbles, cancelable);
    this.text = text == null ? '' : String(text);
  }
  clone() { return new TextEvent(this.type, this.bubbles, this.cancelable, this.text); }
}

export class DataEvent extends TextEvent {
  static DATA = 'data';
  static UPLOAD_COMPLETE_DATA = 'uploadCompleteData';
  constructor(type, bubbles = false, cancelable = false, data = '') {
    super(type, bubbles, cancelable, data);
  }
  get data() { return this.text; }
  set data(value) { this.text = value; }
  clone() { return new DataEvent(this.type, this.bubbles, this.cancelable, this.data); }
}

export class IOErrorEvent extends Event {
  static IO_ERROR = 'ioError';
  constructor(type, bubbles, cancelable, text, id) {
    super(type || Event.IO_ERROR, bubbles, cancelable);
    this.text = text || '';
    this.errorID = id | 0;
  }
  clone() { return new IOErrorEvent(this.type, this.bubbles, this.cancelable, this.text, this.errorID); }
}

export class ProgressEvent extends Event {
  static PROGRESS = 'progress';
  static SOCKET_DATA = 'socketData';
  constructor(type, bubbles, cancelable, bytesLoaded, bytesTotal) {
    super(type || ProgressEvent.PROGRESS, bubbles, cancelable);
    this.bytesLoaded = +bytesLoaded || 0;
    this.bytesTotal = +bytesTotal || 0;
  }
  clone() {
    return new ProgressEvent(this.type, this.bubbles, this.cancelable, this.bytesLoaded, this.bytesTotal);
  }
}

export class HTTPStatusEvent extends Event {
  static HTTP_STATUS = 'httpStatus';
  static HTTP_RESPONSE_STATUS = 'httpResponseStatus';
  constructor(type, bubbles, cancelable, status, responseURL, responseHeaders, redirected) {
    super(type || HTTPStatusEvent.HTTP_STATUS, bubbles, cancelable);
    this.status = status | 0;
    this.responseURL = responseURL || '';
    this.responseHeaders = responseHeaders || [];
    this.redirected = !!redirected;
  }
  clone() {
    return new HTTPStatusEvent(this.type, this.bubbles, this.cancelable, this.status, this.responseURL, this.responseHeaders, this.redirected);
  }
}

export class StatusEvent extends Event {
  static STATUS = 'status';
  constructor(type, bubbles, cancelable, code, level) {
    super(type || StatusEvent.STATUS, bubbles, cancelable);
    this.code = code == null ? '' : String(code);
    this.level = level == null ? '' : String(level);
  }
  clone() { return new StatusEvent(this.type, this.bubbles, this.cancelable, this.code, this.level); }
}

export class AsyncErrorEvent extends Event {
  static ASYNC_ERROR = 'asyncError';
  constructor(type, bubbles, cancelable, text, error) {
    super(type || AsyncErrorEvent.ASYNC_ERROR, bubbles, cancelable);
    this.text = text == null ? '' : String(text);
    this.error = error;
  }
  clone() { return new AsyncErrorEvent(this.type, this.bubbles, this.cancelable, this.text, this.error); }
}

export class TimerEvent extends Event {
  static TIMER = 'timer';
  static TIMER_COMPLETE = 'timerComplete';
  constructor(type, bubbles, cancelable) {
    super(type || TimerEvent.TIMER, bubbles, cancelable);
  }
}

export class SecurityErrorEvent extends Event {
  static SECURITY_ERROR = 'securityError';
  constructor(type, bubbles, cancelable, text, id) {
    super(type || SecurityErrorEvent.SECURITY_ERROR, bubbles, cancelable);
    this.text = text || '';
    this.errorID = id | 0;
  }
}

export class KeyboardEvent extends Event {
  static KEY_DOWN = 'keyDown';
  static KEY_UP = 'keyUp';
  constructor(type, bubbles, cancelable, charCode, keyCode, keyLocation, ctrlKey, altKey, shiftKey, controlKey, commandKey) {
    super(type || KeyboardEvent.KEY_DOWN, bubbles, cancelable);
    this.charCode = charCode >>> 0;
    this.keyCode = keyCode >>> 0;
    this.keyLocation = keyLocation >>> 0;
    this.ctrlKey = !!ctrlKey;
    this.altKey = !!altKey;
    this.shiftKey = !!shiftKey;
    this.controlKey = !!controlKey;
    this.commandKey = !!commandKey;
  }
  clone() {
    return new KeyboardEvent(this.type, this.bubbles, this.cancelable, this.charCode, this.keyCode,
      this.keyLocation, this.ctrlKey, this.altKey, this.shiftKey, this.controlKey, this.commandKey);
  }
}

export class FocusEvent extends Event {
  static FOCUS_IN = 'focusIn';
  static FOCUS_OUT = 'focusOut';
  static KEY_FOCUS_CHANGE = 'keyFocusChange';
  static MOUSE_FOCUS_CHANGE = 'mouseFocusChange';
  constructor(type, bubbles, cancelable, relatedObject, shiftKey, keyCode) {
    super(type || FocusEvent.FOCUS_IN, bubbles, cancelable);
    this.relatedObject = relatedObject || null;
    this.shiftKey = !!shiftKey;
    this.keyCode = keyCode | 0;
  }
}

export class ContextMenuEvent extends Event {
  static MENU_SELECT = 'menuSelect';
  static MENU_ITEM_SELECT = 'menuItemSelect';
  constructor(type, bubbles, cancelable, mouseTarget, contextMenuOwner) {
    super(type, bubbles, cancelable);
    this.mouseTarget = mouseTarget || null;
    this.contextMenuOwner = contextMenuOwner || null;
  }
  clone() {
    return new ContextMenuEvent(this.type, this.bubbles, this.cancelable, this.mouseTarget, this.contextMenuOwner);
  }
}

export class StageScaleMode {
  static SHOW_ALL = 'showAll';
  static NO_SCALE = 'noScale';
  static EXACT_FIT = 'exactFit';
  static NO_BORDER = 'noBorder';
}
export class StageAlign {
  static TOP = 'T';
  static BOTTOM = 'B';
  static LEFT = 'L';
  static RIGHT = 'R';
  static TOP_LEFT = 'TL';
  static TOP_RIGHT = 'TR';
  static BOTTOM_LEFT = 'BL';
  static BOTTOM_RIGHT = 'BR';
}
export class StageQuality {
  static LOW = 'low';
  static MEDIUM = 'medium';
  static HIGH = 'high';
  static BEST = 'best';
}
export class TextFieldType {
  static DYNAMIC = 'dynamic';
  static INPUT = 'input';
}
export class TextFieldAutoSize {
  static NONE = 'none';
  static LEFT = 'left';
  static CENTER = 'center';
  static RIGHT = 'right';
}
export class AntiAliasType {
  static NORMAL = 'normal';
  static ADVANCED = 'advanced';
}
export class GridFitType {
  static NONE = 'none';
  static PIXEL = 'pixel';
  static SUBPIXEL = 'subpixel';
}
export var csmGridFitTypes = [GridFitType.NONE, GridFitType.PIXEL, GridFitType.SUBPIXEL];
export class BlendMode {
  static NORMAL = 'normal';
  static LAYER = 'layer';
  static MULTIPLY = 'multiply';
  static SCREEN = 'screen';
  static LIGHTEN = 'lighten';
  static DARKEN = 'darken';
  static ADD = 'add';
  static SUBTRACT = 'subtract';
  static DIFFERENCE = 'difference';
  static INVERT = 'invert';
  static OVERLAY = 'overlay';
  static HARDLIGHT = 'hardlight';
}

export class EventDispatcher {
  constructor() { this._listeners = Object.create(null); }

  addEventListener(type, fn, useCapture, priority, useWeakReference) {
    if (typeof fn !== 'function') return;
    if (!this._listeners[type]) this._listeners[type] = [];
    var list = this._listeners[type];
    pruneEventListeners(list);
    useCapture = !!useCapture;
    for (var i = 0; i < list.length; i++) {
      if (getEventListener(list[i]) === fn && list[i].useCapture === useCapture) return;
    }
    var weak = !!useWeakReference && typeof WeakRef === 'function';
    var listenerPriority = priority == null ? 0 : Number(priority) | 0;
    var item = weak
      ? { ref: new WeakRef(fn), weak: true, useCapture: useCapture, priority: listenerPriority, order: EventDispatcher._listenerOrder++ }
      : { fn: fn, useCapture: useCapture, priority: listenerPriority, order: EventDispatcher._listenerOrder++ };
    list.push(item);
    list.sort(function (a, b) { return b.priority - a.priority || a.order - b.order; });
    if (isFrameBroadcast(type) && !useCapture && isDisplayObject(this) && !enterFrameSubscriptions.has(this)) {
      var receiver = weakFrameReceivers ? new WeakRef(this) : this;
      enterFrameReceivers.add(receiver);
      enterFrameSubscriptions.set(this, receiver);
    }
    // Flash activate/deactivate/render broadcast to every EventDispatcher with a
    // non-capturing listener, including objects that are not on the display list.
    if (isStageBroadcast(type) && !useCapture && !stageBroadcastSubscriptions.has(this)) {
      var stageReceiver = weakFrameReceivers ? new WeakRef(this) : this;
      stageBroadcastReceivers.add(stageReceiver);
      stageBroadcastSubscriptions.set(this, stageReceiver);
    }
  }

  removeEventListener(type, fn, useCapture) {
    var list = this._listeners[type];
    if (!list) return;
    useCapture = !!useCapture;
    for (var i = list.length - 1; i >= 0; i--) {
      if (!getEventListener(list[i]) || (getEventListener(list[i]) === fn && list[i].useCapture === useCapture)) list.splice(i, 1);
    }
    if (isFrameBroadcast(type) && !hasFrameBroadcast(this)) unregisterEnterFrameReceiver(this);
    if (isStageBroadcast(type) && !hasStageBroadcast(this)) unregisterStageBroadcastReceiver(this);
  }

  dispatchEvent(e) {
    if (!e || !e.type) return true;
    if ((e instanceof Event ? e._eventTarget : e.target) && typeof e.clone === 'function') e = e.clone();
    var nativeEvent = e instanceof Event;
    if (nativeEvent) e._eventTarget = this;
    else e.target = this;
    function setCurrentTarget(target, phase) {
      if (nativeEvent) {
        e._eventCurrentTarget = target;
        e._eventPhase = phase;
      } else {
        e.currentTarget = target;
        e.eventPhase = phase;
      }
    }
    e._propagationStopped = false;
    e._immediatePropagationStopped = false;
    var path = [];
    var direct = directFrameEvents.has(e);
    var node = direct ? null : this.parent;
    while (node) { path.push(node); node = node.parent; }

    function invoke(target, capture, phase) {
      setCurrentTarget(target, phase);
      e._immediatePropagationStopped = false;
      var list = target && target._listeners && target._listeners[e.type];
      if (!list) return;
      // Copy in case a listener adds/removes listeners during dispatch.
      list = list.slice();
      for (var i = 0; i < list.length; i++) {
        if (list[i].useCapture !== capture) continue;
        var fn = getEventListener(list[i]);
        if (!fn) continue;
        try { fn.call(target, e); } catch (_) {}
        if (e._immediatePropagationStopped) break;
      }
    }

    for (var p = path.length - 1; p >= 0 && !e._propagationStopped; p--) {
      invoke(path[p], true, Event.CAPTURING_PHASE);
    }
    if (!e._propagationStopped) {
      if (!direct) invoke(this, true, Event.AT_TARGET);
      if (!e._immediatePropagationStopped) invoke(this, false, Event.AT_TARGET);
    }
    if (e.bubbles && !e._propagationStopped) {
      for (var b = 0; b < path.length && !e._propagationStopped; b++) {
        invoke(path[b], false, Event.BUBBLING_PHASE);
      }
    }
    setCurrentTarget(null, 0);
    return !e.defaultPrevented;
  }

  hasEventListener(type) {
    var list = this._listeners[type];
    if (!list) return false;
    pruneEventListeners(list);
    return list.length > 0;
  }

  willTrigger(type) {
    var node = this;
    while (node) {
      if (typeof node.hasEventListener === 'function' && node.hasEventListener(type)) return true;
      node = node.parent || null;
    }
    return false;
  }
}
EventDispatcher._listenerOrder = 0;
export var enterFrameReceivers = new Set();
export var enterFrameSubscriptions = new WeakMap();
export var stageBroadcastReceivers = new Set();
export var stageBroadcastSubscriptions = new WeakMap();
export var directFrameEvents = new WeakSet();
export var weakFrameReceivers = typeof WeakRef === 'function';
export function unregisterEnterFrameReceiver(target) {
  enterFrameReceivers.delete(enterFrameSubscriptions.get(target));
  enterFrameSubscriptions.delete(target);
}
export function unregisterStageBroadcastReceiver(target) {
  stageBroadcastReceivers.delete(stageBroadcastSubscriptions.get(target));
  stageBroadcastSubscriptions.delete(target);
}
export function hasDirectFrameListener(target, type) {
  return target._listeners?.[type]?.some(function (listener) {
    return !listener.useCapture && getEventListener(listener);
  });
}
export function isFrameBroadcast(type) {
  return type === Event.ENTER_FRAME || type === Event.FRAME_CONSTRUCTED || type === Event.EXIT_FRAME;
}
export function isStageBroadcast(type) {
  return type === Event.ACTIVATE || type === Event.DEACTIVATE || type === Event.RENDER;
}
export function hasFrameBroadcast(target) {
  return hasDirectFrameListener(target, Event.ENTER_FRAME) ||
    hasDirectFrameListener(target, Event.FRAME_CONSTRUCTED) ||
    hasDirectFrameListener(target, Event.EXIT_FRAME);
}
export function hasStageBroadcast(target) {
  return hasDirectFrameListener(target, Event.ACTIVATE) ||
    hasDirectFrameListener(target, Event.DEACTIVATE) ||
    hasDirectFrameListener(target, Event.RENDER);
}
export function dispatchStageBroadcast(type) {
  if (!isStageBroadcast(type)) return;
  var registered = Array.from(stageBroadcastReceivers);
  for (var receiver of registered) {
    if (!stageBroadcastReceivers.has(receiver)) continue;
    var target = weakFrameReceivers ? receiver.deref() : receiver;
    if (!target) stageBroadcastReceivers.delete(receiver);
    else if (!hasStageBroadcast(target)) unregisterStageBroadcastReceiver(target);
    else if (hasDirectFrameListener(target, type)) dispatchDirectFrameEvent(target, type);
  }
}
export var frameConstructedToken = 0;
export function beginFrameConstruction() {
  frameConstructedToken++;
}
export function dispatchOffstageFrameConstructed(target) {
  if (!target) return;
  target._swoofConstructedToken = frameConstructedToken;
  if (hasDirectFrameListener(target, Event.FRAME_CONSTRUCTED)) dispatchDirectFrameEvent(target, Event.FRAME_CONSTRUCTED);
}
export function dispatchDirectFrameEvent(target, type) {
  var event = new Event(type);
  directFrameEvents.add(event);
  try { target.dispatchEvent(event); } catch (_) {}
}
export function getEventListener(item) {
  return item && item.weak ? (item.ref && item.ref.deref()) : item && item.fn;
}
export function pruneEventListeners(list) {
  for (var i = list.length - 1; i >= 0; i--) if (!getEventListener(list[i])) list.splice(i, 1);
}
export class IEventDispatcher {
  constructor() { throw new TypeError('Interfaces cannot be instantiated'); }
}
export var eventDispatcherInterfaceTraits = [
  'addEventListener', 'removeEventListener', 'dispatchEvent', 'hasEventListener', 'willTrigger',
].map(function (name) {
  // AVM2 namespace keys use the FNV-1a hash of the interface URI.
  var key = '__avm2ns_8_uri_7591ddd2_' + name;
  Object.defineProperty(EventDispatcher.prototype, key, {
    configurable: true,
    value: function () { return this[name].apply(this, arguments); },
  });
  return [key, name, 1];
});
Object.defineProperty(IEventDispatcher, '__avm2InterfaceTraits', { value: eventDispatcherInterfaceTraits });
Object.defineProperty(EventDispatcher, '__avm2Interfaces', { value: [IEventDispatcher] });

export class Timer extends EventDispatcher {
  constructor(delay, repeatCount) {
    super();
    this.delay = +delay || 0;
    this.repeatCount = repeatCount | 0;
    this.currentCount = 0;
    this.running = false;
    this._id = null;
  }

  start() {
    if (this.running) return;
    var self = this;
    var scheduler = this._scheduler || rootTimers;
    var id = scheduler.startTimer(this, function () {
      self.currentCount++;
      try { self.dispatchEvent(new TimerEvent(TimerEvent.TIMER)); } catch (_) {}
      if (self._id === id && self.repeatCount > 0 && self.currentCount >= self.repeatCount) {
        self.stop();
        try { self.dispatchEvent(new TimerEvent(TimerEvent.TIMER_COMPLETE)); } catch (_) {}
      }
    }, function () { self.running = false; self._id = null; });
    this._id = id || null;
    this.running = !!id;
  }

  stop() {
    this.running = false;
    if (this._id != null) {
      (this._scheduler || rootTimers).scheduling.clearInterval(this._id);
      this._id = null;
    }
  }

  reset() {
    this.stop();
    this.currentCount = 0;
  }
}

export var nextMovieTimerId = 0;
export function createMovieTimers() {
  var pending = new Map(), stopped = false;
  function clear(id) {
    var task = pending.get(id);
    if (!task) return;
    pending.delete(id);
    if (task.repeat) clearInterval(task.handle);
    else clearTimeout(task.handle);
    if (task.onCancel) task.onCancel();
  }
  function schedule(repeat, callback, delay, args, onCancel) {
    if (stopped) return 0;
    if (typeof callback !== 'function') throw new TypeError('A timer callback must be a function');
    var id = ++nextMovieTimerId;
    var task = { repeat: repeat, onCancel: onCancel };
    function fire() {
      if (!pending.has(id)) return;
      if (!repeat) pending.delete(id);
      callback.apply(null, args);
    }
    task.handle = repeat ? setInterval(fire, delay) : setTimeout(fire, delay);
    pending.set(id, task);
    return id;
  }
  var scheduling = {
    setInterval: function (callback, delay) { return schedule(true, callback, delay, Array.prototype.slice.call(arguments, 2)); },
    setTimeout: function (callback, delay) { return schedule(false, callback, delay, Array.prototype.slice.call(arguments, 2)); },
    clearInterval: clear,
    clearTimeout: clear,
  };
  class MovieTimer extends Timer {
    constructor(delay, repeatCount) {
      super(delay, repeatCount);
      this._scheduler = scope;
    }
  }
  Object.defineProperty(MovieTimer, Symbol.hasInstance, { value: function (value) {
    return Function.prototype[Symbol.hasInstance].call(this === MovieTimer ? Timer : this, value);
  } });
  MovieTimer.__swoofQualifiedName = 'flash.utils.Timer';
  var scope = {
    Timer: MovieTimer, scheduling: scheduling,
    stopAll: function () {
      stopped = true;
      for (var id of pending.keys()) clear(id);
    },
    startTimer: function (timer, fire, onCancel) {
      return schedule(true, fire, Math.max(1, timer.delay | 0), [], onCancel);
    },
  };
  return scope;
}
export var rootTimers = createMovieTimers();

export class MouseEvent extends Event {
  static CLICK = 'click';
  static DOUBLE_CLICK = 'doubleClick';
  static MOUSE_DOWN = 'mouseDown';
  static MOUSE_UP = 'mouseUp';
  static MIDDLE_MOUSE_DOWN = 'middleMouseDown';
  static MIDDLE_MOUSE_UP = 'middleMouseUp';
  static MIDDLE_CLICK = 'middleClick';
  static RIGHT_MOUSE_DOWN = 'rightMouseDown';
  static RIGHT_MOUSE_UP = 'rightMouseUp';
  static RIGHT_CLICK = 'rightClick';
  static MOUSE_WHEEL = 'mouseWheel';
  /** AIR 51+ horizontal wheel / trackpad tilt. */
  static MOUSE_WHEEL_HORIZONTAL = 'mouseWheelHorizontal';
  static MOUSE_MOVE = 'mouseMove';
  static MOUSE_OVER = 'mouseOver';
  static MOUSE_OUT = 'mouseOut';
  static RELEASE_OUTSIDE = 'releaseOutside';
  static ROLL_OVER = 'rollOver';
  static ROLL_OUT = 'rollOut';

  constructor(type, bubbles, cancelable, localX, localY, relatedObject, ctrlKey, altKey, shiftKey, buttonDown, delta, commandKey, controlKey, clickCount) {
    super(type || 'mouseEvent', bubbles === undefined ? true : bubbles, cancelable);
    this.localX = localX === undefined ? 0 : +localX;
    this.localY = localY === undefined ? 0 : +localY;
    this.relatedObject = relatedObject || null;
    this.ctrlKey = !!ctrlKey;
    this.altKey = !!altKey;
    this.shiftKey = !!shiftKey;
    this.buttonDown = !!buttonDown;
    this.delta = delta | 0;
    this.commandKey = !!commandKey;
    this.controlKey = !!controlKey;
    this.clickCount = clickCount | 0;
  }

  clone() {
    var copy = new MouseEvent(this.type, this.bubbles, this.cancelable, this.localX, this.localY,
      this.relatedObject, this.ctrlKey, this.altKey, this.shiftKey, this.buttonDown, this.delta,
      this.commandKey, this.controlKey, this.clickCount);
    copy.stageX = this.stageX;
    copy.stageY = this.stageY;
    return copy;
  }
}

export class TouchEventIntent {
  static UNKNOWN = 'unknown';
  static PEN = 'pen';
  static ERASER = 'eraser';
}
export function touchStagePoint(event) {
  return event._stagePoint || event.target?.localToGlobal?.(new Point(event.localX, event.localY));
}

export class TouchEvent extends Event {
  static TOUCH_BEGIN = 'touchBegin';
  static TOUCH_MOVE = 'touchMove';
  static TOUCH_END = 'touchEnd';
  static TOUCH_OUT = 'touchOut';
  static TOUCH_OVER = 'touchOver';
  static TOUCH_TAP = 'touchTap';
  static TOUCH_ROLL_OUT = 'touchRollOut';
  static TOUCH_ROLL_OVER = 'touchRollOver';
  /** AIR stylus hover — browser pen pointers with buttons=0 while Multitouch is TOUCH_POINT. */
  static PROXIMITY_BEGIN = 'proximityBegin';
  static PROXIMITY_END = 'proximityEnd';
  static PROXIMITY_MOVE = 'proximityMove';
  static PROXIMITY_OUT = 'proximityOut';
  static PROXIMITY_OVER = 'proximityOver';

  constructor(type, bubbles, cancelable, touchPointID, primary, localX, localY, sizeX, sizeY,
      pressure, relatedObject, ctrlKey, altKey, shiftKey, commandKey, controlKey,
      timestamp, touchIntent, samples, canceled) {
    super(type, bubbles === undefined ? true : bubbles, cancelable);
    this.touchPointID = touchPointID | 0;
    this.isPrimaryTouchPoint = !!primary;
    this.localX = Number(localX);
    this.localY = Number(localY);
    this.sizeX = Number(sizeX);
    this.sizeY = Number(sizeY);
    this.pressure = Number(pressure);
    this.relatedObject = relatedObject || null;
    this.ctrlKey = !!ctrlKey;
    this.altKey = !!altKey;
    this.shiftKey = !!shiftKey;
    this.commandKey = !!commandKey;
    this.controlKey = !!controlKey;
    this.timestamp = Number(timestamp);
    this.touchIntent = touchIntent == null ? TouchEventIntent.UNKNOWN : String(touchIntent);
    this.isTouchPointCanceled = !!canceled;
    if (samples instanceof ByteArray) {
      var bytes = samples._getU8();
      var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      var values = new Float32Array(Math.floor(bytes.length / 12) * 3);
      for (var i = 0; i < values.length; i++) values[i] = view.getFloat32(i * 4, samples.endian === Endian.LITTLE_ENDIAN);
      this._touchSamples = values;
    }
  }

  get stageX() { return touchStagePoint(this)?.x ?? this.localX; }
  get stageY() { return touchStagePoint(this)?.y ?? this.localY; }

  getSamples(buffer, append) {
    if (!(buffer instanceof ByteArray)) throw new TypeError('Expected a ByteArray for touch samples');
    if (!append) buffer.clear();
    var values = this._touchSamples;
    if (!values) return 0;
    for (var value of values) buffer.writeFloat(value);
    return values.length / 3;
  }

  clone() {
    var clone = new TouchEvent(this.type, this.bubbles, this.cancelable, this.touchPointID, this.isPrimaryTouchPoint,
      this.localX, this.localY, this.sizeX, this.sizeY, this.pressure, this.relatedObject, this.ctrlKey,
      this.altKey, this.shiftKey, this.commandKey, this.controlKey, this.timestamp, this.touchIntent,
      null, this.isTouchPointCanceled);
    clone._stagePoint = this._stagePoint;
    if (this._touchSamples) clone._touchSamples = this._touchSamples.slice();
    return clone;
  }
}

export class GesturePhase {
  static BEGIN = 'begin';
  static UPDATE = 'update';
  static END = 'end';
  static ALL = 'all';
}

export class GestureEvent extends Event {
  static GESTURE_TWO_FINGER_TAP = 'gestureTwoFingerTap';

  constructor(type, bubbles, cancelable, phase, localX, localY, ctrlKey, altKey, shiftKey, commandKey, controlKey) {
    super(type, bubbles === undefined ? true : bubbles, cancelable);
    this.phase = phase == null ? null : String(phase);
    this.localX = localX === undefined ? 0 : Number(localX);
    this.localY = localY === undefined ? 0 : Number(localY);
    this.ctrlKey = !!ctrlKey;
    this.altKey = !!altKey;
    this.shiftKey = !!shiftKey;
    this.commandKey = !!commandKey;
    this.controlKey = !!controlKey;
  }

  get stageX() { return touchStagePoint(this)?.x ?? this.localX; }
  get stageY() { return touchStagePoint(this)?.y ?? this.localY; }

  clone() {
    var clone = new GestureEvent(this.type, this.bubbles, this.cancelable, this.phase, this.localX, this.localY,
      this.ctrlKey, this.altKey, this.shiftKey, this.commandKey, this.controlKey);
    clone._stagePoint = this._stagePoint;
    return clone;
  }
}

export class TransformGestureEvent extends GestureEvent {
  static GESTURE_PAN = 'gesturePan';
  static GESTURE_ZOOM = 'gestureZoom';
  static GESTURE_ROTATE = 'gestureRotate';
  static GESTURE_SWIPE = 'gestureSwipe';

  constructor(type, bubbles, cancelable, phase, localX, localY, scaleX, scaleY,
      rotation, offsetX, offsetY, ctrlKey, altKey, shiftKey, commandKey, controlKey, velocity) {
    super(type, bubbles, cancelable, phase, localX, localY, ctrlKey, altKey, shiftKey, commandKey, controlKey);
    this.scaleX = scaleX === undefined ? 1 : Number(scaleX);
    this.scaleY = scaleY === undefined ? 1 : Number(scaleY);
    this.rotation = rotation === undefined ? 0 : Number(rotation);
    this.offsetX = offsetX === undefined ? 0 : Number(offsetX);
    this.offsetY = offsetY === undefined ? 0 : Number(offsetY);
    this.velocity = velocity === undefined ? 0 : Number(velocity);
  }

  clone() {
    var clone = new TransformGestureEvent(this.type, this.bubbles, this.cancelable, this.phase, this.localX, this.localY,
      this.scaleX, this.scaleY, this.rotation, this.offsetX, this.offsetY, this.ctrlKey, this.altKey,
      this.shiftKey, this.commandKey, this.controlKey, this.velocity);
    clone._stagePoint = this._stagePoint;
    return clone;
  }
}

export function tapGestureStagePoint(event) {
  return event._tapStagePoint || event.target?.localToGlobal?.(new Point(event.tapLocalX, event.tapLocalY));
}

export class PressAndTapGestureEvent extends GestureEvent {
  static GESTURE_PRESS_AND_TAP = 'gesturePressAndTap';

  constructor(type, bubbles, cancelable, phase, localX, localY, tapLocalX, tapLocalY,
      ctrlKey, altKey, shiftKey, commandKey, controlKey) {
    super(type, bubbles, cancelable, phase, localX, localY, ctrlKey, altKey, shiftKey, commandKey, controlKey);
    this.tapLocalX = tapLocalX === undefined ? 0 : Number(tapLocalX);
    this.tapLocalY = tapLocalY === undefined ? 0 : Number(tapLocalY);
  }

  get tapStageX() { return tapGestureStagePoint(this)?.x ?? this.tapLocalX; }
  get tapStageY() { return tapGestureStagePoint(this)?.y ?? this.tapLocalY; }

  clone() {
    var clone = new PressAndTapGestureEvent(this.type, this.bubbles, this.cancelable, this.phase, this.localX, this.localY,
      this.tapLocalX, this.tapLocalY, this.ctrlKey, this.altKey, this.shiftKey, this.commandKey, this.controlKey);
    clone._stagePoint = this._stagePoint;
    clone._tapStagePoint = this._tapStagePoint;
    return clone;
  }
}

