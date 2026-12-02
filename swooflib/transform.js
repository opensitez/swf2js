import { displayObjectMatrix, displayScaleProperty, displayTreePixelBounds, readDisplayScale } from './display.js';
import { StageQuality } from './events.js';
import { ColorTransform, Matrix, Rectangle, copyColorTransform } from './geom.js';
import { isStage, stageRef } from './stage-ref.js';

export class Transform {
  constructor(owner) {
    this._owner = owner || null;
    this._matrix = new Matrix();
    this._matrixExplicit = false;
    this._colorTransform = new ColorTransform();
    this.matrix3D = null;
    this._perspectiveProjection = null;
    this._bindMatrix(this._matrix);
  }

  _bindMatrix(matrix) {
    var self = this;
    matrix._changeListener = function (field) {
      if (matrix !== self._matrix) return;
      self._matrixExplicit = true;
      self._syncOwnerFromMatrix(field);
    };
  }

  _syncOwnerFromMatrix(field, useLayoutScale) {
    var owner = this._owner, m = this._matrix;
    if (!owner || !m) return;
    if (field === 'tx' || field === 'ty') {
      owner[field === 'tx' ? 'x' : 'y'] = m[field];
      if (this._affineParts) return;
    }
    if (!field) { owner.x = m.tx; owner.y = m.ty; }
    var xAngle = Math.atan2(m.b, m.a), yAngle = Math.atan2(-m.c, m.d);
    var scaleX = useLayoutScale ? 'scaleX' : displayScaleProperty(owner, 'scaleX');
    var scaleY = useLayoutScale ? 'scaleY' : displayScaleProperty(owner, 'scaleY');
    this._affineParts = {
      rotation: owner.rotation = xAngle * 180 / Math.PI,
      scaleX: owner[scaleX] = Math.hypot(m.a, m.b),
      scaleY: owner[scaleY] = Math.hypot(m.c, m.d),
      skew: yAngle - xAngle,
    };
  }

  _setMatrix(value, useLayoutScale) {
    if (value != null) this.matrix3D = null;
    this._matrix = value instanceof Matrix ? value : value ? new Matrix(value.a, value.b, value.c, value.d, value.tx, value.ty) : new Matrix();
    this._matrixExplicit = true;
    this._bindMatrix(this._matrix);
    this._syncOwnerFromMatrix(null, useLayoutScale);
  }

  get matrix() {
    if (this.matrix3D != null) return null;
    var owner = this._owner, m = this._matrix;
    if (owner) {
      var rotation = +owner.rotation || 0;
      var scaleX = readDisplayScale(owner, 'scaleX');
      var scaleY = readDisplayScale(owner, 'scaleY');
      var parts = this._affineParts;
      if (!parts || parts.rotation !== rotation || parts.scaleX !== scaleX) {
        var xAngle = rotation * Math.PI / 180;
        m._a = Math.cos(xAngle) * scaleX; m._b = Math.sin(xAngle) * scaleX;
      }
      if (!parts || parts.rotation !== rotation || parts.scaleY !== scaleY) {
        var yAngle = rotation * Math.PI / 180 + (parts?.skew || 0);
        m._c = -Math.sin(yAngle) * scaleY; m._d = Math.cos(yAngle) * scaleY;
      }
      if (parts) {
        parts.rotation = rotation;
        parts.scaleX = scaleX;
        parts.scaleY = scaleY;
      }
      m._tx = +owner.x || 0; m._ty = +owner.y || 0;
    }
    return m;
  }

  set matrix(value) { this._setMatrix(value, false); }

  get perspectiveProjection() {
    return this._perspectiveProjection || stageRef.defaultPerspective(this._owner);
  }

  set perspectiveProjection(value) { this._perspectiveProjection = value ?? null; }

  get concatenatedColorTransform() {
    var combined = new ColorTransform();
    combined.concat(this._colorTransform);
    for (var node = this._owner?.parent; node; node = node.parent) {
      combined.concat(node.transform?._colorTransform || node.colorTransform);
    }
    return combined;
  }

  get concatenatedMatrix() {
    var local = this.matrix || this._matrix;
    var combined = local.clone();
    var owner = this._owner;
    if (!owner) return combined;
    var node = owner.parent;
    for (; node && !isStage(node); node = node.parent) {
      combined.concat(displayObjectMatrix(node));
    }
    if (node) {
      var canvas = node === stageRef.current && typeof document !== 'undefined' && document.getElementById?.('stage');
      var view = canvas && canvas.getBoundingClientRect?.();
      if (view && canvas.width && canvas.height) {
        combined.concat(new Matrix(view.width / canvas.width, 0, 0,
          view.height / canvas.height, view.left, view.top));
      }
      return combined;
    }
    // Flash exposes the local matrix at the stage's quality-dependent scale while detached.
    var quality = (isStage(owner) ? owner : stageRef.current)?.quality;
    var scale = quality === StageQuality.LOW ? 20 : quality === StageQuality.MEDIUM ? 10 : 5;
    return new Matrix(local.a * scale, local.b, local.c, local.d * scale, local.tx, local.ty);
  }

  get pixelBounds() {
    return displayTreePixelBounds(this._owner) || new Rectangle();
  }
}

Object.defineProperty(Transform.prototype, 'colorTransform', {
  enumerable: true, configurable: true,
  get: function () { return copyColorTransform(this._colorTransform); },
  set: function (value) {
    if (value == null) throw new TypeError('Error #2007: Parameter colorTransform must be non-null.');
    this._colorTransform = copyColorTransform(value);
    if (this._owner) this._owner._colorTransform = this._colorTransform;
  },
});
