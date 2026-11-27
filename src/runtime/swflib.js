/**
 * swoof swflib — shared SWF player API for browser bundles.
 *
 * Standalone file (no imports). Emitted next to bundle.js and loaded first:
 *   <script src="swflib.js"></script>
 *   <script src="bundle.js"></script>
 *
 * Provides geom / display / events / media / ui builtins games expect
 * (ColorTransform, MovieClip, Mouse, …). Game-specific timeline + AS live in bundle.js.
 *
 * The `flash.*` package object mirrors ActionScript package paths
 * (getDefinitionByName); it is not this library's product name.
 */
(function (global) {
  'use strict';

  // ---- geom ----
  function ColorTransform(rm, gm, bm, am, ro, go, bo, ao) {
    this.redMultiplier = rm == null ? 1 : rm;
    this.greenMultiplier = gm == null ? 1 : gm;
    this.blueMultiplier = bm == null ? 1 : bm;
    this.alphaMultiplier = am == null ? 1 : am;
    this.redOffset = ro == null ? 0 : ro;
    this.greenOffset = go == null ? 0 : go;
    this.blueOffset = bo == null ? 0 : bo;
    this.alphaOffset = ao == null ? 0 : ao;
  }
  ColorTransform.prototype.concat = function (second) {
    if (!second) return this;
    this.redMultiplier *= second.redMultiplier;
    this.greenMultiplier *= second.greenMultiplier;
    this.blueMultiplier *= second.blueMultiplier;
    this.alphaMultiplier *= second.alphaMultiplier;
    this.redOffset = this.redOffset * second.redMultiplier + second.redOffset;
    this.greenOffset = this.greenOffset * second.greenMultiplier + second.greenOffset;
    this.blueOffset = this.blueOffset * second.blueMultiplier + second.blueOffset;
    this.alphaOffset = this.alphaOffset * second.alphaMultiplier + second.alphaOffset;
    return this;
  };

  function Matrix(a, b, c, d, tx, ty) {
    this.a = a == null ? 1 : a;
    this.b = b == null ? 0 : b;
    this.c = c == null ? 0 : c;
    this.d = d == null ? 1 : d;
    this.tx = tx == null ? 0 : tx;
    this.ty = ty == null ? 0 : ty;
  }
  Matrix.prototype.identity = function () {
    this.a = 1; this.b = 0; this.c = 0; this.d = 1; this.tx = 0; this.ty = 0;
    return this;
  };
  Matrix.prototype.clone = function () {
    return new Matrix(this.a, this.b, this.c, this.d, this.tx, this.ty);
  };
  Matrix.prototype.copyFrom = function (m) {
    if (!m) return this;
    this.a = m.a; this.b = m.b; this.c = m.c; this.d = m.d; this.tx = m.tx; this.ty = m.ty;
    return this;
  };
  Matrix.prototype.concat = function (m) {
    if (!m) return this;
    var a = this.a * m.a + this.b * m.c;
    var b = this.a * m.b + this.b * m.d;
    var c = this.c * m.a + this.d * m.c;
    var d = this.c * m.b + this.d * m.d;
    var tx = this.tx * m.a + this.ty * m.c + m.tx;
    var ty = this.tx * m.b + this.ty * m.d + m.ty;
    this.a = a; this.b = b; this.c = c; this.d = d; this.tx = tx; this.ty = ty;
    return this;
  };
  Matrix.prototype.translate = function (x, y) {
    this.tx += +x || 0;
    this.ty += +y || 0;
    return this;
  };
  Matrix.prototype.scale = function (sx, sy) {
    sx = sx == null ? 1 : +sx;
    sy = sy == null ? sx : +sy;
    this.a *= sx; this.b *= sy; this.c *= sx; this.d *= sy;
    this.tx *= sx; this.ty *= sy;
    return this;
  };
  Matrix.prototype.rotate = function (angle) {
    angle = +angle || 0;
    var cos = Math.cos(angle);
    var sin = Math.sin(angle);
    var a = this.a * cos - this.b * sin;
    var b = this.a * sin + this.b * cos;
    var c = this.c * cos - this.d * sin;
    var d = this.c * sin + this.d * cos;
    var tx = this.tx * cos - this.ty * sin;
    var ty = this.tx * sin + this.ty * cos;
    this.a = a; this.b = b; this.c = c; this.d = d; this.tx = tx; this.ty = ty;
    return this;
  };
  Matrix.prototype.invert = function () {
    var a = this.a, b = this.b, c = this.c, d = this.d, tx = this.tx, ty = this.ty;
    var det = a * d - b * c;
    if (!det) {
      this.identity();
      return this;
    }
    det = 1 / det;
    this.a = d * det;
    this.b = -b * det;
    this.c = -c * det;
    this.d = a * det;
    this.tx = (c * ty - d * tx) * det;
    this.ty = (b * tx - a * ty) * det;
    return this;
  };
  Matrix.prototype.transformPoint = function (p) {
    p = p || new Point();
    return new Point(this.a * p.x + this.c * p.y + this.tx, this.b * p.x + this.d * p.y + this.ty);
  };
  Matrix.prototype.deltaTransformPoint = function (p) {
    p = p || new Point();
    return new Point(this.a * p.x + this.c * p.y, this.b * p.x + this.d * p.y);
  };
  Matrix.prototype.createBox = function (scaleX, scaleY, rotation, tx, ty) {
    this.identity();
    if (rotation) this.rotate(rotation);
    this.scale(scaleX == null ? 1 : scaleX, scaleY == null ? 1 : scaleY);
    this.translate(tx || 0, ty || 0);
    return this;
  };
  Matrix.prototype.createGradientBox = function (width, height, rotation, tx, ty) {
    this.createBox((width || 0) / 1638.4, (height || 0) / 1638.4, rotation || 0,
      (tx || 0) + (width || 0) / 2, (ty || 0) + (height || 0) / 2);
    return this;
  };

  function Point(x, y) { this.x = +x || 0; this.y = +y || 0; }
  Object.defineProperty(Point.prototype, 'length', {
    get: function () { return Math.sqrt(this.x * this.x + this.y * this.y); },
  });
  Point.prototype.clone = function () { return new Point(this.x, this.y); };
  Point.prototype.setTo = function (x, y) { this.x = +x || 0; this.y = +y || 0; return this; };
  Point.prototype.offset = function (dx, dy) { this.x += +dx || 0; this.y += +dy || 0; return this; };
  Point.prototype.equals = function (p) { return !!p && this.x === p.x && this.y === p.y; };
  Point.prototype.add = function (p) { return new Point(this.x + ((p && p.x) || 0), this.y + ((p && p.y) || 0)); };
  Point.prototype.subtract = function (p) { return new Point(this.x - ((p && p.x) || 0), this.y - ((p && p.y) || 0)); };
  Point.prototype.normalize = function (thickness) {
    var len = this.length;
    if (len) {
      thickness = thickness == null ? 1 : +thickness;
      this.x = (this.x / len) * thickness;
      this.y = (this.y / len) * thickness;
    }
    return this;
  };
  Point.distance = function (a, b) {
    var dx = ((a && a.x) || 0) - ((b && b.x) || 0);
    var dy = ((a && a.y) || 0) - ((b && b.y) || 0);
    return Math.sqrt(dx * dx + dy * dy);
  };
  Point.interpolate = function (a, b, f) {
    f = +f || 0;
    return new Point(((a && a.x) || 0) + ((((b && b.x) || 0) - ((a && a.x) || 0)) * f),
      ((a && a.y) || 0) + ((((b && b.y) || 0) - ((a && a.y) || 0)) * f));
  };
  Point.polar = function (len, angle) {
    return new Point((+len || 0) * Math.cos(+angle || 0), (+len || 0) * Math.sin(+angle || 0));
  };

  function Rectangle(x, y, w, h) {
    this.x = +x || 0; this.y = +y || 0; this.width = +w || 0; this.height = +h || 0;
  }
  Object.defineProperties(Rectangle.prototype, {
    left: {
      get: function () { return this.x; },
      set: function (v) { this.width += this.x - v; this.x = v; },
    },
    top: {
      get: function () { return this.y; },
      set: function (v) { this.height += this.y - v; this.y = v; },
    },
    right: {
      get: function () { return this.x + this.width; },
      set: function (v) { this.width = v - this.x; },
    },
    bottom: {
      get: function () { return this.y + this.height; },
      set: function (v) { this.height = v - this.y; },
    },
    topLeft: {
      get: function () { return new Point(this.x, this.y); },
      set: function (p) { if (p) { this.x = p.x; this.y = p.y; } },
    },
    bottomRight: {
      get: function () { return new Point(this.right, this.bottom); },
      set: function (p) { if (p) { this.right = p.x; this.bottom = p.y; } },
    },
    size: {
      get: function () { return new Point(this.width, this.height); },
      set: function (p) { if (p) { this.width = p.x; this.height = p.y; } },
    },
  });
  Rectangle.prototype.clone = function () {
    return new Rectangle(this.x, this.y, this.width, this.height);
  };
  Rectangle.prototype.setTo = function (x, y, w, h) {
    this.x = +x || 0; this.y = +y || 0; this.width = +w || 0; this.height = +h || 0;
    return this;
  };
  Rectangle.prototype.copyFrom = function (r) {
    if (!r) return this;
    return this.setTo(r.x, r.y, r.width, r.height);
  };
  Rectangle.prototype.contains = function (x, y) {
    return x >= this.x && y >= this.y && x < this.x + this.width && y < this.y + this.height;
  };
  Rectangle.prototype.containsPoint = function (p) {
    return !!p && this.contains(p.x, p.y);
  };
  Rectangle.prototype.containsRect = function (r) {
    return !!r && r.x >= this.x && r.y >= this.y &&
      r.x + r.width <= this.x + this.width && r.y + r.height <= this.y + this.height;
  };
  Rectangle.prototype.isEmpty = function () {
    return this.width <= 0 || this.height <= 0;
  };
  Rectangle.prototype.offset = function (dx, dy) {
    this.x += +dx || 0; this.y += +dy || 0;
    return this;
  };
  Rectangle.prototype.offsetPoint = function (p) {
    if (p) this.offset(p.x, p.y);
    return this;
  };
  Rectangle.prototype.inflate = function (dx, dy) {
    this.x -= +dx || 0; this.width += 2 * (+dx || 0);
    this.y -= +dy || 0; this.height += 2 * (+dy || 0);
    return this;
  };
  Rectangle.prototype.union = function (r) {
    if (!r || r.isEmpty()) return this.clone();
    if (this.isEmpty()) return r.clone();
    var x = Math.min(this.x, r.x);
    var y = Math.min(this.y, r.y);
    return new Rectangle(x, y,
      Math.max(this.right, r.x + r.width) - x,
      Math.max(this.bottom, r.y + r.height) - y);
  };
  Rectangle.prototype.intersection = function (r) {
    if (!r) return new Rectangle();
    var x = Math.max(this.x, r.x);
    var y = Math.max(this.y, r.y);
    var w = Math.min(this.right, r.x + r.width) - x;
    var h = Math.min(this.bottom, r.y + r.height) - y;
    if (w <= 0 || h <= 0) return new Rectangle();
    return new Rectangle(x, y, w, h);
  };
  Rectangle.prototype.intersects = function (r) {
    return !this.intersection(r).isEmpty();
  };

  function Transform() {
    this._matrix = new Matrix();
    this._matrixExplicit = false;
    this.colorTransform = new ColorTransform();
    this.matrix3D = null;
    this.perspectiveProjection = null;
  }
  Object.defineProperty(Transform.prototype, 'matrix', {
    get: function () { return this._matrix; },
    set: function (value) { this._matrix = value || new Matrix(); this._matrixExplicit = true; },
    configurable: true,
  });

  /** AS3 Vector.<T> — Array with fixed flag. */
  function Vector(length, fixed) {
    var a = [];
    a.length = length | 0;
    a.fixed = !!fixed;
    return a;
  }

  function Vector3D(x, y, z, w) {
    this.x = +x || 0; this.y = +y || 0; this.z = +z || 0; this.w = w == null ? 0 : +w;
  }
  Object.defineProperty(Vector3D.prototype, 'length', {
    get: function () { return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z); },
  });
  Object.defineProperty(Vector3D.prototype, 'lengthSquared', {
    get: function () { return this.x * this.x + this.y * this.y + this.z * this.z; },
  });
  Vector3D.prototype.clone = function () { return new Vector3D(this.x, this.y, this.z, this.w); };
  Vector3D.prototype.setTo = function (x, y, z) {
    this.x = +x || 0; this.y = +y || 0; this.z = +z || 0;
    return this;
  };
  Vector3D.prototype.normalize = function () {
    var len = this.length;
    if (len) { this.x /= len; this.y /= len; this.z /= len; }
    return len;
  };
  Vector3D.prototype.scaleBy = function (s) {
    s = +s || 0;
    this.x *= s; this.y *= s; this.z *= s;
    return this;
  };
  Vector3D.prototype.incrementBy = function (v) {
    if (v) { this.x += v.x; this.y += v.y; this.z += v.z; }
    return this;
  };
  Vector3D.prototype.decrementBy = function (v) {
    if (v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; }
    return this;
  };
  Vector3D.prototype.dotProduct = function (v) {
    return v ? this.x * v.x + this.y * v.y + this.z * v.z : 0;
  };
  Vector3D.prototype.crossProduct = function (v) {
    v = v || new Vector3D();
    return new Vector3D(
      this.y * v.z - this.z * v.y,
      this.z * v.x - this.x * v.z,
      this.x * v.y - this.y * v.x
    );
  };
  Vector3D.distance = function (a, b) {
    return Point.distance(
      { x: (a && a.x) || 0, y: (a && a.y) || 0 },
      { x: (b && b.x) || 0, y: (b && b.y) || 0 }
    );
  };
  Vector3D.X_AXIS = new Vector3D(1, 0, 0);
  Vector3D.Y_AXIS = new Vector3D(0, 1, 0);
  Vector3D.Z_AXIS = new Vector3D(0, 0, 1);

  function _mat4Mul(a, b) {
    var o = new Array(16);
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        o[c * 4 + r] =
          a[0 * 4 + r] * b[c * 4 + 0] +
          a[1 * 4 + r] * b[c * 4 + 1] +
          a[2 * 4 + r] * b[c * 4 + 2] +
          a[3 * 4 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }
  function Matrix3D(v) {
    this.rawData = v && v.length === 16 ? v.slice() : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  Matrix3D.prototype.clone = function () { return new Matrix3D(this.rawData.slice()); };
  Matrix3D.prototype.identity = function () {
    this.rawData = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    return this;
  };
  Matrix3D.prototype.append = function (m) {
    if (m && m.rawData) this.rawData = _mat4Mul(this.rawData, m.rawData);
    return this;
  };
  Matrix3D.prototype.prepend = function (m) {
    if (m && m.rawData) this.rawData = _mat4Mul(m.rawData, this.rawData);
    return this;
  };
  Matrix3D.prototype.appendTranslation = function (x, y, z) {
    return this.append(new Matrix3D([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, +x || 0, +y || 0, +z || 0, 1]));
  };
  Matrix3D.prototype.prependTranslation = function (x, y, z) {
    return this.prepend(new Matrix3D([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, +x || 0, +y || 0, +z || 0, 1]));
  };
  Matrix3D.prototype.copyFrom = function (m) {
    if (m && m.rawData) this.rawData = m.rawData.slice();
    return this;
  };
  Matrix3D.prototype.copyRawDataFrom = function (v) {
    if (v && v.length) {
      for (var i = 0; i < 16; i++) this.rawData[i] = +v[i] || 0;
    }
    return this;
  };
  Matrix3D.prototype.copyRawDataTo = function (v) {
    if (!v) return;
    for (var i = 0; i < 16; i++) v[i] = this.rawData[i];
  };

  // ---- events ----
  function Event(type, bubbles, cancelable) {
    this.type = type;
    this.bubbles = !!bubbles;
    this.cancelable = !!cancelable;
    this.target = null;
    this.currentTarget = null;
    this.eventPhase = 0;
    this.defaultPrevented = false;
    this._propagationStopped = false;
    this._immediatePropagationStopped = false;
  }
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
  Event.SOUND_COMPLETE = 'soundComplete';
  Event.CHANGE = 'change';
  Event.SELECT = 'select';
  Event.CANCEL = 'cancel';
  Event.CLOSE = 'close';
  Event.ACTIVATE = 'activate';
  Event.DEACTIVATE = 'deactivate';
  Event.FULLSCREEN = 'fullScreen';
  Event.MOUSE_LEAVE = 'mouseLeave';

  function IOErrorEvent(type, bubbles, cancelable, text, id) {
    Event.call(this, type || Event.IO_ERROR, bubbles, cancelable);
    this.text = text || '';
    this.errorID = id | 0;
  }
  IOErrorEvent.prototype = Object.create(Event.prototype);
  IOErrorEvent.prototype.constructor = IOErrorEvent;
  IOErrorEvent.IO_ERROR = 'ioError';

  function ProgressEvent(type, bubbles, cancelable, bytesLoaded, bytesTotal) {
    Event.call(this, type || ProgressEvent.PROGRESS, bubbles, cancelable);
    this.bytesLoaded = bytesLoaded | 0;
    this.bytesTotal = bytesTotal | 0;
  }
  ProgressEvent.prototype = Object.create(Event.prototype);
  ProgressEvent.prototype.constructor = ProgressEvent;
  ProgressEvent.PROGRESS = 'progress';
  ProgressEvent.SOCKET_DATA = 'socketData';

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

  function KeyboardEvent(type, bubbles, cancelable, charCode, keyCode) {
    Event.call(this, type || KeyboardEvent.KEY_DOWN, bubbles, cancelable);
    this.charCode = charCode | 0;
    this.keyCode = keyCode | 0;
    this.keyLocation = 0;
    this.ctrlKey = false;
    this.altKey = false;
    this.shiftKey = false;
  }
  KeyboardEvent.prototype = Object.create(Event.prototype);
  KeyboardEvent.prototype.constructor = KeyboardEvent;
  KeyboardEvent.KEY_DOWN = 'keyDown';
  KeyboardEvent.KEY_UP = 'keyUp';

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
  var BlendMode = {
    NORMAL: 'normal', LAYER: 'layer', MULTIPLY: 'multiply', SCREEN: 'screen',
    LIGHTEN: 'lighten', DARKEN: 'darken', ADD: 'add', SUBTRACT: 'subtract',
    DIFFERENCE: 'difference', INVERT: 'invert', OVERLAY: 'overlay', HARDLIGHT: 'hardlight',
  };

  function EventDispatcher() { this._listeners = Object.create(null); }
  EventDispatcher.prototype.addEventListener = function (type, fn, useCapture, priority) {
    if (typeof fn !== 'function') return;
    if (!this._listeners[type]) this._listeners[type] = [];
    var list = this._listeners[type];
    useCapture = !!useCapture;
    for (var i = 0; i < list.length; i++) {
      if (list[i].fn === fn && list[i].useCapture === useCapture) return;
    }
    var item = { fn: fn, useCapture: useCapture, priority: +priority || 0, order: EventDispatcher._listenerOrder++ };
    list.push(item);
    list.sort(function (a, b) { return b.priority - a.priority || a.order - b.order; });
  };
  EventDispatcher._listenerOrder = 0;
  EventDispatcher.prototype.removeEventListener = function (type, fn, useCapture) {
    var list = this._listeners[type];
    if (!list) return;
    useCapture = !!useCapture;
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i].fn === fn && list[i].useCapture === useCapture) list.splice(i, 1);
    }
  };
  EventDispatcher.prototype.dispatchEvent = function (e) {
    if (!e || !e.type) return true;
    e.target = this;
    e._propagationStopped = false;
    e._immediatePropagationStopped = false;
    var path = [];
    var node = e.target.parent;
    while (node) { path.push(node); node = node.parent; }

    function invoke(target, capture, phase) {
      e.currentTarget = target;
      e.eventPhase = phase;
      e._immediatePropagationStopped = false;
      var list = target && target._listeners && target._listeners[e.type];
      if (!list) return;
      // Copy in case a listener adds/removes listeners during dispatch.
      list = list.slice();
      for (var i = 0; i < list.length; i++) {
        if (list[i].useCapture !== capture) continue;
        try { list[i].fn.call(target, e); } catch (_) {}
        if (e._immediatePropagationStopped) break;
      }
    }

    for (var p = path.length - 1; p >= 0 && !e._propagationStopped; p--) {
      invoke(path[p], true, Event.CAPTURING_PHASE);
    }
    if (!e._propagationStopped) {
      invoke(e.target, true, Event.AT_TARGET);
      if (!e._immediatePropagationStopped) invoke(e.target, false, Event.AT_TARGET);
    }
    if (e.bubbles && !e._propagationStopped) {
      for (var b = 0; b < path.length && !e._propagationStopped; b++) {
        invoke(path[b], false, Event.BUBBLING_PHASE);
      }
    }
    e.currentTarget = null;
    e.eventPhase = 0;
    return !e.defaultPrevented;
  };
  EventDispatcher.prototype.hasEventListener = function (type) {
    return !!(this._listeners[type] && this._listeners[type].length);
  };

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
    this.running = true;
    this._id = setInterval(function () {
      self.currentCount++;
      try { self.dispatchEvent(new TimerEvent(TimerEvent.TIMER)); } catch (_) {}
      if (self.repeatCount > 0 && self.currentCount >= self.repeatCount) {
        self.stop();
        try { self.dispatchEvent(new TimerEvent(TimerEvent.TIMER_COMPLETE)); } catch (_) {}
      }
    }, Math.max(1, this.delay | 0));
  };
  Timer.prototype.stop = function () {
    this.running = false;
    if (this._id != null) {
      clearInterval(this._id);
      this._id = null;
    }
  };
  Timer.prototype.reset = function () {
    this.stop();
    this.currentCount = 0;
  };

  function MouseEvent(type, bubbles, cancelable) {
    Event.call(this, type || 'mouseEvent', bubbles, cancelable);
    this.localX = 0;
    this.localY = 0;
  }
  MouseEvent.prototype = Object.create(Event.prototype);
  MouseEvent.prototype.constructor = MouseEvent;
  MouseEvent.CLICK = 'click';
  MouseEvent.MOUSE_DOWN = 'mouseDown';
  MouseEvent.MOUSE_UP = 'mouseUp';
  MouseEvent.MOUSE_MOVE = 'mouseMove';
  MouseEvent.MOUSE_OVER = 'mouseOver';
  MouseEvent.MOUSE_OUT = 'mouseOut';

  // ---- display ----
  function makeLoaderInfo() {
    var bytes = new ByteArray();
    // Minimal SWF-like payload so version_hash can iterate bytes[i]
    bytes.writeUTFBytes('FWS');
    bytes.writeByte(9);
    bytes.writeUnsignedInt(64);
    bytes.position = 0;
    return {
      bytesLoaded: 1,
      bytesTotal: 1,
      bytes: bytes,
      // Non-empty so `.url.search("http")` / `.indexOf("file:")` don't throw
      url: 'http://localhost/swoof.swf',
      parameters: {},
      contentType: 'application/x-shockwave-flash',
      swfVersion: 9,
      width: 0,
      height: 0,
      frameRate: 30,
    };
  }
  function DisplayObject() {
    EventDispatcher.call(this);
    this.x = 0; this.y = 0; this.z = 0;
    this.scaleX = 1; this.scaleY = 1; this.scaleZ = 1;
    this.rotation = 0; this.rotationX = 0; this.rotationY = 0; this.rotationZ = 0;
    this.alpha = 1; this.visible = true;
    this.width = 0; this.height = 0; this.name = '';
    this.parent = null; this.stage = null; this.mask = null; this.filters = null;
    this.root = null;
    this.transform = new Transform();
    this.loaderInfo = makeLoaderInfo();
  }
  DisplayObject.prototype = Object.create(EventDispatcher.prototype);
  DisplayObject.prototype.constructor = DisplayObject;
  DisplayObject.prototype.getBounds = function () {
    return new Rectangle(this.x, this.y, this.width || 0, this.height || 0);
  };
  DisplayObject.prototype.getRect = function () { return this.getBounds(); };
  DisplayObject.prototype.hitTestObject = function (obj) {
    if (!obj) return false;
    var a = globalBounds(this), b = globalBounds(obj);
    return !!(a && b && a.intersects(b));
  };
  DisplayObject.prototype.hitTestPoint = function (x, y, shapeFlag) {
    var p = this.globalToLocal(new Point(x, y));
    var bounds = this.graphics && this.graphics.getBounds ? this.graphics.getBounds() : null;
    var w = this.width || (bounds && bounds.width) || 0;
    var h = this.height || (bounds && bounds.height) || 0;
    var bx = bounds ? bounds.x : 0, by = bounds ? bounds.y : 0;
    if (!(p.x >= bx && p.y >= by && p.x < bx + w && p.y < by + h)) return false;
    if (shapeFlag && this.graphics && this.graphics.containsPoint) return this.graphics.containsPoint(p.x, p.y);
    if (shapeFlag && this.bitmapData && this.bitmapData.getPixel32) {
      return (this.bitmapData.getPixel32(Math.floor(p.x), Math.floor(p.y)) >>> 24) !== 0;
    }
    return true;
  };
  DisplayObject.prototype.localToGlobal = function (p) {
    p = p ? new Point(p.x, p.y) : new Point();
    var node = this;
    while (node) {
      var rot = ((+node.rotation || 0) * Math.PI) / 180;
      var sx = node.scaleX == null ? 1 : +node.scaleX;
      var sy = node.scaleY == null ? 1 : +node.scaleY;
      var x = p.x * sx;
      var y = p.y * sy;
      if (rot) {
        var cos = Math.cos(rot), sin = Math.sin(rot);
        var nx = x * cos - y * sin;
        var ny = x * sin + y * cos;
        x = nx; y = ny;
      }
      p.x = x + (+node.x || 0);
      p.y = y + (+node.y || 0);
      node = node.parent;
    }
    return p;
  };
  DisplayObject.prototype.globalToLocal = function (p) {
    p = p ? new Point(p.x, p.y) : new Point();
    var chain = [];
    var node = this;
    while (node) { chain.push(node); node = node.parent; }
    for (var i = chain.length - 1; i >= 0; i--) {
      node = chain[i];
      p.x -= +node.x || 0;
      p.y -= +node.y || 0;
      var rot = ((+node.rotation || 0) * Math.PI) / 180;
      var sx = node.scaleX == null ? 1 : +node.scaleX;
      var sy = node.scaleY == null ? 1 : +node.scaleY;
      if (rot) {
        var cos = Math.cos(-rot), sin = Math.sin(-rot);
        var nx = p.x * cos - p.y * sin;
        var ny = p.x * sin + p.y * cos;
        p.x = nx; p.y = ny;
      }
      if (sx) p.x /= sx;
      if (sy) p.y /= sy;
    }
    return p;
  };

  function InteractiveObject() {
    DisplayObject.call(this);
    this.mouseEnabled = true;
    this.tabEnabled = false;
  }
  InteractiveObject.prototype = Object.create(DisplayObject.prototype);
  InteractiveObject.prototype.constructor = InteractiveObject;

  function DisplayObjectContainer() {
    InteractiveObject.call(this);
    this._children = [];
    this.mouseChildren = true;
  }
  DisplayObjectContainer.prototype = Object.create(InteractiveObject.prototype);
  DisplayObjectContainer.prototype.constructor = DisplayObjectContainer;
  Object.defineProperty(DisplayObjectContainer.prototype, 'numChildren', {
    get: function () { return this._children.length; },
  });
  DisplayObjectContainer.prototype.addChild = function (c) {
    if (c) {
      if (c.parent && typeof c.parent.removeChild === 'function') c.parent.removeChild(c);
      c.parent = this;
      this._children.push(c);
      try {
        if (typeof globalThis.__swoof_bindAs3SymbolInstance === 'function') {
          globalThis.__swoof_bindAs3SymbolInstance(c);
        }
      } catch (_) {}
    }
    return c;
  };
  DisplayObjectContainer.prototype.addChildAt = function (c, i) {
    if (c) {
      i = i | 0;
      if (i < 0 || i > this._children.length) throw new RangeError('The supplied index is out of bounds.');
      var oldParent = c.parent;
      var oldIndex = oldParent === this ? this._children.indexOf(c) : -1;
      if (oldParent && typeof oldParent.removeChild === 'function') oldParent.removeChild(c);
      if (oldIndex >= 0 && oldIndex < i) i--;
      c.parent = this;
      this._children.splice(i, 0, c);
      try {
        if (typeof globalThis.__swoof_bindAs3SymbolInstance === 'function') {
          globalThis.__swoof_bindAs3SymbolInstance(c);
        }
      } catch (_) {}
    }
    return c;
  };
  DisplayObjectContainer.prototype.removeChild = function (c) {
    var i = this._children.indexOf(c);
    if (i >= 0) {
      this._children.splice(i, 1);
      if (c.parent === this) c.parent = null;
    }
    return c;
  };
  DisplayObjectContainer.prototype.removeChildAt = function (i) {
    var c = this._children.splice(i | 0, 1)[0];
    if (c) c.parent = null;
    return c;
  };
  DisplayObjectContainer.prototype.getChildAt = function (i) { return this._children[i | 0]; };
  DisplayObjectContainer.prototype.getChildIndex = function (c) { return this._children.indexOf(c); };
  DisplayObjectContainer.prototype.getChildByName = function (n) {
    for (var i = 0; i < this._children.length; i++) {
      if (this._children[i].name === n) return this._children[i];
    }
    return null;
  };
  DisplayObjectContainer.prototype.contains = function (c) {
    return this._children.indexOf(c) >= 0;
  };
  DisplayObjectContainer.prototype.setChildIndex = function (c, i) {
    var old = this._children.indexOf(c);
    i = i | 0;
    if (old < 0) throw new Error('The supplied DisplayObject must be a child of the caller.');
    if (i < 0 || i >= this._children.length) throw new RangeError('The supplied index is out of bounds.');
    if (old === i) return;
    this._children.splice(old, 1);
    this._children.splice(i, 0, c);
  };
  DisplayObjectContainer.prototype.swapChildren = function (a, b) {
    var ai = this._children.indexOf(a), bi = this._children.indexOf(b);
    if (ai < 0 || bi < 0) throw new Error('Both DisplayObjects must be children of the caller.');
    this.swapChildrenAt(ai, bi);
  };
  DisplayObjectContainer.prototype.swapChildrenAt = function (a, b) {
    a = a | 0; b = b | 0;
    if (a < 0 || b < 0 || a >= this._children.length || b >= this._children.length) {
      throw new RangeError('The supplied index is out of bounds.');
    }
    var tmp = this._children[a];
    this._children[a] = this._children[b];
    this._children[b] = tmp;
  };
  DisplayObjectContainer.prototype.getObjectsUnderPoint = function (point) {
    var out = [];
    if (!point) return out;
    for (var i = this._children.length - 1; i >= 0; i--) {
      var child = this._children[i];
      if (child && child.visible !== false && typeof child.hitTestPoint === 'function' &&
          child.hitTestPoint(+point.x || 0, +point.y || 0, true)) out.push(child);
    }
    return out;
  };
  DisplayObjectContainer.prototype.hitTestPoint = function (x, y, shapeFlag) {
    for (var i = this._children.length - 1; i >= 0; i--) {
      var child = this._children[i];
      if (child && child.visible !== false && child.hitTestPoint(x, y, shapeFlag)) return true;
    }
    return DisplayObject.prototype.hitTestPoint.call(this, x, y, shapeFlag);
  };

  function globalBounds(object) {
    if (!object) return null;
    var bounds = object.graphics && object.graphics.getBounds ? object.graphics.getBounds() : null;
    var x = bounds ? bounds.x : 0, y = bounds ? bounds.y : 0;
    var w = object.width || (bounds && bounds.width) || 0;
    var h = object.height || (bounds && bounds.height) || 0;
    if (!w || !h) return null;
    var pts = [
      object.localToGlobal(new Point(x, y)), object.localToGlobal(new Point(x + w, y)),
      object.localToGlobal(new Point(x, y + h)), object.localToGlobal(new Point(x + w, y + h)),
    ];
    var xs = pts.map(function (p) { return p.x; }), ys = pts.map(function (p) { return p.y; });
    var left = Math.min.apply(Math, xs), top = Math.min.apply(Math, ys);
    return new Rectangle(left, top, Math.max.apply(Math, xs) - left, Math.max.apply(Math, ys) - top);
  }

  function cssColor(color, alpha) {
    var c = (color | 0) >>> 0;
    var a = alpha == null ? 1 : +alpha;
    if (!(a >= 0)) a = 1;
    if (a > 1) a = 1;
    var r = (c >> 16) & 255;
    var g = (c >> 8) & 255;
    var b = c & 255;
    if (a >= 1) {
      return '#' + [r, g, b].map(function (v) { return v.toString(16).padStart(2, '0'); }).join('');
    }
    return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  }

  /** Canvas-backed AS3/AS2 Graphics — records commands, replayed in renderTree. */
  function Graphics() {
    this._cmds = [];
    this._fill = null;
    this._line = null;
  }
  Graphics.prototype.clear = function () {
    this._cmds = [];
    this._fill = null;
    this._line = null;
  };
  Graphics.prototype.beginFill = function (color, alpha) {
    this._fill = { color: cssColor(color, alpha), alpha: alpha == null ? 1 : +alpha };
    this._cmds.push({ op: 'fill', fill: this._fill });
  };
  Graphics.prototype.beginBitmapFill = function (bitmap, matrix, repeat) {
    this._fill = { bitmap: bitmap, matrix: matrix, repeat: repeat !== false };
    this._cmds.push({ op: 'fill', fill: this._fill });
  };
  Graphics.prototype.beginGradientFill = function (type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio) {
    this._fill = { gradientType: type || 'linear', colors: colors || [], alphas: alphas || [], ratios: ratios || [], matrix: matrix || null, focalPointRatio: +focalPointRatio || 0 };
    this._cmds.push({ op: 'fill', fill: this._fill });
  };
  Graphics.prototype.endFill = function () {
    this._cmds.push({ op: 'endFill' });
    this._fill = null;
  };
  Graphics.prototype.lineStyle = function (thickness, color, alpha) {
    this._line = {
      width: thickness == null ? 0 : +thickness,
      color: cssColor(color == null ? 0 : color, alpha),
    };
    this._cmds.push({ op: 'lineStyle', line: this._line });
  };
  Graphics.prototype.moveTo = function (x, y) { this._cmds.push({ op: 'M', x: +x || 0, y: +y || 0 }); };
  Graphics.prototype.lineTo = function (x, y) { this._cmds.push({ op: 'L', x: +x || 0, y: +y || 0 }); };
  Graphics.prototype.curveTo = function (cx, cy, x, y) {
    this._cmds.push({ op: 'Q', cx: +cx || 0, cy: +cy || 0, x: +x || 0, y: +y || 0 });
  };
  Graphics.prototype.cubicCurveTo = function (c1x, c1y, c2x, c2y, x, y) {
    this._cmds.push({ op: 'C', c1x: +c1x || 0, c1y: +c1y || 0, c2x: +c2x || 0, c2y: +c2y || 0, x: +x || 0, y: +y || 0 });
  };
  Graphics.prototype.drawRect = function (x, y, w, h) {
    x = +x || 0; y = +y || 0; w = +w || 0; h = +h || 0;
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.lineTo(x, y);
    this.endFill();
  };
  Graphics.prototype.drawCircle = function (x, y, r) {
    x = +x || 0; y = +y || 0; r = +r || 0;
    this._cmds.push({ op: 'circle', x: x, y: y, r: Math.abs(r) });
    this.endFill();
  };
  Graphics.prototype.drawRoundRect = function (x, y, w, h, ellipseW, ellipseH) {
    x = +x || 0; y = +y || 0; w = +w || 0; h = +h || 0;
    var rx = Math.min(Math.abs(+ellipseW || 0) / 2, Math.abs(w) / 2);
    var ry = Math.min(Math.abs(ellipseH == null ? ellipseW : ellipseH) / 2, Math.abs(h) / 2);
    var p = new Path2D(), k = 0.5522847498;
    var sx = w < 0 ? -1 : 1, sy = h < 0 ? -1 : 1;
    var l = x, t = y, r = x + w, b = y + h;
    p.moveTo(l + sx * rx, t);
    p.lineTo(r - sx * rx, t); p.bezierCurveTo(r - sx * rx + sx * rx * k, t, r, t + sy * ry - sy * ry * k, r, t + sy * ry);
    p.lineTo(r, b - sy * ry); p.bezierCurveTo(r, b - sy * ry + sy * ry * k, r - sx * rx + sx * rx * k, b, r - sx * rx, b);
    p.lineTo(l + sx * rx, b); p.bezierCurveTo(l + sx * rx - sx * rx * k, b, l, b - sy * ry + sy * ry * k, l, b - sy * ry);
    p.lineTo(l, t + sy * ry); p.bezierCurveTo(l, t + sy * ry - sy * ry * k, l + sx * rx - sx * rx * k, t, l + sx * rx, t);
    p.closePath();
    this._cmds.push({ op: 'path', path: p });
    this.endFill();
  };
  Graphics.prototype.getBounds = function () {
    var xs = [], ys = [];
    for (var i = 0; i < this._cmds.length; i++) {
      var c = this._cmds[i];
      if (c.x != null) xs.push(c.x);
      if (c.y != null) ys.push(c.y);
      if (c.cx != null) xs.push(c.cx);
      if (c.cy != null) ys.push(c.cy);
      if (c.c1x != null) { xs.push(c.c1x, c.c2x); ys.push(c.c1y, c.c2y); }
      if (c.r != null) { xs.push(c.x - c.r, c.x + c.r); ys.push(c.y - c.r, c.y + c.r); }
    }
    if (!xs.length || !ys.length) return new Rectangle();
    var x0 = Math.min.apply(Math, xs), y0 = Math.min.apply(Math, ys);
    return new Rectangle(x0, y0, Math.max.apply(Math, xs) - x0, Math.max.apply(Math, ys) - y0);
  };
  Graphics.prototype.containsPoint = function (x, y) {
    if (typeof Path2D === 'undefined' || typeof document === 'undefined') return false;
    var ctx = Graphics._hitCtx;
    if (!ctx) {
      var canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
      ctx = Graphics._hitCtx = canvas.getContext('2d');
    }
    if (!ctx) return false;
    var path = new Path2D(), found = false;
    for (var i = 0; i < this._cmds.length; i++) {
      var c = this._cmds[i];
      if (c.op === 'fill' || c.op === 'endFill') {
        if (found && ctx.isPointInPath(path, x, y)) return true;
        path = new Path2D(); found = false;
      } else if (c.op === 'M') { path.moveTo(c.x, c.y); found = true; }
      else if (c.op === 'L') path.lineTo(c.x, c.y);
      else if (c.op === 'Q') path.quadraticCurveTo(c.cx, c.cy, c.x, c.y);
      else if (c.op === 'C') path.bezierCurveTo(c.c1x, c.c1y, c.c2x, c.c2y, c.x, c.y);
      else if (c.op === 'circle') path.arc(c.x, c.y, c.r, 0, Math.PI * 2);
      else if (c.op === 'path') { if (ctx.isPointInPath(c.path, x, y)) return true; }
    }
    return found && ctx.isPointInPath(path, x, y);
  };
  Graphics.prototype._paint = function (ctx) {
    if (!ctx || !this._cmds.length) return;
    var path = null;
    var filling = false;
    var fillStyle = null;
    var stroking = false;
    function flush() {
      if (!path) return;
      if (filling && fillStyle) {
        ctx.fillStyle = fillStyle;
        ctx.fill(path);
      }
      if (stroking) ctx.stroke(path);
      path = null;
    }
    for (var i = 0; i < this._cmds.length; i++) {
      var c = this._cmds[i];
      if (c.op === 'fill') {
        flush();
        filling = true;
        if (c.fill && c.fill.gradientType) {
          var m = c.fill.matrix || new Matrix();
          ctx.save();
          try { ctx.transform(m.a, m.b, m.c, m.d, m.tx, m.ty); } catch (_) {}
          var grad = c.fill.gradientType === 'radial'
            ? ctx.createRadialGradient(0, 0, 0, 0, 0, 819.2)
            : ctx.createLinearGradient(-819.2, 0, 819.2, 0);
          var colors = c.fill.colors, ratios = c.fill.ratios, alphas = c.fill.alphas;
          for (var gi = 0; gi < colors.length; gi++) {
            var gc = colors[gi] >>> 0;
            grad.addColorStop(Math.max(0, Math.min(1, (ratios[gi] == null ? gi * 255 / Math.max(1, colors.length - 1) : ratios[gi]) / 255)),
              cssColor(gc, alphas[gi] == null ? 1 : alphas[gi]));
          }
          ctx.restore();
          fillStyle = grad;
        } else if (c.fill && c.fill.bitmap) {
          var bmp = c.fill.bitmap;
          var img = bmp && (bmp._img || bmp.bitmapData && bmp.bitmapData._img || bmp);
          if (img && typeof document !== 'undefined') {
            try {
              fillStyle = ctx.createPattern(img, c.fill.repeat ? 'repeat' : 'no-repeat') || '#888';
              if (fillStyle && c.fill.matrix && typeof fillStyle.setTransform === 'function') {
                var bm = c.fill.matrix;
                fillStyle.setTransform(typeof DOMMatrix !== 'undefined'
                  ? new DOMMatrix([bm.a, bm.b, bm.c, bm.d, bm.tx, bm.ty])
                  : { a: bm.a, b: bm.b, c: bm.c, d: bm.d, e: bm.tx, f: bm.ty });
              }
            } catch (_) { fillStyle = '#888'; }
          } else fillStyle = '#888';
        } else {
          fillStyle = (c.fill && c.fill.color) || '#000';
        }
        path = new Path2D();
      } else if (c.op === 'endFill') {
        flush();
        filling = false;
        fillStyle = null;
      } else if (c.op === 'lineStyle') {
        if (c.line && c.line.width > 0) {
          stroking = true;
          ctx.strokeStyle = c.line.color;
          ctx.lineWidth = c.line.width;
        } else stroking = false;
      } else if (c.op === 'M') {
        if (!path) path = new Path2D();
        path.moveTo(c.x, c.y);
      } else if (c.op === 'L') {
        if (!path) path = new Path2D();
        path.lineTo(c.x, c.y);
      } else if (c.op === 'Q') {
        if (!path) path = new Path2D();
        path.quadraticCurveTo(c.cx, c.cy, c.x, c.y);
      } else if (c.op === 'C') {
        if (!path) path = new Path2D();
        path.bezierCurveTo(c.c1x, c.c1y, c.c2x, c.c2y, c.x, c.y);
      } else if (c.op === 'circle') {
        if (!path) path = new Path2D();
        path.arc(c.x, c.y, c.r, 0, Math.PI * 2);
      } else if (c.op === 'path') {
        flush();
        if (filling && fillStyle) { ctx.fillStyle = fillStyle; ctx.fill(c.path); }
        if (stroking) ctx.stroke(c.path);
      }
    }
    flush();
  };

  function Sprite() {
    DisplayObjectContainer.call(this);
    this.graphics = new Graphics();
    this.buttonMode = false;
    this.useHandCursor = true;
  }
  Sprite.prototype = Object.create(DisplayObjectContainer.prototype);
  Sprite.prototype.constructor = Sprite;

  function Shape() {
    DisplayObject.call(this);
    this.graphics = new Graphics();
  }
  Shape.prototype = Object.create(DisplayObject.prototype);
  Shape.prototype.constructor = Shape;

  function TextFormat(font, size, color, bold, italic, underline, url, target, align, leftMargin, rightMargin, indent, leading) {
    this.font = font || null;
    this.size = size == null ? null : size;
    this.color = color == null ? null : color;
    this.bold = bold == null ? null : !!bold;
    this.italic = italic == null ? null : !!italic;
    this.underline = underline == null ? null : !!underline;
    this.url = url || null;
    this.target = target || null;
    this.align = align || null;
    this.leftMargin = leftMargin == null ? null : leftMargin;
    this.rightMargin = rightMargin == null ? null : rightMargin;
    this.indent = indent == null ? null : indent;
    this.leading = leading == null ? null : leading;
    this.letterSpacing = null;
    this.kerning = null;
    this.tabStops = null;
    this.bullet = null;
  }
  TextFormat.prototype.clone = function () {
    var t = new TextFormat(this.font, this.size, this.color, this.bold, this.italic, this.underline,
      this.url, this.target, this.align, this.leftMargin, this.rightMargin, this.indent, this.leading);
    t.letterSpacing = this.letterSpacing;
    t.kerning = this.kerning;
    return t;
  };

  function TextField() {
    InteractiveObject.call(this);
    this.type = TextFieldType.DYNAMIC;
    this.text = '';
    this.htmlText = '';
    this.defaultTextFormat = new TextFormat();
    this.textColor = 0;
    this.background = false;
    this.backgroundColor = 0xffffff;
    this.border = false;
    this.borderColor = 0;
    this.selectable = true;
    this.wordWrap = false;
    this.multiline = false;
    this.embedFonts = false;
    this.autoSize = 'none';
    this.maxChars = 0;
    this.restrict = null;
    this.scrollH = 0;
    this.scrollV = 1;
    this.maxScrollH = 0;
    this.maxScrollV = 1;
    this.numLines = 1;
    this.length = 0;
    this.mouseWheelEnabled = true;
    this.selectionBeginIndex = 0;
    this.selectionEndIndex = 0;
  }
  TextField.prototype = Object.create(InteractiveObject.prototype);
  TextField.prototype.constructor = TextField;
  TextField.prototype.appendText = function (s) {
    this.text = (this.text || '') + (s == null ? '' : String(s));
    this.length = this.text.length;
    this.htmlText = this.text;
  };
  TextField.prototype.replaceText = function (begin, end, text) {
    var t = this.text || '';
    this.text = t.slice(0, begin | 0) + (text == null ? '' : String(text)) + t.slice(end | 0);
    this.length = this.text.length;
    this.htmlText = this.text;
  };
  TextField.prototype.setTextFormat = function (format) {
    if (format) this.defaultTextFormat = format;
  };
  TextField.prototype.getTextFormat = function () {
    return this.defaultTextFormat ? this.defaultTextFormat.clone() : new TextFormat();
  };
  TextField.prototype.setSelection = function (beginIndex, endIndex) {
    var len = String(this.text || '').length;
    var begin = Math.max(0, Math.min(len, beginIndex | 0));
    var end = Math.max(0, Math.min(len, endIndex | 0));
    this.selectionBeginIndex = Math.min(begin, end);
    this.selectionEndIndex = Math.max(begin, end);
  };
  TextField.prototype.getLineText = function () { return this.text || ''; };
  TextField.prototype.getLineMetrics = function () {
    return { ascent: 10, descent: 3, height: 13, width: this.width || 0, leading: 0, x: 0 };
  };

  function LoaderInfo() {
    EventDispatcher.call(this);
    var li = makeLoaderInfo();
    for (var k in li) this[k] = li[k];
    this.content = null;
    this.loader = null;
    this.sharedEvents = new EventDispatcher();
    this.applicationDomain = null;
  }
  LoaderInfo.prototype = Object.create(EventDispatcher.prototype);
  LoaderInfo.prototype.constructor = LoaderInfo;

  function Loader() {
    DisplayObjectContainer.call(this);
    this.content = null;
    this.contentLoaderInfo = new LoaderInfo();
    this.contentLoaderInfo.loader = this;
  }
  Loader.prototype = Object.create(DisplayObjectContainer.prototype);
  Loader.prototype.constructor = Loader;
  Loader.prototype.load = function (request, context) {
    var self = this;
    var info = this.contentLoaderInfo;
    info.url = request && request.url || '';
    try { info.dispatchEvent(new Event(Event.OPEN)); } catch (_) {}
    if (typeof Image === 'undefined' || !info.url) {
      setTimeout(function () { info.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, 'Loader supports image URLs only')); }, 0);
      return;
    }
    var image = new Image();
    this._pendingImage = image;
    image.onload = function () { self._finishImageLoad(image); };
    image.onerror = function () {
      self._pendingImage = null;
      try { info.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, 'Unable to load image')); } catch (_) {}
    };
    image.src = String(info.url);
  };
  Loader.prototype.loadBytes = function (bytes, context) {
    var raw = bytes && typeof bytes._getU8 === 'function' ? bytes._getU8()
      : bytes instanceof Uint8Array ? bytes : null;
    if (!raw || typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
      setTimeout(function () {
        try { this.contentLoaderInfo.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, 'Unsupported Loader bytes')); } catch (_) {}
      }.bind(this), 0);
      return;
    }
    var type = raw[0] === 0xff && raw[1] === 0xd8 ? 'image/jpeg'
      : raw[0] === 0x89 && raw[1] === 0x50 ? 'image/png'
        : raw[0] === 0x47 && raw[1] === 0x49 ? 'image/gif' : 'application/octet-stream';
    var url = URL.createObjectURL(new Blob([raw], { type: type }));
    this.contentLoaderInfo.url = '';
    try { this.contentLoaderInfo.dispatchEvent(new Event(Event.OPEN)); } catch (_) {}
    if (type === 'application/octet-stream' || typeof Image === 'undefined') {
      URL.revokeObjectURL(url);
      setTimeout(function () {
        try { this.contentLoaderInfo.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, 'Loader supports image bytes only')); } catch (_) {}
      }.bind(this), 0);
      return;
    }
    var image = new Image(), self = this;
    this._pendingImage = image;
    image.onload = function () { URL.revokeObjectURL(url); self._finishImageLoad(image); };
    image.onerror = function () {
      URL.revokeObjectURL(url); self._pendingImage = null;
      try { self.contentLoaderInfo.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, 'Unable to decode image bytes')); } catch (_) {}
    };
    image.src = url;
  };
  Loader.prototype._finishImageLoad = function (image) {
    this._pendingImage = null;
    var bitmapData = Object.create(BitmapData.prototype);
    bitmapData.width = image.naturalWidth || image.width || 0;
    bitmapData.height = image.naturalHeight || image.height || 0;
    bitmapData.transparent = true;
    bitmapData.rect = new Rectangle(0, 0, bitmapData.width, bitmapData.height);
    bitmapData._canvas = null; bitmapData._ctx = null; bitmapData._img = image;
    var bitmap = new Bitmap(bitmapData);
    this.unload();
    this.content = this.contentLoaderInfo.content = bitmap;
    this.addChild(bitmap);
    try { this.contentLoaderInfo.dispatchEvent(new Event(Event.INIT)); } catch (_) {}
    try { this.contentLoaderInfo.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
    try { this.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
  };
  Loader.prototype.unload = function () {
    for (var i = this.numChildren - 1; i >= 0; i--) this.removeChildAt(i);
    this.content = null;
    this.contentLoaderInfo.content = null;
  };
  Loader.prototype.unloadAndStop = function (gc) {
    if (this.content && this.content.stop) { try { this.content.stop(); } catch (_) {} }
    this.unload();
  };
  Loader.prototype.close = function () {
    if (this._pendingImage) { this._pendingImage.onload = this._pendingImage.onerror = null; this._pendingImage = null; }
  };

  function MovieClip() {
    // AS3 cast: MovieClip(obj) → obj (not a construct)
    if (!(this instanceof MovieClip)) {
      return arguments.length ? arguments[0] : undefined;
    }
    Sprite.call(this);
    this.currentFrame = 1;
    this.totalFrames = 1;
    this.framesLoaded = 1;
    this.currentLabel = null;
    this.currentLabels = [];
    this.scenes = [{ name: 'Scene 1', numFrames: 1 }];
    this.currentScene = this.scenes[0];
    this.enabled = true;
    this.trackAsMenu = false;
    this._playing = true;
  }
  MovieClip.prototype = Object.create(Sprite.prototype);
  MovieClip.prototype.constructor = MovieClip;
  function _hostTimeline() {
    try {
      return (typeof global !== 'undefined' && global.__swoof && global.__swoof.timeline) || null;
    } catch (_) { return null; }
  }
  MovieClip.prototype.play = function () {
    this._playing = true;
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline();
      if (tl && tl.play) tl.play();
    }
  };
  MovieClip.prototype.stop = function () {
    this._playing = false;
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline();
      if (tl && tl.stop) tl.stop();
    }
  };
  MovieClip.prototype.gotoAndPlay = function (f, scene) {
    if (typeof f === 'number') this.currentFrame = f | 0;
    this._playing = true;
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline();
      if (tl && tl.gotoAndPlay) { tl.gotoAndPlay(f, scene); return; }
    }
  };
  MovieClip.prototype.gotoAndStop = function (f, scene) {
    if (typeof f === 'number') this.currentFrame = f | 0;
    this._playing = false;
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline();
      if (tl && tl.gotoAndStop) { tl.gotoAndStop(f, scene); return; }
    }
  };
  MovieClip.prototype.nextFrame = function () { this.currentFrame++; };
  MovieClip.prototype.prevFrame = function () { if (this.currentFrame > 1) this.currentFrame--; };
  MovieClip.prototype.nextScene = function () {
    var tl = _hostTimeline(); if (this._swoofHostTimeline && tl && tl.nextScene) tl.nextScene();
  };
  MovieClip.prototype.prevScene = function () {
    var tl = _hostTimeline(); if (this._swoofHostTimeline && tl && tl.prevScene) tl.prevScene();
  };
  MovieClip.prototype.getBytesLoaded = function () { return 1; };
  MovieClip.prototype.getBytesTotal = function () { return 1; };
  /**
   * Flash Player API: addFrameScript(frameIndex0, fn, frameIndex0, fn, ...)
   * frame indices are 0-based (constructor of timeline scripts).
   */
  MovieClip.prototype.addFrameScript = function () {
    if (!this._frameScripts) this._frameScripts = Object.create(null);
    for (var i = 0; i + 1 < arguments.length; i += 2) {
      var fi = arguments[i] | 0;
      var fn = arguments[i + 1];
      if (typeof fn !== 'function') continue;
      if (!this._frameScripts[fi]) this._frameScripts[fi] = [];
      this._frameScripts[fi].push(fn);
    }
  };

  function SimpleButton() {
    InteractiveObject.call(this);
    this.enabled = true;
    this.upState = null;
    this.overState = null;
    this.downState = null;
    this.hitTestState = null;
  }
  SimpleButton.prototype = Object.create(InteractiveObject.prototype);
  SimpleButton.prototype.constructor = SimpleButton;

  function BitmapData(w, h, transparent, fillColor) {
    this.width = Math.max(0, w | 0);
    this.height = Math.max(0, h | 0);
    this.transparent = transparent !== false;
    this.rect = new Rectangle(0, 0, this.width, this.height);
    this._canvas = null;
    this._ctx = null;
    this._img = null;
    if (this.width && this.height && typeof document !== 'undefined') {
      this._canvas = document.createElement('canvas');
      this._canvas.width = this.width;
      this._canvas.height = this.height;
      this._ctx = this._canvas.getContext('2d');
      this._img = this._canvas;
      if (fillColor != null) this.fillRect(this.rect, fillColor >>> 0);
    }
  }
  BitmapData.prototype._ensure = function () {
    if (this._ctx) return true;
    if (!this.width || !this.height || typeof document === 'undefined') return false;
    this._canvas = document.createElement('canvas');
    this._canvas.width = this.width;
    this._canvas.height = this.height;
    this._ctx = this._canvas.getContext('2d');
    this._img = this._canvas;
    return true;
  };
  BitmapData.prototype.clone = function () {
    var b = new BitmapData(this.width, this.height, this.transparent);
    if (this._canvas && b._ensure()) b._ctx.drawImage(this._canvas, 0, 0);
    else if (this._img && b._ensure()) {
      try { b._ctx.drawImage(this._img, 0, 0); } catch (_) {}
    }
    return b;
  };
  BitmapData.prototype.dispose = function () {
    this._ctx = null;
    this._canvas = null;
    this._img = null;
    this.width = 0;
    this.height = 0;
  };
  BitmapData.prototype.fillRect = function (rect, color) {
    if (!this._ensure() || !rect) return;
    var a = this.transparent ? ((color >>> 24) & 255) / 255 : 1;
    var r = (color >>> 16) & 255;
    var g = (color >>> 8) & 255;
    var b = color & 255;
    this._ctx.fillStyle = 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
    this._ctx.fillRect(rect.x || 0, rect.y || 0, rect.width || 0, rect.height || 0);
  };
  BitmapData.prototype.copyPixels = function (source, sourceRect, destPoint, alphaBitmapData, alphaPoint, mergeAlpha) {
    if (!this._ensure() || !source || !sourceRect || !destPoint) return;
    var srcImg = source._canvas || source._img;
    if (!srcImg) return;
    try {
      this._ctx.drawImage(
        srcImg,
        sourceRect.x || 0, sourceRect.y || 0, sourceRect.width || 0, sourceRect.height || 0,
        destPoint.x || 0, destPoint.y || 0, sourceRect.width || 0, sourceRect.height || 0
      );
    } catch (_) {}
  };
  BitmapData.prototype.colorTransform = function (rect, ct) {
    if (!this._ensure() || !rect || !ct) return;
    try {
      var img = this._ctx.getImageData(rect.x || 0, rect.y || 0, rect.width || 0, rect.height || 0);
      var d = img.data;
      for (var i = 0; i < d.length; i += 4) {
        d[i] = d[i] * ct.redMultiplier + ct.redOffset;
        d[i + 1] = d[i + 1] * ct.greenMultiplier + ct.greenOffset;
        d[i + 2] = d[i + 2] * ct.blueMultiplier + ct.blueOffset;
        d[i + 3] = d[i + 3] * ct.alphaMultiplier + ct.alphaOffset;
      }
      this._ctx.putImageData(img, rect.x || 0, rect.y || 0);
    } catch (_) {}
  };
  BitmapData.prototype.getPixel = function (x, y) {
    if (!this._ensure()) return 0;
    try {
      var d = this._ctx.getImageData(x | 0, y | 0, 1, 1).data;
      return ((d[0] << 16) | (d[1] << 8) | d[2]) >>> 0;
    } catch (_) { return 0; }
  };
  BitmapData.prototype.getPixel32 = function (x, y) {
    if (!this._ensure()) return 0;
    try {
      var d = this._ctx.getImageData(x | 0, y | 0, 1, 1).data;
      return ((d[3] << 24) | (d[0] << 16) | (d[1] << 8) | d[2]) >>> 0;
    } catch (_) { return 0; }
  };
  BitmapData.prototype.setPixel = function (x, y, color) {
    this.setPixel32(x, y, 0xff000000 | (color & 0xffffff));
  };
  BitmapData.prototype.setPixel32 = function (x, y, color) {
    if (!this._ensure()) return;
    var a = (color >>> 24) & 255;
    var r = (color >>> 16) & 255;
    var g = (color >>> 8) & 255;
    var b = color & 255;
    this._ctx.fillStyle = 'rgba(' + r + ',' + g + ',' + b + ',' + (a / 255) + ')';
    this._ctx.fillRect(x | 0, y | 0, 1, 1);
  };
  BitmapData.prototype.draw = function (source, matrix, colorTransform, blendMode, clipRect, smoothing) {
    if (!this._ensure() || !source) return;
    var img = source._canvas || source._img ||
      (source.bitmapData && (source.bitmapData._canvas || source.bitmapData._img)) ||
      source;
    if (!img || typeof img !== 'object') return;
    this._ctx.save();
    if (clipRect) {
      this._ctx.beginPath();
      this._ctx.rect(clipRect.x || 0, clipRect.y || 0, clipRect.width || 0, clipRect.height || 0);
      this._ctx.clip();
    }
    var composite = blendModeToCanvas(blendMode);
    if (composite) this._ctx.globalCompositeOperation = composite;
    this._ctx.imageSmoothingEnabled = smoothing !== false;
    if (matrix) {
      this._ctx.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty);
    }
    try { this._ctx.drawImage(img, 0, 0); } catch (_) {}
    this._ctx.restore();
    if (colorTransform) this.colorTransform(clipRect || this.rect, colorTransform);
  };
  BitmapData.prototype.noise = function (randomSeed, low, high, channelOptions, grayScale) {
    if (!this._ensure()) return;
    low = low == null ? 0 : Math.max(0, Math.min(255, low | 0));
    high = high == null ? 255 : Math.max(low, Math.min(255, high | 0));
    channelOptions = channelOptions == null ? 7 : channelOptions | 0;
    var state = randomSeed | 0;
    function byte() { state = (state * 1664525 + 1013904223) | 0; return low + ((state >>> 0) % (high - low + 1)); }
    try {
      var image = this._ctx.createImageData(this.width, this.height), d = image.data;
      for (var i = 0; i < d.length; i += 4) {
        var gray = grayScale ? byte() : 0;
        d[i] = channelOptions & 1 ? (grayScale ? gray : byte()) : 0;
        d[i + 1] = channelOptions & 2 ? (grayScale ? gray : byte()) : 0;
        d[i + 2] = channelOptions & 4 ? (grayScale ? gray : byte()) : 0;
        d[i + 3] = channelOptions & 8 ? byte() : (this.transparent ? 0 : 255);
      }
      this._ctx.putImageData(image, 0, 0);
    } catch (_) {}
  };
  BitmapData.prototype.scroll = function (x, y) {
    if (!this._ensure()) return;
    try {
      var img = this._ctx.getImageData(0, 0, this.width, this.height);
      this._ctx.clearRect(0, 0, this.width, this.height);
      this._ctx.putImageData(img, x | 0, y | 0);
    } catch (_) {}
  };

  /** DisplayObject wrapping a loaded HTMLImage / BitmapData. */
  function Bitmap(bitmapData) {
    DisplayObject.call(this);
    this.bitmapData = bitmapData || null;
    this.smoothing = true;
    if (bitmapData) {
      this.width = bitmapData.width || 0;
      this.height = bitmapData.height || 0;
    }
  }
  Bitmap.prototype = Object.create(DisplayObject.prototype);
  Bitmap.prototype.constructor = Bitmap;

  // ---- media / filters / ui / system ----
  function SoundTransform(vol, pan) {
    this.volume = vol == null ? 1 : +vol;
    this.pan = pan == null ? 0 : +pan;
    this.leftToLeft = 1;
    this.leftToRight = 0;
    this.rightToLeft = 0;
    this.rightToRight = 1;
  }
  function SoundChannel() {
    EventDispatcher.call(this);
    this.position = 0;
    this.soundTransform = new SoundTransform();
    this._audio = null;
    this._panner = null;
    this._sourceNode = null;
  }
  SoundChannel.prototype = Object.create(EventDispatcher.prototype);
  SoundChannel.prototype.constructor = SoundChannel;
  SoundChannel.prototype.stop = function () {
    if (this._audio) {
      try { if (this._sourceNode) this._sourceNode.disconnect(); } catch (_) {}
      try { if (this._panner) this._panner.disconnect(); } catch (_) {}
      try { this._audio.pause(); this._audio.currentTime = 0; } catch (_) {}
      this._audio = null;
      this._sourceNode = this._panner = null;
    }
  };
  SoundChannel.prototype._applyTransform = function () {
    var audio = this._audio, transform = this.soundTransform;
    if (!audio || !transform) return;
    try { audio.volume = Math.max(0, Math.min(1, +transform.volume || 0)); } catch (_) {}
    try {
      var AudioContextClass = typeof AudioContext !== 'undefined' ? AudioContext
        : typeof webkitAudioContext !== 'undefined' ? webkitAudioContext : null;
      if (AudioContextClass && !this._panner) {
        var context = SoundChannel._audioContext || (SoundChannel._audioContext = new AudioContextClass());
        this._sourceNode = context.createMediaElementSource(audio);
        this._panner = context.createStereoPanner ? context.createStereoPanner() : null;
        if (this._panner) {
          this._sourceNode.connect(this._panner);
          this._panner.connect(context.destination);
        } else this._sourceNode.connect(context.destination);
      }
      if (this._panner) this._panner.pan.value = Math.max(-1, Math.min(1, +transform.pan || 0));
    } catch (_) {}
  };
  Object.defineProperty(SoundChannel.prototype, 'soundTransform', {
    get: function () { return this._soundTransform || (this._soundTransform = new SoundTransform()); },
    set: function (value) { this._soundTransform = value || new SoundTransform(); this._applyTransform(); },
    configurable: true,
  });
  Object.defineProperty(SoundChannel.prototype, 'leftPeak', { get: function () { return 0; } });
  Object.defineProperty(SoundChannel.prototype, 'rightPeak', { get: function () { return 0; } });

  function Sound() {
    EventDispatcher.call(this);
    this.length = 0;
    this.url = null;
    this.bytesLoaded = 0;
    this.bytesTotal = 0;
    this.isStreaming = false;
    this._id = null;
    this._channel = null;
    this._audio = null;
  }
  Sound.prototype = Object.create(EventDispatcher.prototype);
  Sound.prototype.constructor = Sound;
  Sound.prototype.setVolume = function (value) {
    this._volume = Math.max(0, Math.min(100, +value || 0));
    if (this._channel && this._channel._audio) {
      try { this._channel._audio.volume = this._volume / 100; } catch (_) {}
    }
  };
  Sound.prototype.getVolume = function () { return this._volume == null ? 100 : this._volume; };
  Sound.prototype.load = function (req) {
    var self = this;
    var url = req && (req.url || req) || this.url;
    if (!url || typeof Audio === 'undefined') {
      setTimeout(function () {
        try { self.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR)); } catch (_) {}
      }, 0);
      return;
    }
    this.url = url;
    try {
      var audio = new Audio();
      audio.preload = 'auto';
      this._audio = audio;
      audio.oncanplaythrough = function () {
        self.length = (audio.duration || 0) * 1000;
        self.bytesLoaded = self.bytesTotal = 1;
        try { self.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
      };
      audio.onerror = function () {
        try { self.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR)); } catch (_) {}
      };
      audio.src = url;
    } catch (_) {
      setTimeout(function () {
        try { self.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR)); } catch (_) {}
      }, 0);
    }
  };
  /** AS2: attachSound(id) then start(). id is library linkage / character id. */
  Sound.prototype.attachSound = function (id) {
    this._id = id;
  };
  Sound.prototype.start = function (secondsOffset, loops) {
    return this.play(secondsOffset, loops);
  };
  Sound.prototype.play = function (startTime, loops, sndTransform) {
    var id = this._id;
    var loaded = (typeof global !== 'undefined' && global.__swoof && global.__swoof.loaded) || null;
    var src = this._audio;
    if (!src && loaded && id != null && loaded[id]) src = loaded[id];
    if (!src && this.url && typeof Audio !== 'undefined') {
      try { src = new Audio(this.url); } catch (_) { src = null; }
    }
    var ch = new SoundChannel();
    if (sndTransform) ch.soundTransform = sndTransform;
    if (!src || typeof Audio === 'undefined') {
      this._channel = ch;
      return ch;
    }
    try {
      var a = src.cloneNode ? src.cloneNode(true) : new Audio(src.src || src);
      a.loop = (loops | 0) > 1;
      if (startTime) a.currentTime = +startTime || 0;
      var vol = sndTransform ? ch.soundTransform.volume : this.getVolume() / 100;
      a.volume = Math.max(0, Math.min(1, vol));
      var p = a.play();
      if (p && p.catch) p.catch(function () {});
      ch._audio = a;
      ch._applyTransform();
      this._channel = ch;
      a.addEventListener('ended', function () {
        try { ch.dispatchEvent(new Event(Event.SOUND_COMPLETE)); } catch (_) {}
      });
    } catch (_) {}
    return ch;
  };
  Sound.prototype.stop = function () {
    if (this._channel) this._channel.stop();
    this._channel = null;
  };
  Sound.prototype.close = function () { this.stop(); };

  function BitmapFilter() {}
  BitmapFilter.prototype.clone = function () { return new BitmapFilter(); };

  function ColorMatrixFilter(matrix) {
    BitmapFilter.call(this);
    this.matrix = matrix || [
      1, 0, 0, 0, 0,
      0, 1, 0, 0, 0,
      0, 0, 1, 0, 0,
      0, 0, 0, 1, 0,
    ];
  }
  ColorMatrixFilter.prototype = Object.create(BitmapFilter.prototype);
  ColorMatrixFilter.prototype.constructor = ColorMatrixFilter;
  ColorMatrixFilter.prototype.clone = function () {
    return new ColorMatrixFilter(this.matrix.slice());
  };

  var Mouse = {
    _cursor: 'auto',
    _hidden: false,
    _isDown: false,
    get cursor() { return this._cursor; },
    set cursor(v) {
      this._cursor = v || 'auto';
      if (typeof document !== 'undefined' && document.body) {
        document.body.style.cursor = this._hidden ? 'none' : this._cursor;
      }
    },
    hide: function () {
      this._hidden = true;
      if (typeof document !== 'undefined' && document.body) document.body.style.cursor = 'none';
    },
    show: function () {
      this._hidden = false;
      if (typeof document !== 'undefined' && document.body) document.body.style.cursor = this._cursor || 'auto';
    },
  };

  var Keyboard = {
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
  var Key = {
    _down: Object.create(null),
    _last: 0,
    isDown: function (code) { return !!this._down[code]; },
    getCode: function () { return this._last; },
    getAscii: function () { return this._last; },
    SPACE: 32, ENTER: 13, UP: 38, DOWN: 40, LEFT: 37, RIGHT: 39,
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', function (e) {
      Key._down[e.keyCode] = true;
      Key._last = e.keyCode;
    }, true);
    window.addEventListener('keyup', function (e) {
      Key._down[e.keyCode] = false;
      Key._last = e.keyCode;
    }, true);
  }

  function StageClass() {
    DisplayObjectContainer.call(this);
    this.name = 'stage';
    this.stage = this;
    this.frameRate = 30;
    this.stageWidth = 0;
    this.stageHeight = 0;
    this.scaleMode = 'noScale';
    this.align = 'TL';
    this.quality = 'high';
    this.showMenu = false;
    this.loaderInfo = makeLoaderInfo();
  }
  StageClass.prototype = Object.create(DisplayObjectContainer.prototype);
  StageClass.prototype.constructor = StageClass;
  Object.defineProperty(StageClass.prototype, 'width', {
    get: function () { return this.stageWidth; },
    set: function (v) { this.stageWidth = Math.max(0, +v || 0); },
  });
  Object.defineProperty(StageClass.prototype, 'height', {
    get: function () { return this.stageHeight; },
    set: function (v) { this.stageHeight = Math.max(0, +v || 0); },
  });

  var stageSingleton = new StageClass();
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
  Object.defineProperty(DisplayObject.prototype, 'mouseX', {
    get: function () {
      var st = this.stage || stageSingleton;
      var g = this.globalToLocal(new Point(st.mouseX || 0, st.mouseY || 0));
      return g.x;
    },
  });
  Object.defineProperty(DisplayObject.prototype, 'mouseY', {
    get: function () {
      var st = this.stage || stageSingleton;
      var g = this.globalToLocal(new Point(st.mouseX || 0, st.mouseY || 0));
      return g.y;
    },
  });
  var _buttonCapture = null;
  var _hoveredButton = null;
  function buttonHitTest(button, x, y) {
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
  function topmostButtonAt(node, x, y) {
    if (!node || node.visible === false) return null;
    var kids = node._children;
    if (kids) {
      for (var i = kids.length - 1; i >= 0; i--) {
        var found = topmostButtonAt(kids[i], x, y);
        if (found) return found;
      }
    }
    return node instanceof SimpleButton && buttonHitTest(node, x, y) ? node : null;
  }
  function dispatchButtonEvent(button, type, x, y) {
    if (!button) return;
    var point = button.globalToLocal(new Point(x, y));
    var event = new MouseEvent(type, true, type === MouseEvent.CLICK);
    event.localX = point.x; event.localY = point.y;
    event.stageX = x; event.stageY = y;
    try { button.dispatchEvent(event); } catch (_) {}
  }
  function updateButtonHover(x, y) {
    var next = topmostButtonAt(stageSingleton, x, y);
    if (next === _hoveredButton) {
      if (next) dispatchButtonEvent(next, MouseEvent.MOUSE_MOVE, x, y);
      return next;
    }
    if (_hoveredButton) dispatchButtonEvent(_hoveredButton, MouseEvent.MOUSE_OUT, x, y);
    _hoveredButton = next;
    if (next) dispatchButtonEvent(next, MouseEvent.MOUSE_OVER, x, y);
    return next;
  }
  if (typeof document !== 'undefined') {
    var _bindMouse = function () {
      var canvas = document.getElementById('stage');
      if (!canvas) return;
      var update = function (e) {
        var rect = canvas.getBoundingClientRect();
        var sx = canvas.width / Math.max(1, rect.width);
        var sy = canvas.height / Math.max(1, rect.height);
        stageSingleton._mouseX = (e.clientX - rect.left) * sx;
        stageSingleton._mouseY = (e.clientY - rect.top) * sy;
        Mouse._isDown = !!(e.buttons & 1);
      };
      canvas.addEventListener('mousemove', function (e) {
        update(e);
        updateButtonHover(stageSingleton.mouseX, stageSingleton.mouseY);
      }, true);
      canvas.addEventListener('mousedown', function (e) {
        update(e);
        var button = updateButtonHover(stageSingleton.mouseX, stageSingleton.mouseY);
        if (e.button === 0 && button) {
          _buttonCapture = button;
          dispatchButtonEvent(button, MouseEvent.MOUSE_DOWN, stageSingleton.mouseX, stageSingleton.mouseY);
        }
      }, true);
      var onMouseUp = function (e) {
        update(e);
        var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
        var hit = updateButtonHover(x, y);
        var pressed = _buttonCapture;
        if (pressed) {
          dispatchButtonEvent(pressed, MouseEvent.MOUSE_UP, x, y);
          if (pressed === hit) dispatchButtonEvent(pressed, MouseEvent.CLICK, x, y);
        }
        _buttonCapture = null;
      };
      if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('mouseup', onMouseUp, true);
      else canvas.addEventListener('mouseup', onMouseUp, true);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', _bindMouse);
    } else {
      _bindMouse();
    }
  }
  // Flash `stage` global / _getlex("stage")
  try { global.stage = stageSingleton; } catch (_) {}

  /**
   * Paint an AS3 display list subtree (graphics + Bitmap + children).
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} node
   * @param {number} [depth]
   */
  function renderDisplayTree(ctx, node, depth, skipEffects) {
    if (!ctx || !node || node.visible === false) return;
    if ((depth | 0) > 64) return;
    var ct = node.transform && node.transform.colorTransform || node.colorTransform;
    var filters = node.filters;
    var hasCt = ct && (ct.redMultiplier !== 1 || ct.greenMultiplier !== 1 || ct.blueMultiplier !== 1 ||
      ct.alphaMultiplier !== 1 || ct.redOffset || ct.greenOffset || ct.blueOffset || ct.alphaOffset);
    if (!skipEffects && (node.mask || hasCt || (filters && filters.length) || (node.blendMode && node.blendMode !== BlendMode.NORMAL))) {
      var sourceCanvas = makeEffectCanvas(ctx.canvas);
      if (!sourceCanvas) return renderDisplayTree(ctx, node, depth, true);
      var sourceCtx = sourceCanvas.getContext('2d');
      renderDisplayTree(sourceCtx, node, depth, true);
      applyDisplayEffects(sourceCtx, ct, filters);
      if (node.mask) {
        var maskCanvas = makeEffectCanvas(ctx.canvas);
        if (maskCanvas) {
          renderDisplayTree(maskCanvas.getContext('2d'), node.mask, (depth | 0) + 1, true);
          try {
            sourceCtx.save();
            sourceCtx.globalCompositeOperation = 'destination-in';
            sourceCtx.drawImage(maskCanvas, 0, 0);
            sourceCtx.restore();
          } catch (_) {}
        }
      }
      ctx.save();
      var composite = blendModeToCanvas(node.blendMode);
      if (composite) ctx.globalCompositeOperation = composite;
      try { ctx.drawImage(sourceCanvas, 0, 0); } catch (_) {}
      ctx.restore();
      return;
    }
    var x = +node.x || 0;
    var y = +node.y || 0;
    var sx = node.scaleX == null ? 1 : +node.scaleX;
    var sy = node.scaleY == null ? 1 : +node.scaleY;
    var rot = ((+node.rotation || 0) * Math.PI) / 180;
    var tm = node.transform && node.transform.matrix;
    var useMatrix = !!(tm && (node.transform._matrixExplicit || tm.a !== 1 || tm.b || tm.c || tm.d !== 1 || tm.tx || tm.ty));
    var alpha = node.alpha == null ? 1 : +node.alpha;
    ctx.save();
    ctx.globalAlpha *= alpha > 0 ? alpha : 0;
    if (useMatrix) ctx.transform(tm.a, tm.b, tm.c, tm.d, tm.tx, tm.ty);
    else {
      ctx.translate(x, y);
      if (rot) ctx.rotate(rot);
      if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
    }

    if (node.graphics && typeof node.graphics._paint === 'function') {
      try { node.graphics._paint(ctx); } catch (_) {}
    }
    if (node instanceof Bitmap || (node.bitmapData && node.bitmapData._img)) {
      var img = (node.bitmapData && node.bitmapData._img) || node._img;
      if (img) {
        try { ctx.drawImage(img, 0, 0); } catch (_) {}
      }
    }
    if (node instanceof TextField) {
      try { paintTextField(ctx, node); } catch (_) {}
    }
    if (node instanceof SimpleButton) {
      var state = simpleButtonState(node);
      if (state) renderDisplayTree(ctx, state, (depth | 0) + 1, skipEffects);
    }
    var kids = node._children;
    if (kids && kids.length) {
      for (var i = 0; i < kids.length; i++) {
        renderDisplayTree(ctx, kids[i], (depth | 0) + 1, skipEffects);
      }
    }
    ctx.restore();
  }

  function simpleButtonState(button) {
    if (!button.enabled) return button.upState;
    var over = buttonHitTest(button, stageSingleton.mouseX || 0, stageSingleton.mouseY || 0);
    if (Mouse._isDown && (_buttonCapture === button || (_buttonCapture == null && over))) {
      return button.downState || button.overState || button.upState;
    }
    if (!over) return button.upState;
    return button.overState || button.upState;
  }

  function makeEffectCanvas(reference) {
    var width = reference && reference.width | 0;
    var height = reference && reference.height | 0;
    if (width <= 0 || height <= 0) return null;
    var canvas;
    try {
      if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(width, height);
      else if (typeof document !== 'undefined') {
        canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
      }
    } catch (_) { return null; }
    return canvas || null;
  }

  function applyDisplayEffects(ctx, ct, filters) {
    var canvas = ctx && ctx.canvas;
    if (!canvas) return;
    var matrices = [];
    if (Array.isArray(filters)) {
      for (var i = 0; i < filters.length; i++) {
        if (filters[i] && Array.isArray(filters[i].matrix) && filters[i].matrix.length >= 20) matrices.push(filters[i].matrix);
      }
    }
    if (ct && (ct.redMultiplier !== 1 || ct.greenMultiplier !== 1 || ct.blueMultiplier !== 1 ||
        ct.alphaMultiplier !== 1 || ct.redOffset || ct.greenOffset || ct.blueOffset || ct.alphaOffset)) {
      matrices.push([
        ct.redMultiplier, 0, 0, 0, ct.redOffset,
        0, ct.greenMultiplier, 0, 0, ct.greenOffset,
        0, 0, ct.blueMultiplier, 0, ct.blueOffset,
        0, 0, 0, ct.alphaMultiplier, ct.alphaOffset,
      ]);
    }
    if (!matrices.length) return;
    try {
      var image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      var data = image.data;
      for (var p = 0; p < data.length; p += 4) {
        var r = data[p], g = data[p + 1], b = data[p + 2], a = data[p + 3];
        for (var m = 0; m < matrices.length; m++) {
          var q = matrices[m];
          var nr = q[0] * r + q[1] * g + q[2] * b + q[3] * a + q[4];
          var ng = q[5] * r + q[6] * g + q[7] * b + q[8] * a + q[9];
          var nb = q[10] * r + q[11] * g + q[12] * b + q[13] * a + q[14];
          var na = q[15] * r + q[16] * g + q[17] * b + q[18] * a + q[19];
          r = Math.max(0, Math.min(255, nr));
          g = Math.max(0, Math.min(255, ng));
          b = Math.max(0, Math.min(255, nb));
          a = Math.max(0, Math.min(255, na));
        }
        data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = a;
      }
      ctx.putImageData(image, 0, 0);
    } catch (_) {}
  }

  function blendModeToCanvas(mode) {
    switch (mode) {
      case BlendMode.MULTIPLY: case BlendMode.SCREEN: case BlendMode.LIGHTEN:
      case BlendMode.DARKEN: case BlendMode.DIFFERENCE: case BlendMode.OVERLAY:
        return mode;
      case BlendMode.ADD: return 'lighter';
      case BlendMode.SUBTRACT: return 'difference';
      case BlendMode.HARDLIGHT: return 'hard-light';
      case BlendMode.INVERT: return 'difference';
      default: return null;
    }
  }

  /** Paint a basic TextField into the same Canvas display tree as Graphics. */
  function paintTextField(ctx, field) {
    var width = Math.max(0, +field.width || 0);
    var height = Math.max(0, +field.height || 0);
    var format = field.defaultTextFormat || {};
    var size = +format.size > 0 ? +format.size : 12;
    var family = String(format.font || 'Arial').replace(/["\\]/g, '\\$&');
    var style = (format.italic ? 'italic ' : '') + (format.bold ? 'bold ' : '');
    var color = format.color != null ? format.color : field.textColor;
    var text = field.text != null && field.text !== '' ? String(field.text) : String(field.htmlText || '');

    // Preserve basic HTML line breaks while drawing htmlText as plain canvas text.
    text = text.replace(/<br\s*\/?\s*>/gi, '\n')
      .replace(/<\/(?:p|div|li)\s*>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");

    ctx.save();
    if (field.background && width && height) {
      ctx.fillStyle = cssColor(field.backgroundColor, 1);
      ctx.fillRect(0, 0, width, height);
    }
    if (field.border && width && height) {
      ctx.strokeStyle = cssColor(field.borderColor, 1);
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, 0.5, Math.max(0, width - 1), Math.max(0, height - 1));
    }

    ctx.font = style + size + 'px "' + family + '"';
    ctx.fillStyle = typeof color === 'string' ? color : cssColor(color, 1);
    ctx.textBaseline = 'top';
    var align = width > 0 ? String(format.align || 'left').toLowerCase() : 'left';
    ctx.textAlign = align === 'center' || align === 'right' || align === 'end' ? align : 'left';

    var left = Math.max(0, +format.leftMargin || 0) + Math.max(0, +format.indent || 0);
    var right = Math.max(0, +format.rightMargin || 0);
    var lineHeight = Math.max(1, size * 1.2 + (+format.leading || 0));
    var maxWidth = width > 0 ? Math.max(0, width - left - right) : Infinity;
    var lines = [];
    String(text).split(/\r\n|\r|\n/).forEach(function (paragraph) {
      if (!field.wordWrap || !Number.isFinite(maxWidth) || maxWidth <= 0) {
        lines.push(paragraph);
        return;
      }
      var words = paragraph.split(/\s+/);
      var line = '';
      words.forEach(function (word) {
        var candidate = line ? line + ' ' + word : word;
        if (line && ctx.measureText(candidate).width > maxWidth) {
          lines.push(line);
          line = word;
        } else {
          line = candidate;
        }
      });
      lines.push(line);
    });

    if (width > 0 && height > 0) {
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      ctx.clip();
    }
    var y = 0;
    for (var i = 0; i < lines.length; i++) {
      if (height > 0 && y >= height) break;
      var x = ctx.textAlign === 'center' ? left + maxWidth / 2
        : (ctx.textAlign === 'right' || ctx.textAlign === 'end') ? width - right
          : left;
      ctx.fillText(lines[i], x, y, Number.isFinite(maxWidth) ? maxWidth : undefined);
      y += lineHeight;
    }
    ctx.restore();
  }

  var SharedObject = {
    getLocal: function (name, localPath, secure) {
      var key = 'swoof.so.' + String(name || 'default') + (localPath ? '.' + localPath : '');
      var data = {};
      try {
        if (typeof localStorage !== 'undefined') {
          var raw = localStorage.getItem(key);
          if (raw) data = JSON.parse(raw) || {};
        }
      } catch (_) { data = {}; }
      return {
        data: data,
        size: 0,
        fps: 0,
        objectEncoding: 3,
        client: null,
        flush: function () {
          try {
            if (typeof localStorage !== 'undefined') {
              localStorage.setItem(key, JSON.stringify(this.data || {}));
            }
            return 'flushed';
          } catch (_) {
            return 'pending';
          }
        },
        clear: function () {
          this.data = {};
          try {
            if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
          } catch (_) {}
        },
        close: function () {},
        setProperty: function (prop, value) {
          this.data[prop] = value;
        },
      };
    },
    getRemote: function () { return SharedObject.getLocal.apply(SharedObject, arguments); },
    deleteAll: function (url) {
      if (typeof localStorage === 'undefined') return 0;
      var removed = 0, prefix = 'swoof.so.';
      try {
        var keys = [];
        for (var i = 0; i < localStorage.length; i++) {
          var key = localStorage.key(i);
          if (key && key.indexOf(prefix) === 0 && (!url || key.indexOf(String(url)) >= 0)) keys.push(key);
        }
        for (var j = 0; j < keys.length; j++) { localStorage.removeItem(keys[j]); removed++; }
      } catch (_) {}
      return removed;
    },
    getDiskUsage: function (url) {
      if (typeof localStorage === 'undefined') return 0;
      var bytes = 0;
      try {
        for (var i = 0; i < localStorage.length; i++) {
          var key = localStorage.key(i);
          if (key && key.indexOf('swoof.so.') === 0 && (!url || key.indexOf(String(url)) >= 0)) {
            bytes += (key.length + String(localStorage.getItem(key) || '').length) * 2;
          }
        }
      } catch (_) {}
      return bytes;
    },
  };

  var nav = typeof navigator !== 'undefined' ? navigator : {};
  var screenInfo = typeof screen !== 'undefined' ? screen : {};
  var Capabilities = {
    version: 'SHIM 0,0,0,0',
    os: nav.platform || nav.userAgent || 'Unknown',
    playerType: 'StandAlone',
    language: nav.language || 'en',
    isDebugger: false,
    screenResolutionX: screenInfo.width || 0,
    screenResolutionY: screenInfo.height || 0,
  };

  function securityHost(value) {
    var raw = String(value == null ? '' : value).trim().toLowerCase();
    if (!raw) return '';
    raw = raw.replace(/^(?:\*\.|\.)/, '');
    try { return new URL(raw.indexOf('://') >= 0 ? raw : 'http://' + raw).hostname.toLowerCase(); }
    catch (_) { return raw.split('/')[0].split(':')[0]; }
  }

  function domainMatches(rule, host) {
    rule = String(rule || '').toLowerCase();
    if (rule === '*') return true;
    var wildcard = rule.indexOf('*.') === 0 || rule.indexOf('.') === 0;
    var wanted = securityHost(rule);
    if (!wanted || !host) return false;
    return host === wanted || (wildcard && host.slice(-(wanted.length + 1)) === '.' + wanted);
  }

  var currentHost = typeof location !== 'undefined' ? securityHost(location.hostname || location.host) : '';
  var allowedDomains = [];
  var insecureDomains = [];
  var policyFiles = Object.create(null);
  var Security = {
    domain: currentHost,
    exactSettings: false,
    sandboxType: 'remote',
    _allowedDomains: allowedDomains,
    _insecureDomains: insecureDomains,
    _policyFiles: policyFiles,
    allowDomain: function () {
      for (var i = 0; i < arguments.length; i++) {
        var args = Array.isArray(arguments[i]) ? arguments[i] : [arguments[i]];
        for (var j = 0; j < args.length; j++) {
          var domain = String(args[j] == null ? '' : args[j]).trim().toLowerCase();
          if (domain && allowedDomains.indexOf(domain) < 0) allowedDomains.push(domain);
        }
      }
    },
    allowInsecureDomain: function () {
      for (var i = 0; i < arguments.length; i++) {
        var args = Array.isArray(arguments[i]) ? arguments[i] : [arguments[i]];
        for (var j = 0; j < args.length; j++) {
          var domain = String(args[j] == null ? '' : args[j]).trim().toLowerCase();
          if (domain && insecureDomains.indexOf(domain) < 0) insecureDomains.push(domain);
        }
      }
    },
    isDomainAllowed: function (value, insecure) {
      var host = securityHost(value);
      if (currentHost && host === currentHost) return true;
      var rules = insecure ? insecureDomains.concat(allowedDomains) : allowedDomains;
      for (var i = 0; i < rules.length; i++) if (domainMatches(rules[i], host)) return true;
      return false;
    },
    loadPolicyFile: function (url) {
      var target = String(url || '');
      if (typeof fetch !== 'function' || !target) return Promise.resolve(false);
      return fetch(target).then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.text();
      }).then(function (xml) {
        var domains = [];
        var re = /<allow-access-from\b[^>]*\bdomain\s*=\s*["']([^"']+)["'][^>]*>/gi;
        var match;
        while ((match = re.exec(xml))) domains.push(match[1].trim().toLowerCase());
        policyFiles[target] = domains;
        return true;
      }).catch(function () { policyFiles[target] = []; return false; });
    },
  };
  var System = {
    security: Security,
    capabilities: Capabilities,
    setClipboard: function (text) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
          return navigator.clipboard.writeText(String(text == null ? '' : text)).catch(function () {});
        }
      } catch (_) {}
      return Promise.resolve(false);
    },
    totalMemory: 0,
  };

  function URLRequest(url) {
    this.url = url || '';
    this.method = 'GET';
    this.data = null;
    this.contentType = null;
    this.requestHeaders = [];
    this.digest = null;
  }
  function URLVariables(source) {
    if (source && typeof source === 'string') {
      var parts = source.split('&');
      for (var i = 0; i < parts.length; i++) {
        var kv = parts[i].split('=');
        this[decodeURIComponent(kv[0] || '')] = decodeURIComponent(kv[1] || '');
      }
    }
  }
  URLVariables.prototype.toString = function () {
    var out = [];
    for (var k in this) {
      if (!Object.prototype.hasOwnProperty.call(this, k)) continue;
      if (typeof this[k] === 'function') continue;
      out.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(this[k])));
    }
    return out.join('&');
  };
  function URLLoader() {
    EventDispatcher.call(this);
    this.data = null;
    this.dataFormat = 'text';
    this.bytesLoaded = 0;
    this.bytesTotal = 0;
    this._xhr = null;
  }
  URLLoader.prototype = Object.create(EventDispatcher.prototype);
  URLLoader.prototype.constructor = URLLoader;
  URLLoader.prototype.load = function (request) {
    var self = this;
    var url = request && request.url;
    if (!url) {
      setTimeout(function () {
        try { self.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, 'No URL')); } catch (_) {}
      }, 0);
      return;
    }
    // Prefer fetch/XHR when available; fall back to offline marker for file:// / blocked hosts
    try {
      if (typeof XMLHttpRequest !== 'undefined') {
        var xhr = new XMLHttpRequest();
        this._xhr = xhr;
        var method = (request.method || 'GET').toUpperCase();
        xhr.open(method, url, true);
        xhr.responseType = this.dataFormat === 'binary' ? 'arraybuffer' : 'text';
        var headers = request.requestHeaders || [];
        for (var hi = 0; hi < headers.length; hi++) {
          var header = headers[hi];
          if (header && header.name != null && typeof xhr.setRequestHeader === 'function') {
            xhr.setRequestHeader(String(header.name), String(header.value == null ? '' : header.value));
          }
        }
        xhr.onprogress = function (ev) {
          self.bytesLoaded = ev.loaded | 0;
          self.bytesTotal = ev.total | 0;
          try {
            self.dispatchEvent(new ProgressEvent(ProgressEvent.PROGRESS, false, false, self.bytesLoaded, self.bytesTotal));
          } catch (_) {}
        };
        xhr.onload = function () {
          if (xhr.status >= 200 && xhr.status < 300 || xhr.status === 0) {
            if (self.dataFormat === 'binary') {
              var ba = new ByteArray();
              var u8 = new Uint8Array(xhr.response || []);
              for (var i = 0; i < u8.length; i++) ba.writeByte(u8[i]);
              ba.position = 0;
              self.data = ba;
            } else if (self.dataFormat === 'variables') {
              self.data = new URLVariables(String(xhr.responseText || ''));
            } else {
              self.data = String(xhr.responseText || '');
            }
            try { self.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
          } else {
            try {
              self.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, 'HTTP ' + xhr.status));
            } catch (_) {}
          }
        };
        xhr.onerror = function () {
          // Network failure — complete with sentinel so games (Plazma NetworkLoad) can continue offline
          self.data = 'x';
          try { self.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
        };
        var body = null;
        if (method !== 'GET' && request.data != null) {
          var data = request.data;
          var isVariables = data instanceof URLVariables;
          if (isVariables) body = data.toString();
          else if (data instanceof ByteArray) body = data._getU8().slice();
          else if (data instanceof ArrayBuffer || (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(data))) body = data;
          else if (typeof data === 'string' || (typeof URLSearchParams !== 'undefined' && data instanceof URLSearchParams)) body = data;
          else if (data && typeof data === 'object' && Object.getPrototypeOf(data) === Object.prototype) {
            var variables = new URLVariables();
            for (var dk in data) if (Object.prototype.hasOwnProperty.call(data, dk)) variables[dk] = data[dk];
            body = variables.toString();
            isVariables = true;
          } else body = data;
          var hasContentType = false;
          for (var hj = 0; hj < headers.length; hj++) {
            if (headers[hj] && String(headers[hj].name).toLowerCase() === 'content-type') hasContentType = true;
          }
          if (request.contentType && !hasContentType) xhr.setRequestHeader('Content-Type', request.contentType);
          else if (isVariables && !hasContentType && !request.contentType) {
            xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8');
          }
        }
        try { self.dispatchEvent(new Event(Event.OPEN)); } catch (_) {}
        xhr.send(body);
        return;
      }
    } catch (_) {}
    setTimeout(function () {
      self.data = 'x';
      try { self.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
    }, 0);
  };
  URLLoader.prototype.close = function () {
    if (this._xhr) {
      try { this._xhr.abort(); } catch (_) {}
      this._xhr = null;
    }
  };
  var URLRequestMethod = { GET: 'GET', POST: 'POST', PUT: 'PUT', DELETE: 'DELETE' };

  function navigateToURL(request, windowName) {
    var url = request && (request.url || request);
    if (!url || typeof window === 'undefined') return;
    try {
      window.open(String(url), windowName || '_blank');
    } catch (_) {
      try { window.location.href = String(url); } catch (_) {}
    }
  }

  var ExternalInterface = {
    available: typeof window !== 'undefined',
    active: false,
    objectID: null,
    addCallback: function (name, fn) {
      if (typeof window === 'undefined' || !name) return;
      window[name] = fn;
      this.active = true;
    },
    call: function (name) {
      if (typeof window === 'undefined' || !name) return null;
      var fn = window[name];
      if (typeof fn !== 'function') return null;
      var args = Array.prototype.slice.call(arguments, 1);
      try { return fn.apply(window, args); } catch (_) { return null; }
    },
  };

  function asInt(v) { return v | 0; }
  function asUint(v) { return v >>> 0; }

  function getTimer() {
    return Date.now() & 0x7fffffff;
  }

  var Endian = {
    BIG_ENDIAN: 'bigEndian',
    LITTLE_ENDIAN: 'littleEndian',
  };

  /**
   * flash.utils.ByteArray — growable binary buffer with AS3 read/write API.
   * Indexed access `ba[i]` reads/writes unsigned bytes (0..255).
   */
  function ByteArray() {
    var buf = new ArrayBuffer(0);
    var view = new DataView(buf);
    var u8 = new Uint8Array(buf);
    var pos = 0;
    var len = 0;
    var little = false; // AS3 default: BIG_ENDIAN

    function ensure(writeEnd) {
      if (writeEnd <= buf.byteLength) return;
      var cap = buf.byteLength || 16;
      while (cap < writeEnd) cap = cap < 1024 ? cap * 2 : (cap + (cap >> 1));
      var next = new ArrayBuffer(cap);
      new Uint8Array(next).set(u8);
      buf = next;
      view = new DataView(buf);
      u8 = new Uint8Array(buf);
    }

    function setLen(n) {
      n = n | 0;
      if (n < 0) n = 0;
      if (n > buf.byteLength) ensure(n);
      len = n;
      if (pos > len) pos = len;
    }

    function writeBytesRaw(src, offset, length) {
      offset = offset | 0;
      length = length == null ? src.length - offset : length | 0;
      ensure(pos + length);
      for (var i = 0; i < length; i++) u8[pos + i] = src[offset + i] & 0xff;
      pos += length;
      if (pos > len) len = pos;
    }

    var api = {
      get position() { return pos; },
      set position(v) {
        v = v | 0;
        if (v < 0) v = 0;
        pos = v;
      },
      get length() { return len; },
      set length(v) { setLen(v); },
      get bytesAvailable() { return len - pos; },
      get endian() { return little ? Endian.LITTLE_ENDIAN : Endian.BIG_ENDIAN; },
      set endian(v) { little = v === Endian.LITTLE_ENDIAN || v === 'littleEndian'; },
      get objectEncoding() { return 3; },
      set objectEncoding(v) { /* AMF encoding; ignored */ },

      clear: function () {
        buf = new ArrayBuffer(0);
        view = new DataView(buf);
        u8 = new Uint8Array(buf);
        pos = 0;
        len = 0;
      },

      writeBoolean: function (v) { this.writeByte(v ? 1 : 0); },
      writeByte: function (v) {
        ensure(pos + 1);
        u8[pos++] = v & 0xff;
        if (pos > len) len = pos;
      },
      writeUnsignedByte: function (v) { this.writeByte(v); },
      writeShort: function (v) {
        ensure(pos + 2);
        view.setInt16(pos, v | 0, little);
        pos += 2;
        if (pos > len) len = pos;
      },
      writeUnsignedShort: function (v) {
        ensure(pos + 2);
        view.setUint16(pos, v >>> 0, little);
        pos += 2;
        if (pos > len) len = pos;
      },
      writeInt: function (v) {
        ensure(pos + 4);
        view.setInt32(pos, v | 0, little);
        pos += 4;
        if (pos > len) len = pos;
      },
      writeUnsignedInt: function (v) {
        ensure(pos + 4);
        view.setUint32(pos, v >>> 0, little);
        pos += 4;
        if (pos > len) len = pos;
      },
      writeFloat: function (v) {
        ensure(pos + 4);
        view.setFloat32(pos, +v, little);
        pos += 4;
        if (pos > len) len = pos;
      },
      writeDouble: function (v) {
        ensure(pos + 8);
        view.setFloat64(pos, +v, little);
        pos += 8;
        if (pos > len) len = pos;
      },
      writeBytes: function (bytes, offset, length) {
        if (!bytes) return;
        offset = offset | 0;
        if (bytes instanceof Uint8Array) {
          length = length == null ? bytes.length - offset : length | 0;
          writeBytesRaw(bytes, offset, length);
          return;
        }
        if (typeof bytes._getU8 === 'function') {
          var raw = bytes._getU8();
          length = length == null ? raw.length - offset : length | 0;
          writeBytesRaw(raw, offset, length);
          return;
        }
        // Indexable (another ByteArray proxy or array-like)
        length = length == null ? (bytes.length | 0) - offset : length | 0;
        ensure(pos + length);
        for (var i = 0; i < length; i++) u8[pos + i] = (bytes[offset + i] | 0) & 0xff;
        pos += length;
        if (pos > len) len = pos;
      },
      writeUTFBytes: function (str) {
        str = str == null ? '' : String(str);
        var encoded = typeof TextEncoder !== 'undefined'
          ? new TextEncoder().encode(str)
          : (function () {
              var out = [];
              for (var i = 0; i < str.length; i++) {
                var c = str.charCodeAt(i);
                if (c < 0x80) out.push(c);
                else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
                else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
              }
              return new Uint8Array(out);
            })();
        writeBytesRaw(encoded, 0, encoded.length);
      },
      writeMultiByte: function (str, charSet) {
        str = str == null ? '' : String(str);
        // iso-8859-1 / latin1: one byte per char code & 0xff
        charSet = (charSet || '').toLowerCase();
        if (!charSet || charSet === 'iso-8859-1' || charSet === 'latin1' || charSet === 'ascii') {
          ensure(pos + str.length);
          for (var i = 0; i < str.length; i++) u8[pos + i] = str.charCodeAt(i) & 0xff;
          pos += str.length;
          if (pos > len) len = pos;
          return;
        }
        this.writeUTFBytes(str);
      },
      writeUTF: function (str) {
        str = str == null ? '' : String(str);
        var start = pos;
        this.writeUnsignedShort(0); // placeholder
        var before = pos;
        this.writeUTFBytes(str);
        var nbytes = pos - before;
        var save = pos;
        pos = start;
        this.writeUnsignedShort(nbytes);
        pos = save;
      },

      readBoolean: function () { return this.readUnsignedByte() !== 0; },
      readByte: function () {
        if (pos >= len) return 0;
        var v = view.getInt8(pos);
        pos += 1;
        return v;
      },
      readUnsignedByte: function () {
        if (pos >= len) return 0;
        return u8[pos++];
      },
      readShort: function () {
        if (pos + 2 > len) return 0;
        var v = view.getInt16(pos, little);
        pos += 2;
        return v;
      },
      readUnsignedShort: function () {
        if (pos + 2 > len) return 0;
        var v = view.getUint16(pos, little);
        pos += 2;
        return v;
      },
      readInt: function () {
        if (pos + 4 > len) return 0;
        var v = view.getInt32(pos, little);
        pos += 4;
        return v;
      },
      readUnsignedInt: function () {
        if (pos + 4 > len) return 0;
        var v = view.getUint32(pos, little);
        pos += 4;
        return v;
      },
      readFloat: function () {
        if (pos + 4 > len) return 0;
        var v = view.getFloat32(pos, little);
        pos += 4;
        return v;
      },
      readDouble: function () {
        if (pos + 8 > len) return 0;
        var v = view.getFloat64(pos, little);
        pos += 8;
        return v;
      },
      readBytes: function (bytes, offset, length) {
        offset = offset | 0;
        length = length == null ? (len - pos) : length | 0;
        if (!bytes) return;
        for (var i = 0; i < length; i++) {
          bytes[offset + i] = pos < len ? u8[pos++] : 0;
        }
        if (typeof bytes.length === 'number' && offset + length > bytes.length) {
          try { bytes.length = offset + length; } catch (_) {}
        }
      },
      readUTFBytes: function (length) {
        length = length | 0;
        if (length < 0) length = 0;
        var end = Math.min(pos + length, len);
        var slice = u8.subarray(pos, end);
        pos = end;
        if (typeof TextDecoder !== 'undefined') {
          return new TextDecoder('utf-8').decode(slice);
        }
        var s = '';
        for (var i = 0; i < slice.length; i++) s += String.fromCharCode(slice[i]);
        return s;
      },
      readMultiByte: function (length, charSet) {
        length = length | 0;
        var end = Math.min(pos + length, len);
        charSet = (charSet || '').toLowerCase();
        if (!charSet || charSet === 'iso-8859-1' || charSet === 'latin1' || charSet === 'ascii') {
          var s = '';
          for (var i = pos; i < end; i++) s += String.fromCharCode(u8[i]);
          pos = end;
          return s;
        }
        return this.readUTFBytes(length);
      },
      readUTF: function () {
        var n = this.readUnsignedShort();
        return this.readUTFBytes(n);
      },

      toString: function () {
        var save = pos;
        pos = 0;
        var s = this.readUTFBytes(len);
        pos = save;
        return s;
      },

      /** Internal: expose bytes for writeBytes from another BA. */
      _getU8: function () { return u8.subarray(0, len); },
    };

    // Keep a live _u8 view synced for callers that poke it
    Object.defineProperty(api, '_u8', {
      get: function () { return u8.subarray(0, len); },
      enumerable: false,
    });

    return new Proxy(api, {
      get: function (t, p) {
        if (typeof p === 'symbol') return t[p];
        if (p in t) return t[p];
        var i = +p;
        if (p !== '' && Number.isFinite(i) && i === (i | 0) && i >= 0) {
          return i < len ? u8[i] : 0;
        }
        return undefined;
      },
      set: function (t, p, v) {
        if (p in t) {
          t[p] = v;
          return true;
        }
        var i = +p;
        if (p !== '' && Number.isFinite(i) && i === (i | 0) && i >= 0) {
          ensure(i + 1);
          u8[i] = (v | 0) & 0xff;
          if (i + 1 > len) len = i + 1;
          return true;
        }
        t[p] = v;
        return true;
      },
      has: function (t, p) {
        if (p in t) return true;
        var i = +p;
        return p !== '' && Number.isFinite(i) && i >= 0 && i < len;
      },
    });
  }
  ByteArray.defaultObjectEncoding = 3;

  /** flash.utils.Dictionary — AS3 uses obj[key]; back with a Map + Proxy. */
  function Dictionary() {
    var map = new Map();
    var api = {
      get: function (k) { return map.get(k); },
      set: function (k, v) { map.set(k, v); return v; },
      clear: function () { map.clear(); },
      hasOwnProperty: function (k) { return map.has(k); },
    };
    return new Proxy(api, {
      get: function (t, p) {
        if (p in t) return t[p];
        if (typeof p === 'symbol') return undefined;
        return map.has(p) ? map.get(p) : undefined;
      },
      set: function (t, p, v) {
        if (p in t && typeof t[p] === 'function') return true;
        map.set(p, v);
        return true;
      },
      has: function (t, p) { return p in t || map.has(p); },
      deleteProperty: function (t, p) { return map.delete(p); },
    });
  }

  function ContextMenu() {
    this.customItems = [];
    this.hideBuiltInItems = function () {};
  }
  function ContextMenuItem(callback, caption) {
    this.onSelect = callback;
    this.caption = caption || '';
    this.enabled = true;
    this.visible = true;
    this.separatorBefore = false;
  }

  // AS2 Color (timeline tint) — not installed on globalThis; AVM2 games often
  // define their own `class Color extends ColorTransform`.
  function As2Color(target) {
    this._target = target || null;
    this._transform = new ColorTransform();
    this._rgb = this.getRGB();
  }
  As2Color.prototype.setRGB = function (rgb) {
    this._rgb = (Number(rgb) >>> 0) & 0xffffff;
    this._transform = new ColorTransform(0, 0, 0, 1,
      (this._rgb >> 16) & 255, (this._rgb >> 8) & 255, this._rgb & 255, 0);
    this._applyTransform();
  };
  As2Color.prototype.getRGB = function () { return this._rgb >>> 0; };
  As2Color.prototype._applyTransform = function () {
    var target = this._target;
    if (!target) return;
    if (!target.transform) target.transform = new Transform();
    target.transform.colorTransform = this._transform;
    target.colorTransform = this._transform;
  };
  As2Color.prototype.setTransform = function (t) {
    if (!t) return;
    this._transform = t;
    var r = Math.max(0, Math.min(255, Math.round(+t.redOffset || 0)));
    var g = Math.max(0, Math.min(255, Math.round(+t.greenOffset || 0)));
    var b = Math.max(0, Math.min(255, Math.round(+t.blueOffset || 0)));
    this._rgb = (r << 16) | (g << 8) | b;
    this._applyTransform();
  };
  As2Color.prototype.getTransform = function () { return this._transform; };

  // Register on global for extends, `new ColorTransform`, and AVM2 `_findProp`
  var builtins = {
    ColorTransform: ColorTransform,
    Matrix: Matrix,
    Matrix3D: Matrix3D,
    Vector: Vector,
    Vector3D: Vector3D,
    Point: Point,
    Rectangle: Rectangle,
    Transform: Transform,
    Event: Event,
    EventDispatcher: EventDispatcher,
    MouseEvent: MouseEvent,
    KeyboardEvent: KeyboardEvent,
    IOErrorEvent: IOErrorEvent,
    ProgressEvent: ProgressEvent,
    TimerEvent: TimerEvent,
    SecurityErrorEvent: SecurityErrorEvent,
    Timer: Timer,
    StageScaleMode: StageScaleMode,
    StageAlign: StageAlign,
    StageQuality: StageQuality,
    TextFieldType: TextFieldType,
    BlendMode: BlendMode,
    DisplayObject: DisplayObject,
    InteractiveObject: InteractiveObject,
    DisplayObjectContainer: DisplayObjectContainer,
    Graphics: Graphics,
    Sprite: Sprite,
    Shape: Shape,
    MovieClip: MovieClip,
    SimpleButton: SimpleButton,
    BitmapData: BitmapData,
    Bitmap: Bitmap,
    TextField: TextField,
    TextFormat: TextFormat,
    Loader: Loader,
    LoaderInfo: LoaderInfo,
    Sound: Sound,
    SoundChannel: SoundChannel,
    SoundTransform: SoundTransform,
    BitmapFilter: BitmapFilter,
    ColorMatrixFilter: ColorMatrixFilter,
    Mouse: Mouse,
    Key: Key,
    Keyboard: Keyboard,
    Stage: StageClass,
    SharedObject: SharedObject,
    System: System,
    Security: Security,
    Capabilities: Capabilities,
    URLLoader: URLLoader,
    URLRequest: URLRequest,
    URLVariables: URLVariables,
    URLRequestMethod: URLRequestMethod,
    navigateToURL: navigateToURL,
    ExternalInterface: ExternalInterface,
    getTimer: getTimer,
    ByteArray: ByteArray,
    Endian: Endian,
    Dictionary: Dictionary,
    ContextMenu: ContextMenu,
    ContextMenuItem: ContextMenuItem,
    As2Color: As2Color,
    int: asInt,
    uint: asUint,
  };

  // ActionScript package root (games API paths like flash.geom.*) — not product branding
  var asPackages = global.flash || (global.flash = {});
  asPackages.geom = asPackages.geom || {};
  asPackages.events = asPackages.events || {};
  asPackages.display = asPackages.display || {};
  asPackages.media = asPackages.media || {};
  asPackages.filters = asPackages.filters || {};
  asPackages.ui = asPackages.ui || {};
  asPackages.system = asPackages.system || {};

  asPackages.geom.ColorTransform = ColorTransform;
  asPackages.geom.Matrix = Matrix;
  asPackages.geom.Matrix3D = Matrix3D;
  asPackages.geom.Point = Point;
  asPackages.geom.Rectangle = Rectangle;
  asPackages.geom.Transform = Transform;
  asPackages.geom.Vector3D = Vector3D;
  asPackages.Vector = Vector;
  try { global.Vector = Vector; } catch (_) {}
  asPackages.events.Event = Event;
  asPackages.events.EventDispatcher = EventDispatcher;
  asPackages.events.MouseEvent = MouseEvent;
  asPackages.events.KeyboardEvent = KeyboardEvent;
  asPackages.events.IOErrorEvent = IOErrorEvent;
  asPackages.events.ProgressEvent = ProgressEvent;
  asPackages.events.TimerEvent = TimerEvent;
  asPackages.events.SecurityErrorEvent = SecurityErrorEvent;
  asPackages.utils = asPackages.utils || {};
  asPackages.utils.Timer = Timer;
  asPackages.display.StageScaleMode = StageScaleMode;
  asPackages.display.StageAlign = StageAlign;
  asPackages.display.StageQuality = StageQuality;
  asPackages.display.BlendMode = BlendMode;
  asPackages.display.DisplayObject = DisplayObject;
  asPackages.display.InteractiveObject = InteractiveObject;
  asPackages.display.DisplayObjectContainer = DisplayObjectContainer;
  asPackages.display.Graphics = Graphics;
  asPackages.display.Sprite = Sprite;
  asPackages.display.Shape = Shape;
  asPackages.display.MovieClip = MovieClip;
  asPackages.display.SimpleButton = SimpleButton;
  asPackages.display.BitmapData = BitmapData;
  asPackages.display.Bitmap = Bitmap;
  asPackages.display.Stage = StageClass;
  asPackages.display.Loader = Loader;
  asPackages.display.LoaderInfo = LoaderInfo;
  asPackages.text = asPackages.text || {};
  asPackages.text.TextField = TextField;
  asPackages.text.TextFormat = TextFormat;
  asPackages.text.TextFieldType = TextFieldType;
  asPackages.media.Sound = Sound;
  asPackages.media.SoundChannel = SoundChannel;
  asPackages.media.SoundTransform = SoundTransform;
  asPackages.filters.BitmapFilter = BitmapFilter;
  asPackages.filters.ColorMatrixFilter = ColorMatrixFilter;
  asPackages.ui.Mouse = Mouse;
  asPackages.ui.Keyboard = Keyboard;
  asPackages.system.System = System;
  asPackages.system.Security = Security;
  asPackages.system.Capabilities = Capabilities;
  asPackages.system.SharedObject = SharedObject;
  asPackages.net = asPackages.net || {};
  asPackages.net.URLLoader = URLLoader;
  asPackages.net.URLRequest = URLRequest;
  asPackages.net.URLVariables = URLVariables;
  asPackages.net.URLRequestMethod = URLRequestMethod;
  asPackages.net.navigateToURL = navigateToURL;
  asPackages.external = asPackages.external || {};
  asPackages.external.ExternalInterface = ExternalInterface;
  asPackages.utils.getTimer = getTimer;
  asPackages.utils.ByteArray = ByteArray;
  asPackages.utils.Endian = Endian;
  asPackages.utils.Dictionary = Dictionary;

  for (var name in builtins) {
    if (Object.prototype.hasOwnProperty.call(builtins, name)) {
      try { global[name] = builtins[name]; } catch (_) {}
    }
  }
  try { global.navigateToURL = navigateToURL; } catch (_) {}
  try { global.ExternalInterface = ExternalInterface; } catch (_) {}
  try { global.int = asInt; } catch (_) {}
  try { global.uint = asUint; } catch (_) {}

  // Flash timeline motion uses a global enterFrameBeacon EventDispatcher
  var enterFrameBeacon = new EventDispatcher();
  try { global.enterFrameBeacon = enterFrameBeacon; } catch (_) {}

  global.__swoof_swflib = {
    version: 2,
    builtins: builtins,
    packages: asPackages,
    stage: stageSingleton,
    enterFrameBeacon: enterFrameBeacon,
    renderDisplayTree: renderDisplayTree,
    /** Dispatch frame pulse for Animator* / enterFrameBeacon / stage listeners. */
    pulseFrameEvents: function () {
      function pulse(node) {
        if (!node || typeof node.dispatchEvent !== 'function') return;
        try {
          node.dispatchEvent(new Event(Event.ENTER_FRAME));
          node.dispatchEvent(new Event(Event.FRAME_CONSTRUCTED));
          node.dispatchEvent(new Event(Event.EXIT_FRAME));
        } catch (_) {}
        var kids = node._children;
        if (kids) {
          for (var i = 0; i < kids.length; i++) pulse(kids[i]);
        }
      }
      try {
        enterFrameBeacon.dispatchEvent(new Event(Event.ENTER_FRAME));
        enterFrameBeacon.dispatchEvent(new Event(Event.FRAME_CONSTRUCTED));
        enterFrameBeacon.dispatchEvent(new Event(Event.EXIT_FRAME));
      } catch (_) {}
      try { pulse(stageSingleton); } catch (_) {}
    },
    /** Play a loaded audio asset by character id (timeline StartSound / AS2). */
    playSound: function (id, loops) {
      var loaded = global.__swoof && global.__swoof.loaded;
      if (!loaded || loaded[id] == null) return null;
      var src = loaded[id];
      try {
        var a = src.cloneNode ? src.cloneNode(true) : new Audio(src.src);
        if ((loops | 0) > 1) a.loop = true;
        var p = a.play();
        if (p && p.catch) p.catch(function () {});
        return a;
      } catch (_) {
        return null;
      }
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
