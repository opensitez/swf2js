  // ---- events ----
  function Event(type, bubbles, cancelable) {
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
  Object.defineProperties(Event.prototype, {
    target: { configurable: true, get: function () { return this._eventTarget; } },
    currentTarget: { configurable: true, get: function () { return this._eventCurrentTarget; } },
    eventPhase: { configurable: true, get: function () { return this._eventPhase; } },
  });
  Event.prototype.clone = function () { return new Event(this.type, this.bubbles, this.cancelable); };
  Event.prototype.stopPropagation = function () { this._propagationStopped = true; };
  Event.prototype.stopImmediatePropagation = function () {
    this._immediatePropagationStopped = true;
    this._propagationStopped = true;
  };
  Event.prototype.preventDefault = function () {
    if (this.cancelable) this.defaultPrevented = true;
  };
  Event.prototype.isDefaultPrevented = function () { return !!this.defaultPrevented; };
  Event.CAPTURING_PHASE = 1;
  Event.AT_TARGET = 2;
  Event.BUBBLING_PHASE = 3;
  Event.ENTER_FRAME = 'enterFrame';
  Event.ADDED = 'added';
  Event.ADDED_TO_STAGE = 'addedToStage';
  Event.REMOVED = 'removed';
  Event.REMOVED_FROM_STAGE = 'removedFromStage';
  Event.FRAME_CONSTRUCTED = 'frameConstructed';
  Event.EXIT_FRAME = 'exitFrame';
  Event.RENDER = 'render';
  Event.COMPLETE = 'complete';
  Event.INIT = 'init';
  Event.RESIZE = 'resize';
  Event.IO_ERROR = 'ioError';
  Event.OPEN = 'open';
  Event.ID3 = 'id3';
  Event.SOUND_COMPLETE = 'soundComplete';
  Event.CHANGE = 'change';
  Event.SCROLL = 'scroll';
  Event.TAB_CHILDREN_CHANGE = 'tabChildrenChange';
  Event.TAB_ENABLED_CHANGE = 'tabEnabledChange';
  Event.TAB_INDEX_CHANGE = 'tabIndexChange';
  Event.SELECT = 'select';
  Event.CANCEL = 'cancel';
  Event.CLOSE = 'close';
  Event.ACTIVATE = 'activate';
  Event.DEACTIVATE = 'deactivate';
  Event.FULLSCREEN = 'fullScreen';
  Event.MOUSE_LEAVE = 'mouseLeave';

  function TextEvent(type, bubbles, cancelable, text) {
    Event.call(this, type || TextEvent.LINK, bubbles, cancelable);
    this.text = text == null ? '' : String(text);
  }
  TextEvent.prototype = Object.create(Event.prototype);
  TextEvent.prototype.constructor = TextEvent;
  TextEvent.prototype.clone = function () { return new TextEvent(this.type, this.bubbles, this.cancelable, this.text); };
  TextEvent.LINK = 'link';
  TextEvent.TEXT_INPUT = 'textInput';

  function IOErrorEvent(type, bubbles, cancelable, text, id) {
    Event.call(this, type || Event.IO_ERROR, bubbles, cancelable);
    this.text = text || '';
    this.errorID = id | 0;
  }
  IOErrorEvent.prototype = Object.create(Event.prototype);
  IOErrorEvent.prototype.constructor = IOErrorEvent;
  IOErrorEvent.prototype.clone = function () { return new IOErrorEvent(this.type, this.bubbles, this.cancelable, this.text, this.errorID); };
  IOErrorEvent.IO_ERROR = 'ioError';

  function ProgressEvent(type, bubbles, cancelable, bytesLoaded, bytesTotal) {
    Event.call(this, type || ProgressEvent.PROGRESS, bubbles, cancelable);
    this.bytesLoaded = +bytesLoaded || 0;
    this.bytesTotal = +bytesTotal || 0;
  }
  ProgressEvent.prototype = Object.create(Event.prototype);
  ProgressEvent.prototype.constructor = ProgressEvent;
  ProgressEvent.prototype.clone = function () {
    return new ProgressEvent(this.type, this.bubbles, this.cancelable, this.bytesLoaded, this.bytesTotal);
  };
  ProgressEvent.PROGRESS = 'progress';
  ProgressEvent.SOCKET_DATA = 'socketData';

  function HTTPStatusEvent(type, bubbles, cancelable, status, responseURL, responseHeaders, redirected) {
    Event.call(this, type || HTTPStatusEvent.HTTP_STATUS, bubbles, cancelable);
    this.status = status | 0;
    this.responseURL = responseURL || '';
    this.responseHeaders = responseHeaders || [];
    this.redirected = !!redirected;
  }
  HTTPStatusEvent.prototype = Object.create(Event.prototype);
  HTTPStatusEvent.prototype.constructor = HTTPStatusEvent;
  HTTPStatusEvent.prototype.clone = function () {
    return new HTTPStatusEvent(this.type, this.bubbles, this.cancelable, this.status, this.responseURL, this.responseHeaders, this.redirected);
  };
  HTTPStatusEvent.HTTP_STATUS = 'httpStatus';
  HTTPStatusEvent.HTTP_RESPONSE_STATUS = 'httpResponseStatus';

  function StatusEvent(type, bubbles, cancelable, code, level) {
    Event.call(this, type || StatusEvent.STATUS, bubbles, cancelable);
    this.code = code == null ? '' : String(code);
    this.level = level == null ? '' : String(level);
  }
  StatusEvent.prototype = Object.create(Event.prototype);
  StatusEvent.prototype.constructor = StatusEvent;
  StatusEvent.prototype.clone = function () { return new StatusEvent(this.type, this.bubbles, this.cancelable, this.code, this.level); };
  StatusEvent.STATUS = 'status';

  function AsyncErrorEvent(type, bubbles, cancelable, text, error) {
    Event.call(this, type || AsyncErrorEvent.ASYNC_ERROR, bubbles, cancelable);
    this.text = text == null ? '' : String(text);
    this.error = error;
  }
  AsyncErrorEvent.prototype = Object.create(Event.prototype);
  AsyncErrorEvent.prototype.constructor = AsyncErrorEvent;
  AsyncErrorEvent.prototype.clone = function () { return new AsyncErrorEvent(this.type, this.bubbles, this.cancelable, this.text, this.error); };
  AsyncErrorEvent.ASYNC_ERROR = 'asyncError';

  function TimerEvent(type, bubbles, cancelable) {
    Event.call(this, type || TimerEvent.TIMER, bubbles, cancelable);
  }
  TimerEvent.prototype = Object.create(Event.prototype);
  TimerEvent.prototype.constructor = TimerEvent;
  TimerEvent.TIMER = 'timer';
  TimerEvent.TIMER_COMPLETE = 'timerComplete';

  function SecurityErrorEvent(type, bubbles, cancelable, text, id) {
    Event.call(this, type || SecurityErrorEvent.SECURITY_ERROR, bubbles, cancelable);
    this.text = text || '';
    this.errorID = id | 0;
  }
  SecurityErrorEvent.prototype = Object.create(Event.prototype);
  SecurityErrorEvent.prototype.constructor = SecurityErrorEvent;
  SecurityErrorEvent.SECURITY_ERROR = 'securityError';

  function KeyboardEvent(type, bubbles, cancelable, charCode, keyCode, keyLocation, ctrlKey, altKey, shiftKey, controlKey, commandKey) {
    Event.call(this, type || KeyboardEvent.KEY_DOWN, bubbles, cancelable);
    this.charCode = charCode >>> 0;
    this.keyCode = keyCode >>> 0;
    this.keyLocation = keyLocation >>> 0;
    this.ctrlKey = !!ctrlKey;
    this.altKey = !!altKey;
    this.shiftKey = !!shiftKey;
    this.controlKey = !!controlKey;
    this.commandKey = !!commandKey;
  }
  KeyboardEvent.prototype = Object.create(Event.prototype);
  KeyboardEvent.prototype.constructor = KeyboardEvent;
  KeyboardEvent.prototype.clone = function () {
    return new KeyboardEvent(this.type, this.bubbles, this.cancelable, this.charCode, this.keyCode,
      this.keyLocation, this.ctrlKey, this.altKey, this.shiftKey, this.controlKey, this.commandKey);
  };
  KeyboardEvent.KEY_DOWN = 'keyDown';
  KeyboardEvent.KEY_UP = 'keyUp';

  function FocusEvent(type, bubbles, cancelable, relatedObject, shiftKey, keyCode) {
    Event.call(this, type || FocusEvent.FOCUS_IN, bubbles, cancelable);
    this.relatedObject = relatedObject || null;
    this.shiftKey = !!shiftKey;
    this.keyCode = keyCode | 0;
  }
  FocusEvent.prototype = Object.create(Event.prototype);
  FocusEvent.prototype.constructor = FocusEvent;
  FocusEvent.FOCUS_IN = 'focusIn';
  FocusEvent.FOCUS_OUT = 'focusOut';
  FocusEvent.KEY_FOCUS_CHANGE = 'keyFocusChange';
  FocusEvent.MOUSE_FOCUS_CHANGE = 'mouseFocusChange';

  function ContextMenuEvent(type, bubbles, cancelable, mouseTarget, contextMenuOwner) {
    Event.call(this, type, bubbles, cancelable);
    this.mouseTarget = mouseTarget || null;
    this.contextMenuOwner = contextMenuOwner || null;
  }
  ContextMenuEvent.prototype = Object.create(Event.prototype);
  ContextMenuEvent.prototype.constructor = ContextMenuEvent;
  ContextMenuEvent.prototype.clone = function () {
    return new ContextMenuEvent(this.type, this.bubbles, this.cancelable, this.mouseTarget, this.contextMenuOwner);
  };
  ContextMenuEvent.MENU_SELECT = 'menuSelect';
  ContextMenuEvent.MENU_ITEM_SELECT = 'menuItemSelect';

  var StageScaleMode = {
    SHOW_ALL: 'showAll',
    NO_SCALE: 'noScale',
    EXACT_FIT: 'exactFit',
    NO_BORDER: 'noBorder',
  };
  var StageAlign = {
    TOP: 'T', BOTTOM: 'B', LEFT: 'L', RIGHT: 'R',
    TOP_LEFT: 'TL', TOP_RIGHT: 'TR', BOTTOM_LEFT: 'BL', BOTTOM_RIGHT: 'BR',
  };
  var StageQuality = {
    LOW: 'low', MEDIUM: 'medium', HIGH: 'high', BEST: 'best',
  };
  var TextFieldType = {
    DYNAMIC: 'dynamic', INPUT: 'input',
  };
  var TextFieldAutoSize = {
    NONE: 'none', LEFT: 'left', CENTER: 'center', RIGHT: 'right',
  };
  var AntiAliasType = Object.freeze({ NORMAL: 'normal', ADVANCED: 'advanced' });
  var GridFitType = Object.freeze({ NONE: 'none', PIXEL: 'pixel', SUBPIXEL: 'subpixel' });
  var csmGridFitTypes = [GridFitType.NONE, GridFitType.PIXEL, GridFitType.SUBPIXEL];
  var BlendMode = {
    NORMAL: 'normal', LAYER: 'layer', MULTIPLY: 'multiply', SCREEN: 'screen',
    LIGHTEN: 'lighten', DARKEN: 'darken', ADD: 'add', SUBTRACT: 'subtract',
    DIFFERENCE: 'difference', INVERT: 'invert', OVERLAY: 'overlay', HARDLIGHT: 'hardlight',
  };

  function EventDispatcher() { this._listeners = Object.create(null); }
  var enterFrameReceivers = new Set();
  var enterFrameSubscriptions = new WeakMap();
  var directFrameEvents = new WeakSet();
  var weakFrameReceivers = typeof WeakRef === 'function';
  function unregisterEnterFrameReceiver(target) {
    enterFrameReceivers.delete(enterFrameSubscriptions.get(target));
    enterFrameSubscriptions.delete(target);
  }
  function hasDirectFrameListener(target, type) {
    return target._listeners?.[type]?.some(function (listener) {
      return !listener.useCapture && getEventListener(listener);
    });
  }
  function dispatchDirectFrameEvent(target, type) {
    var event = new Event(type);
    directFrameEvents.add(event);
    try { target.dispatchEvent(event); } catch (_) {}
  }
  function getEventListener(item) {
    return item && item.weak ? (item.ref && item.ref.deref()) : item && item.fn;
  }
  function pruneEventListeners(list) {
    for (var i = list.length - 1; i >= 0; i--) if (!getEventListener(list[i])) list.splice(i, 1);
  }
  EventDispatcher.prototype.addEventListener = function (type, fn, useCapture, priority, useWeakReference) {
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
    if (type === Event.ENTER_FRAME && !useCapture && this instanceof DisplayObject && !enterFrameSubscriptions.has(this)) {
      var receiver = weakFrameReceivers ? new WeakRef(this) : this;
      enterFrameReceivers.add(receiver);
      enterFrameSubscriptions.set(this, receiver);
    }
  };
  EventDispatcher._listenerOrder = 0;
  EventDispatcher.prototype.removeEventListener = function (type, fn, useCapture) {
    var list = this._listeners[type];
    if (!list) return;
    useCapture = !!useCapture;
    for (var i = list.length - 1; i >= 0; i--) {
      if (!getEventListener(list[i]) || (getEventListener(list[i]) === fn && list[i].useCapture === useCapture)) list.splice(i, 1);
    }
    if (type === Event.ENTER_FRAME && !hasDirectFrameListener(this, type)) unregisterEnterFrameReceiver(this);
  };
  EventDispatcher.prototype.dispatchEvent = function (e) {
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
  };
  EventDispatcher.prototype.hasEventListener = function (type) {
    var list = this._listeners[type];
    if (!list) return false;
    pruneEventListeners(list);
    return list.length > 0;
  };
  EventDispatcher.prototype.willTrigger = function (type) {
    var node = this;
    while (node) {
      if (typeof node.hasEventListener === 'function' && node.hasEventListener(type)) return true;
      node = node.parent || null;
    }
    return false;
  };

  function IEventDispatcher() { throw new TypeError('Interfaces cannot be instantiated'); }
  var eventDispatcherInterfaceTraits = [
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

  var nextMovieTimerId = 0;
  function createMovieTimers() {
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
    function MovieTimer(delay, repeatCount) {
      this._scheduler = scope;
      Timer.call(this, delay, repeatCount);
    }
    MovieTimer.prototype = Object.create(Timer.prototype, { constructor: { value: MovieTimer } });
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
  var rootTimers = createMovieTimers();

  function Timer(delay, repeatCount) {
    EventDispatcher.call(this);
    this.delay = +delay || 0;
    this.repeatCount = repeatCount | 0;
    this.currentCount = 0;
    this.running = false;
    this._id = null;
  }
  Timer.prototype = Object.create(EventDispatcher.prototype);
  Timer.prototype.constructor = Timer;
  Timer.prototype.start = function () {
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
  };
  Timer.prototype.stop = function () {
    this.running = false;
    if (this._id != null) {
      (this._scheduler || rootTimers).scheduling.clearInterval(this._id);
      this._id = null;
    }
  };
  Timer.prototype.reset = function () {
    this.stop();
    this.currentCount = 0;
  };

  function MouseEvent(type, bubbles, cancelable, localX, localY, relatedObject, ctrlKey, altKey, shiftKey, buttonDown, delta, commandKey, controlKey, clickCount) {
    Event.call(this, type || 'mouseEvent', bubbles === undefined ? true : bubbles, cancelable);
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
  MouseEvent.prototype = Object.create(Event.prototype);
  MouseEvent.prototype.constructor = MouseEvent;
  MouseEvent.CLICK = 'click';
  MouseEvent.DOUBLE_CLICK = 'doubleClick';
  MouseEvent.MOUSE_DOWN = 'mouseDown';
  MouseEvent.MOUSE_UP = 'mouseUp';
  MouseEvent.MIDDLE_MOUSE_DOWN = 'middleMouseDown';
  MouseEvent.MIDDLE_MOUSE_UP = 'middleMouseUp';
  MouseEvent.MIDDLE_CLICK = 'middleClick';
  MouseEvent.RIGHT_MOUSE_DOWN = 'rightMouseDown';
  MouseEvent.RIGHT_MOUSE_UP = 'rightMouseUp';
  MouseEvent.RIGHT_CLICK = 'rightClick';
  MouseEvent.MOUSE_WHEEL = 'mouseWheel';
  MouseEvent.MOUSE_MOVE = 'mouseMove';
  MouseEvent.MOUSE_OVER = 'mouseOver';
  MouseEvent.MOUSE_OUT = 'mouseOut';
  MouseEvent.RELEASE_OUTSIDE = 'releaseOutside';
  MouseEvent.ROLL_OVER = 'rollOver';
  MouseEvent.ROLL_OUT = 'rollOut';
  MouseEvent.prototype.clone = function () {
    var copy = new MouseEvent(this.type, this.bubbles, this.cancelable, this.localX, this.localY,
      this.relatedObject, this.ctrlKey, this.altKey, this.shiftKey, this.buttonDown, this.delta,
      this.commandKey, this.controlKey, this.clickCount);
    copy.stageX = this.stageX;
    copy.stageY = this.stageY;
    return copy;
  };
  var TouchEventIntent = Object.freeze({ UNKNOWN: 'unknown', PEN: 'pen', ERASER: 'eraser' });
  function TouchEvent(type, bubbles, cancelable, touchPointID, primary, localX, localY, sizeX, sizeY,
      pressure, relatedObject, ctrlKey, altKey, shiftKey, commandKey, controlKey,
      timestamp, touchIntent, samples, canceled) {
    Event.call(this, type, bubbles === undefined ? true : bubbles, cancelable);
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
  TouchEvent.prototype = Object.create(Event.prototype);
  TouchEvent.prototype.constructor = TouchEvent;
  Object.assign(TouchEvent, {
    TOUCH_BEGIN: 'touchBegin', TOUCH_MOVE: 'touchMove', TOUCH_END: 'touchEnd',
    TOUCH_OUT: 'touchOut', TOUCH_OVER: 'touchOver', TOUCH_TAP: 'touchTap',
    TOUCH_ROLL_OUT: 'touchRollOut', TOUCH_ROLL_OVER: 'touchRollOver',
  });
  function touchStagePoint(event) {
    return event._stagePoint || event.target?.localToGlobal?.(new Point(event.localX, event.localY));
  }
  Object.defineProperties(TouchEvent.prototype, {
    stageX: { get: function () { return touchStagePoint(this)?.x ?? this.localX; } },
    stageY: { get: function () { return touchStagePoint(this)?.y ?? this.localY; } },
  });
  TouchEvent.prototype.getSamples = function (buffer, append) {
    if (!(buffer instanceof ByteArray)) throw new TypeError('Expected a ByteArray for touch samples');
    if (!append) buffer.clear();
    var values = this._touchSamples;
    if (!values) return 0;
    for (var value of values) buffer.writeFloat(value);
    return values.length / 3;
  };
  TouchEvent.prototype.clone = function () {
    var clone = new TouchEvent(this.type, this.bubbles, this.cancelable, this.touchPointID, this.isPrimaryTouchPoint,
      this.localX, this.localY, this.sizeX, this.sizeY, this.pressure, this.relatedObject, this.ctrlKey,
      this.altKey, this.shiftKey, this.commandKey, this.controlKey, this.timestamp, this.touchIntent,
      null, this.isTouchPointCanceled);
    clone._stagePoint = this._stagePoint;
    if (this._touchSamples) clone._touchSamples = this._touchSamples.slice();
    return clone;
  };
  var GesturePhase = Object.freeze({ BEGIN: 'begin', UPDATE: 'update', END: 'end', ALL: 'all' });
  function GestureEvent(type, bubbles, cancelable, phase, localX, localY, ctrlKey, altKey, shiftKey, commandKey, controlKey) {
    Event.call(this, type, bubbles === undefined ? true : bubbles, cancelable);
    this.phase = phase == null ? null : String(phase);
    this.localX = localX === undefined ? 0 : Number(localX);
    this.localY = localY === undefined ? 0 : Number(localY);
    this.ctrlKey = !!ctrlKey;
    this.altKey = !!altKey;
    this.shiftKey = !!shiftKey;
    this.commandKey = !!commandKey;
    this.controlKey = !!controlKey;
  }
  GestureEvent.prototype = Object.create(Event.prototype);
  GestureEvent.prototype.constructor = GestureEvent;
  GestureEvent.GESTURE_TWO_FINGER_TAP = 'gestureTwoFingerTap';
  Object.defineProperties(GestureEvent.prototype, {
    stageX: { get: function () { return touchStagePoint(this)?.x ?? this.localX; } },
    stageY: { get: function () { return touchStagePoint(this)?.y ?? this.localY; } },
  });
  GestureEvent.prototype.clone = function () {
    var clone = new GestureEvent(this.type, this.bubbles, this.cancelable, this.phase, this.localX, this.localY,
      this.ctrlKey, this.altKey, this.shiftKey, this.commandKey, this.controlKey);
    clone._stagePoint = this._stagePoint;
    return clone;
  };
  function TransformGestureEvent(type, bubbles, cancelable, phase, localX, localY, scaleX, scaleY,
      rotation, offsetX, offsetY, ctrlKey, altKey, shiftKey, commandKey, controlKey, velocity) {
    GestureEvent.call(this, type, bubbles, cancelable, phase, localX, localY, ctrlKey, altKey, shiftKey, commandKey, controlKey);
    this.scaleX = scaleX === undefined ? 1 : Number(scaleX);
    this.scaleY = scaleY === undefined ? 1 : Number(scaleY);
    this.rotation = rotation === undefined ? 0 : Number(rotation);
    this.offsetX = offsetX === undefined ? 0 : Number(offsetX);
    this.offsetY = offsetY === undefined ? 0 : Number(offsetY);
    this.velocity = velocity === undefined ? 0 : Number(velocity);
  }
  TransformGestureEvent.prototype = Object.create(GestureEvent.prototype);
  TransformGestureEvent.prototype.constructor = TransformGestureEvent;
  Object.assign(TransformGestureEvent, {
    GESTURE_PAN: 'gesturePan', GESTURE_ZOOM: 'gestureZoom', GESTURE_ROTATE: 'gestureRotate',
    GESTURE_SWIPE: 'gestureSwipe',
  });
  TransformGestureEvent.prototype.clone = function () {
    var clone = new TransformGestureEvent(this.type, this.bubbles, this.cancelable, this.phase, this.localX, this.localY,
      this.scaleX, this.scaleY, this.rotation, this.offsetX, this.offsetY, this.ctrlKey, this.altKey,
      this.shiftKey, this.commandKey, this.controlKey, this.velocity);
    clone._stagePoint = this._stagePoint;
    return clone;
  };
  function PressAndTapGestureEvent(type, bubbles, cancelable, phase, localX, localY, tapLocalX, tapLocalY,
      ctrlKey, altKey, shiftKey, commandKey, controlKey) {
    GestureEvent.call(this, type, bubbles, cancelable, phase, localX, localY, ctrlKey, altKey, shiftKey, commandKey, controlKey);
    this.tapLocalX = tapLocalX === undefined ? 0 : Number(tapLocalX);
    this.tapLocalY = tapLocalY === undefined ? 0 : Number(tapLocalY);
  }
  PressAndTapGestureEvent.prototype = Object.create(GestureEvent.prototype);
  PressAndTapGestureEvent.prototype.constructor = PressAndTapGestureEvent;
  PressAndTapGestureEvent.GESTURE_PRESS_AND_TAP = 'gesturePressAndTap';
  function tapGestureStagePoint(event) {
    return event._tapStagePoint || event.target?.localToGlobal?.(new Point(event.tapLocalX, event.tapLocalY));
  }
  Object.defineProperties(PressAndTapGestureEvent.prototype, {
    tapStageX: { get: function () { return tapGestureStagePoint(this)?.x ?? this.tapLocalX; } },
    tapStageY: { get: function () { return tapGestureStagePoint(this)?.y ?? this.tapLocalY; } },
  });
  PressAndTapGestureEvent.prototype.clone = function () {
    var clone = new PressAndTapGestureEvent(this.type, this.bubbles, this.cancelable, this.phase, this.localX, this.localY,
      this.tapLocalX, this.tapLocalY, this.ctrlKey, this.altKey, this.shiftKey, this.commandKey, this.controlKey);
    clone._stagePoint = this._stagePoint;
    clone._tapStagePoint = this._tapStagePoint;
    return clone;
  };

