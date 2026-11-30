import { BitmapData } from './bitmap.js';
import { GestureEvent, PressAndTapGestureEvent, TransformGestureEvent } from './events.js';
import { Point, Vector } from './geom.js';
import { global } from './host.js';

export class BitmapFilter {
  clone() { return new BitmapFilter(); }
}

export class DisplacementMapFilterMode {
  static WRAP = 'wrap';
  static CLAMP = 'clamp';
  static IGNORE = 'ignore';
  static COLOR = 'color';
}
export class DisplacementMapFilter extends BitmapFilter {
  constructor(mapBitmap, mapPoint, componentX, componentY, scaleX, scaleY, mode, color, alpha) {
    super();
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

  clone() {
    return new DisplacementMapFilter(this._mapBitmap, this._mapPoint, this.componentX, this.componentY,
      this.scaleX, this.scaleY, this.mode, this.color, this.alpha);
  }
}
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

export class ColorMatrixFilter extends BitmapFilter {
  constructor(matrix) {
    super();
    this.matrix = matrix || [
      1, 0, 0, 0, 0,
      0, 1, 0, 0, 0,
      0, 0, 1, 0, 0,
      0, 0, 0, 1, 0,
    ];
  }

  clone() {
    return new ColorMatrixFilter(this.matrix.slice());
  }
}

export class ConvolutionFilter extends BitmapFilter {
  constructor(matrixX, matrixY, matrix, divisor, bias, preserveAlpha, clamp, color, alpha) {
    super();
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

  clone() {
    return new ConvolutionFilter(this.matrixX, this.matrixY, this.matrix, this.divisor, this.bias,
      this.preserveAlpha, this.clamp, this.color, this.alpha);
  }
}

export class BitmapFilterType {
  static INNER = 'inner';
  static OUTER = 'outer';
  static FULL = 'full';
}
export class BitmapFilterQuality {
  static LOW = 1;
  static MEDIUM = 2;
  static HIGH = 3;
}

export class BevelFilter extends BitmapFilter {
  constructor(distance, angle, highlightColor, highlightAlpha, shadowColor, shadowAlpha,
    blurX, blurY, strength, quality, type, knockout) {
    super();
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

  clone() {
    return new BevelFilter(this.distance, this.angle, this.highlightColor, this.highlightAlpha,
      this.shadowColor, this.shadowAlpha, this.blurX, this.blurY, this.strength, this.quality, this.type, this.knockout);
  }
}

export class GradientEffectFilter extends BitmapFilter {
  constructor(distance, angle, colors, alphas, ratios, blurX, blurY, strength, quality, type, knockout) {
    super();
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

  clone() {
    return new this.constructor(this.distance, this.angle, this._colors, this._alphas, this._ratios,
      this.blurX, this.blurY, this.strength, this.quality, this.type, this.knockout);
  }
}
['colors', 'alphas', 'ratios'].forEach(function (name) {
  Object.defineProperty(GradientEffectFilter.prototype, name, {
    get: function () { return this['_' + name].slice(); },
    set: function (values) {
      if (!Array.isArray(values)) throw new TypeError(name + ' must be an Array');
      this['_' + name] = values.slice();
    },
  });
});

export class GradientGlowFilter extends GradientEffectFilter {
  constructor(...args) {
    super(...args);
    this._swoofFilterKind = 'gradientGlow';
  }
}

export class GradientBevelFilter extends GradientEffectFilter {
  constructor(...args) {
    super(...args);
    this._swoofFilterKind = 'gradientBevel';
  }
}

export class BlurFilter extends BitmapFilter {
  constructor(blurX, blurY, quality) {
    super();
  this.blurX = blurX == null ? 4 : +blurX;
  this.blurY = blurY == null ? 4 : +blurY;
  this.quality = quality == null ? 1 : quality | 0;
  this._swoofFilterKind = 'blur';
  }

  clone() { return new BlurFilter(this.blurX, this.blurY, this.quality); }
}

export class DropShadowFilter extends BitmapFilter {
  constructor(distance, angle, color, alpha, blurX, blurY, strength, quality, inner, knockout, hideObject) {
    super();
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

  clone() {
    return new DropShadowFilter(this.distance, this.angle, this.color, this.alpha, this.blurX, this.blurY,
      this.strength, this.quality, this.inner, this.knockout, this.hideObject);
  }
}

export class GlowFilter extends BitmapFilter {
  constructor(color, alpha, blurX, blurY, strength, quality, inner, knockout) {
    super();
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

  clone() {
    return new GlowFilter(this.color, this.alpha, this.blurX, this.blurY,
      this.strength, this.quality, this.inner, this.knockout);
  }
}

export class MouseCursor {
  static AUTO = 'auto';
  static ARROW = 'arrow';
  static BUTTON = 'button';
  static HAND = 'hand';
  static IBEAM = 'ibeam';
}
export class MultitouchInputMode {
  static NONE = 'none';
  static GESTURE = 'gesture';
  static TOUCH_POINT = 'touchPoint';
}
export var touchInputMode = MultitouchInputMode.GESTURE;
export var cancelActiveTouches = null;
export function setCancelActiveTouches(fn) { cancelActiveTouches = fn; }
export var mapTouchToMouse = true;
export class Multitouch {
  static get inputMode() { return touchInputMode; }
  static set inputMode(value) {
    if (value !== MultitouchInputMode.NONE && value !== MultitouchInputMode.GESTURE &&
        value !== MultitouchInputMode.TOUCH_POINT) {
      var error = new Error('Invalid touch input mode');
      error.name = 'ArgumentError';
      throw error;
    }
    if (value === touchInputMode) return;
    touchInputMode = value;
    cancelActiveTouches?.();
  }
  static get mapTouchToMouse() { return mapTouchToMouse; }
  static set mapTouchToMouse(value) { mapTouchToMouse = !!value; }
  static get maxTouchPoints() { return Math.max(0, global.navigator?.maxTouchPoints | 0); }
  static get supportsTouchEvents() {
    return this.maxTouchPoints > 0 && typeof window !== 'undefined' && typeof window.PointerEvent === 'function';
  }
  static get supportsGestureEvents() { return this.supportsTouchEvents; }
  static get supportedGestures() {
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
  }
}
export function mapsPointerToMouse(event) {
  var isTouch = event?.pointerType === 'touch' ||
    event?.pointerType === 'pen' && touchInputMode === MultitouchInputMode.TOUCH_POINT;
  return !isTouch || mapTouchToMouse;
}
export function normalizeFlashWheelDelta(event, pageSpan, axis) {
  var raw = axis === 'x' ? event.deltaX : event.deltaY;
  if (!Number.isFinite(raw) || raw === 0) return 0;
  var lines = event.deltaMode === 1 ? raw : raw * (event.deltaMode === 2 ? pageSpan || 1 : 1) / 40;
  return (lines < 0 ? 1 : -1) * Math.max(1, Math.round(Math.abs(lines)));
}
