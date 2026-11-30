  function BitmapFilter() {}
  BitmapFilter.prototype.clone = function () { return new BitmapFilter(); };

  var DisplacementMapFilterMode = { WRAP: 'wrap', CLAMP: 'clamp', IGNORE: 'ignore', COLOR: 'color' };
  function DisplacementMapFilter(mapBitmap, mapPoint, componentX, componentY, scaleX, scaleY, mode, color, alpha) {
    BitmapFilter.call(this);
    this._mapBitmap = mapBitmap ?? null;
    this._mapPoint = mapPoint == null ? new Point() : new Point(mapPoint.x, mapPoint.y);
    this.componentX = componentX >>> 0;
    this.componentY = componentY >>> 0;
    this.scaleX = scaleX === undefined ? 0 : +scaleX;
    this.scaleY = scaleY === undefined ? 0 : +scaleY;
    this.mode = mode === undefined ? DisplacementMapFilterMode.WRAP : mode;
    this.color = color >>> 0;
    this.alpha = alpha === undefined ? 0 : +alpha;
  }
  DisplacementMapFilter.prototype = Object.create(BitmapFilter.prototype);
  DisplacementMapFilter.prototype.constructor = DisplacementMapFilter;
  Object.defineProperties(DisplacementMapFilter.prototype, {
    mapBitmap: {
      get: function () { return this._mapBitmap; },
      set: function (value) {
        if (!(value instanceof BitmapData)) throw new TypeError('Expected a BitmapData map');
        this._mapBitmap = value;
      },
    },
    mapPoint: {
      get: function () { return this._mapPoint.clone(); },
      set: function (value) {
        if (value == null) throw new TypeError('Expected a displacement map point');
        this._mapPoint = new Point(value.x, value.y);
      },
    },
    mode: {
      get: function () { return this._mode; },
      set: function (value) {
        if (value == null) throw new TypeError('Expected a displacement map mode');
        value = String(value);
        if (!Object.values(DisplacementMapFilterMode).includes(value)) {
          var error = new Error('Invalid displacement map mode: ' + value);
          error.name = 'ArgumentError';
          throw error;
        }
        this._mode = value;
      },
    },
  });
  DisplacementMapFilter.prototype.clone = function () {
    return new DisplacementMapFilter(this._mapBitmap, this._mapPoint, this.componentX, this.componentY,
      this.scaleX, this.scaleY, this.mode, this.color, this.alpha);
  };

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

  function ConvolutionFilter(matrixX, matrixY, matrix, divisor, bias, preserveAlpha, clamp, color, alpha) {
    BitmapFilter.call(this);
    this.matrixX = Math.max(0, matrixX | 0);
    this.matrixY = Math.max(0, matrixY | 0);
    this.matrix = Array.isArray(matrix) ? matrix.slice() : [];
    this.divisor = +divisor || 1;
    this.bias = +bias || 0;
    this.preserveAlpha = preserveAlpha === undefined ? true : !!preserveAlpha;
    this.clamp = clamp === undefined ? true : !!clamp;
    this.color = color >>> 0;
    this.alpha = Math.min(1, Math.max(0, +alpha || 0));
    this._swoofFilterKind = 'convolution';
  }
  ConvolutionFilter.prototype = Object.create(BitmapFilter.prototype);
  ConvolutionFilter.prototype.constructor = ConvolutionFilter;
  ConvolutionFilter.prototype.clone = function () {
    return new ConvolutionFilter(this.matrixX, this.matrixY, this.matrix, this.divisor, this.bias,
      this.preserveAlpha, this.clamp, this.color, this.alpha);
  };

  var BitmapFilterType = { INNER: 'inner', OUTER: 'outer', FULL: 'full' };
  var BitmapFilterQuality = { LOW: 1, MEDIUM: 2, HIGH: 3 };

  function BevelFilter(distance, angle, highlightColor, highlightAlpha, shadowColor, shadowAlpha,
    blurX, blurY, strength, quality, type, knockout) {
    BitmapFilter.call(this);
    this.distance = distance === undefined ? 4 : +distance;
    this.angle = angle === undefined ? 45 : +angle;
    this.highlightColor = highlightColor === undefined ? 0xffffff : highlightColor >>> 0;
    this.highlightAlpha = highlightAlpha === undefined ? 1 : +highlightAlpha;
    this.shadowColor = shadowColor >>> 0;
    this.shadowAlpha = shadowAlpha === undefined ? 1 : +shadowAlpha;
    this.blurX = blurX === undefined ? 4 : +blurX;
    this.blurY = blurY === undefined ? 4 : +blurY;
    this.strength = strength === undefined ? 1 : +strength;
    this.quality = quality === undefined ? 1 : quality | 0;
    this.type = type === undefined ? BitmapFilterType.INNER : String(type);
    this.knockout = !!knockout;
    this._swoofFilterKind = 'bevel';
  }
  BevelFilter.prototype = Object.create(BitmapFilter.prototype);
  BevelFilter.prototype.constructor = BevelFilter;
  BevelFilter.prototype.clone = function () {
    return new BevelFilter(this.distance, this.angle, this.highlightColor, this.highlightAlpha,
      this.shadowColor, this.shadowAlpha, this.blurX, this.blurY, this.strength, this.quality, this.type, this.knockout);
  };

  function GradientEffectFilter(distance, angle, colors, alphas, ratios, blurX, blurY, strength, quality, type, knockout) {
    BitmapFilter.call(this);
    this.distance = distance === undefined ? 4 : +distance;
    this.angle = angle === undefined ? 45 : +angle;
    this._colors = Array.isArray(colors) ? colors.slice() : [];
    this._alphas = Array.isArray(alphas) ? alphas.slice() : [];
    this._ratios = Array.isArray(ratios) ? ratios.slice() : [];
    this.blurX = blurX === undefined ? 4 : +blurX;
    this.blurY = blurY === undefined ? 4 : +blurY;
    this.strength = strength === undefined ? 1 : +strength;
    this.quality = quality === undefined ? 1 : quality | 0;
    this.type = type === undefined ? BitmapFilterType.INNER : String(type);
    this.knockout = !!knockout;
  }
  GradientEffectFilter.prototype = Object.create(BitmapFilter.prototype);
  ['colors', 'alphas', 'ratios'].forEach(function (name) {
    Object.defineProperty(GradientEffectFilter.prototype, name, {
      get: function () { return this['_' + name].slice(); },
      set: function (values) {
        if (!Array.isArray(values)) throw new TypeError(name + ' must be an Array');
        this['_' + name] = values.slice();
      },
    });
  });
  GradientEffectFilter.prototype.clone = function () {
    return new this.constructor(this.distance, this.angle, this._colors, this._alphas, this._ratios,
      this.blurX, this.blurY, this.strength, this.quality, this.type, this.knockout);
  };

  function GradientGlowFilter() { GradientEffectFilter.apply(this, arguments); }
  GradientGlowFilter.prototype = Object.create(GradientEffectFilter.prototype);
  GradientGlowFilter.prototype.constructor = GradientGlowFilter;
  GradientGlowFilter.prototype._swoofFilterKind = 'gradientGlow';

  function GradientBevelFilter() { GradientEffectFilter.apply(this, arguments); }
  GradientBevelFilter.prototype = Object.create(GradientEffectFilter.prototype);
  GradientBevelFilter.prototype.constructor = GradientBevelFilter;
  GradientBevelFilter.prototype._swoofFilterKind = 'gradientBevel';

  function BlurFilter(blurX, blurY, quality) {
    BitmapFilter.call(this);
    this.blurX = blurX == null ? 4 : +blurX;
    this.blurY = blurY == null ? 4 : +blurY;
    this.quality = quality == null ? 1 : quality | 0;
    this._swoofFilterKind = 'blur';
  }
  BlurFilter.prototype = Object.create(BitmapFilter.prototype);
  BlurFilter.prototype.constructor = BlurFilter;
  BlurFilter.prototype.clone = function () { return new BlurFilter(this.blurX, this.blurY, this.quality); };

  function DropShadowFilter(distance, angle, color, alpha, blurX, blurY, strength, quality, inner, knockout, hideObject) {
    BitmapFilter.call(this);
    this.distance = distance == null ? 4 : +distance;
    this.angle = angle == null ? 45 : +angle;
    this.color = color == null ? 0 : color;
    this.alpha = alpha == null ? 1 : +alpha;
    this.blurX = blurX == null ? 4 : +blurX;
    this.blurY = blurY == null ? 4 : +blurY;
    this.strength = strength == null ? 1 : +strength;
    this.quality = quality == null ? 1 : quality | 0;
    this.inner = !!inner;
    this.knockout = !!knockout;
    this.hideObject = !!hideObject;
    this._swoofFilterKind = 'shadow';
  }
  DropShadowFilter.prototype = Object.create(BitmapFilter.prototype);
  DropShadowFilter.prototype.constructor = DropShadowFilter;
  DropShadowFilter.prototype.clone = function () {
    return new DropShadowFilter(this.distance, this.angle, this.color, this.alpha, this.blurX, this.blurY,
      this.strength, this.quality, this.inner, this.knockout, this.hideObject);
  };

  function GlowFilter(color, alpha, blurX, blurY, strength, quality, inner, knockout) {
    BitmapFilter.call(this);
    this.color = color === undefined ? 0xff0000 : color >>> 0;
    this.alpha = alpha == null ? 1 : +alpha;
    this.blurX = blurX == null ? 6 : +blurX;
    this.blurY = blurY == null ? 6 : +blurY;
    this.strength = strength == null ? 2 : +strength;
    this.quality = quality == null ? 1 : quality | 0;
    this.inner = !!inner;
    this.knockout = !!knockout;
    this._swoofFilterKind = 'glow';
  }
  GlowFilter.prototype = Object.create(BitmapFilter.prototype);
  GlowFilter.prototype.constructor = GlowFilter;
  GlowFilter.prototype.clone = function () {
    return new GlowFilter(this.color, this.alpha, this.blurX, this.blurY,
      this.strength, this.quality, this.inner, this.knockout);
  };

  var MouseCursor = Object.freeze({ AUTO: 'auto', ARROW: 'arrow', BUTTON: 'button', HAND: 'hand', IBEAM: 'ibeam' });
  var MultitouchInputMode = Object.freeze({ NONE: 'none', GESTURE: 'gesture', TOUCH_POINT: 'touchPoint' });
  var touchInputMode = MultitouchInputMode.GESTURE;
  var cancelActiveTouches = null;
  var mapTouchToMouse = true;
  var Multitouch = {
    get inputMode() { return touchInputMode; },
    set inputMode(value) {
      if (value !== MultitouchInputMode.NONE && value !== MultitouchInputMode.GESTURE &&
          value !== MultitouchInputMode.TOUCH_POINT) {
        var error = new Error('Invalid touch input mode');
        error.name = 'ArgumentError';
        throw error;
      }
      if (value === touchInputMode) return;
      touchInputMode = value;
      cancelActiveTouches?.();
    },
    get mapTouchToMouse() { return mapTouchToMouse; },
    set mapTouchToMouse(value) { mapTouchToMouse = !!value; },
    get maxTouchPoints() { return Math.max(0, global.navigator?.maxTouchPoints | 0); },
    get supportsTouchEvents() {
      return this.maxTouchPoints > 0 && typeof window !== 'undefined' && typeof window.PointerEvent === 'function';
    },
    get supportsGestureEvents() { return this.supportsTouchEvents; },
    get supportedGestures() {
      if (!this.supportsGestureEvents) return null;
      var result = new Vector(0, false);
      result.push(TransformGestureEvent.GESTURE_SWIPE);
      if (this.maxTouchPoints >= 2) {
        result.push(TransformGestureEvent.GESTURE_PAN, TransformGestureEvent.GESTURE_ZOOM,
          TransformGestureEvent.GESTURE_ROTATE, GestureEvent.GESTURE_TWO_FINGER_TAP,
          PressAndTapGestureEvent.GESTURE_PRESS_AND_TAP);
      }
      result.__swoofVectorTypeName = 'String';
      Object.defineProperty(result, '__swoofVectorElementClass', { value: String });
      return result;
    },
  };
  function mapsPointerToMouse(event) {
    var isTouch = event?.pointerType === 'touch' ||
      event?.pointerType === 'pen' && touchInputMode === MultitouchInputMode.TOUCH_POINT;
    return !isTouch || mapTouchToMouse;
  }
  function normalizeFlashWheelDelta(event, pageHeight) {
    if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return 0;
    var lines = event.deltaMode === 1 ? event.deltaY : event.deltaY * (event.deltaMode === 2 ? pageHeight : 1) / 40;
    return (lines < 0 ? 1 : -1) * Math.max(1, Math.round(Math.abs(lines)));
  }
