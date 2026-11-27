/**
 * swoof swflib — SWF player API shim for browser bundles.
 *
 * Common, SWF-independent library: geom, display, events, media, ui.
 * Bundles prepend this once before AVM1/AVM2 game code. Game scripts call into
 * these builtins (e.g. `class Color extends ColorTransform`, `Mouse.hide()`).
 *
 * Keep this file plain browser JS (no import/export) so it can be inlined as-is.
 * The `flash.*` package object below mirrors ActionScript package paths games
 * already resolve (getDefinitionByName); it is not this library's product name.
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
    this.redOffset += second.redOffset;
    this.greenOffset += second.greenOffset;
    this.blueOffset += second.blueOffset;
    this.alphaOffset += second.alphaOffset;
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
  Matrix.prototype.concat = function () { return this; };
  Matrix.prototype.translate = function (x, y) { this.tx += x; this.ty += y; return this; };
  Matrix.prototype.scale = function (sx, sy) { this.a *= sx; this.d *= sy; return this; };
  Matrix.prototype.rotate = function () { return this; };

  function Point(x, y) { this.x = x || 0; this.y = y || 0; }
  Point.prototype.clone = function () { return new Point(this.x, this.y); };
  Point.distance = function (a, b) {
    var dx = ((a && a.x) || 0) - ((b && b.x) || 0);
    var dy = ((a && a.y) || 0) - ((b && b.y) || 0);
    return Math.sqrt(dx * dx + dy * dy);
  };

  function Rectangle(x, y, w, h) {
    this.x = x || 0; this.y = y || 0; this.width = w || 0; this.height = h || 0;
  }
  Object.defineProperties(Rectangle.prototype, {
    left: { get: function () { return this.x; } },
    top: { get: function () { return this.y; } },
    right: { get: function () { return this.x + this.width; } },
    bottom: { get: function () { return this.y + this.height; } },
  });
  Rectangle.prototype.clone = function () {
    return new Rectangle(this.x, this.y, this.width, this.height);
  };
  Rectangle.prototype.contains = function (x, y) {
    return x >= this.x && y >= this.y && x < this.x + this.width && y < this.y + this.height;
  };

  function Transform() {
    this.matrix = new Matrix();
    this.colorTransform = new ColorTransform();
  }

  // ---- events ----
  function Event(type, bubbles, cancelable) {
    this.type = type;
    this.bubbles = !!bubbles;
    this.cancelable = !!cancelable;
    this.target = null;
    this.currentTarget = null;
  }
  Event.prototype.clone = function () { return new Event(this.type, this.bubbles, this.cancelable); };
  Event.prototype.stopPropagation = function () {};
  Event.prototype.preventDefault = function () {};
  Event.ENTER_FRAME = 'enterFrame';
  Event.ADDED = 'added';
  Event.REMOVED = 'removed';
  Event.COMPLETE = 'complete';
  Event.INIT = 'init';
  Event.RESIZE = 'resize';

  function EventDispatcher() { this._listeners = Object.create(null); }
  EventDispatcher.prototype.addEventListener = function (type, fn) {
    if (!this._listeners[type]) this._listeners[type] = [];
    this._listeners[type].push(fn);
  };
  EventDispatcher.prototype.removeEventListener = function (type, fn) {
    var list = this._listeners[type];
    if (!list) return;
    var i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };
  EventDispatcher.prototype.dispatchEvent = function (e) {
    var list = this._listeners[e && e.type];
    if (!list) return true;
    for (var i = 0; i < list.length; i++) {
      try { list[i].call(this, e); } catch (_) {}
    }
    return true;
  };
  EventDispatcher.prototype.hasEventListener = function (type) {
    return !!(this._listeners[type] && this._listeners[type].length);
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
  function DisplayObject() {
    EventDispatcher.call(this);
    this.x = 0; this.y = 0; this.scaleX = 1; this.scaleY = 1;
    this.rotation = 0; this.alpha = 1; this.visible = true;
    this.width = 0; this.height = 0; this.name = '';
    this.parent = null; this.stage = null; this.mask = null; this.filters = null;
    this.transform = new Transform();
  }
  DisplayObject.prototype = Object.create(EventDispatcher.prototype);
  DisplayObject.prototype.constructor = DisplayObject;
  DisplayObject.prototype.getBounds = function () {
    return new Rectangle(this.x, this.y, this.width, this.height);
  };
  DisplayObject.prototype.hitTestObject = function () { return false; };
  DisplayObject.prototype.hitTestPoint = function () { return false; };
  DisplayObject.prototype.localToGlobal = function (p) { return p || new Point(); };
  DisplayObject.prototype.globalToLocal = function (p) { return p || new Point(); };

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
    if (c) { c.parent = this; this._children.push(c); }
    return c;
  };
  DisplayObjectContainer.prototype.addChildAt = function (c, i) {
    if (c) { c.parent = this; this._children.splice(i | 0, 0, c); }
    return c;
  };
  DisplayObjectContainer.prototype.removeChild = function (c) {
    var i = this._children.indexOf(c);
    if (i >= 0) { this._children.splice(i, 1); c.parent = null; }
    return c;
  };
  DisplayObjectContainer.prototype.removeChildAt = function (i) {
    var c = this._children.splice(i | 0, 1)[0];
    if (c) c.parent = null;
    return c;
  };
  DisplayObjectContainer.prototype.getChildAt = function (i) { return this._children[i | 0]; };
  DisplayObjectContainer.prototype.getChildByName = function (n) {
    for (var i = 0; i < this._children.length; i++) {
      if (this._children[i].name === n) return this._children[i];
    }
    return null;
  };
  DisplayObjectContainer.prototype.contains = function (c) {
    return this._children.indexOf(c) >= 0;
  };

  function Sprite() {
    DisplayObjectContainer.call(this);
    this.graphics = {
      clear: function () {},
      beginFill: function () {},
      endFill: function () {},
      drawRect: function () {},
      lineStyle: function () {},
    };
    this.buttonMode = false;
  }
  Sprite.prototype = Object.create(DisplayObjectContainer.prototype);
  Sprite.prototype.constructor = Sprite;

  function MovieClip() {
    Sprite.call(this);
    this.currentFrame = 1;
    this.totalFrames = 1;
    this.framesLoaded = 1;
    this.currentLabel = null;
    this.currentLabels = [];
    this.enabled = true;
    this.trackAsMenu = false;
  }
  MovieClip.prototype = Object.create(Sprite.prototype);
  MovieClip.prototype.constructor = MovieClip;
  MovieClip.prototype.play = function () {};
  MovieClip.prototype.stop = function () {};
  MovieClip.prototype.gotoAndPlay = function () {};
  MovieClip.prototype.gotoAndStop = function () {};
  MovieClip.prototype.nextFrame = function () { this.currentFrame++; };
  MovieClip.prototype.prevFrame = function () { if (this.currentFrame > 1) this.currentFrame--; };
  MovieClip.prototype.getBytesLoaded = function () { return 1; };
  MovieClip.prototype.getBytesTotal = function () { return 1; };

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

  function BitmapData(w, h, transparent) {
    this.width = w || 0;
    this.height = h || 0;
    this.transparent = transparent !== false;
    this.rect = new Rectangle(0, 0, this.width, this.height);
  }
  BitmapData.prototype.clone = function () {
    return new BitmapData(this.width, this.height, this.transparent);
  };
  BitmapData.prototype.dispose = function () {};
  BitmapData.prototype.fillRect = function () {};
  BitmapData.prototype.copyPixels = function () {};
  BitmapData.prototype.colorTransform = function () {};
  BitmapData.prototype.getPixel = function () { return 0; };
  BitmapData.prototype.setPixel = function () {};
  BitmapData.prototype.draw = function () {};

  // ---- media / filters / ui / system ----
  function Sound() {
    EventDispatcher.call(this);
    this.length = 0;
    this.url = null;
  }
  Sound.prototype = Object.create(EventDispatcher.prototype);
  Sound.prototype.constructor = Sound;
  Sound.prototype.load = function () {};
  Sound.prototype.play = function () { return { stop: function () {}, close: function () {} }; };
  Sound.prototype.close = function () {};

  function BitmapFilter() {}
  BitmapFilter.prototype.clone = function () { return new BitmapFilter(); };

  var Mouse = {
    hide: function () {},
    show: function () {},
    cursor: 'auto',
  };

  var Key = {
    _down: Object.create(null),
    isDown: function (code) { return !!this._down[code]; },
    getCode: function () { return 0; },
    getAscii: function () { return 0; },
    SPACE: 32, ENTER: 13, UP: 38, DOWN: 40, LEFT: 37, RIGHT: 39,
  };

  var Stage = {
    width: 0,
    height: 0,
    scaleMode: 'noScale',
    align: 'TL',
    quality: 'high',
    showMenu: false,
  };

  var SharedObject = {
    getLocal: function (name) {
      return {
        data: {},
        flush: function () { return true; },
        clear: function () {},
      };
    },
  };

  var System = {
    security: {
      allowDomain: function () {},
      allowInsecureDomain: function () {},
      sandboxType: 'remote',
    },
    capabilities: {
      version: 'MAC 9,0,0,0',
      os: 'Mac',
      playerType: 'PlugIn',
      language: 'en',
    },
    setClipboard: function () {},
    totalMemory: 0,
  };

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
  }
  As2Color.prototype.setRGB = function () {};
  As2Color.prototype.getRGB = function () { return 0; };
  As2Color.prototype.setTransform = function (t) { if (t) this._transform = t; };
  As2Color.prototype.getTransform = function () { return this._transform; };

  // Register on global for extends, `new ColorTransform`, and AVM2 `_findProp`
  var builtins = {
    ColorTransform: ColorTransform,
    Matrix: Matrix,
    Point: Point,
    Rectangle: Rectangle,
    Transform: Transform,
    Event: Event,
    EventDispatcher: EventDispatcher,
    MouseEvent: MouseEvent,
    DisplayObject: DisplayObject,
    InteractiveObject: InteractiveObject,
    DisplayObjectContainer: DisplayObjectContainer,
    Sprite: Sprite,
    MovieClip: MovieClip,
    SimpleButton: SimpleButton,
    BitmapData: BitmapData,
    Sound: Sound,
    BitmapFilter: BitmapFilter,
    Mouse: Mouse,
    Key: Key,
    Stage: Stage,
    SharedObject: SharedObject,
    System: System,
    ContextMenu: ContextMenu,
    ContextMenuItem: ContextMenuItem,
    As2Color: As2Color,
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
  asPackages.geom.Point = Point;
  asPackages.geom.Rectangle = Rectangle;
  asPackages.geom.Transform = Transform;
  asPackages.events.Event = Event;
  asPackages.events.EventDispatcher = EventDispatcher;
  asPackages.events.MouseEvent = MouseEvent;
  asPackages.display.DisplayObject = DisplayObject;
  asPackages.display.InteractiveObject = InteractiveObject;
  asPackages.display.DisplayObjectContainer = DisplayObjectContainer;
  asPackages.display.Sprite = Sprite;
  asPackages.display.MovieClip = MovieClip;
  asPackages.display.SimpleButton = SimpleButton;
  asPackages.display.BitmapData = BitmapData;
  asPackages.media.Sound = Sound;
  asPackages.filters.BitmapFilter = BitmapFilter;
  asPackages.ui.Mouse = Mouse;
  asPackages.ui.Keyboard = Key;
  asPackages.system.System = System;
  asPackages.system.SharedObject = SharedObject;

  for (var name in builtins) {
    if (Object.prototype.hasOwnProperty.call(builtins, name)) {
      try { global[name] = builtins[name]; } catch (_) {}
    }
  }

  global.__swoof_swflib = {
    version: 1,
    builtins: builtins,
    packages: asPackages,
  };
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
