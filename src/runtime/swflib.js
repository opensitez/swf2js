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
  function copyColorTransform(value) {
    return new ColorTransform(value.redMultiplier, value.greenMultiplier, value.blueMultiplier,
      value.alphaMultiplier, value.redOffset, value.greenOffset, value.blueOffset, value.alphaOffset);
  }
  Object.defineProperty(ColorTransform.prototype, 'color', {
    get: function () {
      return ((this.redOffset << 16) | (this.greenOffset << 8) | this.blueOffset) >>> 0;
    },
    set: function (value) {
      var rgb = value >>> 0;
      this.redOffset = rgb >>> 16 & 255;
      this.greenOffset = rgb >>> 8 & 255;
      this.blueOffset = rgb & 255;
      this.redMultiplier = this.greenMultiplier = this.blueMultiplier = 0;
    },
  });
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
    this._a = a == null ? 1 : +a;
    this._b = b == null ? 0 : +b;
    this._c = c == null ? 0 : +c;
    this._d = d == null ? 1 : +d;
    this._tx = tx == null ? 0 : +tx;
    this._ty = ty == null ? 0 : +ty;
    this._changeListener = null;
  }
  function matrixField(name) {
    return {
      enumerable: true, configurable: true,
      get: function () { return this['_' + name]; },
      set: function (value) {
        this['_' + name] = +value || 0;
        if (this._changeListener) this._changeListener(name);
      },
    };
  }
  Object.defineProperties(Matrix.prototype, {
    a: matrixField('a'), b: matrixField('b'), c: matrixField('c'),
    d: matrixField('d'), tx: matrixField('tx'), ty: matrixField('ty'),
  });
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

  function Transform(owner) {
    this._owner = owner || null;
    this._matrix = new Matrix();
    this._matrixExplicit = false;
    this._colorTransform = new ColorTransform();
    this.matrix3D = null;
    this._perspectiveProjection = null;
    this._bindMatrix(this._matrix);
  }
  Transform.prototype._bindMatrix = function (matrix) {
    var self = this;
    matrix._changeListener = function (field) {
      if (matrix !== self._matrix) return;
      self._matrixExplicit = true;
      self._syncOwnerFromMatrix(field);
    };
  };
  Transform.prototype._syncOwnerFromMatrix = function (field, useLayoutScale) {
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
  };
  Transform.prototype._setMatrix = function (value, useLayoutScale) {
    if (value != null) this.matrix3D = null;
    this._matrix = value instanceof Matrix ? value : value ? new Matrix(value.a, value.b, value.c, value.d, value.tx, value.ty) : new Matrix();
    this._matrixExplicit = true;
    this._bindMatrix(this._matrix);
    this._syncOwnerFromMatrix(null, useLayoutScale);
  };
  Object.defineProperty(Transform.prototype, 'matrix', {
    get: function () {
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
    },
    set: function (value) { this._setMatrix(value, false); },
    configurable: true,
  });
  Object.defineProperty(Transform.prototype, 'colorTransform', {
    enumerable: true, configurable: true,
    get: function () { return copyColorTransform(this._colorTransform); },
    set: function (value) {
      if (value == null) throw new TypeError('Error #2007: Parameter colorTransform must be non-null.');
      this._colorTransform = copyColorTransform(value);
      if (this._owner) this._owner._colorTransform = this._colorTransform;
    },
  });
  Object.defineProperty(Transform.prototype, 'perspectiveProjection', {
    get: function () { return this._perspectiveProjection || defaultPerspectiveProjection(this._owner); },
    set: function (value) { this._perspectiveProjection = value ?? null; },
    configurable: true,
  });
  Object.defineProperty(Transform.prototype, 'concatenatedColorTransform', {
    get: function () {
      var combined = new ColorTransform();
      combined.concat(this._colorTransform);
      for (var node = this._owner?.parent; node; node = node.parent) {
        combined.concat(node.transform?._colorTransform || node.colorTransform);
      }
      return combined;
    },
  });
  Object.defineProperty(Transform.prototype, 'concatenatedMatrix', {
    get: function () {
      var local = this.matrix || this._matrix;
      var combined = local.clone();
      var owner = this._owner;
      if (!owner) return combined;
      var node = owner.parent;
      for (; node && !(node instanceof StageClass); node = node.parent) {
        combined.concat(displayObjectMatrix(node));
      }
      if (node) {
        var canvas = node === stageSingleton && typeof document !== 'undefined' && document.getElementById?.('stage');
        var view = canvas && canvas.getBoundingClientRect?.();
        if (view && canvas.width && canvas.height) {
          combined.concat(new Matrix(view.width / canvas.width, 0, 0,
            view.height / canvas.height, view.left, view.top));
        }
        return combined;
      }
      // Flash exposes the local matrix at the stage's quality-dependent scale while detached.
      var quality = (owner instanceof StageClass ? owner : stageSingleton).quality;
      var scale = quality === StageQuality.LOW ? 20 : quality === StageQuality.MEDIUM ? 10 : 5;
      return new Matrix(local.a * scale, local.b, local.c, local.d * scale, local.tx, local.ty);
    },
  });
  Object.defineProperty(Transform.prototype, 'pixelBounds', {
    get: function () { return displayTreePixelBounds(this._owner) || new Rectangle(); },
  });

  /** AS3 Vector.<T> — Array with fixed flag. */
  function Vector(length, fixed) {
    var a = [];
    a.length = length | 0;
    a.fixed = !!fixed;
    Object.defineProperty(a, '__swoofVectorType', { value: 'Object', writable: true, configurable: true, enumerable: false });
    Object.defineProperty(a, '__swoofVectorTypeName', { value: 'Object', writable: true, configurable: true, enumerable: false });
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
  Vector3D.prototype.copyFrom = function (source) {
    if (source) { this.x = source.x; this.y = source.y; this.z = source.z; this.w = source.w; }
  };
  Vector3D.prototype.add = function (v) {
    return new Vector3D(this.x + v.x, this.y + v.y, this.z + v.z);
  };
  Vector3D.prototype.subtract = function (v) {
    return new Vector3D(this.x - v.x, this.y - v.y, this.z - v.z);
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
  Vector3D.prototype.negate = function () {
    this.x = -this.x; this.y = -this.y; this.z = -this.z;
  };
  Vector3D.prototype.project = function () {
    this.x /= this.w; this.y /= this.w; this.z /= this.w;
  };
  Vector3D.prototype.equals = function (v, allFour) {
    return !!v && this.x === v.x && this.y === v.y && this.z === v.z && (!allFour || this.w === v.w);
  };
  Vector3D.prototype.nearEquals = function (v, tolerance, allFour) {
    if (!v) return false;
    tolerance = Math.abs(+tolerance || 0);
    return Math.abs(this.x - v.x) < tolerance && Math.abs(this.y - v.y) < tolerance &&
      Math.abs(this.z - v.z) < tolerance && (!allFour || Math.abs(this.w - v.w) < tolerance);
  };
  Vector3D.prototype.toString = function () {
    return 'Vector3D(' + this.x + ', ' + this.y + ', ' + this.z + ', ' + this.w + ')';
  };
  Vector3D.angleBetween = function (a, b) {
    if (!a || !b) return NaN;
    var denominator = a.length * b.length;
    if (!denominator) return NaN;
    return Math.acos(Math.max(-1, Math.min(1, a.dotProduct(b) / denominator)));
  };
  Vector3D.distance = function (a, b) {
    var dx = ((a && a.x) || 0) - ((b && b.x) || 0);
    var dy = ((a && a.y) || 0) - ((b && b.y) || 0);
    var dz = ((a && a.z) || 0) - ((b && b.z) || 0);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  };
  Vector3D.X_AXIS = new Vector3D(1, 0, 0);
  Vector3D.Y_AXIS = new Vector3D(0, 1, 0);
  Vector3D.Z_AXIS = new Vector3D(0, 0, 1);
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
    if (m && m.rawData) this.rawData = _mat4Mul(m.rawData, this.rawData);
    return this;
  };
  Matrix3D.prototype.prepend = function (m) {
    if (m && m.rawData) this.rawData = _mat4Mul(this.rawData, m.rawData);
    return this;
  };
  Matrix3D.prototype.appendTranslation = function (x, y, z) {
    return this.append(new Matrix3D([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, +x || 0, +y || 0, +z || 0, 1]));
  };
  Matrix3D.prototype.prependTranslation = function (x, y, z) {
    return this.prepend(new Matrix3D([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, +x || 0, +y || 0, +z || 0, 1]));
  };
  Matrix3D.prototype.appendScale = function (x, y, z) {
    return this.append(new Matrix3D([+x || 0, 0, 0, 0, 0, +y || 0, 0, 0, 0, 0, +z || 0, 0, 0, 0, 0, 1]));
  };
  Matrix3D.prototype.prependScale = function (x, y, z) {
    return this.prepend(new Matrix3D([+x || 0, 0, 0, 0, 0, +y || 0, 0, 0, 0, 0, +z || 0, 0, 0, 0, 0, 1]));
  };
  function matrix3DRotation(degrees, axis, pivot) {
    var x = +(axis && axis.x) || 0, y = +(axis && axis.y) || 0, z = +(axis && axis.z) || 0;
    var length = Math.sqrt(x * x + y * y + z * z);
    if (!length) return new Matrix3D();
    x /= length; y /= length; z /= length;
    var angle = (+degrees || 0) * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
    var r = new Matrix3D([
      t*x*x+c, t*x*y+s*z, t*x*z-s*y, 0,
      t*x*y-s*z, t*y*y+c, t*y*z+s*x, 0,
      t*x*z+s*y, t*y*z-s*x, t*z*z+c, 0,
      0, 0, 0, 1,
    ]);
    if (pivot) {
      var px = +pivot.x || 0, py = +pivot.y || 0, pz = +pivot.z || 0;
      r.prependTranslation(-px, -py, -pz);
      r.appendTranslation(px, py, pz);
    }
    return r;
  }
  Matrix3D.prototype.appendRotation = function (degrees, axis, pivotPoint) {
    return this.append(matrix3DRotation(degrees, axis, pivotPoint));
  };
  Matrix3D.prototype.prependRotation = function (degrees, axis, pivotPoint) {
    return this.prepend(matrix3DRotation(degrees, axis, pivotPoint));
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
  Matrix3D.prototype.transpose = function () {
    var d = this.rawData, transposed = new Array(16);
    for (var row = 0; row < 4; row++) for (var col = 0; col < 4; col++) transposed[col * 4 + row] = d[row * 4 + col];
    this.rawData = transposed;
  };
  function matrix3DDeterminant(rawData) {
    if (!rawData || rawData.length !== 16) return NaN;
    var rows = new Array(4);
    for (var r = 0; r < 4; r++) rows[r] = [rawData[r], rawData[4 + r], rawData[8 + r], rawData[12 + r]];
    var sign = 1, det = 1;
    for (var c = 0; c < 4; c++) {
      var pivot = c;
      for (var rr = c + 1; rr < 4; rr++) if (Math.abs(rows[rr][c]) > Math.abs(rows[pivot][c])) pivot = rr;
      var pv = rows[pivot][c];
      if (!Number.isFinite(pv)) return NaN;
      if (pv === 0) return 0;
      if (pivot !== c) { var swap = rows[c]; rows[c] = rows[pivot]; rows[pivot] = swap; sign = -sign; }
      pv = rows[c][c];
      det *= pv;
      for (var rr2 = c + 1; rr2 < 4; rr2++) {
        var factor = rows[rr2][c] / pv;
        for (var cc = c + 1; cc < 4; cc++) rows[rr2][cc] -= factor * rows[c][cc];
      }
    }
    return sign * det;
  }
  Object.defineProperty(Matrix3D.prototype, 'determinant', {
    enumerable: true,
    get: function () { return matrix3DDeterminant(this.rawData); },
  });
  Matrix3D.prototype.invert = function () {
    var raw = this.rawData;
    if (!raw || raw.length !== 16) return false;
    var rows = new Array(4);
    for (var r = 0; r < 4; r++) {
      rows[r] = [raw[r], raw[4 + r], raw[8 + r], raw[12 + r], r === 0 ? 1 : 0, r === 1 ? 1 : 0, r === 2 ? 1 : 0, r === 3 ? 1 : 0];
    }
    for (var c = 0; c < 4; c++) {
      var pivot = c;
      for (var rr = c + 1; rr < 4; rr++) if (Math.abs(rows[rr][c]) > Math.abs(rows[pivot][c])) pivot = rr;
      var pv = rows[pivot][c];
      if (!Number.isFinite(pv) || pv === 0) return false;
      if (pivot !== c) { var swap = rows[c]; rows[c] = rows[pivot]; rows[pivot] = swap; }
      pv = rows[c][c];
      for (var j = 0; j < 8; j++) rows[c][j] /= pv;
      for (var other = 0; other < 4; other++) {
        if (other === c) continue;
        var factor = rows[other][c];
        for (var k = 0; k < 8; k++) rows[other][k] -= factor * rows[c][k];
      }
    }
    var inverse = new Array(16);
    for (var row = 0; row < 4; row++) for (var col = 0; col < 4; col++) inverse[col * 4 + row] = rows[row][4 + col];
    if (!inverse.every(Number.isFinite)) return false;
    this.rawData = inverse;
    return true;
  };
  Matrix3D.prototype.transformVector = function (v) {
    var d = this.rawData, x = +(v && v.x) || 0, y = +(v && v.y) || 0;
    var z = +(v && v.z) || 0, w = 1;
    return new Vector3D(d[0]*x+d[4]*y+d[8]*z+d[12]*w,
      d[1]*x+d[5]*y+d[9]*z+d[13]*w,
      d[2]*x+d[6]*y+d[10]*z+d[14]*w,
      d[3]*x+d[7]*y+d[11]*z+d[15]*w);
  };
  Matrix3D.prototype.transformVectors = function (vin, vout) {
    if (!vin || !vout || typeof vin.length !== 'number' || typeof vout.length !== 'number') return;
    var d = this.rawData, length = vin.length - (vin.length % 3);
    for (var i = 0; i < length; i += 3) {
      var x = +vin[i] || 0, y = +vin[i + 1] || 0, z = +vin[i + 2] || 0;
      vout[i] = d[0]*x+d[4]*y+d[8]*z+d[12];
      vout[i + 1] = d[1]*x+d[5]*y+d[9]*z+d[13];
      vout[i + 2] = d[2]*x+d[6]*y+d[10]*z+d[14];
    }
  };
  function matrix3DQuaternion(r00, r10, r20, r01, r11, r21, r02, r12, r22) {
    // Extract a normalized quaternion using the largest stable diagonal branch.
    var qw, qx, qy, qz, trace = r00+r11+r22, s;
    if (trace > 0) { s=Math.sqrt(trace+1)*2; qw=0.25*s; qx=(r21-r12)/s; qy=(r02-r20)/s; qz=(r10-r01)/s; }
    else if (r00 > r11 && r00 > r22) { s=Math.sqrt(1+r00-r11-r22)*2; qw=(r21-r12)/s; qx=0.25*s; qy=(r01+r10)/s; qz=(r02+r20)/s; }
    else if (r11 > r22) { s=Math.sqrt(1+r11-r00-r22)*2; qw=(r02-r20)/s; qx=(r01+r10)/s; qy=0.25*s; qz=(r12+r21)/s; }
    else { s=Math.sqrt(1+r22-r00-r11)*2; qw=(r10-r01)/s; qx=(r02+r20)/s; qy=(r12+r21)/s; qz=0.25*s; }
    var length = Math.hypot(qx, qy, qz, qw);
    return length ? new Vector3D(qx / length, qy / length, qz / length, qw / length) : new Vector3D(0, 0, 0, 1);
  }
  Matrix3D.prototype.decompose = function (orientationStyle) {
    var d = this.rawData;
    var sx = Math.hypot(d[0], d[1], d[2]), sy = Math.hypot(d[4], d[5], d[6]), sz = Math.hypot(d[8], d[9], d[10]);
    orientationStyle = orientationStyle || 'eulerAngles';
    if (!(sx && sy && sz) || ['eulerAngles', 'axisAngle', 'quaternion'].indexOf(orientationStyle) < 0 ||
        Math.abs(d[3]) > 1e-8 || Math.abs(d[7]) > 1e-8 || Math.abs(d[11]) > 1e-8 || Math.abs(d[15] - 1) > 1e-8) return null;
    var det3 = d[0]*(d[5]*d[10]-d[9]*d[6]) - d[4]*(d[1]*d[10]-d[9]*d[2]) + d[8]*(d[1]*d[6]-d[5]*d[2]);
    if (det3 < 0) sx = -sx;
    var r00=d[0]/sx, r10=d[1]/sx, r20=d[2]/sx;
    var r01=d[4]/sy, r11=d[5]/sy, r21=d[6]/sy;
    var r02=d[8]/sz, r12=d[9]/sz, r22=d[10]/sz;
    if (Math.abs(r00*r01+r10*r11+r20*r21) > 1e-4 ||
        Math.abs(r00*r02+r10*r12+r20*r22) > 1e-4 ||
        Math.abs(r01*r02+r11*r12+r21*r22) > 1e-4) return null;
    var rotation;
    if (orientationStyle === 'eulerAngles') {
      var ry = Math.asin(Math.max(-1, Math.min(1, -r20))), rx, rz;
      if (Math.abs(r20) < 0.999999) { rx = Math.atan2(r21, r22); rz = Math.atan2(r10, r00); }
      else { rx = Math.atan2(-r12, r11); rz = 0; }
      rotation = new Vector3D(rx*180/Math.PI, ry*180/Math.PI, rz*180/Math.PI);
    } else {
      rotation = matrix3DQuaternion(r00, r10, r20, r01, r11, r21, r02, r12, r22);
      if (orientationStyle === 'axisAngle') {
        var qx = rotation.x, qy = rotation.y, qz = rotation.z, qw = rotation.w;
        if (qw < 0) { qx=-qx; qy=-qy; qz=-qz; qw=-qw; }
        var angle=2*Math.acos(Math.max(-1,Math.min(1,qw))), axisLen=Math.hypot(qx,qy,qz);
        rotation = axisLen > 1e-10 ? new Vector3D(qx/axisLen,qy/axisLen,qz/axisLen,angle) : new Vector3D(0,0,1,0);
      }
    }
    var parts = new Vector(3, false);
    parts[0] = new Vector3D(d[12], d[13], d[14]);
    parts[1] = rotation;
    parts[2] = new Vector3D(sx, sy, sz);
    return parts;
  };
  Matrix3D.prototype.recompose = function (components, orientationStyle) {
    orientationStyle = orientationStyle || 'eulerAngles';
    if (!components || components.length < 3 || ['eulerAngles', 'axisAngle', 'quaternion'].indexOf(orientationStyle) < 0) return false;
    var translation=components[0], rotation=components[1], scale=components[2];
    if (!translation || !rotation || !scale) return false;
    var cx, sx, cy, sy, cz, sz;
    if (orientationStyle === 'eulerAngles') {
      var x=(+rotation.x||0)*Math.PI/180, y=(+rotation.y||0)*Math.PI/180, z=(+rotation.z||0)*Math.PI/180;
      cx=Math.cos(x); sx=Math.sin(x); cy=Math.cos(y); sy=Math.sin(y); cz=Math.cos(z); sz=Math.sin(z);
    } else {
      var qx, qy, qz, qw;
      if (orientationStyle === 'quaternion') {
        qx=+rotation.x||0; qy=+rotation.y||0; qz=+rotation.z||0; qw=Number.isFinite(+rotation.w)?+rotation.w:1;
        var qlen=Math.hypot(qx,qy,qz,qw);
        if (qlen > 1e-12) { qx/=qlen; qy/=qlen; qz/=qlen; qw/=qlen; }
        else { qx=0; qy=0; qz=0; qw=1; }
      } else {
        var ax=+rotation.x||0, ay=+rotation.y||0, az=+rotation.z||0, angle=Number.isFinite(+rotation.w)?+rotation.w:0;
        var axisLen=Math.hypot(ax,ay,az);
        if (axisLen > 1e-12 && Number.isFinite(angle)) { var sh=Math.sin(angle/2)/axisLen; qx=ax*sh; qy=ay*sh; qz=az*sh; qw=Math.cos(angle/2); }
        else { qx=0; qy=0; qz=0; qw=1; }
      }
      // Quaternion to the same XYZ-Euler matrix basis used below.
      var r00=1-2*(qy*qy+qz*qz), r10=2*(qx*qy+qz*qw), r20=2*(qx*qz-qy*qw);
      var r01=2*(qx*qy-qz*qw), r11=1-2*(qx*qx+qz*qz), r21=2*(qy*qz+qx*qw);
      var r02=2*(qx*qz+qy*qw), r12=2*(qy*qz-qx*qw), r22=1-2*(qx*qx+qy*qy);
      this.rawData=[r00*(+scale.x||0),r10*(+scale.x||0),r20*(+scale.x||0),0,
        r01*(+scale.y||0),r11*(+scale.y||0),r21*(+scale.y||0),0,
        r02*(+scale.z||0),r12*(+scale.z||0),r22*(+scale.z||0),0,
        +translation.x||0,+translation.y||0,+translation.z||0,1];
      return true;
    }
    this.rawData = [
      cz*cy*(+scale.x||0), sz*cy*(+scale.x||0), -sy*(+scale.x||0), 0,
      (cz*sy*sx-sz*cx)*(+scale.y||0), (sz*sy*sx+cz*cx)*(+scale.y||0), cy*sx*(+scale.y||0), 0,
      (cz*sy*cx+sz*sx)*(+scale.z||0), (sz*sy*cx-cz*sx)*(+scale.z||0), cy*cx*(+scale.z||0), 0,
      +translation.x||0, +translation.y||0, +translation.z||0, 1,
    ];
    return true;
  };
  function matrix3DSlerp(a, b, percent) {
    var dot = a.x*b.x + a.y*b.y + a.z*b.z + a.w*b.w;
    var direction = dot < 0 ? -1 : 1;
    dot = Math.min(1, Math.abs(dot));
    var fromWeight = 1 - percent, toWeight = percent;
    if (dot <= 0.9995) {
      var angle = Math.acos(dot), arc = Math.sin(angle);
      fromWeight = Math.sin(fromWeight * angle) / arc;
      toWeight = Math.sin(toWeight * angle) / arc;
    }
    toWeight *= direction;
    return new Vector3D(
      a.x*fromWeight + b.x*toWeight, a.y*fromWeight + b.y*toWeight,
      a.z*fromWeight + b.z*toWeight, a.w*fromWeight + b.w*toWeight);
  }
  function matrix3DInterpolateInto(output, from, to, percent) {
    percent = +percent;
    var a = from.rawData, b = to.rawData;
    if (!Number.isFinite(percent) || !a.every(Number.isFinite) || !b.every(Number.isFinite) ||
        !from.decompose() || !to.decompose()) return false;
    // Flash extracts orientations from the scaled basis and recomposes at unit scale.
    var fromRotation = matrix3DQuaternion(a[0], a[1], a[2], a[4], a[5], a[6], a[8], a[9], a[10]);
    var toRotation = matrix3DQuaternion(b[0], b[1], b[2], b[4], b[5], b[6], b[8], b[9], b[10]);
    function lerp(x, y) { return x + (y - x) * percent; }
    return output.recompose([
      new Vector3D(lerp(a[12], b[12]), lerp(a[13], b[13]), lerp(a[14], b[14])),
      matrix3DSlerp(fromRotation, toRotation, percent),
      new Vector3D(1, 1, 1),
    ], 'quaternion');
  }
  Matrix3D.prototype.interpolateTo = function (toMat, percent) {
    if (toMat == null) throw new TypeError('Error #2007: Parameter toMat must be non-null.');
    matrix3DInterpolateInto(this, this, toMat, percent);
  };
  Matrix3D.interpolate = function (thisMat, toMat, percent) {
    if (thisMat == null) throw new TypeError('Error #2007: Parameter fromMat must be non-null.');
    if (toMat == null) throw new TypeError('Error #2007: Parameter toMat must be non-null.');
    var output = thisMat.clone();
    matrix3DInterpolateInto(output, thisMat, toMat, percent);
    return output;
  };
  Object.defineProperty(Matrix3D.prototype, 'position', {
    enumerable: true, configurable: true,
    get: function () { return new Vector3D(this.rawData[12], this.rawData[13], this.rawData[14]); },
    set: function (v) { if (v) { this.rawData[12]=+v.x||0; this.rawData[13]=+v.y||0; this.rawData[14]=+v.z||0; } },
  });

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

  // ---- display ----
  var displayMasks = new WeakMap();
  var displayMaskOwners = new WeakMap();
  var detachedAuthoredMaskBases = new WeakMap();
  var authoredMaskSources = new WeakMap();
  var authoredSpriteSizing = new WeakSet();

  function DisplayObject() {
    EventDispatcher.call(this);
    initializeDisplayGeometry(this);
    this.z = 0;
    this.scaleZ = 1;
    this.rotation = 0; this.rotationX = 0; this.rotationY = 0; this.rotationZ = 0;
    this.name = '';
    this.parent = null; this._stageOverride = null; this.filters = null;
    this._cacheAsBitmap = false;
    this.cacheAsBitmapMatrix = null;
    this.opaqueBackground = null;
    this._rootOverride = null;
    this._colorTransform = null;
    this.transform = new Transform(this);
    this._loaderInfo = null;
  }
  DisplayObject.prototype = Object.create(EventDispatcher.prototype);
  DisplayObject.prototype.constructor = DisplayObject;
  var displayGeometryDefaults = { x: 0, y: 0, scaleX: 1, scaleY: 1, width: 0, height: 0, visible: true };
  var displayGeometrySlots = Object.create(null);
  var displayGeometryDescriptors = new WeakMap();
  function displayScaleProperty(object, name) {
    var slot = displayGeometrySlots[name];
    return Object.hasOwn(object, slot) ? slot : name;
  }
  function readDisplayScale(object, name) {
    var value = object[displayScaleProperty(object, name)];
    return value == null ? 1 : +value;
  }
  for (let [name, initial] of Object.entries(displayGeometryDefaults)) {
    let slot = displayGeometrySlots[name] = Symbol(name);
    Object.defineProperty(DisplayObject.prototype, name, {
      enumerable: true, configurable: true,
      get: function () {
        if (Object.hasOwn(this, name)) return this[name];
        return Object.hasOwn(this, slot) ? this[slot] : initial;
      },
      set: function (value) {
        if (Object.hasOwn(this, name)) this[name] = value;
        else this[slot] = value;
      },
    });
  }
  function initializeDisplayGeometry(object) {
    var prototype = Object.getPrototypeOf(object);
    var descriptors = displayGeometryDescriptors.get(prototype);
    if (!descriptors) {
      descriptors = Object.create(null);
      for (var name of Object.keys(displayGeometryDefaults)) {
        var owner = prototype;
        while (owner && owner !== DisplayObject.prototype && !Object.hasOwn(owner, name)) {
          owner = Object.getPrototypeOf(owner);
        }
        // A scripted accessor can depend on state initialized only after super().
        // Seed its native value privately so it stays available through super.x, etc.
        var overridden = owner && owner !== DisplayObject.prototype;
        var key = overridden ? displayGeometrySlots[name] : name;
        descriptors[key] = {
          value: displayGeometryDefaults[name], writable: true, configurable: true, enumerable: !overridden,
        };
      }
      displayGeometryDescriptors.set(prototype, descriptors);
    }
    Object.defineProperties(object, descriptors);
  }
  Object.defineProperty(DisplayObject.prototype, 'alpha', {
    enumerable: true, configurable: true,
    get: function () { return this.transform?._colorTransform.alphaMultiplier ?? 1; },
    set: function (value) { this.transform._colorTransform.alphaMultiplier = +value; },
  });
  Object.defineProperty(DisplayObject.prototype, 'cacheAsBitmap', {
    enumerable: true, configurable: true,
    get: function () { return this._cacheAsBitmap || !!(this.filters && this.filters.length); },
    set: function (value) { this._cacheAsBitmap = !!value; },
  });
  Object.defineProperty(DisplayObject.prototype, 'scrollRect', {
    enumerable: true, configurable: true,
    get: function () { return this._scrollRect?.clone() || null; },
    set: function (value) {
      this._scrollRect = value == null ? null : new Rectangle(value.x, value.y, value.width, value.height);
    },
  });
  Object.defineProperty(DisplayObject.prototype, 'mask', {
    enumerable: true, configurable: true,
    get: function () { return displayMasks.get(this) || null; },
    set: function (value) {
      if (!value || typeof value !== 'object' || value === this) value = null;
      var previous = displayMasks.get(this);
      if (previous === value) return;
      if (previous) {
        displayMaskOwners.delete(previous);
        detachedAuthoredMaskBases.delete(previous);
      }
      displayMasks.delete(this);
      if (value) {
        var previousOwner = displayMaskOwners.get(value);
        if (previousOwner) {
          displayMasks.delete(previousOwner);
          detachedAuthoredMaskBases.delete(value);
        }
        displayMasks.set(this, value);
        displayMaskOwners.set(value, this);
      }
    },
  });
  Object.defineProperty(DisplayObject.prototype, 'loaderInfo', {
    enumerable: true, configurable: true,
    get: function () {
      if (this._loaderInfo) return this._loaderInfo;
      var root = this.root;
      return root && root !== this ? root.loaderInfo || null : null;
    },
    set: function (value) { this._loaderInfo = value == null ? null : value; },
  });
  Object.defineProperty(DisplayObject.prototype, 'root', {
    enumerable: true, configurable: true,
    get: function () {
      return this._rootOverride || (this.parent && this.parent.root) || null;
    },
    set: function (value) { this._rootOverride = value == null ? null : value; },
  });
  Object.defineProperty(DisplayObject.prototype, 'stage', {
    enumerable: true, configurable: true,
    get: function () {
      if (this._stageOverride != null) return this._stageOverride;
      return this.parent && this.parent.stage ? this.parent.stage : null;
    },
    set: function (value) { this._stageOverride = value == null ? null : value; },
  });
  Object.defineProperty(DisplayObject.prototype, 'colorTransform', {
    enumerable: true, configurable: true,
    get: function () { return this.transform ? this.transform.colorTransform : this._colorTransform; },
    set: function (value) {
      if (this.transform) this.transform.colorTransform = value;
      else this._colorTransform = value;
    },
  });
  DisplayObject.prototype.getBounds = function (target) {
    if (this._scrollRect || target) return displayBoundsInTarget(this, target, true);
    var projected = matrix3DProjectedBounds(this);
    if (projected) return projected;
    return new Rectangle(this.x, this.y, this.width || 0, this.height || 0);
  };
  DisplayObject.prototype.getRect = function (target) {
    if (this._scrollRect || target) return displayBoundsInTarget(this, target, false);
    return this.getBounds();
  };
  DisplayObject.prototype.hitTestObject = function (obj) {
    if (!obj || this.visible === false || obj.visible === false) return false;
    var a = displayTreePixelBounds(this), b = displayTreePixelBounds(obj);
    return !!(a && b && a.intersects(b));
  };
  DisplayObject.prototype.hitTestPoint = function (x, y, shapeFlag) {
    if (this.visible === false || !pointPassesScrollRects(this, x, y)) return false;
    var authored = authoredMaskSources.get(this);
    var authoredButtonHit = authored?.hitButton?.(this, x, y, shapeFlag);
    if (authoredButtonHit !== undefined) return authoredButtonHit;
    var hasProjectedPlane = !!displayMatrix3DInfo(this);
    var projectedPoint = matrix3DUnprojectPoint(this, x, y);
    if (hasProjectedPlane) {
      if (!projectedPoint) return false;
      var projectedBounds = localDisplayBounds(this);
      var pbx = projectedBounds.x, pby = projectedBounds.y;
      if (!(projectedPoint.x >= pbx && projectedPoint.y >= pby && projectedPoint.x < pbx + projectedBounds.width && projectedPoint.y < pby + projectedBounds.height)) return false;
      if (shapeFlag && this.graphics && this.graphics.containsPoint) return this.graphics.containsPoint(projectedPoint.x, projectedPoint.y);
      if (shapeFlag && this.bitmapData && this.bitmapData.getPixel32 && this.bitmapData._ctx) {
        return (this.bitmapData.getPixel32(Math.floor(projectedPoint.x), Math.floor(projectedPoint.y)) >>> 24) !== 0;
      }
      return true;
    }
    if (shapeFlag && authored?.hitArtwork?.(this, x, y)) return true;
    var p = this.globalToLocal(new Point(x, y));
    if (shapeFlag && this.graphics && this.graphics.containsPoint && typeof document !== 'undefined' && typeof Path2D !== 'undefined') {
      var graphicsMatrix = new Matrix();
      for (var node = this; node; node = node.parent) {
        if (displayMatrix3DInfo(node)) { graphicsMatrix = null; break; }
        if (node._scrollRect) {
          graphicsMatrix.translate(-Math.trunc(node._scrollRect.x), -Math.trunc(node._scrollRect.y));
        }
        graphicsMatrix.concat(displayObjectMatrix(node));
      }
      if (graphicsMatrix) return this.graphics.containsPoint(p.x, p.y, graphicsMatrix);
    }
    var bounds = authoredSpriteSizing.has(this) ? displayBoundsInTarget(this, this, true) : localDisplayBounds(this);
    if (!(p.x >= bounds.x && p.y >= bounds.y && p.x < bounds.right && p.y < bounds.bottom)) {
      if (shapeFlag || !(this instanceof Sprite)) return false;
      // Unnamed timeline artwork may have no native child or Graphics commands.
      var authoredBounds = authored?.bounds?.(this);
      return !!authoredBounds && p.x >= authoredBounds.x && p.y >= authoredBounds.y &&
        p.x < authoredBounds.x + authoredBounds.w && p.y < authoredBounds.y + authoredBounds.h;
    }
    if (shapeFlag && this.graphics && this.graphics.containsPoint && typeof document !== 'undefined' && typeof Path2D !== 'undefined') {
      return this.graphics.containsPoint(p.x, p.y);
    }
    if (shapeFlag && this.bitmapData && this.bitmapData.getPixel32 && this.bitmapData._ctx) {
      return (this.bitmapData.getPixel32(Math.floor(p.x), Math.floor(p.y)) >>> 24) !== 0;
    }
    return true;
  };
  function displayObjectMatrix(node) {
    var matrix = node.transform?.matrix;
    if (matrix) return matrix;
    var rot = ((+node.rotation || 0) * Math.PI) / 180;
    var sx = readDisplayScale(node, 'scaleX');
    var sy = readDisplayScale(node, 'scaleY');
    return new Matrix(Math.cos(rot) * sx, Math.sin(rot) * sx,
      -Math.sin(rot) * sy, Math.cos(rot) * sy, +node.x || 0, +node.y || 0);
  }
  function pointPassesScrollRect(node, x, y) {
    var rect = node._scrollRect;
    if (!rect) return true;
    var point = node.globalToLocal(new Point(x, y));
    var dx = point.x - Math.trunc(rect.x), dy = point.y - Math.trunc(rect.y);
    return dx >= 0 && dy >= 0 && dx < rect.width && dy < rect.height;
  }
  function pointPassesScrollRects(node, x, y) {
    for (; node; node = node.parent) {
      if (!pointPassesScrollRect(node, x, y)) return false;
    }
    return true;
  }
  DisplayObject.prototype.localToGlobal = function (p) {
    return localPointToStage(this, p ? new Point(p.x, p.y) : new Point(), 0);
  };
  DisplayObject.prototype.local3DToGlobal = function (point) {
    if (point == null) throw new TypeError('Error #2007: Parameter point3d must be non-null.');
    return localPointToStage(this, new Point(point.x, point.y), Number(point.z) || 0);
  };
  function localPointToStage(node, p, z) {
    var avm1LocalMatrix = node?._swoofAvm1LocalMatrix;
    while (node) {
      var rect = node._scrollRect;
      if (rect) {
        p.x -= Math.trunc(rect.x);
        p.y -= Math.trunc(rect.y);
      }
      var info3d = displayMatrix3DInfo(node);
      if (info3d) {
        var projected = matrix3DProjectPoint(info3d.matrix, info3d.projection, p.x, p.y, z);
        if (!projected || matrix3DProjectionDenominator(info3d.matrix, info3d.projection, p.x, p.y, z) < matrix3DNearPlane(info3d.projection)) return invalidPoint();
        p.x = projected[0]; p.y = projected[1];
        z = 0;
        node = node.parent;
        continue;
      }
      var camera = z && node.transform?.perspectiveProjection;
      if (camera) {
        var distance = camera.focalLength + z;
        if (!(distance >= matrix3DNearPlane(camera))) return invalidPoint();
        var center = camera.projectionCenter;
        p.x = (camera.focalLength * p.x + (center?.x || 0) * z) / distance;
        p.y = (camera.focalLength * p.y + (center?.y || 0) * z) / distance;
        z = 0;
      }
      var m = avm1LocalMatrix?.(node) || displayObjectMatrix(node);
      var x = p.x, y = p.y;
      p.x = m.a * x + m.c * y + m.tx;
      p.y = m.b * x + m.d * y + m.ty;
      node = node.parent;
    }
    return p;
  }
  DisplayObject.prototype.globalToLocal = function (p) {
    p = p ? new Point(p.x, p.y) : new Point();
    var chain = [];
    var node = this;
    var avm1LocalMatrix = node._swoofAvm1LocalMatrix;
    while (node) { chain.push(node); node = node.parent; }
    for (var i = chain.length - 1; i >= 0; i--) {
      node = chain[i];
      var info3d = displayMatrix3DInfo(node);
      if (info3d) {
        var local = matrix3DUnprojectInParent(info3d, p.x, p.y, true);
        if (!local) return invalidPoint();
        p = local;
      } else {
        var m = avm1LocalMatrix?.(node) || displayObjectMatrix(node);
        var det = m.a * m.d - m.b * m.c;
        var x = p.x - m.tx, y = p.y - m.ty;
        if (Math.abs(det) < 1e-12) return invalidPoint();
        p.x = (m.d * x - m.c * y) / det;
        p.y = (-m.b * x + m.a * y) / det;
      }
      var rect = node._scrollRect;
      if (rect) {
        p.x += Math.trunc(rect.x);
        p.y += Math.trunc(rect.y);
      }
    }
    return p;
  };
  DisplayObject.prototype.globalToLocal3D = function (point) {
    if (point == null) throw new TypeError('Error #2007: Parameter point must be non-null.');
    var local = this.globalToLocal(point), result = new Vector3D();
    result.x = local.x;
    result.y = local.y;
    return result;
  };
  function invalidPoint() { var p = new Point(); p.x = NaN; p.y = NaN; return p; }

  function InteractiveObject() {
    DisplayObject.call(this);
    this.mouseEnabled = true;
    this.contextMenu = null;
    this.doubleClickEnabled = false;
  }
  InteractiveObject.prototype = Object.create(DisplayObject.prototype);
  InteractiveObject.prototype.constructor = InteractiveObject;
  Object.defineProperties(InteractiveObject.prototype, {
    tabEnabled: {
      get: function () { return this._tabEnabled ?? (this instanceof Sprite && this.buttonMode); },
      set: function (value) {
        var previous = this.tabEnabled;
        this._tabEnabled = !!value;
        if (previous !== this._tabEnabled) this.dispatchEvent(new Event(Event.TAB_ENABLED_CHANGE, true, false));
      },
      configurable: true,
    },
    tabIndex: {
      get: function () { return this._tabIndex ?? -1; },
      set: function (value) {
        value |= 0;
        if (value === this.tabIndex) return;
        this._tabIndex = value;
        this.dispatchEvent(new Event(Event.TAB_INDEX_CHANGE, true, false));
      },
      configurable: true,
    },
  });

  function DisplayObjectContainer() {
    InteractiveObject.call(this);
    this._children = [];
    this.mouseChildren = true;
  }
  var indexedAuthoredChildren = new WeakMap();
  function materializeIndexedAuthoredChildren(container) {
    var materialize = indexedAuthoredChildren.get(container);
    if (!materialize) return;
    indexedAuthoredChildren.delete(container);
    materialize();
  }
  DisplayObjectContainer.prototype = Object.create(InteractiveObject.prototype);
  DisplayObjectContainer.prototype.constructor = DisplayObjectContainer;
  Object.defineProperty(DisplayObjectContainer.prototype, 'numChildren', {
    get: function () {
      materializeIndexedAuthoredChildren(this);
      return this._children.length;
    },
  });
  Object.defineProperty(DisplayObjectContainer.prototype, 'tabChildren', {
    get: function () { return this._tabChildren !== false; },
    set: function (value) {
      value = !!value;
      if (value === this.tabChildren) return;
      this._tabChildren = value;
      this.dispatchEvent(new Event(Event.TAB_CHILDREN_CHANGE, true, false));
    },
    configurable: true,
  });
  var childrenBeingRemoved = new WeakSet();
  function dispatchChildEvent(child, type, bubbles) {
    if (typeof child.dispatchEvent === 'function') child.dispatchEvent(new Event(type, bubbles, false));
  }
  function stageLifecycleTree(child) {
    return { child: child, children: child._children ? child._children.map(stageLifecycleTree) : [] };
  }
  function dispatchStageLifecycle(tree, type, stage, parent) {
    var child = tree.child;
    if (child.parent !== parent || child.stage !== stage) return;
    dispatchChildEvent(child, type, false);
    if (child.parent !== parent || child.stage !== stage) return;
    for (var i = 0; i < tree.children.length; i++) {
      dispatchStageLifecycle(tree.children[i], type, stage, child);
    }
  }
  DisplayObjectContainer.prototype.addChild = function (c) {
    return this.addChildAt(c, this._children.length);
  };
  DisplayObjectContainer.prototype.addChildAt = function (c, i) {
    if (!c) return c;
    i = i | 0;
    if (i < 0 || i > this._children.length) throw new RangeError('The supplied index is out of bounds.');
    if (isStageDescendant(c, this)) throw new Error('A display object cannot be added to its own subtree.');

    var oldParent = c.parent;
    var oldIndex = oldParent === this ? this._children.indexOf(c) : -1;
    if (oldIndex >= 0) {
      moveDisplayChildToIndex(this, c, oldIndex, Math.min(i, this._children.length - 1));
      return c;
    }
    if (oldParent && typeof oldParent.removeChild === 'function') oldParent.removeChild(c);
    // The old container remains responsible for a removal already in progress.
    if (c.parent && c.parent._children && c.parent._children.indexOf(c) >= 0) return c;
    if (isStageDescendant(c, this)) throw new Error('A display object cannot be added to its own subtree.');
    c.parent = this;
    detachedAuthoredMaskBases.delete(c);
    this._children.splice(i, 0, c);
    try {
      if (typeof globalThis.__swoof_bindAs3SymbolInstance === 'function') globalThis.__swoof_bindAs3SymbolInstance(c);
    } catch (_) {}
    var stage = c.stage;
    var stageTree = stage && stageLifecycleTree(c);
    dispatchChildEvent(c, Event.ADDED, true);
    if (stageTree) dispatchStageLifecycle(stageTree, Event.ADDED_TO_STAGE, stage, this);
    return c;
  };
  DisplayObjectContainer.prototype.removeChild = function (c) {
    var i = this._children.indexOf(c);
    if (i < 0 || childrenBeingRemoved.has(c)) return c;
    childrenBeingRemoved.add(c);
    var stage = c.stage;
    try {
      if (isStageDescendant(c, activeTouchDrag?.sprite)) activeTouchDrag = null;
      if (isStageDescendant(c, activeMouseDrag?.sprite)) activeMouseDrag = null;
      if (c._swoofTimelineCanvas) cancelLoadedPointerInput?.(c);
      dispatchChildEvent(c, Event.REMOVED, true);
      if (stage) {
        dispatchStageLifecycle(stageLifecycleTree(c), Event.REMOVED_FROM_STAGE, stage, this);
        if (isStageDescendant(c, stage.focus)) stage.focus = null;
      }
    } finally {
      childrenBeingRemoved.delete(c);
    }
    i = this._children.indexOf(c);
    if (i >= 0) this._children.splice(i, 1);
    if (c.parent === this) {
      // The assigned stencil can outlive its placement in the authored timeline.
      if (c._swoofAs3TimelineAttached && displayMaskOwners.has(c)) {
        var matrix = maskAncestorMatrix(this);
        var determinant = matrix && matrix.a * matrix.d - matrix.b * matrix.c;
        if (Number.isFinite(determinant) && determinant !== 0 && Number.isFinite(matrix.tx) && Number.isFinite(matrix.ty)) {
          detachedAuthoredMaskBases.set(c, { matrix: matrix, inverse: matrix.clone().invert() });
        }
      }
      c.parent = null;
    }
    return c;
  };
  DisplayObjectContainer.prototype.removeChildAt = function (i) {
    materializeIndexedAuthoredChildren(this);
    return this.removeChild(this._children[i | 0]);
  };
  DisplayObjectContainer.prototype.removeChildren = function (beginIndex, endIndex) {
    var begin = beginIndex | 0;
    var end = endIndex === undefined ? 0x7fffffff : endIndex | 0;
    materializeIndexedAuthoredChildren(this);
    var length = this._children.length;
    if (begin > end || end !== 0x7fffffff && (begin < 0 || end >= length)) {
      throw new RangeError('Error #2006: The supplied index is out of bounds.');
    }
    if (begin < 0 || begin >= length) return;
    for (var child of this._children.slice(begin, end + 1)) child.parent?.removeChild(child);
  };
  DisplayObjectContainer.prototype.getChildAt = function (i) {
    materializeIndexedAuthoredChildren(this);
    return this._children[i | 0];
  };
  DisplayObjectContainer.prototype.getChildIndex = function (c) {
    materializeIndexedAuthoredChildren(this);
    return this._children.indexOf(c);
  };
  DisplayObjectContainer.prototype.getChildByName = function (n) {
    for (var i = 0; i < this._children.length; i++) {
      if (this._children[i].name === n) return this._children[i];
    }
    return null;
  };
  DisplayObjectContainer.prototype.contains = function (c) {
    return c instanceof DisplayObject && isStageDescendant(this, c);
  };
  function moveDisplayChildToIndex(container, child, old, i) {
    if (old === i) return;
    container._children.splice(old, 1);
    container._children.splice(i, 0, child);
  }
  DisplayObjectContainer.prototype.setChildIndex = function (c, i) {
    materializeIndexedAuthoredChildren(this);
    var old = this._children.indexOf(c);
    i = i | 0;
    if (old < 0) throw new Error('The supplied DisplayObject must be a child of the caller.');
    if (i < 0 || i >= this._children.length) throw new RangeError('The supplied index is out of bounds.');
    moveDisplayChildToIndex(this, c, old, i);
  };
  DisplayObjectContainer.prototype.swapChildren = function (a, b) {
    materializeIndexedAuthoredChildren(this);
    var ai = this._children.indexOf(a), bi = this._children.indexOf(b);
    if (ai < 0 || bi < 0) throw new Error('Both DisplayObjects must be children of the caller.');
    this.swapChildrenAt(ai, bi);
  };
  DisplayObjectContainer.prototype.swapChildrenAt = function (a, b) {
    materializeIndexedAuthoredChildren(this);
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
    var x = +point.x || 0, y = +point.y || 0;
    function visit(container) {
      var children = container && container._children;
      if (!children) return;
      for (var i = children.length - 1; i >= 0; i--) {
        var child = children[i];
        if (!child || child.visible === false || displayMaskOwners.has(child)) continue;
        if (child.mask && !pointerMaskContains(child.mask, x, y)) continue;
        if (child instanceof DisplayObjectContainer) visit(child);
        if (typeof child.hitTestPoint === 'function' && child.hitTestPoint(x, y, true)) out.push(child);
      }
    }
    visit(this);
    return out;
  };
  DisplayObjectContainer.prototype.hitTestPoint = function (x, y, shapeFlag) {
    for (var i = this._children.length - 1; i >= 0; i--) {
      var child = this._children[i];
      if (child && child.visible !== false && !displayMaskOwners.has(child) && child.hitTestPoint(x, y, shapeFlag)) return true;
    }
    return DisplayObject.prototype.hitTestPoint.call(this, x, y, shapeFlag);
  };

  function globalBounds(object, localBounds) {
    if (!object) return null;
    var projected = !localBounds && matrix3DProjectedBounds(object);
    if (projected) {
      if (object.parent && object.parent.localToGlobal) {
        var projectedCorners = [
          object.parent.localToGlobal(new Point(projected.x, projected.y)),
          object.parent.localToGlobal(new Point(projected.x + projected.width, projected.y)),
          object.parent.localToGlobal(new Point(projected.x, projected.y + projected.height)),
          object.parent.localToGlobal(new Point(projected.x + projected.width, projected.y + projected.height)),
        ];
        return rectangleFromPoints(projectedCorners);
      }
      return projected;
    }
    var bounds = localBounds || localDisplayBounds(object);
    if (!bounds.width || !bounds.height) return null;
    return mapBounds(bounds, function (point) { return object.localToGlobal(point); });
  }

  function scrollViewportBounds(object) {
    var rect = object._scrollRect;
    return new Rectangle(0, 0, Math.max(0, rect.width), Math.max(0, rect.height));
  }

  function mapBounds(bounds, mapPoint) {
    var x = bounds.x, y = bounds.y, right = x + bounds.width, bottom = y + bounds.height;
    return rectangleFromPoints([mapPoint(new Point(x, y)), mapPoint(new Point(right, y)),
      mapPoint(new Point(x, bottom)), mapPoint(new Point(right, bottom))]);
  }

  function displayBoundsInTarget(object, target, includeStrokes) {
    function subtreeBounds(node) {
      if (node._scrollRect) return scrollViewportBounds(node);
      var bounds = localDisplayBounds(node, includeStrokes);
      if (!(bounds.width || bounds.height)) bounds = null;
      var authored = !node._swoofAuthoredText && authoredMaskSources.get(node)?.bounds?.(node);
      if (authored) {
        var placed = new Rectangle(authored.x, authored.y, authored.w, authored.h);
        bounds = bounds ? bounds.union(placed) : placed;
      }
      for (var child of node._children || []) {
        var childBounds = subtreeBounds(child);
        if (!childBounds) continue;
        var matrix = displayObjectMatrix(child);
        var transformed = mapBounds(childBounds, function (point) { return matrix.transformPoint(point); });
        bounds = bounds ? bounds.union(transformed) : transformed;
      }
      return bounds;
    }

    var bounds = subtreeBounds(object);
    if (!bounds) return new Rectangle();
    if (!target || target === object) return bounds;
    return mapBounds(bounds, function (point) { return target.globalToLocal(object.localToGlobal(point)); });
  }

  function displayTreePixelBounds(object) {
    if (!object) return null;
    var scroll = object._scrollRect;
    if (scroll) {
      var viewport = scrollViewportBounds(object);
      if (!viewport.width || !viewport.height) return null;
      return mapBounds(viewport, function (point) {
        // Screen-space bounds use the stationary viewport. Only the own
        // content scroll is canceled here. Ancestor scroll translations apply.
        point.x += Math.trunc(scroll.x);
        point.y += Math.trunc(scroll.y);
        return object.localToGlobal(point);
      });
    }
    var bounds = globalBounds(object);
    var authored = !object._swoofAuthoredText && authoredMaskSources.get(object)?.bounds?.(object);
    if (authored) {
      var placed = globalBounds(object, new Rectangle(authored.x, authored.y, authored.w, authored.h));
      if (placed) bounds = bounds ? bounds.union(placed) : placed;
    }
    for (var child of object._children || []) {
      var childBounds = displayTreePixelBounds(child);
      if (childBounds) bounds = bounds ? bounds.union(childBounds) : childBounds;
    }
    return bounds;
  }

  function rectangleFromPoints(pts) {
    if (!pts || !pts.length) return new Rectangle(0, 0, 0, 0);
    var xs = pts.map(function (p) { return p.x; }), ys = pts.map(function (p) { return p.y; });
    var left = Math.min.apply(Math, xs), top = Math.min.apply(Math, ys);
    return new Rectangle(left, top, Math.max.apply(Math, xs) - left, Math.max.apply(Math, ys) - top);
  }

  function authoredTextLocalBounds(field) {
    return field._swoofAuthoredText && authoredMaskSources.get(field)?.bounds?.(field);
  }

  function localDisplayBounds(object, includeStrokes) {
    if (object instanceof TextLine) return new Rectangle(0, -object.ascent, object.width, object.height);
    var textBounds = authoredTextLocalBounds(object);
    if (textBounds) return new Rectangle(textBounds.x, textBounds.y, textBounds.w, textBounds.h);
    var bounds = object.graphics && object.graphics.getBounds ? object.graphics.getBounds(includeStrokes) : null;
    if (authoredSpriteSizing.has(object)) return bounds || new Rectangle();
    var w = object.width || (bounds && bounds.width) || 0, h = object.height || (bounds && bounds.height) || 0;
    return new Rectangle(bounds ? bounds.x : 0, bounds ? bounds.y : 0, w, h);
  }

  function authoredSpriteDimension(size, matrixAxis, crossAxis, scale) {
    return {
      enumerable: true, configurable: true,
      get: function () {
        var bounds = displayBoundsInTarget(this, this, true);
        var matrix = this.transform.matrix;
        if (!matrix) return bounds[size];
        return Math.abs(matrix[matrixAxis]) * bounds.width + Math.abs(matrix[crossAxis]) * bounds.height;
      },
      set: function (value) {
        var target = Number(value), matrix = this.transform.matrix;
        if (!Number.isFinite(target) || target < 0 || !matrix ||
            matrix.b || matrix.c || matrix.a < 0 || matrix.d < 0) return;
        var length = displayBoundsInTarget(this, this, true)[size];
        if (length > 0) this[scale] = target / length;
      },
    };
  }

  function registerAuthoredSpriteSizing(node, bounds) {
    if (!(node instanceof Sprite) || authoredSpriteSizing.has(node)) return;
    // Component constructors can read the linked artwork through super.width
    // and super.height before initializing their own layout accessors.
    var widthSlot = displayGeometrySlots.width, heightSlot = displayGeometrySlots.height;
    if (bounds?.w > 0 && Object.hasOwn(node, widthSlot)) node[widthSlot] = bounds.w;
    if (bounds?.h > 0 && Object.hasOwn(node, heightSlot)) node[heightSlot] = bounds.h;
    // Linked skins use the native size slots. Component subclasses can supply
    // their own layout dimensions and scales through inherited accessors.
    for (var name of ['width', 'height', 'scaleX', 'scaleY']) {
      var own = Object.getOwnPropertyDescriptor(node, name);
      if (!own?.writable || !own.configurable) return;
      for (var prototype = Object.getPrototypeOf(node); prototype && prototype !== DisplayObject.prototype;
          prototype = Object.getPrototypeOf(prototype)) {
        if (Object.prototype.hasOwnProperty.call(prototype, name)) return;
      }
    }
    Object.defineProperties(node, {
      width: authoredSpriteDimension('width', 'a', 'c', 'scaleX'),
      height: authoredSpriteDimension('height', 'b', 'd', 'scaleY'),
    });
    authoredSpriteSizing.add(node);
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

  function gradientStops(fill) {
    var source = [], colors = fill.colors || [], ratios = fill.ratios || [], alphas = fill.alphas || [];
    for (var i = 0; i < colors.length; i++) {
      source.push({ ratio: Math.max(0, Math.min(1, (ratios[i] == null ? i * 255 / Math.max(1, colors.length - 1) : ratios[i]) / 255)), color: colors[i] >>> 0, alpha: alphas[i] == null ? 1 : +alphas[i] });
    }
    source.sort(function (a, b) { return a.ratio - b.ratio; });
    var linear = String(fill.interpolationMethod || '').toLowerCase() === 'linearrgb' || fill.interpolationMethod === 1;
    if (linear && source.length > 1) {
      var dense = [];
      for (var j = 0; j < source.length - 1; j++) {
        var a = source[j], b = source[j + 1];
        for (var k = 0; k < 8; k++) {
          var t = k / 8, channels = [];
          for (var ch = 0; ch < 3; ch++) {
            var av = (a.color >>> (16 - ch * 8)) & 255, bv = (b.color >>> (16 - ch * 8)) & 255;
            av /= 255; bv /= 255;
            av = av <= 0.04045 ? av / 12.92 : Math.pow((av + 0.055) / 1.055, 2.4);
            bv = bv <= 0.04045 ? bv / 12.92 : Math.pow((bv + 0.055) / 1.055, 2.4);
            var v = av + (bv - av) * t;
            v = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
            channels.push(Math.max(0, Math.min(255, Math.round(v * 255))));
          }
          dense.push({ ratio: a.ratio + (b.ratio - a.ratio) * t, color: (channels[0] << 16) | (channels[1] << 8) | channels[2], alpha: a.alpha + (b.alpha - a.alpha) * t });
        }
      }
      dense.push(source[source.length - 1]); source = dense;
    }
    var spread = String(fill.spreadMethod || 'pad').toLowerCase();
    if (spread !== 'reflect' && spread !== 'repeat') return source;
    var repeated = [];
    for (var tile = -3; tile <= 4; tile++) {
      for (var si = 0; si < source.length; si++) {
        var stop = source[si], reverse = spread === 'reflect' && Math.abs(tile % 2) === 1;
        var position = tile + (reverse ? 1 - stop.ratio : stop.ratio);
        if (position >= 0 && position <= 1) repeated.push({ ratio: position, color: stop.color, alpha: stop.alpha });
      }
    }
    repeated.sort(function (a, b) { return a.ratio - b.ratio; });
    return repeated.length ? repeated : source;
  }

  function GraphicsPathCommand() {}
  GraphicsPathCommand.NO_OP = 0;
  GraphicsPathCommand.MOVE_TO = 1;
  GraphicsPathCommand.LINE_TO = 2;
  GraphicsPathCommand.CURVE_TO = 3;
  GraphicsPathCommand.WIDE_LINE_TO = 4;
  GraphicsPathCommand.WIDE_MOVE_TO = 5;
  GraphicsPathCommand.CUBIC_CURVE_TO = 6;

  function GraphicsPathWinding() {}
  GraphicsPathWinding.EVEN_ODD = 'evenOdd';
  GraphicsPathWinding.NON_ZERO = 'nonZero';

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
  Graphics.prototype.beginBitmapFill = function (bitmap, matrix, repeat, smooth) {
    this._fill = { bitmap: bitmap, matrix: matrix, repeat: repeat !== false, smooth: !!smooth };
    this._cmds.push({ op: 'fill', fill: this._fill });
  };
  Graphics.prototype.beginGradientFill = function (type, colors, alphas, ratios, matrix, spreadMethod, interpolationMethod, focalPointRatio) {
    this._fill = {
      gradientType: type || 'linear', colors: colors || [], alphas: alphas || [], ratios: ratios || [], matrix: matrix || null,
      spreadMethod: spreadMethod || 'pad', interpolationMethod: interpolationMethod || 'rgb', focalPointRatio: +focalPointRatio || 0,
    };
    this._cmds.push({ op: 'fill', fill: this._fill });
  };
  Graphics.prototype.endFill = function () {
    this._cmds.push({ op: 'endFill' });
    this._fill = null;
  };
  Graphics.prototype.lineStyle = function (thickness, color, alpha, pixelHinting, scaleMode, caps, joints, miterLimit) {
    this._line = {
      width: thickness == null ? NaN : Math.min(255, Math.max(0, +thickness)),
      color: cssColor(color == null ? 0 : color, alpha),
      pixelHinting: !!pixelHinting,
      scaleMode: scaleMode || 'normal',
      cap: caps === 'none' ? 'butt' : (caps === 'square' || caps === 'round' ? caps : 'round'),
      join: joints === 'miter' || joints === 'bevel' || joints === 'round' ? joints : 'round',
      miterLimit: miterLimit == null || isNaN(+miterLimit) ? 3 : Math.min(255, Math.max(1, +miterLimit)),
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
  Graphics.prototype.drawPath = function (commands, data, winding) {
    if (!commands || !data) return;
    var values = data;
    var index = 0;
    var decoded = [];
    var move = function () {
      if (index + 1 >= values.length) { index = values.length; return null; }
      return { x: +values[index++], y: +values[index++] };
    };
    var rules = GraphicsPathWinding;
    var rule = winding === rules.EVEN_ODD || winding === 'evenodd' ? 'evenodd' : 'nonzero';
    for (var i = 0; i < commands.length; i++) {
      var command = commands[i] | 0;
      switch (command) {
        case GraphicsPathCommand.NO_OP:
          break;
        case GraphicsPathCommand.MOVE_TO:
        case GraphicsPathCommand.LINE_TO: {
          var point = move();
          if (!point) return;
          decoded.push({ op: command === GraphicsPathCommand.MOVE_TO ? 'M' : 'L', x: point.x, y: point.y });
          break;
        }
        case GraphicsPathCommand.CURVE_TO: {
          var control = move(), end = move();
          if (!control || !end) return;
          decoded.push({ op: 'Q', cx: control.x, cy: control.y, x: end.x, y: end.y });
          break;
        }
        case GraphicsPathCommand.WIDE_LINE_TO:
        case GraphicsPathCommand.WIDE_MOVE_TO:
          // The first pair carries obsolete line-width values; coordinates follow it.
          index += 2;
          var widePoint = move();
          if (!widePoint) return;
          decoded.push({ op: command === GraphicsPathCommand.WIDE_MOVE_TO ? 'M' : 'L', x: widePoint.x, y: widePoint.y });
          break;
        case GraphicsPathCommand.CUBIC_CURVE_TO: {
          var c1 = move(), c2 = move(), cubicEnd = move();
          if (!c1 || !c2 || !cubicEnd) return;
          decoded.push({ op: 'C', c1x: c1.x, c1y: c1.y, c2x: c2.x, c2y: c2.y, x: cubicEnd.x, y: cubicEnd.y });
          break;
        }
        default:
          // Unknown commands have no specified payload width; stop so later operands stay aligned.
          return;
      }
    }
    this._cmds.push({ op: 'winding', rule: rule });
    for (var d = 0; d < decoded.length; d++) this._cmds.push(decoded[d]);
  };
  Graphics.prototype.drawTriangles = function (vertices, indices, uvtData, culling) {
    if (!vertices || vertices.length < 6) return;
    var count = indices && indices.length ? indices.length : vertices.length / 2;
    var mode = culling || 'none';
    var vertexCount = Math.floor(vertices.length / 2);
    var stride = uvtData && uvtData.length >= vertexCount * 3 ? 3 : 2;
    var textured = !!(uvtData && uvtData.length >= vertexCount * 2);
    var triangles = [];
    function vertexIndex(i) { return indices && indices.length ? indices[i] | 0 : i; }
    for (var i = 0; i + 2 < count; i += 3) {
      var ia = vertexIndex(i), ib = vertexIndex(i + 1), ic = vertexIndex(i + 2);
      if (ia < 0 || ib < 0 || ic < 0 || ia * 2 + 1 >= vertices.length || ib * 2 + 1 >= vertices.length || ic * 2 + 1 >= vertices.length) continue;
      var ax = +vertices[ia * 2], ay = +vertices[ia * 2 + 1];
      var bx = +vertices[ib * 2], by = +vertices[ib * 2 + 1];
      var cx = +vertices[ic * 2], cy = +vertices[ic * 2 + 1];
      var area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if ((mode === 'positive' && area > 0) || (mode === 'negative' && area < 0)) continue;
      if (textured) {
        var points = [[ax, ay], [bx, by], [cx, cy]];
        var uvs = [ia, ib, ic].map(function (index) {
          return { u: +uvtData[index * stride], v: +uvtData[index * stride + 1], t: stride === 3 ? +uvtData[index * stride + 2] : 1 };
        });
        if (uvs.every(function (uv) { return Number.isFinite(uv.u) && Number.isFinite(uv.v) && Number.isFinite(uv.t) && uv.t !== 0; })) {
          triangles.push({ points: points, uvs: uvs });
          continue;
        }
      }
      this._cmds.push(
        { op: 'M', x: ax, y: ay }, { op: 'L', x: bx, y: by },
        { op: 'L', x: cx, y: cy }, { op: 'Z' }
      );
    }
    if (triangles.length) this._cmds.push({ op: 'triangles', triangles: triangles });
  };
  Graphics.prototype.drawRect = function (x, y, w, h) {
    x = +x || 0; y = +y || 0; w = +w || 0; h = +h || 0;
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this._cmds.push({ op: 'Z' });
  };
  Graphics.prototype.drawCircle = function (x, y, r) {
    x = +x || 0; y = +y || 0; r = +r || 0;
    this._cmds.push({ op: 'circle', x: x, y: y, r: Math.abs(r) });
  };
  Graphics.prototype.drawEllipse = function (x, y, width, height) {
    x = +x || 0; y = +y || 0; width = +width || 0; height = +height || 0;
    var cx = x + width / 2, cy = y + height / 2;
    var rx = Math.abs(width) / 2, ry = Math.abs(height) / 2;
    var k = 0.5522847498;
    this._cmds.push(
      { op: 'M', x: cx + rx, y: cy },
      { op: 'C', c1x: cx + rx, c1y: cy + ry * k, c2x: cx + rx * k, c2y: cy + ry, x: cx, y: cy + ry },
      { op: 'C', c1x: cx - rx * k, c1y: cy + ry, c2x: cx - rx, c2y: cy + ry * k, x: cx - rx, y: cy },
      { op: 'C', c1x: cx - rx, c1y: cy - ry * k, c2x: cx - rx * k, c2y: cy - ry, x: cx, y: cy - ry },
      { op: 'C', c1x: cx + rx * k, c1y: cy - ry, c2x: cx + rx, c2y: cy - ry * k, x: cx + rx, y: cy },
      { op: 'Z' }
    );
  };
  Graphics.prototype.drawRoundRect = function (x, y, w, h, ellipseW, ellipseH) {
    x = +x || 0; y = +y || 0; w = +w || 0; h = +h || 0;
    var rx = Math.min(Math.abs(+ellipseW || 0) / 2, Math.abs(w) / 2);
    var ry = Math.min(Math.abs(ellipseH == null ? ellipseW : ellipseH) / 2, Math.abs(h) / 2);
    this.drawRoundRectComplex(x, y, w, h, rx, ry, rx, ry, rx, ry, rx, ry);
  };
  Graphics.prototype.drawRoundRectComplex = function (x, y, width, height,
      topLeftRadiusX, topLeftRadiusY, topRightRadiusX, topRightRadiusY,
      bottomLeftRadiusX, bottomLeftRadiusY, bottomRightRadiusX, bottomRightRadiusY) {
    x = +x || 0; y = +y || 0; width = +width || 0; height = +height || 0;
    var left = Math.min(x, x + width), right = Math.max(x, x + width);
    var top = Math.min(y, y + height), bottom = Math.max(y, y + height);
    function rx(value) { return Math.max(0, Math.min(Math.abs(+value || 0), (right - left) / 2)); }
    function ry(value) { return Math.max(0, Math.min(Math.abs(+value || 0), (bottom - top) / 2)); }
    var tlx = rx(topLeftRadiusX), tly = ry(topLeftRadiusY);
    var trx = rx(topRightRadiusX), try_ = ry(topRightRadiusY);
    var blx = rx(bottomLeftRadiusX), bly = ry(bottomLeftRadiusY);
    var brx = rx(bottomRightRadiusX), bry = ry(bottomRightRadiusY);
    var k = 0.5522847498;
    this._cmds.push(
      { op: 'M', x: left + tlx, y: top },
      { op: 'L', x: right - trx, y: top },
      { op: 'C', c1x: right - trx + trx * k, c1y: top, c2x: right, c2y: top + try_ - try_ * k, x: right, y: top + try_ },
      { op: 'L', x: right, y: bottom - bry },
      { op: 'C', c1x: right, c1y: bottom - bry + bry * k, c2x: right - brx + brx * k, c2y: bottom, x: right - brx, y: bottom },
      { op: 'L', x: left + blx, y: bottom },
      { op: 'C', c1x: left + blx - blx * k, c1y: bottom, c2x: left, c2y: bottom - bly + bly * k, x: left, y: bottom - bly },
      { op: 'L', x: left, y: top + tly },
      { op: 'C', c1x: left, c1y: top + tly - tly * k, c2x: left + tlx - tlx * k, c2y: top, x: left + tlx, y: top },
      { op: 'Z' }
    );
  };
  function appendGraphicsPath(path, command, anchor, control, offset) {
    var op = command.op;
    if (op === 'Z') { path.closePath(); return; }
    if (op === 'circle') {
      path.moveTo(command.x + command.r, command.y);
      path.arc(command.x, command.y, command.r, 0, Math.PI * 2);
      path.closePath();
      return;
    }
    var p = anchor ? anchor(command.x, command.y, offset) : [command.x, command.y];
    if (op === 'M') path.moveTo(p[0], p[1]);
    else if (op === 'L') path.lineTo(p[0], p[1]);
    else if (op === 'Q') {
      var q = control ? control(command.cx, command.cy) : [command.cx, command.cy];
      path.quadraticCurveTo(q[0], q[1], p[0], p[1]);
    } else if (op === 'C') {
      var c1 = control ? control(command.c1x, command.c1y) : [command.c1x, command.c1y];
      var c2 = control ? control(command.c2x, command.c2y) : [command.c2x, command.c2y];
      path.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], p[0], p[1]);
    }
  }

  // Move the centerline into pen coordinates while keeping its stage position fixed.
  function graphicsStrokePlan(line, matrix) {
    var width = line.width === 0 ? 1 : line.width;
    var fixed = line.width === 0 || line.scaleMode === 'none';
    if (!fixed && !line.pixelHinting && line.scaleMode === 'normal') return { width: width };
    matrix = matrix || new Matrix();
    var det = matrix.a * matrix.d - matrix.b * matrix.c;
    var invertible = isFinite(det) && Math.abs(det) >= 1e-12;
    var pen, pathMatrix;
    if (fixed) {
      pen = new Matrix();
      pathMatrix = matrix;
    } else if (invertible && (line.scaleMode === 'horizontal' || line.scaleMode === 'vertical')) {
      var sx = line.scaleMode === 'horizontal' ? Math.hypot(matrix.a, matrix.b) : 1;
      var sy = line.scaleMode === 'vertical' ? Math.hypot(matrix.c, matrix.d) : 1;
      pen = new Matrix(matrix.a / sx, matrix.b / sx, matrix.c / sy, matrix.d / sy, matrix.tx, matrix.ty);
      pathMatrix = new Matrix(sx, 0, 0, sy);
    }

    var effectivePen = pen || matrix;
    var hinting = line.pixelHinting && invertible;
    var oddWidth = false;
    if (hinting) {
      var scaleX = Math.hypot(effectivePen.a, effectivePen.b);
      var scaleY = Math.hypot(effectivePen.c, effectivePen.d);
      var dot = effectivePen.a * effectivePen.c + effectivePen.b * effectivePen.d;
      if (Math.abs(scaleX - scaleY) <= scaleX * 1e-8 && Math.abs(dot) <= scaleX * scaleY * 1e-8) {
        var outputWidth = Math.max(1, Math.round(width * scaleX));
        width = outputWidth / scaleX;
        oddWidth = outputWidth % 2 === 1;
      }
    }

    function toPen(x, y) {
      return [pathMatrix.a * x + pathMatrix.c * y + pathMatrix.tx,
        pathMatrix.b * x + pathMatrix.d * y + pathMatrix.ty];
    }
    function snap(value, half) {
      return half ? Math.floor(value) + 0.5 : Math.round(value);
    }
    function hint(x, y, axes) {
      var px = snap(matrix.a * x + matrix.c * y + matrix.tx, axes & 1) - matrix.tx;
      var py = snap(matrix.b * x + matrix.d * y + matrix.ty, axes & 2) - matrix.ty;
      var lx = (matrix.d * px - matrix.c * py) / det, ly = (-matrix.b * px + matrix.a * py) / det;
      return pathMatrix ? toPen(lx, ly) : [lx, ly];
    }
    function hintCircle(command) {
      // Transform the analytic arc by its snapped device-space bounds. An
      // ellipse stays analytic, including when the parent matrix has shear.
      var x = matrix.a * command.x + matrix.c * command.y + matrix.tx;
      var y = matrix.b * command.x + matrix.d * command.y + matrix.ty;
      var rx = command.r * Math.hypot(matrix.a, matrix.c);
      var ry = command.r * Math.hypot(matrix.b, matrix.d);
      var left = snap(x - rx, oddWidth), right = snap(x + rx, oddWidth);
      var top = snap(y - ry, oddWidth), bottom = snap(y + ry, oddWidth);
      if (!(right > left && bottom > top)) return pathMatrix;
      var sx = (right - left) / (2 * rx), sy = (bottom - top) / (2 * ry);
      var adjusted = new Matrix(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty);
      adjusted.concat(new Matrix(sx, 0, 0, sy, (left + right) / 2 - x * sx, (top + bottom) / 2 - y * sy));
      return adjusted.concat(new Matrix(effectivePen.a, effectivePen.b, effectivePen.c, effectivePen.d,
        effectivePen.tx, effectivePen.ty).invert());
    }
    return {
      width: width, pen: pen, pathMatrix: pathMatrix,
      control: pathMatrix ? toPen : null,
      anchor: hinting ? hint : pathMatrix ? toPen : null,
      circle: hinting ? hintCircle : null,
      oddWidthMatrix: oddWidth ? matrix : null,
    };
  }

  function graphicsStrokeAnchorOffsets(commands, matrix) {
    var offsets = new Map(), start, previous;
    for (var command of commands) {
      var next = command.op === 'Z' ? start : command.op === 'circle' ? null : command;
      if (previous && next && (command.op === 'L' || command.op === 'Z')) {
        var dx = next.x - previous.x, dy = next.y - previous.y;
        var x = Math.abs(matrix.a * dx + matrix.c * dy);
        var y = Math.abs(matrix.b * dx + matrix.d * dy);
        // Bit 0 shifts stage x for vertical edges, bit 1 shifts stage y for horizontal edges.
        var axes = x < 1e-8 && y > 1e-8 ? 1 : y < 1e-8 && x > 1e-8 ? 2 : 0;
        if (axes) {
          offsets.set(previous, (offsets.get(previous) || 0) | axes);
          offsets.set(next, (offsets.get(next) || 0) | axes);
        }
      }
      if (command.op === 'M' || command.op === 'circle') start = next;
      previous = next;
    }
    return offsets;
  }

  function buildGraphicsStrokePath(run, plan) {
    if (run.path && !plan.pathMatrix) return run.path;
    var path = new Path2D();
    function addTransformed(source, m) {
      path.addPath(source, { a: m.a, b: m.b, c: m.c, d: m.d, e: m.tx, f: m.ty });
    }
    if (run.path) addTransformed(run.path, plan.pathMatrix);
    else {
      var offsets = plan.oddWidthMatrix && graphicsStrokeAnchorOffsets(run.commands, plan.oddWidthMatrix);
      for (var i = 0; i < run.commands.length; i++) {
        var command = run.commands[i];
        var circleMatrix = command.op === 'circle' && (plan.circle ? plan.circle(command) : plan.pathMatrix);
        if (circleMatrix) {
          var circle = new Path2D();
          appendGraphicsPath(circle, command);
          addTransformed(circle, circleMatrix);
        } else appendGraphicsPath(path, command, plan.anchor, plan.control, offsets && offsets.get(command));
      }
    }
    return path;
  }

  function graphicsTriangleCommands(points) {
    return [
      { op: 'M', x: points[0][0], y: points[0][1] },
      { op: 'L', x: points[1][0], y: points[1][1] },
      { op: 'L', x: points[2][0], y: points[2][1] },
      { op: 'Z' },
    ];
  }

  function applyGraphicsLineStyle(ctx, line, width) {
    ctx.lineWidth = width;
    ctx.lineCap = line.cap;
    ctx.lineJoin = line.join;
    ctx.miterLimit = line.miterLimit;
  }

  // Split stroke paths at lineStyle changes without splitting the fill path.
  function graphicsStrokeRuns() {
    var line = null, commands = null, runs = [], startsAtSubpath = true;
    var x = 0, y = 0, startX = 0, startY = 0;
    return {
      setLine: function (nextLine) {
        line = nextLine && nextLine.width >= 0 ? nextLine : null;
        commands = null;
      },
      append: function (command) {
        if (line) {
          if (!commands) {
            commands = [];
            if (command.op !== 'M' && command.op !== 'circle') commands.push({ op: 'M', x: x, y: y });
            startsAtSubpath = x === startX && y === startY;
            runs.push({ commands: commands, line: line });
          }
          if (command.op === 'M' || command.op === 'circle') startsAtSubpath = true;
          if (command.op === 'Z' && !startsAtSubpath) commands.push({ op: 'L', x: startX, y: startY });
          else commands.push(command);
        }
        if (command.op === 'M') { startX = command.x; startY = command.y; }
        if (command.op === 'Z') { x = startX; y = startY; }
        else if (command.op === 'circle') { startX = x = command.x + command.r; startY = y = command.y; }
        else if (command.x != null) { x = command.x; y = command.y; }
      },
      flush: function (visit) {
        var hit = runs.some(visit);
        runs = [];
        commands = null;
        return hit;
      },
      visit: function (run, visit) {
        if (!line) return false;
        run.line = line;
        return visit(run);
      },
    };
  }

  Graphics.prototype.getBounds = function (includeStrokes) {
    var xs = [], ys = [], strokePadding = 0, line = null;
    for (var i = 0; i < this._cmds.length; i++) {
      var c = this._cmds[i];
      if (c.op === 'lineStyle') line = c.line;
      else if (includeStrokes !== false && line && line.width >= 0 && c.op !== 'M' &&
          (c.x != null || c.op === 'Z' || c.op === 'triangles' || c.op === 'path')) {
        // The local envelope is conservative for square caps and miter joins.
        var extension = Math.max(line.cap === 'square' ? Math.SQRT2 : 1, line.join === 'miter' ? line.miterLimit : 1);
        strokePadding = Math.max(strokePadding, (line.width || 1) * extension / 2);
      }
      if (c.x != null) xs.push(c.x);
      if (c.y != null) ys.push(c.y);
      if (c.cx != null) xs.push(c.cx);
      if (c.cy != null) ys.push(c.cy);
      if (c.c1x != null) { xs.push(c.c1x, c.c2x); ys.push(c.c1y, c.c2y); }
      if (c.r != null) { xs.push(c.x - c.r, c.x + c.r); ys.push(c.y - c.r, c.y + c.r); }
      if (c.bounds) { xs.push(c.bounds[0], c.bounds[2]); ys.push(c.bounds[1], c.bounds[3]); }
      if (c.op === 'triangles') for (var ti = 0; ti < c.triangles.length; ti++) {
        for (var pi = 0; pi < c.triangles[ti].points.length; pi++) {
          xs.push(c.triangles[ti].points[pi][0]); ys.push(c.triangles[ti].points[pi][1]);
        }
      }
    }
    if (!xs.length || !ys.length) return new Rectangle();
    var x0 = Math.min.apply(Math, xs), y0 = Math.min.apply(Math, ys);
    return new Rectangle(x0 - strokePadding, y0 - strokePadding,
      Math.max.apply(Math, xs) - x0 + strokePadding * 2,
      Math.max.apply(Math, ys) - y0 + strokePadding * 2);
  };
  Graphics.prototype.containsPoint = function (x, y, matrix, fillsOnly) {
    if (typeof Path2D === 'undefined' || typeof document === 'undefined') return false;
    var ctx = Graphics._hitCtx;
    if (!ctx) {
      var canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
      ctx = Graphics._hitCtx = canvas.getContext('2d');
    }
    if (!ctx) return false;
    var path = new Path2D(), found = false, filling = false;
    var fillRule = 'nonzero', strokes = graphicsStrokeRuns();
    function hitStroke(run) {
      if (fillsOnly || typeof ctx.isPointInStroke !== 'function') return false;
      var plan = graphicsStrokePlan(run.line, matrix);
      var point = plan.control ? plan.control(x, y) : [x, y];
      applyGraphicsLineStyle(ctx, run.line, plan.width);
      return ctx.isPointInStroke(buildGraphicsStrokePath(run, plan), point[0], point[1]);
    }
    function flush() {
      return (found && filling && ctx.isPointInPath(path, x, y, fillRule)) || strokes.flush(hitStroke);
    }
    for (var i = 0; i < this._cmds.length; i++) {
      var c = this._cmds[i];
      if (c.op === 'winding' || c.op === 'fill' || c.op === 'endFill') {
        if (flush()) return true;
        path = new Path2D(); found = false;
        if (c.op === 'winding') fillRule = c.rule || 'nonzero';
        else filling = c.op === 'fill';
      } else if (c.op === 'lineStyle') {
        strokes.setLine(c.line);
      } else if (c.op === 'path') {
        if (flush()) return true;
        path = new Path2D(); found = false;
        if ((filling && ctx.isPointInPath(c.path, x, y)) || strokes.visit({ path: c.path }, hitStroke)) return true;
      } else if (c.op === 'triangles') {
        if (flush()) return true;
        path = new Path2D(); found = false;
        for (var ti = 0; ti < c.triangles.length; ti++) {
          var triangleRun = { commands: graphicsTriangleCommands(c.triangles[ti].points) };
          if ((filling && ctx.isPointInPath(buildGraphicsStrokePath(triangleRun, {}), x, y, fillRule)) ||
              strokes.visit(triangleRun, hitStroke)) return true;
        }
      } else {
        appendGraphicsPath(path, c);
        strokes.append(c);
        found = true;
      }
    }
    return flush();
  };
  Graphics.prototype._paint = function (ctx, maskFill) {
    if (!ctx || !this._cmds.length) return;
    var path = null;
    var pathHasCommands = false;
    var filling = false;
    var fillStyle = null;
    var activeFill = null;
    var strokes = graphicsStrokeRuns();
    var fillRule = 'nonzero';
    function paintStroke(run) {
      var matrix = null;
      if ((run.line.width === 0 || run.line.pixelHinting || run.line.scaleMode !== 'normal') && typeof ctx.getTransform === 'function') {
        var m = ctx.getTransform();
        matrix = new Matrix(m.a, m.b, m.c, m.d, m.e, m.f);
      }
      var plan = graphicsStrokePlan(run.line, matrix);
      var strokePath = buildGraphicsStrokePath(run, plan);
      applyGraphicsLineStyle(ctx, run.line, plan.width);
      ctx.strokeStyle = run.line.color;
      if (plan.pen && typeof ctx.getTransform === 'function') {
        var pen = plan.pen;
        ctx.save();
        ctx.setTransform(pen.a, pen.b, pen.c, pen.d, pen.tx, pen.ty);
        ctx.stroke(strokePath);
        ctx.restore();
      } else ctx.stroke(strokePath);
    }
    function paintFill(path, rule) {
      ctx.fillStyle = fillStyle;
      if (activeFill?.bitmap) {
        var smoothing = ctx.imageSmoothingEnabled;
        ctx.imageSmoothingEnabled = activeFill.smooth;
        try { ctx.fill(path, rule); }
        finally { ctx.imageSmoothingEnabled = smoothing; }
        return;
      }
      var m = activeFill?.gradientType && activeFill.matrix;
      if (m && typeof path.addPath === 'function' && typeof ctx.transform === 'function') {
        var determinant = m.a * m.d - m.b * m.c;
        if (determinant && Number.isFinite(determinant)) {
          var a = m.d / determinant, b = -m.b / determinant;
          var c = -m.c / determinant, d = m.a / determinant;
          var e = -a * m.tx - c * m.ty, f = -b * m.tx - d * m.ty;
          if ([a, b, c, d, e, f].every(Number.isFinite)) {
            // Canvas uses the current transform when painting a gradient.
            var gradientPath = new Path2D();
            gradientPath.addPath(path, { a: a, b: b, c: c, d: d, e: e, f: f });
            ctx.save();
            try {
              ctx.transform(m.a, m.b, m.c, m.d, m.tx, m.ty);
              ctx.fill(gradientPath, rule);
            } finally { ctx.restore(); }
            return;
          }
        }
      }
      ctx.fill(path, rule);
    }
    function flush() {
      if (!path) return;
      if (pathHasCommands && filling && fillStyle) paintFill(path, fillRule);
      strokes.flush(paintStroke);
      path = null;
      pathHasCommands = false;
    }
    function paintTexturedTriangle(triangle, img) {
      var p = triangle.points, uv = triangle.uvs;
      var w = img.naturalWidth || img.videoWidth || img.width || 0;
      var h = img.naturalHeight || img.videoHeight || img.height || 0;
      if (!w || !h) return false;
      var source = uv.map(function (value) { return [value.u * w, value.v * h]; });
      var det = (source[1][0] - source[0][0]) * (source[2][1] - source[0][1]) - (source[2][0] - source[0][0]) * (source[1][1] - source[0][1]);
      if (Math.abs(det) < 1e-10) return false;
      var x1 = p[1][0] - p[0][0], y1 = p[1][1] - p[0][1];
      var x2 = p[2][0] - p[0][0], y2 = p[2][1] - p[0][1];
      var a = (x1 * (source[2][1] - source[0][1]) - x2 * (source[1][1] - source[0][1])) / det;
      var c = (x2 * (source[1][0] - source[0][0]) - x1 * (source[2][0] - source[0][0])) / det;
      var b = (y1 * (source[2][1] - source[0][1]) - y2 * (source[1][1] - source[0][1])) / det;
      var d = (y2 * (source[1][0] - source[0][0]) - y1 * (source[2][0] - source[0][0])) / det;
      var e = p[0][0] - a * source[0][0] - c * source[0][1];
      var f = p[0][1] - b * source[0][0] - d * source[0][1];
      try {
        ctx.save();
        var clip = new Path2D(); clip.moveTo(p[0][0], p[0][1]); clip.lineTo(p[1][0], p[1][1]); clip.lineTo(p[2][0], p[2][1]); clip.closePath();
        ctx.clip(clip);
        ctx.transform(a, b, c, d, e, f);
        ctx.imageSmoothingEnabled = activeFill.smooth;
        ctx.drawImage(img, 0, 0);
        ctx.restore();
        return true;
      } catch (_) { try { ctx.restore(); } catch (_) {} return false; }
    }
    function lerpPoint(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }
    function perspectiveUv(vertices, weights) {
      var denominator = 0, u = 0, v = 0;
      for (var k = 0; k < 3; k++) {
        var q = weights[k] / vertices[k].t;
        denominator += q; u += q * vertices[k].u; v += q * vertices[k].v;
      }
      return { u: u / denominator, v: v / denominator, t: 1 };
    }
    function paintTriangle(triangle, img) {
      var p = triangle.points, uv = triangle.uvs;
      var minT = Math.min(uv[0].t, uv[1].t, uv[2].t), maxT = Math.max(uv[0].t, uv[1].t, uv[2].t);
      var subdivisions = maxT / minT > 1.05 ? Math.min(12, Math.max(2, Math.ceil(Math.log(maxT / minT) / Math.log(1.2)))) : 1;
      if (subdivisions === 1) { paintTexturedTriangle(triangle, img); return; }
      var grid = [];
      for (var row = 0; row <= subdivisions; row++) {
        grid[row] = [];
        for (var col = 0; col <= row; col++) {
          var wa = 1 - row / subdivisions, wb = (row - col) / subdivisions, wc = col / subdivisions;
          var weights = [wa, wb, wc];
          grid[row][col] = {
            p: [wa * p[0][0] + wb * p[1][0] + wc * p[2][0], wa * p[0][1] + wb * p[1][1] + wc * p[2][1]],
            uv: perspectiveUv(uv, weights), weights: weights,
          };
        }
      }
      for (var r = 0; r < subdivisions; r++) for (var c = 0; c <= r; c++) {
        var a = grid[r][c], b = grid[r + 1][c], d = grid[r + 1][c + 1];
        paintTexturedTriangle({ points: [a.p, b.p, d.p], uvs: [a.uv, b.uv, d.uv] }, img);
        if (c < r) {
          var e = grid[r + 1][c + 1], f = grid[r][c + 1];
          paintTexturedTriangle({ points: [a.p, e.p, f.p], uvs: [a.uv, e.uv, f.uv] }, img);
        }
      }
    }
    for (var i = 0; i < this._cmds.length; i++) {
      var c = this._cmds[i];
      if (c.op === 'winding') {
        flush();
        fillRule = c.rule || 'nonzero';
      } else if (c.op === 'fill') {
        flush();
        filling = true;
        activeFill = maskFill ? null : c.fill || null;
        if (maskFill) {
          fillStyle = '#fff';
        } else if (c.fill && c.fill.gradientType) {
          var focal = c.fill.focalPointRatio * 819.2;
          var grad = c.fill.gradientType === 'radial'
            ? ctx.createRadialGradient(focal, 0, 0, 0, 0, 819.2)
            : ctx.createLinearGradient(-819.2, 0, 819.2, 0);
          var stops = gradientStops(c.fill);
          for (var gi = 0; gi < stops.length; gi++) {
            try { grad.addColorStop(stops[gi].ratio, cssColor(stops[gi].color, stops[gi].alpha)); } catch (_) {}
          }
          fillStyle = grad;
        } else if (c.fill && c.fill.bitmap) {
          var bmp = c.fill.bitmap;
          var img = bmp && (bitmapDisplayImage(bmp.bitmapData || bmp) || bmp);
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
        activeFill = null;
      } else if (c.op === 'lineStyle') {
        if (!maskFill) strokes.setLine(c.line);
      } else if (c.op === 'path') {
        flush();
        if (filling && fillStyle) paintFill(c.path, 'nonzero');
        strokes.visit({ path: c.path }, paintStroke);
      } else if (c.op === 'triangles') {
        flush();
        var bitmap = activeFill && activeFill.bitmap;
        var image = bitmap && (bitmapDisplayImage(bitmap.bitmapData || bitmap) || bitmap);
        for (var ti = 0; ti < c.triangles.length; ti++) {
          var triangle = c.triangles[ti];
          var triangleRun = { commands: graphicsTriangleCommands(triangle.points) };
          if (filling && triangle.uvs && image && typeof ctx.clip === 'function' && typeof ctx.transform === 'function' && typeof ctx.drawImage === 'function') {
            paintTriangle(triangle, image);
          } else if (filling && fillStyle) {
            paintFill(buildGraphicsStrokePath(triangleRun, {}), fillRule);
          }
          strokes.visit(triangleRun, paintStroke);
        }
      } else {
        if (!path) path = new Path2D();
        appendGraphicsPath(path, c);
        strokes.append(c);
        pathHasCommands = true;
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
  Sprite.prototype.startDrag = function (lockCenter, bounds) {
    var x = stageSingleton.mouseX, y = stageSingleton.mouseY;
    var drag = createSpriteDrag(this, x, y, lockCenter, bounds);
    if (!drag) return;
    activeMouseDrag = drag;
    if (lockCenter) advanceSpriteDrag(drag, x, y);
  };
  Sprite.prototype.stopDrag = function () {
    if (activeMouseDrag?.sprite === this) activeMouseDrag = null;
  };
  Sprite.prototype.startTouchDrag = function (id, lockCenter, bounds) {
    var contact = activeCanvasTouches.get(id | 0);
    if (contact?.mode !== MultitouchInputMode.TOUCH_POINT) return;
    var drag = createSpriteDrag(this, contact.x, contact.y, lockCenter, bounds);
    if (!drag) return;
    drag.contact = contact;
    activeTouchDrag = drag;
    if (lockCenter) advanceTouchDrag(contact);
  };
  Sprite.prototype.stopTouchDrag = function (id) {
    if (activeTouchDrag?.sprite === this && activeTouchDrag.contact === activeCanvasTouches.get(id | 0)) {
      activeTouchDrag = null;
    }
  };
  Object.defineProperties(Sprite.prototype, {
    buttonMode: cursorFlag('_buttonMode', false),
    useHandCursor: cursorFlag('_useHandCursor', true),
  });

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

  function StyleSheet() {
    EventDispatcher.call(this);
    this._styles = new Map();
    this._revision = 0;
  }
  StyleSheet.prototype = Object.create(EventDispatcher.prototype);
  StyleSheet.prototype.constructor = StyleSheet;
  Object.defineProperty(StyleSheet, '__swoofQualifiedName', { value: 'flash.text.StyleSheet' });
  Object.defineProperty(StyleSheet.prototype, 'styleNames', {
    get: function () { return Array.from(this._styles.keys()); },
  });
  StyleSheet.prototype.clear = function () {
    this._styles.clear();
    this._revision++;
  };
  StyleSheet.prototype.getStyle = function (name) {
    var style = this._styles.get(String(name));
    return style ? { ...style } : null;
  };
  StyleSheet.prototype.setStyle = function (name, style) {
    name = String(name);
    if (style == null) this._styles.delete(name);
    else this._styles.set(name, { ...style });
    this._revision++;
  };
  StyleSheet.prototype.parseCSS = function (source) {
    var css = String(source ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
    var rule = /([^{}]+)\{([^{}]*)\}/g, match;
    while ((match = rule.exec(css))) {
      var declarations = Object.create(null);
      for (var part of match[2].split(';')) {
        var property = /^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i.exec(part);
        if (property && property[2]) {
          var name = property[1].toLowerCase().replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); });
          declarations[name] = property[2];
        }
      }
      for (var selector of match[1].split(',')) {
        selector = selector.trim();
        if (/^\.?[a-z_][\w-]*$/i.test(selector)) {
          this._styles.set(selector, { ...this._styles.get(selector), ...declarations });
        }
      }
    }
    this._revision++;
  };
  StyleSheet.prototype.transform = function (style) {
    var format = new TextFormat();
    if (!style) return format;
    if (typeof style.fontFamily === 'string') {
      var font = style.fontFamily.split(',')[0].trim().replace(/^(['"])(.*)\1$/, '$2');
      var deviceFonts = { mono: '_typewriter', 'sans-serif': '_sans', serif: '_serif' };
      format.font = Object.hasOwn(deviceFonts, font) ? deviceFonts[font] : (font || null);
    }
    if (typeof style.color === 'string' && /^#[0-9a-f]{6}$/i.test(style.color)) {
      format.color = parseInt(style.color.slice(1), 16);
    }
    var size = parseFloat(style.fontSize);
    if (Number.isFinite(size) && size > 0) format.size = size;
    if (style.fontWeight === 'bold' || style.fontWeight === 'normal') format.bold = style.fontWeight === 'bold';
    if (style.fontStyle === 'italic' || style.fontStyle === 'normal') format.italic = style.fontStyle === 'italic';
    if (style.textDecoration === 'underline' || style.textDecoration === 'none') format.underline = style.textDecoration === 'underline';
    if (style.kerning === 'true' || style.kerning === 'false') format.kerning = style.kerning === 'true';
    if (['left', 'center', 'right', 'justify'].includes(style.textAlign)) format.align = style.textAlign;
    for (var [property, key] of [['leftMargin', 'marginLeft'], ['rightMargin', 'marginRight'],
      ['indent', 'textIndent'], ['leading', 'leading'], ['letterSpacing', 'letterSpacing']]) {
      var value = parseFloat(style[key]);
      if (Number.isFinite(value)) format[property] = value;
    }
    return format;
  };

  function textEngineEnum(name, constants) {
    function Enum() {}
    Object.defineProperty(Enum, 'name', { value: name, configurable: true });
    for (var [key, value] of Object.entries(constants)) {
      Object.defineProperty(Enum, key, { value: value, enumerable: true });
    }
    return Enum;
  }

  var textEngine = {
    FontDescription: FontDescription, ElementFormat: ElementFormat,
    ContentElement: ContentElement, TextElement: TextElement, GroupElement: GroupElement, GraphicElement: GraphicElement,
    TextBlock: TextBlock, TextLine: TextLine, TabStop: TabStop,
    TextJustifier: TextJustifier, SpaceJustifier: SpaceJustifier, EastAsianJustifier: EastAsianJustifier,
    LineJustification: textEngineEnum('LineJustification', { UNJUSTIFIED: 'unjustified', ALL_BUT_LAST: 'allButLast',
      ALL_BUT_MANDATORY_BREAK: 'allButMandatoryBreak', ALL_INCLUDING_LAST: 'allIncludingLast' }),
    JustificationStyle: textEngineEnum('JustificationStyle', { PUSH_IN_KINSOKU: 'pushInKinsoku',
      PUSH_OUT_ONLY: 'pushOutOnly', PRIORITIZE_LEAST_ADJUSTMENT: 'prioritizeLeastAdjustment' }),
    TabAlignment: textEngineEnum('TabAlignment', { START: 'start', CENTER: 'center', END: 'end', DECIMAL: 'decimal' }),
    TextLineValidity: textEngineEnum('TextLineValidity', { VALID: 'valid', INVALID: 'invalid', POSSIBLY_INVALID: 'possiblyInvalid', STATIC: 'static' }),
    TextLineCreationResult: textEngineEnum('TextLineCreationResult', { SUCCESS: 'success', COMPLETE: 'complete',
      EMERGENCY: 'emergency', INSUFFICIENT_WIDTH: 'insufficientWidth' }),
    FontWeight: textEngineEnum('FontWeight', { NORMAL: 'normal', BOLD: 'bold' }),
    FontPosture: textEngineEnum('FontPosture', { NORMAL: 'normal', ITALIC: 'italic' }),
    FontLookup: textEngineEnum('FontLookup', { DEVICE: 'device', EMBEDDED_CFF: 'embeddedCFF' }),
    RenderingMode: textEngineEnum('RenderingMode', { NORMAL: 'normal', CFF: 'cff' }),
    CFFHinting: textEngineEnum('CFFHinting', { NONE: 'none', HORIZONTAL_STEM: 'horizontalStem' }),
    TextRotation: textEngineEnum('TextRotation', { AUTO: 'auto', ROTATE_0: 'rotate0', ROTATE_90: 'rotate90',
      ROTATE_180: 'rotate180', ROTATE_270: 'rotate270' }),
    TextBaseline: textEngineEnum('TextBaseline', { ASCENT: 'ascent', DESCENT: 'descent', ROMAN: 'roman',
      IDEOGRAPHIC_TOP: 'ideographicTop', IDEOGRAPHIC_CENTER: 'ideographicCenter',
      IDEOGRAPHIC_BOTTOM: 'ideographicBottom', USE_DOMINANT_BASELINE: 'useDominantBaseline' }),
    Kerning: textEngineEnum('Kerning', { AUTO: 'auto', ON: 'on', OFF: 'off' }),
    BreakOpportunity: textEngineEnum('BreakOpportunity', { AUTO: 'auto', ALL: 'all', ANY: 'any', NONE: 'none' }),
    DigitCase: textEngineEnum('DigitCase', { DEFAULT: 'default', LINING: 'lining', OLD_STYLE: 'oldStyle' }),
    DigitWidth: textEngineEnum('DigitWidth', { DEFAULT: 'default', PROPORTIONAL: 'proportional', TABULAR: 'tabular' }),
    LigatureLevel: textEngineEnum('LigatureLevel', { NONE: 'none', MINIMUM: 'minimum', COMMON: 'common',
      UNCOMMON: 'uncommon', EXOTIC: 'exotic' }),
    TypographicCase: textEngineEnum('TypographicCase', { DEFAULT: 'default', CAPS: 'caps', CAPS_AND_SMALL_CAPS: 'capsAndSmallCaps',
      SMALL_CAPS: 'smallCaps', LOWERCASE: 'lowercase', UPPERCASE: 'uppercase', TITLE: 'title' }),
  };
  for (var [engineName, engineType] of Object.entries(textEngine)) {
    Object.defineProperty(engineType, '__swoofQualifiedName', { value: 'flash.text.engine.' + engineName });
  }

  function textEngineError(name, message) {
    var error = new Error(message);
    error.name = name;
    return error;
  }

  function enumValue(type) {
    var values = Object.values(type);
    return function (value) {
      var name = textEngineString(value);
      if (!values.includes(name)) throw textEngineError('ArgumentError', 'Invalid ' + type.name + ' value');
      return name;
    };
  }

  function textEngineString(value) { return value == null ? null : String(value); }
  function textEngineFontSize(value) {
    var size = Number(value);
    if (size < 0) throw textEngineError('ArgumentError', 'ElementFormat.fontSize must be non-negative');
    return size;
  }
  function formatFontDescription(value) {
    if (value == null) return new FontDescription();
    if (!(value instanceof FontDescription)) throw new TypeError('ElementFormat.fontDescription must be a FontDescription');
    return value;
  }

  var fontDescriptionFields = [
    ['fontName', '_serif', textEngineString],
    ['fontWeight', 'normal', enumValue(textEngine.FontWeight)],
    ['fontPosture', 'normal', enumValue(textEngine.FontPosture)],
    ['fontLookup', 'device', enumValue(textEngine.FontLookup)],
    ['renderingMode', 'cff', enumValue(textEngine.RenderingMode)],
    ['cffHinting', 'horizontalStem', enumValue(textEngine.CFFHinting)],
  ];
  var elementFormatFields = [
    ['fontDescription', null, formatFontDescription],
    ['fontSize', 12, textEngineFontSize],
    ['color', 0, asUint],
    ['alpha', 1, Number],
    ['textRotation', 'auto', enumValue(textEngine.TextRotation)],
    ['dominantBaseline', 'roman', enumValue(textEngine.TextBaseline)],
    ['alignmentBaseline', 'useDominantBaseline', enumValue(textEngine.TextBaseline)],
    ['baselineShift', 0, Number],
    ['kerning', 'on', enumValue(textEngine.Kerning)],
    ['trackingRight', 0, Number],
    ['trackingLeft', 0, Number],
    ['locale', 'en', textEngineString],
    ['breakOpportunity', 'auto', enumValue(textEngine.BreakOpportunity)],
    ['digitCase', 'default', enumValue(textEngine.DigitCase)],
    ['digitWidth', 'default', enumValue(textEngine.DigitWidth)],
    ['ligatureLevel', 'common', enumValue(textEngine.LigatureLevel)],
    ['typographicCase', 'default', enumValue(textEngine.TypographicCase)],
  ];
  var fontDescriptionState = new WeakMap();
  var elementFormatState = new WeakMap();

  function initializeTextEngineValue(receiver, state, fields, args) {
    var values = { locked: false };
    for (var i = 0; i < fields.length; i++) {
      var [name, initial, normalize] = fields[i];
      values[name] = normalize(args[i] === undefined ? initial : args[i]);
    }
    state.set(receiver, values);
    return values;
  }

  function defineTextEngineValue(Type, state, fields) {
    for (const [name, , normalize] of [...fields, ['locked', false, Boolean]]) {
      Object.defineProperty(Type.prototype, name, {
        get: function () { return state.get(this)[name]; },
        set: function (value) {
          var values = state.get(this);
          if (values.locked) throw textEngineError('IllegalOperationError', Type.name + ' is locked');
          var next = normalize(value);
          if (name === 'fontDescription') fontDescriptionState.get(next).locked = true;
          values[name] = next;
        },
      });
    }
    Type.prototype.clone = function () {
      var values = state.get(this);
      return new Type(...fields.map(function ([name]) { return values[name]; }));
    };
  }

  function FontDescription() { initializeTextEngineValue(this, fontDescriptionState, fontDescriptionFields, arguments); }
  function ElementFormat() {
    var values = initializeTextEngineValue(this, elementFormatState, elementFormatFields, arguments);
    fontDescriptionState.get(values.fontDescription).locked = true;
  }
  defineTextEngineValue(FontDescription, fontDescriptionState, fontDescriptionFields);
  defineTextEngineValue(ElementFormat, elementFormatState, elementFormatFields);

  function createMovieFontLookup(assets, loaded) {
    var names = new Map();
    var cffFaces = [];
    for (var asset of assets) {
      if (asset.type !== 'font' || asset.fontVersion !== 4 || !asset.fontName || !asset.family) continue;
      var faces = names.get(asset.fontName);
      if (!faces) names.set(asset.fontName, faces = []);
      faces.push(asset);
      cffFaces.push(asset);
    }
    function ready(face) { return loaded?.[face.id]?.family === face.family; }
    function findCffFont(name, weight, posture, requireReady) {
      return names.get(name)?.find(function (face) {
        return (face.bold ? 'bold' : 'normal') === weight && (face.italic ? 'italic' : 'normal') === posture &&
          (!requireReady || ready(face));
      });
    }
    var fontWeight = enumValue(textEngine.FontWeight), fontPosture = enumValue(textEngine.FontPosture);
    return {
      findCffFont: findCffFont,
      readyCount: function () {
        return cffFaces.reduce(function (count, face) { return count + Number(ready(face)); }, 0);
      },
      findReadyCffFont: function (name, weight, posture) {
        return findCffFont(name, weight, posture, true)?.family ?? null;
      },
      isFontCompatible: function (name, weight, posture) {
        return Boolean(findCffFont(textEngineString(name), fontWeight(weight), fontPosture(posture)));
      },
    };
  }

  var noMovieFonts = createMovieFontLookup([]);
  Object.defineProperty(FontDescription, 'isFontCompatible', { value: function (name, weight, posture) {
    var lookup = global.__swoof?.fontLookup || noMovieFonts;
    return lookup.isFontCompatible(name, weight, posture);
  } });

  var contentElementState = new WeakMap();
  var normalizeContentRotation = enumValue(textEngine.TextRotation);

  function ContentElement(elementFormat, eventMirror, textRotation = 'rotate0') {
    if (new.target === ContentElement) throw textEngineError('ArgumentError', 'ContentElement is abstract');
    contentElementState.set(this, {
      group: null, textBlock: null, format: null, mirror: null, rotation: 'rotate0', text: null, children: null,
    });
    this.userData = null;
    this.textRotation = textRotation;
    this.eventMirror = eventMirror;
    this.elementFormat = elementFormat;
  }
  Object.defineProperty(ContentElement, 'GRAPHIC_ELEMENT', { value: 0xfdef });

  function contentText(element, includeGraphics) {
    var state = contentElementState.get(element);
    return state.children ? state.children.map(function (child) { return contentText(child, includeGraphics); }).join('')
      : state.graphicElement && !includeGraphics ? '' : state.text;
  }

  function contentLength(element) {
    var state = contentElementState.get(element);
    return state.children ? state.children.reduce(function (length, child) { return length + contentLength(child); }, 0)
      : state.text?.length || 0;
  }

  function rotatedContent(element) {
    var state = contentElementState.get(element);
    return state.rotation !== 'rotate0' || (state.children && state.children.some(rotatedContent));
  }

  function rotatedContentAncestor(group) {
    for (var element = group; element; element = contentElementState.get(element).group) {
      if (contentElementState.get(element).rotation !== 'rotate0') return true;
    }
    return false;
  }

  function validateContentFormat(format) {
    if (format != null && !elementFormatState.has(format)) {
      throw new TypeError('ContentElement.elementFormat must be an ElementFormat');
    }
  }

  Object.defineProperties(ContentElement.prototype, {
    elementFormat: {
      get: function () { return contentElementState.get(this).format; },
      set: function (format) {
        validateContentFormat(format);
        if (format != null) elementFormatState.get(format).locked = true;
        contentElementState.get(this).format = format ?? null;
        invalidateContentLines(this);
      },
    },
    eventMirror: {
      get: function () { return contentElementState.get(this).mirror; },
      set: function (mirror) {
        if (mirror != null && !(mirror instanceof EventDispatcher)) throw new TypeError('ContentElement.eventMirror must be an EventDispatcher');
        contentElementState.get(this).mirror = mirror ?? null;
        invalidateContentLines(this);
      },
    },
    groupElement: { get: function () { return contentElementState.get(this).group; } },
    rawText: { get: function () { return contentText(this, true); } },
    text: { get: function () { return contentText(this, false); } },
    textBlock: { get: function () {
      var state = contentElementState.get(this);
      while (state.group) state = contentElementState.get(state.group);
      return state.textBlock;
    } },
    textBlockBeginIndex: { get: function () {
      if (!this.textBlock) return -1;
      var offset = 0;
      for (var child = this, group = child.groupElement; group; child = group, group = group.groupElement) {
        for (var sibling of contentElementState.get(group).children) {
          if (sibling === child) break;
          offset += contentLength(sibling);
        }
      }
      return offset;
    } },
    textRotation: {
      get: function () { return contentElementState.get(this).rotation; },
      set: function (value) {
        var rotation = normalizeContentRotation(value);
        if (rotation === 'auto') throw textEngineError('ArgumentError', 'ContentElement does not support automatic rotation');
        var state = contentElementState.get(this);
        if (rotation !== 'rotate0' && (rotatedContentAncestor(state.group) || state.children?.some(rotatedContent))) {
          throw textEngineError('ArgumentError', 'ContentElement rotations cannot be nested');
        }
        state.rotation = rotation;
        invalidateContentLines(this);
      },
    },
  });

  function contentRange(begin, end, length) {
    if (begin < 0 || end < begin || end > length) throw new RangeError('ContentElement range is out of bounds');
  }

  function TextElement(text, elementFormat, eventMirror, textRotation) {
    ContentElement.call(this, elementFormat, eventMirror, textRotation);
    this.text = text;
  }
  TextElement.prototype = Object.create(ContentElement.prototype, { constructor: { value: TextElement } });
  Object.defineProperty(TextElement.prototype, 'text', {
    get: function () { return contentElementState.get(this).text; },
    set: function (value) {
      contentElementState.get(this).text = textEngineString(value);
      invalidateContentLines(this);
    },
  });
  TextElement.prototype.replaceText = function (beginIndex, endIndex, text) {
    var begin = beginIndex | 0, end = endIndex | 0, original = this.text ?? '';
    contentRange(begin, end, original.length);
    this.text = original.slice(0, begin) + (text == null ? '' : String(text)) + original.slice(end);
  };

  function GraphicElement(graphic, elementWidth = 15, elementHeight = 15, elementFormat, eventMirror, textRotation) {
    ContentElement.call(this, elementFormat, eventMirror, textRotation);
    var state = contentElementState.get(this);
    state.graphicElement = true;
    state.text = String.fromCharCode(ContentElement.GRAPHIC_ELEMENT);
    this.elementWidth = elementWidth;
    this.elementHeight = elementHeight;
    this.graphic = graphic;
  }
  GraphicElement.prototype = Object.create(ContentElement.prototype, { constructor: { value: GraphicElement } });
  for (const dimension of ['elementWidth', 'elementHeight']) {
    Object.defineProperty(GraphicElement.prototype, dimension, {
      get: function () { return contentElementState.get(this)[dimension]; },
      set: function (value) {
        value = Number(value);
        if (!Number.isFinite(value) || value < 0) throw new RangeError('GraphicElement dimensions must be finite and non-negative');
        contentElementState.get(this)[dimension] = value;
        invalidateContentLines(this);
      },
    });
  }
  Object.defineProperty(GraphicElement.prototype, 'graphic', {
    get: function () { return contentElementState.get(this).graphic; },
    set: function (value) {
      if (value != null && !(value instanceof DisplayObject)) throw new TypeError('GraphicElement.graphic must be a DisplayObject');
      var state = contentElementState.get(this), placement = state.placement;
      if (placement && (value ?? null) !== state.graphic) placeFteGraphic(placement.line, placement.atom, value ?? null);
      state.graphic = value ?? null;
    },
  });

  function GroupElement(elements, elementFormat, eventMirror, textRotation) {
    ContentElement.call(this, null, eventMirror, textRotation);
    validateContentFormat(elementFormat);
    contentElementState.get(this).children = [];
    this.setElements(elements);
    this.elementFormat = elementFormat;
  }
  GroupElement.prototype = Object.create(ContentElement.prototype, { constructor: { value: GroupElement } });
  Object.defineProperty(GroupElement.prototype, 'elementCount', { get: function () { return contentElementState.get(this).children.length; } });

  function validateGroupChildren(group, elements) {
    if (elements == null) return [];
    if (!Array.isArray(elements)) throw new TypeError('GroupElement elements must be a Vector');
    var children = Array.from(elements), seen = new Set();
    var rotatedAncestor = rotatedContentAncestor(group);
    for (var child of children) {
      var state = contentElementState.get(child);
      if (!state || !(child instanceof TextElement || child instanceof GroupElement || child instanceof GraphicElement) ||
          state.group || state.textBlock || seen.has(child)) {
        throw textEngineError('ArgumentError', 'GroupElement requires distinct, unowned content elements');
      }
      for (var parent = group; parent; parent = contentElementState.get(parent).group) {
        if (parent === child) throw textEngineError('ArgumentError', 'GroupElement cannot contain itself or an ancestor');
      }
      if (rotatedAncestor && rotatedContent(child)) throw textEngineError('ArgumentError', 'ContentElement rotations cannot be nested');
      seen.add(child);
    }
    return children;
  }

  function replaceGroupChildren(group, begin, end, children) {
    var state = contentElementState.get(group), previous = state.children;
    var removed = previous.slice(begin, end);
    state.children = previous.slice(0, begin).concat(children, previous.slice(end));
    for (var element of removed) contentElementState.get(element).group = null;
    for (var element of children) contentElementState.get(element).group = group;
    invalidateContentLines(group);
    return removed;
  }

  GroupElement.prototype.getElementAt = function (index) {
    index |= 0;
    var children = contentElementState.get(this).children;
    contentRange(index, index + 1, children.length);
    return children[index];
  };
  GroupElement.prototype.getElementIndex = function (element) { return contentElementState.get(this).children.indexOf(element); };
  GroupElement.prototype.getElementAtCharIndex = function (charIndex) {
    var remaining = charIndex | 0;
    if (remaining >= 0) {
      for (var child of contentElementState.get(this).children) {
        var length = contentLength(child);
        if (remaining < length) return child;
        remaining -= length;
      }
    }
    throw new RangeError('GroupElement character index is out of bounds');
  };
  GroupElement.prototype.setElements = function (elements) {
    replaceGroupChildren(this, 0, this.elementCount, validateGroupChildren(this, elements));
  };
  GroupElement.prototype.replaceElements = function (beginIndex, endIndex, elements) {
    var begin = beginIndex | 0, end = endIndex | 0;
    contentRange(begin, end, this.elementCount);
    var removed = replaceGroupChildren(this, begin, end, validateGroupChildren(this, elements));
    var result = new Vector(removed.length, false);
    for (var i = 0; i < removed.length; i++) result[i] = removed[i];
    Object.defineProperties(result, {
      __swoofVectorType: { value: 'Object' },
      __swoofVectorTypeName: { value: ContentElement.__swoofQualifiedName },
      __swoofVectorElementClass: { value: ContentElement },
    });
    return result;
  };
  GroupElement.prototype.groupElements = function (beginIndex, endIndex) {
    var begin = beginIndex | 0, end = endIndex | 0;
    contentRange(begin, end, this.elementCount);
    var group = new GroupElement();
    var grouped = replaceGroupChildren(this, begin, end, [group]);
    replaceGroupChildren(group, 0, 0, grouped);
    return group;
  };
  GroupElement.prototype.ungroupElements = function (groupIndex) {
    groupIndex |= 0;
    var group = this.getElementAt(groupIndex);
    if (!(group instanceof GroupElement)) throw textEngineError('ArgumentError', 'Expected a GroupElement');
    var elements = replaceGroupChildren(group, 0, group.elementCount, []);
    replaceGroupChildren(this, groupIndex, groupIndex + 1, elements);
  };
  GroupElement.prototype.splitTextElement = function (elementIndex, splitIndex) {
    var index = elementIndex | 0, split = splitIndex | 0;
    var element = this.getElementAt(index);
    if (!(element instanceof TextElement)) throw textEngineError('ArgumentError', 'Expected a TextElement');
    var text = element.text ?? '';
    contentRange(split, split, text.length);
    var latter = new TextElement(text.slice(split), element.elementFormat, element.eventMirror, element.textRotation);
    element.text = text.slice(0, split);
    replaceGroupChildren(this, index + 1, index + 1, [latter]);
    return latter;
  };
  GroupElement.prototype.mergeTextElements = function (beginIndex, endIndex) {
    var begin = beginIndex | 0, end = endIndex | 0;
    contentRange(begin, end, this.elementCount);
    if (begin === end) throw new RangeError('No TextElements to merge');
    var elements = contentElementState.get(this).children.slice(begin, end);
    if (elements.some(function (element) { return !(element instanceof TextElement); })) {
      throw textEngineError('ArgumentError', 'The range must contain only TextElements');
    }
    if (elements.length > 1) {
      elements[0].text = elements.map(function (element) { return element.text; }).join('');
      replaceGroupChildren(this, begin + 1, end, []);
    }
    return elements[0];
  };

  var textBlockState = new WeakMap();
  var textLineState = new WeakMap();
  var tabStopState = new WeakMap();
  var textJustifierState = new WeakMap();
  var normalizeTabAlignment = enumValue(textEngine.TabAlignment);
  var normalizeLineJustification = enumValue(textEngine.LineJustification);
  var normalizeJustificationStyle = enumValue(textEngine.JustificationStyle);
  var DEFAULT_FTE_TAB_INTERVAL = 36; // Half an inch at 20 twips per pixel.
  var fteMeasureContext;
  var fteGraphemeSegmenter;

  function justifierLocale(value) {
    var locale = textEngineString(value);
    if (!locale || locale.length < 2) throw textEngineError('ArgumentError', 'Invalid TextJustifier locale');
    return locale;
  }

  function TextJustifier(locale, lineJustification) {
    if (new.target === TextJustifier) throw textEngineError('ArgumentError', 'TextJustifier is abstract');
    textJustifierState.set(this, { locale: justifierLocale(locale), lineJustification: normalizeLineJustification(lineJustification) });
  }
  Object.defineProperties(TextJustifier.prototype, {
    locale: { get: function () { return textJustifierState.get(this).locale; } },
    lineJustification: {
      get: function () { return textJustifierState.get(this).lineJustification; },
      set: function (value) { textJustifierState.get(this).lineJustification = normalizeLineJustification(value); },
    },
  });
  TextJustifier.getJustifierForLocale = function (value) {
    var locale = justifierLocale(value);
    return /^(ja|ko|zh)(?:$|[-_])/i.test(locale) ? new EastAsianJustifier(locale) : new SpaceJustifier(locale);
  };

  function SpaceJustifier(locale = 'en', lineJustification = 'unjustified', letterSpacing = false) {
    TextJustifier.call(this, locale, lineJustification);
    Object.assign(textJustifierState.get(this), { letterSpacing: Boolean(letterSpacing),
      minimumSpacing: 0.5, optimumSpacing: 1, maximumSpacing: 1.5 });
  }
  SpaceJustifier.prototype = Object.create(TextJustifier.prototype, { constructor: { value: SpaceJustifier } });
  Object.setPrototypeOf(SpaceJustifier, TextJustifier);
  Object.defineProperty(SpaceJustifier.prototype, 'letterSpacing', {
    get: function () { return textJustifierState.get(this).letterSpacing; },
    set: function (value) { textJustifierState.get(this).letterSpacing = Boolean(value); },
  });
  for (const [spacing, lower, upper] of [
    ['minimumSpacing', null, 'optimumSpacing'], ['optimumSpacing', 'minimumSpacing', 'maximumSpacing'],
    ['maximumSpacing', 'optimumSpacing', null],
  ]) {
    Object.defineProperty(SpaceJustifier.prototype, spacing, {
      get: function () { return textJustifierState.get(this)[spacing]; },
      set: function (value) {
        var state = textJustifierState.get(this);
        value = Number(value);
        if (!Number.isFinite(value) || value < (state[lower] ?? 0) || value > (state[upper] ?? Infinity)) {
          throw textEngineError('ArgumentError', 'Invalid SpaceJustifier ' + spacing);
        }
        state[spacing] = value;
      },
    });
  }
  SpaceJustifier.prototype.clone = function () {
    var copy = new SpaceJustifier(this.locale, this.lineJustification, this.letterSpacing);
    Object.assign(textJustifierState.get(copy), textJustifierState.get(this));
    return copy;
  };

  function EastAsianJustifier(locale = 'ja', lineJustification = 'allButLast', justificationStyle = 'pushInKinsoku') {
    TextJustifier.call(this, locale, lineJustification);
    this.justificationStyle = justificationStyle;
    this.composeTrailingIdeographicSpaces = false;
  }
  EastAsianJustifier.prototype = Object.create(TextJustifier.prototype, { constructor: { value: EastAsianJustifier } });
  Object.setPrototypeOf(EastAsianJustifier, TextJustifier);
  Object.defineProperties(EastAsianJustifier.prototype, {
    justificationStyle: {
      get: function () { return textJustifierState.get(this).justificationStyle; },
      set: function (value) { textJustifierState.get(this).justificationStyle = normalizeJustificationStyle(value); },
    },
    composeTrailingIdeographicSpaces: {
      get: function () { return textJustifierState.get(this).composeTrailingIdeographicSpaces; },
      set: function (value) { textJustifierState.get(this).composeTrailingIdeographicSpaces = Boolean(value); },
    },
  });
  EastAsianJustifier.prototype.clone = function () {
    var copy = new EastAsianJustifier(this.locale, this.lineJustification, this.justificationStyle);
    copy.composeTrailingIdeographicSpaces = this.composeTrailingIdeographicSpaces;
    return copy;
  };

  function TabStop(alignment = 'start', position = 0, decimalAlignmentToken = '') {
    tabStopState.set(this, {});
    this.alignment = alignment;
    this.position = position;
    this.decimalAlignmentToken = decimalAlignmentToken;
  }
  Object.defineProperties(TabStop.prototype, {
    alignment: {
      get: function () { return tabStopState.get(this).alignment; },
      set: function (value) { tabStopState.get(this).alignment = normalizeTabAlignment(value); },
    },
    position: {
      get: function () { return tabStopState.get(this).position; },
      set: function (value) {
        value = Number(value);
        if (!Number.isFinite(value) || value < 0) throw textEngineError('ArgumentError', 'TabStop position must be finite and non-negative');
        tabStopState.get(this).position = value;
      },
    },
    decimalAlignmentToken: {
      get: function () { return tabStopState.get(this).decimalAlignmentToken; },
      set: function (value) { tabStopState.get(this).decimalAlignmentToken = textEngineString(value); },
    },
  });

  function copyTabStops(stops) {
    if (stops == null) return null;
    if (!Array.isArray(stops)) throw new TypeError('TextBlock.tabStops must be a Vector');
    var copy = new Vector(stops.length, false);
    for (var i = 0; i < stops.length; i++) {
      var stop = tabStopState.get(stops[i]);
      if (!stop || (i && stop.position <= copy[i - 1].position)) {
        throw textEngineError('ArgumentError', 'TextBlock.tabStops must be sorted by increasing position');
      }
      copy[i] = new TabStop(stop.alignment, stop.position, stop.decimalAlignmentToken);
    }
    Object.defineProperties(copy, {
      __swoofVectorType: { value: 'Object' },
      __swoofVectorTypeName: { value: TabStop.__swoofQualifiedName },
      __swoofVectorElementClass: { value: TabStop },
    });
    return copy;
  }

  function invalidateContentLines(element) {
    var block = element.textBlock;
    if (!block) return;
    var state = textBlockState.get(block);
    state.atoms = null;
    invalidateTextLines(state.lines, 0);
  }

  function invalidateTextLines(lines, start) {
    for (var i = start; i < lines.length; i++) textLineState.get(lines[i]).validity = 'invalid';
  }

  function TextBlock(content, tabStops, textJustifier, lineRotation = 'rotate0', baselineZero = 'roman', bidiLevel = 0,
                     applyNonLinearFontScaling = true, baselineFontDescription = null, baselineFontSize = 12) {
    textBlockState.set(this, { content: null, lines: [], atoms: null, result: null, fontLookup: global.__swoof?.fontLookup });
    this.tabStops = tabStops ?? null;
    this.textJustifier = textJustifier ?? new SpaceJustifier();
    this.lineRotation = normalizeContentRotation(lineRotation);
    this.baselineZero = baselineZero;
    this.bidiLevel = bidiLevel;
    this.applyNonLinearFontScaling = Boolean(applyNonLinearFontScaling);
    this.baselineFontDescription = baselineFontDescription;
    this.baselineFontSize = Number(baselineFontSize);
    this.userData = null;
    this.content = content;
  }
  function createMovieTextBlock(fontLookup) {
    function MovieTextBlock(...args) {
      var block = Reflect.construct(TextBlock, args, new.target || MovieTextBlock);
      textBlockState.get(block).fontLookup = fontLookup;
      return block;
    }
    MovieTextBlock.prototype = Object.create(TextBlock.prototype, { constructor: { value: MovieTextBlock } });
    Object.defineProperty(MovieTextBlock, Symbol.hasInstance, { value: function (value) {
      return Function.prototype[Symbol.hasInstance].call(this === MovieTextBlock ? TextBlock : this, value);
    } });
    MovieTextBlock.__swoofQualifiedName = TextBlock.__swoofQualifiedName;
    return MovieTextBlock;
  }
  Object.defineProperties(TextBlock.prototype, {
    bidiLevel: {
      get: function () { return textBlockState.get(this).bidiLevel; },
      set: function (value) {
        value |= 0;
        if (value < 0) throw textEngineError('ArgumentError', 'TextBlock bidiLevel must be non-negative');
        var state = textBlockState.get(this);
        if (state.bidiLevel === value) return;
        state.bidiLevel = value;
        state.atoms = null;
        invalidateTextLines(state.lines, 0);
      },
    },
    content: {
      get: function () { return textBlockState.get(this).content; },
      set: function (content) {
        var state = textBlockState.get(this), previous = state.content;
        if ((content ?? null) === previous) return;
        if (content != null) {
          var element = contentElementState.get(content);
          if (!element || element.group || element.textBlock) throw textEngineError('ArgumentError', 'TextBlock requires unowned content');
        }
        if (previous) contentElementState.get(previous).textBlock = null;
        if (content != null) contentElementState.get(content).textBlock = this;
        state.content = content ?? null;
        state.atoms = null;
        invalidateTextLines(state.lines, 0);
      },
    },
    tabStops: {
      get: function () { return copyTabStops(textBlockState.get(this).tabStops); },
      set: function (stops) {
        var state = textBlockState.get(this);
        state.tabStops = copyTabStops(stops);
        invalidateTextLines(state.lines, 0);
      },
    },
    textJustifier: {
      get: function () { return textBlockState.get(this).textJustifier.clone(); },
      set: function (value) {
        if (!(value instanceof SpaceJustifier || value instanceof EastAsianJustifier) || !textJustifierState.has(value)) {
          throw textEngineError('ArgumentError', 'Expected a supported TextJustifier');
        }
        var state = textBlockState.get(this);
        state.textJustifier = value.clone();
        invalidateTextLines(state.lines, 0);
      },
    },
    firstLine: { get: function () { return textBlockState.get(this).lines[0] ?? null; } },
    lastLine: { get: function () { return textBlockState.get(this).lines.at(-1) ?? null; } },
    firstInvalidLine: { get: function () {
      return textBlockState.get(this).lines.find(function (line) { return line.validity !== 'valid'; }) ?? null;
    } },
    textLineCreationResult: { get: function () { return textBlockState.get(this).result; } },
  });

  function TextLine() { throw textEngineError('ArgumentError', 'TextLine must be created by TextBlock'); }
  TextLine.prototype = Object.create(DisplayObjectContainer.prototype, { constructor: { value: TextLine } });
  Object.defineProperty(TextLine, 'MAX_LINE_WIDTH', { value: 1000000 });
  for (const key of ['textBlock', 'previousLine', 'nextLine', 'textBlockBeginIndex', 'rawTextLength', 'textWidth', 'textHeight',
    'ascent', 'descent', 'specifiedWidth', 'hasGraphicElement', 'hasTabs', 'unjustifiedTextWidth', 'totalAscent', 'totalDescent', 'totalHeight']) {
    Object.defineProperty(TextLine.prototype, key, { get: function () { return textLineState.get(this)[key]; } });
  }
  Object.defineProperty(TextLine.prototype, 'atomCount', { get: function () {
    var state = textLineState.get(this);
    if (state.validity === 'static') throw new Error('TextLine is static');
    return state.atomCount;
  } });
  Object.defineProperty(TextLine.prototype, 'validity', {
    get: function () { return textLineState.get(this).validity; },
    set: function (value) {
      value = textEngineString(value);
      if (value === 'possiblyInvalid') throw textEngineError('ArgumentError', 'Cannot set possiblyInvalid');
      var state = textLineState.get(this);
      if (state.validity === 'static') throw textEngineError('ArgumentError', 'TextLine is static');
      if (value === 'static' && state.textBlock) state.textBlock.releaseLines(this, this);
      state.validity = value;
    },
  });
  function fteAtom(line, index) {
    index |= 0;
    var state = textLineState.get(line);
    if (state.validity === 'static') throw new Error('TextLine is static');
    contentRange(index, index + 1, state.atomCount);
    return state.atoms[index];
  }
  function fteAtomBounds(atom) {
    if (atom.graphicTop != null) return new Rectangle(atom.x, atom.graphicTop, atom.width, atom.graphicHeight);
    return new Rectangle(atom.x, -atom.ascent, atom.width, atom.ascent + atom.descent);
  }
  TextLine.prototype.getAtomBounds = function (index) { return fteAtomBounds(fteAtom(this, index)); };
  TextLine.prototype.getAtomCenter = function (index) {
    var atom = fteAtom(this, index);
    return atom.x + atom.width / 2;
  };
  TextLine.prototype.getAtomTextBlockBeginIndex = function (index) { return fteAtom(this, index).begin; };
  TextLine.prototype.getAtomTextBlockEndIndex = function (index) { return fteAtom(this, index).end; };
  TextLine.prototype.getAtomBidiLevel = function (index) { return fteAtom(this, index).level; };
  TextLine.prototype.getAtomGraphic = function (index) {
    var graphic = fteAtom(this, index).graphic;
    return graphic?.parent === this ? graphic : null;
  };
  TextLine.prototype.getAtomIndexAtCharIndex = function (index) {
    index |= 0;
    var state = textLineState.get(this);
    if (state.validity === 'static') throw new Error('TextLine is static');
    return state.atoms.findIndex(function (atom) { return index >= atom.begin && index < atom.end; });
  };
  TextLine.prototype.getAtomIndexAtPoint = function (stageX, stageY) {
    var state = textLineState.get(this);
    if (state.validity === 'static') throw new Error('TextLine is static');
    var point = this.globalToLocal(new Point(stageX, stageY));
    return state.atoms.findIndex(function (atom) {
      return point.x >= atom.x && point.x < atom.x + atom.width && fteAtomBounds(atom).containsPoint(point);
    });
  };
  TextLine.prototype.getBounds = function (target) {
    if (this._scrollRect) return displayBoundsInTarget(this, target, true);
    return new Rectangle(target === this ? 0 : this.x, (target === this ? 0 : this.y) - this.ascent, this.width, this.height);
  };

  function flashDeviceFontAlias(name) {
    if (name === '_serif') return 'serif';
    if (name === '_sans') return 'sans-serif';
    if (name === '_typewriter') return 'monospace';
  }

  function fteFont(format, fontLookup) {
    var description = format?.fontDescription, size = format?.fontSize ?? 12;
    var fontNames = (description?.fontName || '_serif').split(',').map(function (name) { return name.trim(); });
    var names = fontNames.map(function (name) {
      return flashDeviceFontAlias(name) || JSON.stringify(name);
    });
    if (description?.fontLookup === 'embeddedCFF' && fontLookup) {
      for (var name of fontNames) {
        var family = fontLookup.findReadyCffFont(name, description.fontWeight, description.fontPosture);
        if (!family) continue;
        names.unshift(JSON.stringify(family));
        break;
      }
    }
    return (description?.fontPosture === 'italic' ? 'italic ' : '') +
      (description?.fontWeight === 'bold' ? 'bold ' : '') + size + 'px ' + names.join(',');
  }

  function collectFteAtoms(element, atoms, begin, fontLookup) {
    var state = contentElementState.get(element);
    if (state.children) {
      for (var child of state.children) begin = collectFteAtoms(child, atoms, begin, fontLookup);
      return begin;
    }
    if (state.graphicElement) {
      var height = state.elementHeight, baselineShift = state.format?.baselineShift || 0;
      atoms.push({ begin: begin, end: begin + 1, text: '', graphicElement: element, width: state.elementWidth,
        graphicAlpha: Math.max(0, Math.min(1, state.format?.alpha ?? 1)),
        graphicTop: baselineShift - height, graphicHeight: height,
        ascent: Math.max(0, height - baselineShift), descent: Math.max(0, baselineShift),
        breakAfter: state.format?.breakOpportunity !== 'none' });
      return begin + 1;
    }
    var format = state.format, size = format?.fontSize ?? 12, font = fteFont(format, fontLookup);
    if (fteMeasureContext === undefined) fteMeasureContext = global.document?.createElement('canvas')?.getContext('2d') || null;
    if (fteMeasureContext) fteMeasureContext.font = font;
    var textValue = state.text || '';
    var parts;
    if (/[^\x00-\x7f]/u.test(textValue) && typeof global.Intl?.Segmenter === 'function') {
      if (!fteGraphemeSegmenter) fteGraphemeSegmenter = new global.Intl.Segmenter(undefined, { granularity: 'grapheme' });
      parts = Array.from(fteGraphemeSegmenter.segment(textValue), function (entry) { return entry.segment; });
    } else parts = textValue.match(/\r\n|[\s\S]/gu) || [];
    for (var text of parts) {
      var newline = text === '\r\n' || text === '\n' || text === '\r';
      var tab = text === '\t';
      var invisible = newline || tab || text === '\u200b';
      var measured = invisible ? null : fteMeasureContext?.measureText(text);
      var width = invisible ? 0 : Math.max(0, (measured?.width ?? size * 0.6) + (format?.trackingLeft || 0) + (format?.trackingRight || 0));
      var shift = format?.baselineShift || 0;
      atoms.push({ begin: begin, end: begin + text.length, text: invisible ? '' : text, newline: newline, tab: tab,
        tracking: Boolean(format?.trackingLeft || format?.trackingRight),
        breakAfter: format?.breakOpportunity === 'all' || format?.breakOpportunity === 'any' ||
          format?.breakOpportunity !== 'none' && /[\s\u200b-]/u.test(text),
        width: width, font: font, alpha: format?.alpha ?? 1, color: format?.color ?? 0, shift: shift,
        ascent: Math.max(0, (measured?.fontBoundingBoxAscent ?? size * 0.8) - shift),
        descent: Math.max(0, (measured?.fontBoundingBoxDescent ?? size * 0.2) + shift),
      });
      begin += text.length;
    }
    return begin;
  }

  function fteBidiType(atom) {
    if (/\p{Number}/u.test(atom.text)) return 'number';
    if (!/\p{Letter}/u.test(atom.text)) return 'neutral';
    return /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(atom.text) ? 'rtl' : 'ltr';
  }

  function fteShapingMatch(left, right) {
    return right && left.level === right.level && left.font === right.font && left.color === right.color &&
      left.alpha === right.alpha && left.shift === right.shift && !left.tracking && !right.tracking && left.text && right.text;
  }

  function resolveFteBidi(atoms, base) {
    var baseDirection = base & 1 ? 'rtl' : 'ltr';
    var previous = baseDirection;
    for (var atom of atoms) {
      var type = fteBidiType(atom);
      if (atom.newline) previous = baseDirection;
      if (type === 'ltr' || type === 'rtl') previous = type;
      atom.direction = type === 'number' ? (previous === 'rtl' ? 'number' : 'ltr') : type;
    }
    for (var i = 1; i + 1 < atoms.length; i++) {
      if (atoms[i - 1].direction === 'number' && atoms[i + 1].direction === 'number' && /[.,\u066b\u066c]/u.test(atoms[i].text)) {
        atoms[i].direction = 'number';
      }
    }
    var next = baseDirection;
    for (var i = atoms.length - 1; i >= 0; i--) {
      var item = atoms[i];
      if (item.newline) next = baseDirection;
      item.nextDirection = next;
      if (item.direction !== 'neutral') next = item.direction === 'number' ? 'rtl' : item.direction;
    }
    previous = baseDirection;
    for (var item of atoms) {
      if (item.newline) previous = baseDirection;
      var direction = item.direction === 'neutral' ? (previous === item.nextDirection ? previous : baseDirection) : item.direction;
      if (item.direction !== 'neutral') previous = item.direction === 'number' ? 'rtl' : item.direction;
      item.level = direction === 'rtl' ? (base | 1) : direction === 'number' ? (base | 1) + 1 : base + (base & 1);
    }
    if (!fteMeasureContext) return;
    for (var start = 0; start < atoms.length;) {
      var first = atoms[start], end = start + 1;
      if ((first.level & 1) && first.text) {
        while (fteShapingMatch(first, atoms[end])) end++;
        if (end > start + 1) {
          var run = atoms.slice(start, end);
          var text = run.map(function (atom) { return atom.text; }).join('');
          var width = run.reduce(function (sum, atom) { return sum + atom.width; }, 0);
          fteMeasureContext.font = first.font;
          fteMeasureContext.direction = 'rtl';
          var shaped = fteMeasureContext.measureText(text).width;
          if (width > 0 && Number.isFinite(shaped)) for (var atom of run) atom.width *= shaped / width;
        }
      }
      start = end;
    }
    fteMeasureContext.direction = 'ltr';
  }

  function layoutFteBidi(atoms, base) {
    if (atoms.some(function (atom) { return atom.tab; })) return null;
    var odd = atoms.filter(function (atom) { return atom.level & 1; });
    if (!odd.length) return null;
    var visual = atoms.slice(), minOdd = odd.reduce(function (min, atom) { return Math.min(min, atom.level); }, Infinity);
    var max = atoms.reduce(function (level, atom) { return Math.max(level, atom.level); }, base);
    for (var level = max; level >= minOdd; level--) {
      for (var start = 0; start < visual.length;) {
        if (visual[start].level < level) { start++; continue; }
        var end = start + 1;
        while (end < visual.length && visual[end].level >= level) end++;
        for (var left = start, right = end - 1; left < right; left++, right--) {
          var item = visual[left]; visual[left] = visual[right]; visual[right] = item;
        }
        start = end;
      }
    }
    var x = 0, minInk = Infinity, maxInk = 0;
    for (var atom of visual) {
      atom.x = x;
      x += atom.width;
      if (atom.graphicElement || /\S/u.test(atom.text)) { minInk = Math.min(minInk, atom.x); maxInk = x; }
    }
    if (minInk === Infinity) minInk = 0;
    for (var atom of visual) atom.x -= minInk;
    return { visual: visual, width: maxInk - minInk };
  }

  function fteTabWidth(stops, atoms, index, advance, lineOffset) {
    var origin = advance + lineOffset, field = [], fieldWidth = 0, fieldText = '';
    if (stops?.some(function (stop) { return stop.position > origin && stop.alignment !== 'start'; })) {
      for (var i = index + 1; i < atoms.length && !atoms[i].tab && !atoms[i].newline; i++) {
        var atom = atoms[i];
        field.push({ offset: fieldText.length, x: fieldWidth });
        fieldText += atom.text;
        fieldWidth += atom.width;
      }
    }
    for (var stop of stops || []) {
      if (stop.position <= origin) continue;
      var inset = 0;
      if (stop.alignment === 'center') inset = fieldWidth / 2;
      if (stop.alignment === 'end') inset = fieldWidth;
      if (stop.alignment === 'decimal') {
        var token = stop.decimalAlignmentToken;
        var offset = token ? fieldText.indexOf(token) : -1;
        inset = fieldWidth;
        if (offset >= 0) {
          for (var entry of field) {
            if (entry.offset > offset) break;
            inset = entry.x;
          }
        }
      }
      var gap = stop.position - origin - inset;
      if (gap >= 0) return gap;
    }
    var last = stops?.at(-1)?.position || 0;
    var steps = Math.max(1, Math.floor((origin - last) / DEFAULT_FTE_TAB_INTERVAL) + 1);
    return last + steps * DEFAULT_FTE_TAB_INTERVAL - origin;
  }

  function justifyFteLine(justifier, atoms, width, naturalWidth) {
    if (atoms.some(function (atom) { return atom.tab || (atom.level & 1); })) return naturalWidth;
    var eastAsian = justifier instanceof EastAsianJustifier;
    var first = atoms.findIndex(function (atom) { return atom.graphicElement || /\S/u.test(atom.text); });
    if (first < 0) return naturalWidth;
    var last = atoms.findLastIndex(function (atom) {
      return atom.graphicElement || /\S/u.test(atom.text) || eastAsian && justifier.composeTrailingIdeographicSpaces && atom.text === '\u3000';
    });
    var composedWidth = atoms[last].x + atoms[last].width;
    var spaces = [], letters = [];
    var cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
    for (var i = first; i < last; i++) {
      var atom = atoms[i], next = atoms[i + 1];
      if (atom.text === ' ') spaces.push(i);
      if (eastAsian ? (/\S/u.test(atom.text) && /\S/u.test(next.text) && (cjk.test(atom.text) || cjk.test(next.text))) :
          (justifier.letterSpacing && /[\p{Letter}\p{Number}]/u.test(atom.text) && /[\p{Letter}\p{Number}]/u.test(next.text))) {
        letters.push(i);
      }
    }

    var remaining = width - composedWidth;
    if (!remaining || (!spaces.length && !letters.length)) return composedWidth;
    if (eastAsian && remaining < 0 && justifier.justificationStyle === 'pushOutOnly') return composedWidth;

    var adjustments = new Map();
    if (spaces.length) {
      var spaceWidth = spaces.reduce(function (sum, index) { return sum + atoms[index].width; }, 0);
      if (spaceWidth > 0) {
        var min = eastAsian ? 0 : justifier.minimumSpacing;
        var max = eastAsian || !letters.length ? Infinity : justifier.maximumSpacing;
        var ratio = Math.max(min, Math.min(max, 1 + remaining / spaceWidth));
        for (var index of spaces) {
          var adjustment = atoms[index].width * (ratio - 1);
          adjustments.set(index, adjustment);
          remaining -= adjustment;
        }
      }
    }
    if (letters.length && remaining > 0) {
      var letterExtra = remaining / letters.length;
      for (var index of letters) adjustments.set(index, letterExtra);
    }
    var offset = 0;
    for (var i = 0; i < atoms.length; i++) {
      atoms[i].x += offset;
      var adjustment = adjustments.get(i) || 0;
      atoms[i].width += adjustment;
      offset += adjustment;
    }
    return composedWidth + offset;
  }

  function breakFteLine(block, start, width, lineOffset, fitSomething) {
    var readyCount = block.fontLookup?.readyCount() || 0;
    if (!block.atoms || block.readyFonts !== readyCount) {
      block.atoms = [];
      block.readyFonts = readyCount;
      if (block.content) collectFteAtoms(block.content, block.atoms, 0, block.fontLookup);
      resolveFteBidi(block.atoms, block.bidiLevel);
    }
    var atoms = block.atoms, first = atoms.findIndex(function (atom) { return atom.begin === start; });
    if (first < 0) { block.result = 'complete'; return null; }
    var end = first, lastBreak = first, advance = 0;
    var tabWidths = new Map();
    var justifier = block.textJustifier;
    var mode = justifier.lineJustification;
    var optimum = mode !== 'unjustified' && justifier instanceof SpaceJustifier ? justifier.optimumSpacing : 1;
    if (optimum !== 1 && atoms.some(function (atom) { return atom.tab; })) optimum = 1;
    block.result = 'success';
    for (; end < atoms.length; end++) {
      var atom = atoms[end];
      if (atom.newline) { end++; break; }
      var atomWidth = atom.tab ? fteTabWidth(block.tabStops, atoms, end, advance, lineOffset) :
        atom.width * (atom.text === ' ' ? optimum : 1);
      if (atom.tab) tabWidths.set(end, atomWidth);
      if (advance + atomWidth > width) {
        if (end > first && /^\s+$/u.test(atom.text) && atom.breakAfter) {
          while (end < atoms.length && /^\s+$/u.test(atoms[end].text) && atoms[end].breakAfter) end++;
        } else if (atom.tab && end > first) break;
        else if (lastBreak > first) end = lastBreak;
        else if (end > first || fitSomething) {
          if (end === first) end++;
          block.result = 'emergency';
        } else { block.result = 'insufficientWidth'; return null; }
        break;
      }
      advance += atomWidth;
      if (atom.breakAfter) lastBreak = end + 1;
    }
    var lineAtoms = [], x = 0, ascent = 0, descent = 0, inkWidth = 0, hasTabs = false, hasGraphicElement = false;
    for (var i = first; i < end; i++) {
      var item = atoms[i];
      var itemWidth = tabWidths.get(i) ?? item.width;
      if (!item.newline) lineAtoms.push({ ...item, x: x, width: itemWidth });
      hasTabs = hasTabs || Boolean(item.tab);
      hasGraphicElement = hasGraphicElement || Boolean(item.graphicElement);
      x += itemWidth;
      if (item.graphicElement || /\S/u.test(item.text)) inkWidth = x;
      ascent = Math.max(ascent, item.ascent);
      descent = Math.max(descent, item.descent);
    }
    var bidi = layoutFteBidi(lineAtoms, block.bidiLevel);
    if (bidi) inkWidth = bidi.width;
    var justify = mode === 'allIncludingLast' || end < atoms.length &&
      (mode === 'allButLast' || mode === 'allButMandatoryBreak' && !atoms[end - 1].newline);
    var textWidth = justify ? justifyFteLine(justifier, lineAtoms, width, inkWidth) : inkWidth;
    return { atoms: lineAtoms, visualAtoms: bidi?.visual, textBlockBeginIndex: start, rawTextLength: atoms[end - 1].end - start,
      specifiedWidth: width, textWidth: textWidth, unjustifiedTextWidth: inkWidth, atomCount: lineAtoms.length,
      ascent: ascent, descent: descent, totalAscent: ascent, totalDescent: descent,
      hasTabs: hasTabs, hasGraphicElement: hasGraphicElement,
      textHeight: ascent + descent, totalHeight: ascent + descent };
  }

  function relinkTextLines(block, lines) {
    for (var i = 0; i < lines.length; i++) {
      var state = textLineState.get(lines[i]);
      state.textBlock = block;
      state.previousLine = lines[i - 1] ?? null;
      state.nextLine = lines[i + 1] ?? null;
    }
  }

  function detachTextLines(block, start, count) {
    var lines = textBlockState.get(block).lines;
    for (var line of lines.splice(start, count)) {
      var state = textLineState.get(line);
      for (var atom of state.atoms) {
        if (!atom.graphicElement) continue;
        var graphic = contentElementState.get(atom.graphicElement);
        if (graphic.placement?.line === line) graphic.placement = null;
        atom.graphicElement = null;
      }
      state.textBlock = state.previousLine = state.nextLine = null;
      state.validity = 'invalid';
    }
    invalidateTextLines(lines, start);
    relinkTextLines(block, lines);
  }

  function placeFteGraphic(line, atom, graphic) {
    var previous = atom.graphic;
    if (graphic && isStageDescendant(graphic, line)) throw new Error('An inline graphic cannot contain its TextLine');
    var index = previous?.parent === line ? line.getChildIndex(previous) : line.numChildren;
    var opacity = textLineState.get(line).graphicOpacity;
    opacity.delete(previous);
    if (previous && previous.parent === line) line.removeChild(previous);
    atom.graphic = graphic;
    if (graphic) {
      if (atom.graphicAlpha !== 1) opacity.set(graphic, atom.graphicAlpha);
      graphic.x = atom.x;
      graphic.y = atom.graphicTop;
      line.addChildAt(graphic, Math.min(index, line.numChildren));
    }
  }

  function composeTextLine(block, recycled, previous, width, lineOffset, fitSomething) {
    var state = textBlockState.get(block), lines = state.lines;
    var previousIndex = previous == null ? -1 : lines.indexOf(previous);
    if (previous != null && (previousIndex < 0 || previous.validity !== 'valid' || previous === recycled)) {
      throw textEngineError('ArgumentError', 'Previous TextLine must be valid and owned by this TextBlock');
    }
    width = Number(width);
    if (!Number.isFinite(width) || width > TextLine.MAX_LINE_WIDTH || (width < 0 && !fitSomething)) {
      throw textEngineError('ArgumentError', 'TextLine width is out of range');
    }
    var start = previousIndex < 0 ? 0 : previous.textBlockBeginIndex + previous.rawTextLength;
    lineOffset = Number(lineOffset);
    var layout = breakFteLine(state, start, width, Number.isFinite(lineOffset) ? lineOffset : 0, fitSomething);
    if (!layout) return null;
    if (recycled) {
      for (var atom of layout.atoms) {
        var candidate = atom.graphicElement && contentElementState.get(atom.graphicElement).graphic;
        if (candidate && isStageDescendant(candidate, recycled)) throw new Error('An inline graphic cannot contain its TextLine');
      }
    }
    if (recycled && recycled.textBlock) recycled.textBlock.releaseLines(recycled, recycled);
    var insertion = previous ? lines.indexOf(previous) + 1 : 0;
    var stop = insertion;
    while (stop < lines.length && lines[stop].textBlockBeginIndex < start + layout.rawTextLength) stop++;
    if (stop > insertion) detachTextLines(block, insertion, stop - insertion);
    var line = recycled || Object.create(TextLine.prototype);
    var parent = line.parent ?? null;
    if (recycled) while (line.numChildren) line.removeChildAt(line.numChildren - 1);
    DisplayObjectContainer.call(line);
    line.parent = parent;
    line.userData = null;
    line.width = layout.textWidth;
    line.height = layout.textHeight;
    textLineState.set(line, { ...layout, validity: 'valid', textBlock: block, graphicOpacity: new Map() });
    lines.splice(insertion, 0, line);
    relinkTextLines(block, lines);
    for (var atom of layout.atoms) {
      if (!atom.graphicElement) continue;
      var graphic = contentElementState.get(atom.graphicElement);
      placeFteGraphic(line, atom, graphic.graphic);
      graphic.placement = { line: line, atom: atom };
    }
    return line;
  }

  TextBlock.prototype.createTextLine = function (previousLine = null, width = TextLine.MAX_LINE_WIDTH, lineOffset = 0, fitSomething = false) {
    return composeTextLine(this, null, previousLine, width, lineOffset, fitSomething);
  };
  TextBlock.prototype.recreateTextLine = function (line, previousLine = null, width = TextLine.MAX_LINE_WIDTH, lineOffset = 0, fitSomething = false) {
    if (!textLineState.has(line) || line.validity === 'static') throw textEngineError('ArgumentError', 'Expected a reusable TextLine');
    return composeTextLine(this, line, previousLine, width, lineOffset, fitSomething);
  };
  TextBlock.prototype.releaseLines = function (first, last) {
    var lines = textBlockState.get(this).lines;
    var start = lines.indexOf(first), end = lines.indexOf(last);
    if (start < 0 || end < start) throw textEngineError('ArgumentError', 'Expected an owned TextLine range');
    detachTextLines(this, start, end - start + 1);
  };
  TextBlock.prototype.releaseLineCreationData = function () { textBlockState.get(this).atoms = null; };
  TextBlock.prototype.getTextLineAtCharIndex = function (index) {
    index |= 0;
    var state = textBlockState.get(this);
    contentRange(index, index + 1, state.content ? contentLength(state.content) : 0);
    return state.lines.find(function (line) {
      return index >= line.textBlockBeginIndex && index < line.textBlockBeginIndex + line.rawTextLength;
    }) ?? null;
  };

  function paintFteLine(ctx, line) {
    var alpha = ctx.globalAlpha;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    var state = textLineState.get(line);
    var atoms = state.visualAtoms || state.atoms;
    for (var i = 0; i < atoms.length; i++) {
      var atom = atoms[i];
      if (!/\S/u.test(atom.text)) continue;
      ctx.font = atom.font;
      ctx.fillStyle = '#' + (atom.color & 0xffffff).toString(16).padStart(6, '0');
      ctx.globalAlpha = alpha * atom.alpha;
      var text = atom.text;
      var rtl = state.visualAtoms && (atom.level & 1);
      ctx.direction = rtl ? 'rtl' : 'ltr';
      if (rtl) while (fteShapingMatch(atom, atoms[i + 1])) text = atoms[++i].text + text;
      ctx.fillText(text, atom.x, atom.shift);
    }
    ctx.globalAlpha = alpha;
  }

  var fixedTextFieldSizes = new WeakMap();
  function textFieldUsesCenteredAutoSize(field) {
    return field._swoofAuthoredText && field.type === TextFieldType.DYNAMIC &&
      !field.wordWrap && field.autoSize === TextFieldAutoSize.CENTER;
  }
  function textFieldFitsContent(field) {
    return textFieldUsesCenteredAutoSize(field) ||
      (field.type === TextFieldType.DYNAMIC && (!field.wordWrap || field._swoofAuthoredText) &&
        (field.autoSize === 'left' || field.autoSize === true));
  }
  var textFieldSizeProperties = {
    width: {
      enumerable: true, configurable: true,
      get: function () {
        return !this.wordWrap && textFieldFitsContent(this) ? layoutTextField(this).width : fixedTextFieldSizes.get(this).width;
      },
      set: function (value) { fixedTextFieldSizes.get(this).width = value; },
    },
    height: {
      enumerable: true, configurable: true,
      get: function () { return textFieldFitsContent(this) ? layoutTextField(this).height : fixedTextFieldSizes.get(this).height; },
      set: function (value) { fixedTextFieldSizes.get(this).height = value; },
    },
  };
  function bindTextFieldSize(field) {
    fixedTextFieldSizes.set(field, { width: field.width, height: field.height });
    Object.defineProperties(field, textFieldSizeProperties);
  }
  var avm1TextFieldEvents = new WeakMap();
  function addAvm1TextFieldListener(listener) {
    var state = avm1TextFieldEvents.get(this);
    if (!state || !listener || listener === this || typeof listener !== 'object' && typeof listener !== 'function' ||
        state.listeners.has(listener)) return false;
    state.listeners.add(listener);
    return true;
  }
  function removeAvm1TextFieldListener(listener) {
    return avm1TextFieldEvents.get(this)?.listeners.delete(listener) ?? false;
  }
  function broadcastAvm1TextField(field, event) {
    var state = avm1TextFieldEvents.get(field);
    if (!state || field._swoofDetached) return;
    var listeners = Array.from(state.listeners);
    state.invoke(field, field, event);
    for (var listener of listeners) {
      if (!field._swoofDetached && !listener._swoofDetached && state.listeners.has(listener)) {
        state.invoke(field, listener, event);
      }
    }
  }
  function commitAvm1TextFieldScroll(field, vertical, horizontal) {
    var state = avm1TextFieldEvents.get(field);
    if (!state || field._swoofDetached) return;
    vertical = vertical ?? state.scrollV;
    horizontal = horizontal ?? state.scrollH;
    if (vertical === state.scrollV && horizontal === state.scrollH) return;
    state.scrollV = vertical;
    state.scrollH = horizontal;
    broadcastAvm1TextField(field, 'onScroller');
  }
  function writeAvm1TextFieldScroll(field, horizontal, value) {
    var property = horizontal ? 'scrollH' : 'scrollV';
    if ((horizontal ? field._scrollH : field[property]) === value) return;
    var alias = horizontal ? 'hscroll' : 'scroll';
    var previous = field[alias];
    field[property] = value;
    var next = field[alias];
    if (next !== previous) commitAvm1TextFieldScroll(field, horizontal ? undefined : next, horizontal ? next : undefined);
  }
  function nativeTextHorizontalViewport(field) {
    var viewport = field._swoofOverlayElement?._swoofHorizontalScroll;
    return viewport?.field === field && viewport.maxScrollH != null ? viewport : null;
  }
  function nativeTextVerticalViewport(field) {
    var viewport = field._swoofOverlayElement?._swoofVerticalScroll;
    return viewport?.field === field ? viewport : null;
  }
  var avm1TextFieldScrollProperties = {
    scroll: {
      enumerable: true,
      get: function () { return textFirstVisibleLine(this, nativeTextVerticalViewport(this) || layoutTextField(this)) + 1; },
      set: function (value) { writeAvm1TextFieldScroll(this, false, value); },
    },
    hscroll: {
      enumerable: true,
      get: function () { return textHorizontalScroll(this, nativeTextHorizontalViewport(this) || layoutTextField(this)); },
      set: function (value) { writeAvm1TextFieldScroll(this, true, value); },
    },
    maxscroll: { enumerable: true, get: function () { return this.maxScrollV; }, set: function () {} },
    maxhscroll: { enumerable: true, get: function () { return this.maxScrollH; }, set: function () {} },
    bottomScroll: { enumerable: true, get: function () { return this.bottomScrollV; }, set: function () {} },
    addListener: { configurable: true, writable: true, value: addAvm1TextFieldListener },
    removeListener: { configurable: true, writable: true, value: removeAvm1TextFieldListener },
  };
  function bindAvm1TextFieldScroll(field, invoke) {
    avm1TextFieldEvents.set(field, { listeners: new Set(), invoke: invoke, scrollV: 1, scrollH: 0 });
    Object.defineProperties(field, avm1TextFieldScrollProperties);
  }
  function applyCsmTextSettings(field, settings) {
    if (!settings) return;
    field.antiAliasType = settings.useFlashType === 1 ? AntiAliasType.ADVANCED : AntiAliasType.NORMAL;
    field.gridFitType = csmGridFitTypes[settings.gridFit] ?? GridFitType.PIXEL;
    field.thickness = settings.thickness;
    field.sharpness = settings.sharpness;
  }
  var textFieldColorRanges = new WeakMap();
  var avm1NewTextFormats = new WeakMap();
  function copyAvm1NewTextFormat(format) {
    var copy = Object.assign(new TextFormat(), format);
    if (Array.isArray(copy.tabStops)) copy.tabStops = copy.tabStops.slice();
    return copy;
  }
  function getAvm1NewTextFormat() {
    return copyAvm1NewTextFormat(avm1NewTextFormats.get(this) || this.defaultTextFormat);
  }
  function setAvm1NewTextFormat(format) {
    if (!(format instanceof TextFormat)) return;
    var next = getAvm1NewTextFormat.call(this);
    for (var key of Object.keys(next)) {
      if (format[key] != null) next[key] = format[key];
    }
    avm1NewTextFormats.set(this, copyAvm1NewTextFormat(next));
  }
  function bindAvm1TextFieldFormat(field) {
    field.getNewTextFormat = getAvm1NewTextFormat;
    field.setNewTextFormat = setAvm1NewTextFormat;
  }
  function TextField() {
    InteractiveObject.call(this);
    this.width = 100;
    this.height = 100;
    this.type = TextFieldType.DYNAMIC;
    this._text = '';
    this._htmlText = '';
    this._htmlTextExplicit = false;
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
    this.antiAliasType = AntiAliasType.NORMAL;
    this.gridFitType = GridFitType.PIXEL;
    this.thickness = 0;
    this.sharpness = 0;
    this.displayAsPassword = false;
    this.autoSize = 'none';
    this._maxChars = 0;
    this._restrict = null;
    this.scrollH = 0;
    this.scrollV = 1;
    this.length = 0;
    this.mouseWheelEnabled = true;
    this.selectionBeginIndex = 0;
    this.selectionEndIndex = 0;
    this.caretIndex = 0;
    this._swoofSelectionPending = false;
  }
  TextField.prototype = Object.create(InteractiveObject.prototype);
  TextField.prototype.constructor = TextField;
  function createMovieTextField(fontDefinitions, base = TextField) {
    if (base !== TextField) return base;
    function MovieTextField() {
      var field = Reflect.construct(TextField, [], new.target || MovieTextField);
      field._swoofEmbeddedFontDefinitions = fontDefinitions;
      return field;
    }
    MovieTextField.prototype = Object.create(TextField.prototype, { constructor: { value: MovieTextField } });
    Object.defineProperty(MovieTextField, Symbol.hasInstance, { value: function (value) {
      return Function.prototype[Symbol.hasInstance].call(this === MovieTextField ? TextField : this, value);
    } });
    MovieTextField.__swoofQualifiedName = 'flash.text.TextField';
    return MovieTextField;
  }
  Object.defineProperty(TextField.prototype, 'type', {
    get: function () { return this._type || TextFieldType.DYNAMIC; },
    set: function (value) {
      this._type = value === TextFieldType.INPUT ? TextFieldType.INPUT : TextFieldType.DYNAMIC;
      this.tabEnabled = this._type === TextFieldType.INPUT;
    },
  });
  Object.defineProperties(TextField.prototype, {
    autoSize: {
      configurable: true, enumerable: true,
      get: function () { return this._autoSize; },
      set: function (value) {
        this._autoSize = value;
        if (value === TextFieldAutoSize.LEFT && !fixedTextFieldSizes.has(this)) bindTextFieldSize(this);
      },
    },
    condenseWhite: {
      get: function () { return !!this._condenseWhite; },
      set: function (value) { this._condenseWhite = !!value; },
    },
    styleSheet: {
      get: function () { return this._styleSheet || null; },
      set: function (value) {
        if (value != null && !(value instanceof StyleSheet)) throw new TypeError('Expected a StyleSheet');
        this._styleSheet = value;
        if (value && !fixedTextFieldSizes.has(this)) bindTextFieldSize(this);
      },
    },
    restrict: {
      get: function () { return this._restrict; },
      set: function (value) { this._restrict = value == null ? null : String(value); },
    },
    maxChars: {
      get: function () { return this._maxChars; },
      set: function (value) {
        this._maxChars = Math.max(0, value | 0);
        this._swoofMaxCharsExplicit = true;
      },
    },
  });
  function decodeTextEntities(text) {
    return String(text).replace(/&(#x[0-9a-f]+|#\d+|nbsp|amp|lt|gt|quot|apos|#39);/gi, function (match, entity) {
      var key = entity.toLowerCase();
      if (key === 'nbsp') return '\u00a0';
      if (key === 'amp') return '&';
      if (key === 'lt') return '<';
      if (key === 'gt') return '>';
      if (key === 'quot') return '"';
      if (key === 'apos' || key === '#39') return "'";
      var code = key.indexOf('#x') === 0 ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
      try { return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match; }
      catch (_) { return match; }
    });
  }
  function htmlTextToPlainText(markup, condenseWhite) {
    return plainTextFromHtmlLines(parseHtmlTextLines(markup, {}, null, condenseWhite));
  }
  function plainTextFromHtmlLines(lines) {
    return lines.map(function (line) {
      return line.runs.map(function (run) { return run.text; }).join('');
    }).join('\n');
  }
  function uniformHtmlRunProperty(lines, name) {
    var value = lines.find(function (line) { return line.runs.length; })?.runs[0].style[name];
    if (value == null) return null;
    return lines.every(function (line) {
      return line.runs.every(function (run) { return run.style[name] === value; });
    }) ? value : null;
  }
  Object.defineProperty(TextField.prototype, 'text', {
    enumerable: true, configurable: true,
    get: function () { return this._text || ''; },
    set: function (value) {
      if (this.styleSheet) { this.htmlText = value; return; }
      this._text = value == null ? '' : String(value);
      this._htmlText = this._text;
      this._htmlTextExplicit = false;
      this._htmlCondenseWhite = false;
      this._swoofHtmlLetterSpacing = null;
      this._swoofHtmlKerning = null;
      this._swoofAppliedTextColor = null;
      var next = avm1NewTextFormats.get(this);
      if (next) {
        this.defaultTextFormat = copyAvm1NewTextFormat(next);
        if (next.color != null) this.textColor = next.color;
      }
      textFieldColorRanges.delete(this);
      this.length = this._text.length;
    },
  });
  Object.defineProperty(TextField.prototype, 'htmlText', {
    enumerable: true, configurable: true,
    get: function () { return this._htmlText || ''; },
    set: function (value) {
      this._htmlText = value == null ? '' : String(value);
      this._htmlTextExplicit = true;
      this._htmlCondenseWhite = this.condenseWhite;
      this._swoofAppliedTextColor = null;
      textFieldColorRanges.delete(this);
      var lines = parseHtmlTextLines(this._htmlText, {}, null, this._htmlCondenseWhite);
      this._text = plainTextFromHtmlLines(lines);
      this._swoofHtmlLetterSpacing = uniformHtmlRunProperty(lines, 'letterSpacing');
      this._swoofHtmlKerning = uniformHtmlRunProperty(lines, 'kerning');
      this.length = this._text.length;
    },
  });
  TextField.prototype.appendText = function (s) {
    this.text = (this.text || '') + (s == null ? '' : String(s));
    this.length = this.text.length;
  };
  TextField.prototype.replaceText = function (begin, end, text) {
    var t = this.text || '';
    this.text = t.slice(0, begin | 0) + (text == null ? '' : String(text)) + t.slice(end | 0);
    this.length = this.text.length;
  };
  function setTextColorRange(field, start, end, color) {
    if (start >= end) return;
    var ranges = [];
    for (var range of textFieldColorRanges.get(field) || []) {
      if (range.end <= start || range.start >= end) ranges.push(range);
      else {
        if (range.start < start) ranges.push({ start: range.start, end: start, color: range.color });
        if (range.end > end) ranges.push({ start: end, end: range.end, color: range.color });
      }
    }
    ranges.push({ start: start, end: end, color: color });
    ranges.sort(function (a, b) { return a.start - b.start; });
    textFieldColorRanges.set(field, ranges);
  }
  TextField.prototype.setTextFormat = function (format, beginIndex, endIndex) {
    if (!format) return;
    var fromStart = beginIndex == null || beginIndex === -1 || beginIndex === 0;
    var throughEnd = endIndex == null || endIndex === -1 || endIndex === this.length;
    var wholeField = fromStart && throughEnd;
    if (!wholeField && !this._htmlTextExplicit && format instanceof TextFormat && format.color != null &&
        Object.keys(format).every(function (key) { return key === 'color' || format[key] == null; })) {
      var start = fromStart ? 0 : Math.max(0, beginIndex | 0);
      var end = throughEnd ? this.length : Math.min(this.length, endIndex | 0);
      setTextColorRange(this, start, end, format.color);
      return;
    }
    var authored = this._swoofAuthoredText || (this._swoofAvm1TextField && this._swoofCharacterId != null);
    if (wholeField && authored && format instanceof TextFormat) {
      var previous = this.defaultTextFormat;
      var merged = new TextFormat();
      for (var property of Object.keys(merged)) {
        merged[property] = format[property] ?? previous?.[property] ?? null;
      }
      this.defaultTextFormat = merged;
    } else this.defaultTextFormat = format;
    if (wholeField && format.color != null) {
      this._swoofAppliedTextColor = format.color;
      textFieldColorRanges.delete(this);
    }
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
    this.caretIndex = end;
    this._swoofSelectionPending = true;
    try {
      if (typeof globalThis !== 'undefined' && typeof globalThis.__swoof_applyTextSelection === 'function') {
        globalThis.__swoof_applyTextSelection(this);
      }
    } catch (_) {}
  };
  function TextLineMetrics(x, width, height, ascent, descent, leading) {
    this.x = +x || 0;
    this.width = +width || 0;
    this.height = +height || 0;
    this.ascent = +ascent || 0;
    this.descent = +descent || 0;
    this.leading = +leading || 0;
  }

  function textLineAt(layout, index) {
    var line = layout.lines[index | 0];
    if (!line) throw new RangeError('Line index is out of range.');
    return line;
  }

  TextField.prototype.getLineText = function (index) { return textLineAt(layoutTextField(this), index).text; };
  TextField.prototype.getLineLength = function (index) { return textLineAt(layoutTextField(this), index).text.length; };
  TextField.prototype.getLineOffset = function (index) { return textLineAt(layoutTextField(this), index).start; };
  TextField.prototype.getLineMetrics = function (index) {
    var layout = layoutTextField(this), line = textLineAt(layout, index);
    var bounds = authoredTextLocalBounds(this);
    return new TextLineMetrics((bounds?.x || 0) + line.x - textHorizontalScroll(this, layout), line.width, line.height,
      line.ascent, line.descent, line.leading);
  };
  TextField.prototype.getLineIndexOfChar = function (charIndex) {
    var index = charIndex | 0, lines = layoutTextField(this).lines;
    if (index < 0 || index >= this.length) return -1;
    return lines.findIndex(function (line) { return index < line.start + line.text.length; });
  };
  TextField.prototype.getLineIndexAtPoint = function (x, y) {
    var layout = layoutTextField(this);
    var bounds = authoredTextLocalBounds(this);
    x = Number(x) - (bounds?.x || 0);
    y = Number(y) - (bounds?.y || 0);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 ||
        x >= layout.width || y >= layout.height) return -1;
    var first = textFirstVisibleLine(this, layout);
    var absoluteY = y + layout.lines[first].y;
    for (var i = first + 1; i < layout.lines.length; i++) {
      if (absoluteY < layout.lines[i].y) return i - 1;
    }
    return layout.lines.length - 1;
  };

  TextField.prototype.getFirstCharInParagraph = function (charIndex) {
    return textParagraphAt(this, charIndex).paragraphStart;
  };
  TextField.prototype.getParagraphLength = function (charIndex) {
    var line = textParagraphAt(this, charIndex);
    return line.paragraphEnd - line.paragraphStart + ((charIndex | 0) === this.length ? 1 : 0);
  };

  function textParagraphAt(field, charIndex) {
    var index = charIndex | 0, lines = layoutTextField(field).lines;
    if (index < 0 || index > field.length) throw new RangeError('Character index is out of range.');
    if (index === field.length) return lines[lines.length - 1];
    return lines[field.getLineIndexOfChar(index)];
  }

  function textRunAdvance(run, index, ctx) {
    if (index <= 0) return 0;
    if (index >= run.text.length) return run.width;
    var addedSpacing = (run.justifiedSpacing || 0) * index;
    var glyphs = run.embeddedGlyphs || run.spacedGlyphs;
    if (glyphs) {
      var advance = glyphs.find(function (glyph) { return glyph.index === index; })?.x;
      return advance == null ? run.width : advance + addedSpacing;
    }
    ctx = ctx || getTextMeasurementContext();
    if (ctx) return measureTextRun(ctx, run.text.slice(0, index), run.style).width + addedSpacing;
    return run.width * Array.from(run.text.slice(0, index)).length / Array.from(run.text).length;
  }

  TextField.prototype.getCharBoundaries = function (charIndex) {
    var index = charIndex | 0, lineIndex = this.getLineIndexOfChar(index);
    var layout = layoutTextField(this), first = textFirstVisibleLine(this, layout);
    if (lineIndex < first) return null;
    var line = layout.lines[lineIndex], y = line.y - layout.lines[first].y;
    if (layout.height > 0 && y >= layout.height) return null;
    var x = line.x - textHorizontalScroll(this, layout);
    for (var run of line.runs) {
      var start = index - run.start;
      if (start >= 0 && start < run.text.length) {
        if (start > 0 && run.text.codePointAt(start - 1) > 0xffff) start--;
        var end = start + (run.text.codePointAt(start) > 0xffff ? 2 : 1);
        var advance = textRunAdvance(run, start);
        var bounds = authoredTextLocalBounds(this);
        return new Rectangle((bounds?.x || 0) + x + advance, (bounds?.y || 0) + y + line.ascent - run.ascent,
          textRunAdvance(run, end) - advance, run.ascent + run.descent);
      }
      x += run.width;
    }
    return null;
  };

  TextField.prototype.getCharIndexAtPoint = function (x, y) {
    x = Number(x); y = Number(y);
    var lineIndex = this.getLineIndexAtPoint(x, y);
    if (lineIndex < 0) return -1;
    var layout = layoutTextField(this), first = textFirstVisibleLine(this, layout);
    var line = layout.lines[lineIndex], lineY = line.y - layout.lines[first].y;
    var bounds = authoredTextLocalBounds(this);
    x -= (bounds?.x || 0) + line.x - textHorizontalScroll(this, layout);
    y -= bounds?.y || 0;
    if (x < 0) return -1;
    for (var run of line.runs) {
      if (x < run.width) {
        var runY = lineY + line.ascent - run.ascent;
        if (y < runY || y >= runY + run.ascent + run.descent) return -1;
        for (var index = 0; index < run.text.length;) {
          var end = index + (run.text.codePointAt(index) > 0xffff ? 2 : 1);
          if (x < textRunAdvance(run, end)) return run.start + index;
          index = end;
        }
        return -1;
      }
      x -= run.width;
    }
    return -1;
  };

  Object.defineProperties(TextField.prototype, {
    numLines: { get: function () { return layoutTextField(this).lines.length; } },
    textWidth: { get: function () { return layoutTextField(this).textWidth; } },
    textHeight: { get: function () { return layoutTextField(this).textHeight; } },
    scrollH: {
      enumerable: true,
      get: function () {
        var viewport = nativeTextHorizontalViewport(this);
        return viewport ? textHorizontalScroll(this, viewport) : this._scrollH;
      },
      set: function (value) { this._scrollH = value; },
    },
    maxScrollH: { get: function () { return nativeTextHorizontalViewport(this)?.maxScrollH ?? layoutTextField(this).maxScrollH; } },
    maxScrollV: { get: function () { return nativeTextVerticalViewport(this)?.maxScrollV ?? layoutTextField(this).maxScrollV; } },
    bottomScrollV: { get: function () {
      var viewport = nativeTextVerticalViewport(this);
      if (viewport?.lineCount != null) {
        var first = textFirstVisibleLine(this, viewport);
        var top = this._swoofOverlayElement.scrollTop;
        // A newer script row is effective before its native pixel offset is painted.
        if (first + 1 !== viewport.requested) top = first ? viewport.paddingTop + first * viewport.lineHeight : 0;
        if (Number.isFinite(top)) {
          top = Math.max(0, Math.min(viewport.maxTop, top));
          var visibleRows = (top + viewport.clientHeight - viewport.paddingTop) / viewport.lineHeight;
          return Math.max(1, Math.min(viewport.lineCount, Math.ceil(visibleRows - 1e-9)));
        }
      }
      var layout = layoutTextField(this), bottom = textFirstVisibleLine(this, layout);
      var end = layout.lines[bottom].y + layout.height;
      while (bottom + 1 < layout.lines.length &&
             (!layout.height || layout.lines[bottom + 1].y < end)) bottom++;
      return bottom + 1;
    } },
  });

  function LoaderInfo(value) {
    if (!new.target) {
      if (value == null || value instanceof LoaderInfo) return value == null ? null : value;
      throw new TypeError('Cannot coerce value to LoaderInfo');
    }
    EventDispatcher.call(this);
    this.bytesLoaded = 0;
    this.bytesTotal = 0;
    this.bytes = new ByteArray();
    this.url = (global.location && global.location.href) || 'http://localhost/swoof.swf';
    this.loaderURL = this.url;
    this.parameters = {};
    this.contentType = 'application/x-shockwave-flash';
    this.swfVersion = 9;
    this.width = 0;
    this.height = 0;
    this.frameRate = 30;
    this.content = null;
    this.loader = null;
    this.sharedEvents = new EventDispatcher();
    this.applicationDomain = null;
  }
  LoaderInfo.prototype = Object.create(EventDispatcher.prototype);
  LoaderInfo.prototype.constructor = LoaderInfo;
  LoaderInfo.prototype._configureRootLoad = function (metadata) {
    this.width = metadata.width;
    this.height = metadata.height;
    this.frameRate = metadata.frameRate;
    this.swfVersion = metadata.swfVersion || 9;
    // Standalone bundles have metadata but do not carry the full source SWF.
    this.bytes.clear();
    this.bytes.writeUTFBytes('FWS');
    this.bytes.writeByte(this.swfVersion);
    this.bytesTotal = metadata.bytesTotal || 8;
    for (var i = 0; i < 4; i++) this.bytes.writeByte(this.bytesTotal >>> (8 * i));
    this.bytes.position = 0;
    this.bytesLoaded = 0;
    this.applicationDomain = ApplicationDomain.currentDomain;
  };
  LoaderInfo.prototype._completeRootLoad = function (content) {
    if (this._rootLoadComplete) return;
    this._rootLoadComplete = true;
    this.content = content || null;
    this.bytesLoaded = this.bytesTotal;
    this.dispatchEvent(new ProgressEvent(ProgressEvent.PROGRESS, false, false, this.bytesLoaded, this.bytesTotal));
    this.dispatchEvent(new Event(Event.INIT));
    this.dispatchEvent(new Event(Event.COMPLETE));
  };

  var embeddedSwfs = new Map();
  var companionSwfs = new Map();
  var compiledSwfEntries = new WeakSet();
  var compiledSwfByteArrays = new WeakMap();

  function isSwfBytes(bytes) {
    return bytes && bytes.length >= 8 &&
      (bytes[0] === 0x46 || bytes[0] === 0x43 || bytes[0] === 0x5a) &&
      bytes[1] === 0x57 && bytes[2] === 0x53;
  }

  function embeddedSwfEntry(bytes) {
    var candidates = embeddedSwfs.get(bytes.length) || [];
    return candidates.find(function (entry) {
      return entry.getBytes().every(function (value, index) { return bytes[index] === value; });
    });
  }

  function addEmbeddedSwfEntry(entry) {
    var candidates = embeddedSwfs.get(entry.length);
    if (!candidates) embeddedSwfs.set(entry.length, candidates = []);
    candidates.push(entry);
    return entry;
  }

  function registerCompiledSwf(base64, length, version, factory) {
    var decoded = null;
    var entry = {
      length: length, version: version, factory: factory,
      getBytes: function () {
        if (base64 == null) throw new Error('This export omits original embedded SWF bytes');
        if (!decoded) decoded = decodeBase64Bytes(base64);
        return decoded;
      },
    };
    if (base64 != null) addEmbeddedSwfEntry(entry);
    compiledSwfEntries.add(entry);
    return entry;
  }

  function registerEmbeddedSwf(bytes, factory) {
    if (!(bytes instanceof Uint8Array) || !isSwfBytes(bytes) || typeof factory !== 'function') {
      throw new TypeError('An embedded SWF requires SWF bytes and a compiled factory');
    }
    if (embeddedSwfEntry(bytes)) return;
    var ownedBytes = bytes.slice();
    addEmbeddedSwfEntry({
      length: ownedBytes.length, version: ownedBytes[3], factory: factory,
      getBytes: function () { return ownedBytes; },
    });
  }

  function companionBaseUrl() {
    return (global.location && global.location.href) || (global.document && global.document.baseURI) || 'http://localhost/swoof.swf';
  }

  function companionUrlKey(url) {
    var key = new URL(url.href);
    key.hash = key.search = '';
    // Canonicalize percent escapes without turning encoded path separators into slashes.
    key.pathname = key.pathname.split('/').map(function (part) {
      return encodeURIComponent(decodeURIComponent(part));
    }).join('/');
    return key.href;
  }

  function registerCompanionSwf(path, entry) {
    var url = new URL(path, companionBaseUrl());
    companionSwfs.set(companionUrlKey(url), entry);
  }

  function paintUnavailableCompanion(ctx, canvas, progress) {
    if (!ctx) return;
    var hop = Math.pow(Math.sin(Math.PI * progress), 2);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(37, 44, 54, 0.76)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.translate(14, 10 - 1.7 * hop);
    ctx.rotate(0.18 * hop * Math.sin(2 * Math.PI * progress));
    ctx.translate(-14, -10);
    ctx.strokeStyle = 'rgba(225, 233, 244, 0.88)';
    ctx.lineWidth = 1;
    ctx.strokeRect(5.5, 4.5, 17, 11);
    ctx.beginPath();
    ctx.moveTo(9.5, 4.5);
    ctx.lineTo(9.5, 15.5);
    ctx.moveTo(18.5, 4.5);
    ctx.lineTo(18.5, 15.5);
    ctx.moveTo(5.5, 10);
    ctx.lineTo(9.5, 10);
    ctx.moveTo(18.5, 10);
    ctx.lineTo(22.5, 10);
    ctx.stroke();

    var wink = Math.max(0, 1 - Math.abs(progress - 0.42) * 14);
    ctx.globalAlpha = Math.min(1, Math.max(0, (0.79 - progress) * 5));
    ctx.fillStyle = '#e1e9f4';
    ctx.fillRect(11, 8, 1.5, 2);
    ctx.fillRect(15.5 - 0.25 * wink, 8 + 0.65 * wink, 1.5 + 0.5 * wink, 2 - 1.25 * wink);
    ctx.beginPath();
    ctx.moveTo(12, 11.5);
    ctx.quadraticCurveTo(14, 14.5, 16, 11.5);
    ctx.stroke();

    var slash = Math.max(0, (progress - 0.66) / 0.34);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(8, 17);
    ctx.lineTo(8 + 12 * slash, 17 - 14 * slash);
    ctx.stroke();
    ctx.restore();
  }

  var unavailableCompanionSwf = {
    length: 0,
    version: 8,
    factory: function (environment) {
      var canvas = global.document.createElement('canvas');
      canvas.width = 28;
      canvas.height = 20;
      var ctx = canvas.getContext('2d');
      var frameRate = 24;
      var elapsed = 0;

      var clip = new MovieClip();
      clip.totalFrames = clip.framesLoaded = 2;
      clip.mouseEnabled = false;
      clip.width = environment.loaderInfo.width = canvas.width;
      clip.height = environment.loaderInfo.height = canvas.height;
      environment.loaderInfo.frameRate = frameRate;
      clip._swoofTimelineCanvas = canvas;
      function advance(rate) {
        if (!clip._playing) return;
        elapsed += 1 / rate;
        if (elapsed >= 1 - 1e-9) {
          paintUnavailableCompanion(ctx, canvas, 1);
          clip.gotoAndStop(2);
        } else {
          paintUnavailableCompanion(ctx, canvas, elapsed);
        }
      }
      clip._swoofTimeline = {
        get frame() { return clip.currentFrame - 1; },
        tick: function () { advance(frameRate); },
      };
      clip.addEventListener(Event.ENTER_FRAME, function () {
        if (!stageSingleton.contains(clip)) return;
        advance(clip.stage?.frameRate > 0 ? clip.stage.frameRate : frameRate);
      });
      paintUnavailableCompanion(ctx, canvas, 0);
      return clip;
    },
  };

  function stopLoadedMovie(content) {
    if (!content) return;
    if (content instanceof Loader) content.close();
    if (content._listeners) delete content._listeners[Event.ENTER_FRAME];
    unregisterEnterFrameReceiver(content);
    if (typeof content._swoofStopMovieTimers === 'function') content._swoofStopMovieTimers();
    if (typeof content._swoofStopTimelineAudio === 'function') content._swoofStopTimelineAudio();
    var children = content._children ? content._children.slice() : [];
    for (var i = 0; i < children.length; i++) stopLoadedMovie(children[i]);
  }

  function Loader() {
    DisplayObjectContainer.call(this);
    this.content = null;
    this.contentLoaderInfo = new LoaderInfo();
    this.contentLoaderInfo.loader = this;
    this._loadGeneration = 0;
  }
  var movieLoaderOwners = new WeakMap();
  function createMovieLoader(info, applicationDomain) {
    // A LoaderInfo belongs to the loading Loader and can describe a different
    // movie later. Keep the original origin and domain for the authored class.
    var owner = { url: info.url || info.loaderURL, applicationDomain: applicationDomain };
    function MovieLoader() {
      Loader.call(this);
      movieLoaderOwners.set(this, owner);
    }
    MovieLoader.prototype = Object.create(Loader.prototype, { constructor: { value: MovieLoader } });
    Object.defineProperty(MovieLoader, Symbol.hasInstance, { value: function (value) {
      return Function.prototype[Symbol.hasInstance].call(this === MovieLoader ? Loader : this, value);
    } });
    MovieLoader.__swoofQualifiedName = 'flash.display.Loader';
    return MovieLoader;
  }
  function loaderOwnerInfo(loader) {
    var scoped = movieLoaderOwners.get(loader);
    if (scoped) return scoped;
    var root = loader.root;
    return root && root.loaderInfo;
  }
  Loader.prototype = Object.create(DisplayObjectContainer.prototype);
  Loader.prototype.constructor = Loader;
  Loader.prototype.load = function (request, context) {
    var self = this;
    var info = this.contentLoaderInfo;
    this.close();
    var generation = this._loadGeneration;
    var requestedUrl = request && request.url || '';
    var parentInfo = loaderOwnerInfo(this);
    var resolvedUrl, urlKey, entry;
    if (requestedUrl) {
      try {
        resolvedUrl = new URL(String(requestedUrl), parentInfo && parentInfo.url || companionBaseUrl());
        urlKey = companionUrlKey(resolvedUrl);
        entry = companionSwfs.get(urlKey);
      } catch (_) {}
    }
    if (resolvedUrl && (entry || /\.swf$/i.test(urlKey || resolvedUrl.pathname))) {
      var isGet = !request.method || String(request.method).toUpperCase() === 'GET';
      var selected = entry ? (isGet ? entry : null) : unavailableCompanionSwf;
      this._loadEmbeddedSwf(selected, selected?.length || 0, selected?.version || 0, context,
        generation, resolvedUrl, 'Compiled companion SWFs require a GET request');
      return;
    }
    var scoped = movieLoaderOwners.has(this);
    info.url = scoped && resolvedUrl ? resolvedUrl.href : requestedUrl;
    if (scoped && parentInfo.url) info.loaderURL = parentInfo.url;
    try { info.dispatchEvent(new Event(Event.OPEN)); } catch (_) {}
    if (this._loadGeneration !== generation) return;
    if (typeof Image === 'undefined' || !info.url) {
      setTimeout(function () { self._loadError('Loader requires an image or compiled companion SWF URL', generation); }, 0);
      return;
    }
    var url = String(info.url);
    var policy = context && context.checkPolicyFile && Security._checkPolicyFiles(url);
    function startImageLoad() {
      if (self._loadGeneration === generation) self._loadImage(url, null, 'Unable to load image', generation);
    }
    if (policy) policy.then(startImageLoad);
    else startImageLoad();
  };
  Loader.prototype.loadBytes = function (bytes, context) {
    this.close();
    var generation = this._loadGeneration;
    var compiled = compiledSwfByteArrays.get(bytes);
    if (compiled) {
      this._loadEmbeddedSwf(compiled, compiled.length, compiled.version, context, generation);
      return;
    }
    var raw = bytes && typeof bytes._getU8 === 'function' ? bytes._getU8()
      : bytes instanceof Uint8Array ? bytes : null;
    if (isSwfBytes(raw)) {
      this._loadEmbeddedSwf(embeddedSwfEntry(raw), raw.length, raw[3], context, generation);
      return;
    }
    var self = this;
    if (!raw || typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
      setTimeout(function () { self._loadError('Unsupported Loader bytes', generation); }, 0);
      return;
    }
    var type = raw[0] === 0xff && raw[1] === 0xd8 ? 'image/jpeg'
      : raw[0] === 0x89 && raw[1] === 0x50 ? 'image/png'
        : raw[0] === 0x47 && raw[1] === 0x49 ? 'image/gif' : 'application/octet-stream';
    this.contentLoaderInfo.url = '';
    try { this.contentLoaderInfo.dispatchEvent(new Event(Event.OPEN)); } catch (_) {}
    if (this._loadGeneration !== generation) return;
    if (type === 'application/octet-stream' || typeof Image === 'undefined') {
      setTimeout(function () { self._loadError('Unsupported image bytes', generation); }, 0);
      return;
    }
    var url = URL.createObjectURL(new Blob([raw], { type: type }));
    this._loadImage(url, url, 'Unable to decode image bytes', generation);
  };
  Loader.prototype._loadError = function (message, generation) {
    if (this._loadGeneration !== generation) return;
    try { this.contentLoaderInfo.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, message)); } catch (_) {}
  };
  Loader.prototype._loadEmbeddedSwf = function (entry, length, version, context, generation, url, missingMessage) {
    var self = this;
    var info = this.contentLoaderInfo;
    if (context && context.allowCodeImport === false && (!url || context.securityDomain != null)) {
      var error = new Error('LoaderContext.allowCodeImport prohibits importing SWF code');
      error.name = 'SecurityError';
      throw error;
    }
    var applicationDomain = context && context.applicationDomain;
    if (applicationDomain != null && !(applicationDomain instanceof ApplicationDomain)) {
      throw new TypeError('LoaderContext.applicationDomain must be an ApplicationDomain');
    }
    var parentInfo = loaderOwnerInfo(this);
    applicationDomain = applicationDomain || new ApplicationDomain(parentInfo && parentInfo.applicationDomain);
    this._clearContent();
    if (this._loadGeneration !== generation) return;
    info.url = url ? url.href : '';
    info.loaderURL = parentInfo && (parentInfo.url || parentInfo.loaderURL) || info.loaderURL;
    info.applicationDomain = applicationDomain;
    info.parameters = context && context.parameters || (url ? Object.fromEntries(url.searchParams) : {});
    info.bytesLoaded = 0;
    info.bytesTotal = length;
    if (url) {
      info.width = info.height = 0;
      info.frameRate = 0;
    }
    info.contentType = 'application/x-shockwave-flash';
    info.swfVersion = version;
    info.bytes = length ? new ByteArray(entry) : new ByteArray();
    if (length && entry && !compiledSwfEntries.has(entry)) {
      info.bytes.writeBytes(entry.getBytes());
      info.bytes.position = 0;
    }
    try { info.dispatchEvent(new Event(Event.OPEN)); } catch (_) {}
    Promise.resolve().then(function () {
      if (self._loadGeneration !== generation) return;
      if (!entry) throw new Error(missingMessage || 'No compiled embedded SWF matches the supplied bytes');
      return entry.factory({
        applicationDomain: applicationDomain, loader: self, loaderInfo: info,
        registerPendingStop: function (stop) {
          if (self._loadGeneration === generation) self._pendingEmbeddedStop = stop;
          else stop();
        },
      });
    }).then(function (content) {
      if (self._loadGeneration !== generation) {
        if (content && !content.parent) stopLoadedMovie(content);
        return;
      }
      if (!(content instanceof DisplayObject) || content === self || content.parent) {
        throw new TypeError('An embedded SWF factory must return a detached DisplayObject');
      }
      self._pendingEmbeddedStop = null;
      info.bytesLoaded = info.bytesTotal;
      if (url) {
        try { info.dispatchEvent(new ProgressEvent(ProgressEvent.PROGRESS, false, false, info.bytesLoaded, info.bytesTotal)); } catch (_) {}
        if (self._loadGeneration !== generation) { stopLoadedMovie(content); return; }
      }
      content.root = content;
      self._attachLoadedContent(content, generation);
    }).catch(function (error) {
      if (self._loadGeneration === generation) self._stopPendingEmbeddedMovie();
      self._loadError(error && error.message || 'Unable to load embedded SWF', generation);
    });
  };
  Loader.prototype._loadImage = function (url, objectURL, errorMessage, generation) {
    var image = new Image(), self = this;
    this._pendingImage = image;
    this._pendingImageURL = objectURL;
    image.onload = function () {
      if (self._loadGeneration !== generation) return;
      self._clearPendingImage();
      self._finishImageLoad(image, generation);
    };
    image.onerror = function () {
      if (self._loadGeneration !== generation) return;
      self._clearPendingImage();
      self._loadError(errorMessage, generation);
    };
    image.src = url;
  };
  function bitmapDataFromImage(image) {
    var bitmapData = Object.create(BitmapData.prototype);
    bitmapData.width = image.naturalWidth || image.width || 0;
    bitmapData.height = image.naturalHeight || image.height || 0;
    bitmapData.transparent = true;
    bitmapData.rect = new Rectangle(0, 0, bitmapData.width, bitmapData.height);
    bitmapData._canvas = null; bitmapData._ctx = null; bitmapData._img = image;
    return bitmapData;
  }

  Loader.prototype._finishImageLoad = function (image, generation) {
    var bitmapData = bitmapDataFromImage(image);
    this._clearContent();
    if (this._loadGeneration !== generation) return;
    this.contentLoaderInfo.applicationDomain = null;
    this._attachLoadedContent(new Bitmap(bitmapData), generation);
  };
  Loader.prototype._attachLoadedContent = function (content, generation) {
    content.loaderInfo = this.contentLoaderInfo;
    this.content = this.contentLoaderInfo.content = content;
    this.addChild(content);
    if (this._loadGeneration !== generation) return;
    try { this.contentLoaderInfo.dispatchEvent(new Event(Event.INIT)); } catch (_) {}
    if (this._loadGeneration !== generation) return;
    try { this.contentLoaderInfo.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
    if (this._loadGeneration !== generation) return;
    try { this.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
  };
  Loader.prototype._clearContent = function () {
    this.content = null;
    this.contentLoaderInfo.content = null;
    var children = this._children.slice();
    for (var i = children.length - 1; i >= 0; i--) this.removeChild(children[i]);
  };
  Loader.prototype.unload = function () {
    this.close();
    this._clearContent();
  };
  Loader.prototype.unloadAndStop = function (gc) {
    var content = this.content;
    var generation = this._loadGeneration;
    stopLoadedMovie(content);
    if (content && content.stop) { try { content.stop(); } catch (_) {} }
    if (this._loadGeneration === generation) this.unload();
  };
  Loader.prototype._clearPendingImage = function () {
    if (this._pendingImage) { this._pendingImage.onload = this._pendingImage.onerror = null; this._pendingImage = null; }
    if (this._pendingImageURL) {
      URL.revokeObjectURL(this._pendingImageURL);
      this._pendingImageURL = null;
    }
  };
  Loader.prototype.close = function () {
    this._loadGeneration++;
    this._clearPendingImage();
    this._stopPendingEmbeddedMovie();
  };
  Loader.prototype._stopPendingEmbeddedMovie = function () {
    var stop = this._pendingEmbeddedStop;
    this._pendingEmbeddedStop = null;
    if (stop) stop();
  };

  function FrameLabel(name, frame) {
    EventDispatcher.call(this);
    Object.defineProperties(this, {
      name: { value: name == null ? null : String(name), enumerable: true },
      frame: { value: frame | 0, enumerable: true },
    });
  }
  FrameLabel.prototype = Object.create(EventDispatcher.prototype);
  FrameLabel.prototype.constructor = FrameLabel;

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
  function _hostTimeline(clip) {
    if (clip && clip._swoofTimeline) return clip._swoofTimeline;
    try {
      return (typeof global !== 'undefined' && global.__swoof && global.__swoof.timeline) || null;
    } catch (_) { return null; }
  }
  MovieClip.prototype.play = function () {
    this._playing = true;
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline(this);
      if (tl && tl.play) tl.play();
    } else if (this._swoofLocalTimeline) this._swoofLocalTimeline.play();
  };
  MovieClip.prototype.stop = function () {
    this._playing = false;
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline(this);
      if (tl && tl.stop) tl.stop();
    } else if (this._swoofLocalTimeline) this._swoofLocalTimeline.stop();
  };
  MovieClip.prototype.gotoAndPlay = function (f, scene, sceneBias) {
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline(this);
      if (scene == null && sceneBias == null && typeof f === 'number' && this.currentScene) scene = this.currentScene.name;
      if (tl && tl.gotoAndPlay) { tl.gotoAndPlay(f, scene, sceneBias); return; }
    } else if (this._swoofLocalTimeline) {
      this._swoofLocalTimeline.gotoAndPlay(f);
      return;
    }
    if (typeof f === 'number') this.currentFrame = f | 0;
    this._playing = true;
  };
  MovieClip.prototype.gotoAndStop = function (f, scene, sceneBias) {
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline(this);
      if (scene == null && sceneBias == null && typeof f === 'number' && this.currentScene) scene = this.currentScene.name;
      if (tl && tl.gotoAndStop) { tl.gotoAndStop(f, scene, sceneBias); return; }
    } else if (this._swoofLocalTimeline) {
      this._swoofLocalTimeline.gotoAndStop(f);
      return;
    }
    if (typeof f === 'number') this.currentFrame = f | 0;
    this._playing = false;
  };
  MovieClip.prototype.nextFrame = function () {
    var tl = this._swoofHostTimeline ? _hostTimeline(this) : this._swoofLocalTimeline;
    if (tl && tl.nextFrame) tl.nextFrame();
    else if (this.currentFrame < this.totalFrames) this.gotoAndStop(this.currentFrame + 1);
  };
  MovieClip.prototype.prevFrame = function () {
    var tl = this._swoofHostTimeline ? _hostTimeline(this) : this._swoofLocalTimeline;
    if (tl && tl.prevFrame) tl.prevFrame();
    else if (this.currentFrame > 1) this.gotoAndStop(this.currentFrame - 1);
  };
  MovieClip.prototype.nextScene = function () {
    var tl = _hostTimeline(this); if (this._swoofHostTimeline && tl && tl.nextScene) tl.nextScene();
  };
  MovieClip.prototype.prevScene = function () {
    var tl = _hostTimeline(this); if (this._swoofHostTimeline && tl && tl.prevScene) tl.prevScene();
  };
  MovieClip.prototype.getBytesLoaded = function () {
    var info = this.loaderInfo;
    return info ? info.bytesLoaded : 0;
  };
  MovieClip.prototype.getBytesTotal = function () {
    var info = this.loaderInfo;
    return info ? info.bytesTotal : 0;
  };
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
    this.tabEnabled = true;
    this.upState = null;
    this.overState = null;
    this.downState = null;
    this.hitTestState = null;
  }
  SimpleButton.prototype = Object.create(InteractiveObject.prototype);
  SimpleButton.prototype.constructor = SimpleButton;
  Object.defineProperty(SimpleButton.prototype, 'useHandCursor', cursorFlag('_useHandCursor', true));
  SimpleButton.prototype.hitTestPoint = function (x, y, shapeFlag) {
    if (!pointPassesScrollRects(this, x, y)) return false;
    var target = this.hitTestState || this.upState;
    if (!target) return DisplayObject.prototype.hitTestPoint.call(this, x, y, shapeFlag);
    var p = this.globalToLocal(new Point(x, y));
    var bounds = target.graphics && target.graphics.getBounds ? target.graphics.getBounds() : null;
    if (bounds && !(p.x >= bounds.x && p.y >= bounds.y && p.x <= bounds.x + bounds.width && p.y <= bounds.y + bounds.height)) return false;
    if (!bounds) {
      var width = +this.width || +target.width || 0, height = +this.height || +target.height || 0;
      if (!(p.x >= 0 && p.y >= 0 && p.x < width && p.y < height)) return false;
    }
    if (shapeFlag && target.graphics && target.graphics.containsPoint && typeof document !== 'undefined' && typeof Path2D !== 'undefined') {
      return target.graphics.containsPoint(p.x, p.y);
    }
    return true;
  };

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
      this._ctx = this._canvas.getContext('2d', { willReadFrequently: true });
      this._img = this._canvas;
      if (fillColor != null) this.fillRect(this.rect, fillColor >>> 0);
    }
  }
  BitmapData.prototype._ensure = function () {
    if (this._ctx) return true;
    if (!this.width || !this.height || typeof document === 'undefined') return false;
    var backing = this._img;
    this._canvas = document.createElement('canvas');
    this._canvas.width = this.width;
    this._canvas.height = this.height;
    this._ctx = this._canvas.getContext('2d', { willReadFrequently: true });
    if (!this._ctx) return false;
    if (backing) this._ctx.drawImage(backing, 0, 0);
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
    this._disposed = true;
    this._lockedDisplayImage = null;
    this._ctx = null;
    this._canvas = null;
    this._img = null;
    this.width = 0;
    this.height = 0;
  };
  function bitmapDisplayImage(data) {
    return data && (data._lockedDisplayImage || data._canvas || data._img);
  }
  BitmapData.prototype._getDisplayImage = function () {
    return bitmapDisplayImage(this);
  };
  BitmapData.prototype.lock = function () {
    if (this._lockedDisplayImage || this._disposed || !this.width || !this.height) return;
    var snapshot = makeEffectCanvas(this);
    var context = snapshot?.getContext('2d');
    if (!context) return;
    var source = this._canvas || this._img;
    try {
      if (source) context.drawImage(source, 0, 0);
      this._lockedDisplayImage = snapshot;
    } catch (_) {}
  };
  BitmapData.prototype.unlock = function (changeRect) {
    // changeRect is a dirty repaint hint. The Canvas renderer repaints the
    // whole display list, so release the shared snapshot on every unlock.
    this._lockedDisplayImage = null;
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
  BitmapData.prototype.floodFill = function (x, y, color) {
    x |= 0; y |= 0;
    var width = this.width, height = this.height, transparent = this.transparent;
    if (x < 0 || y < 0 || x >= width || y >= height || !this._ensure()) return;
    var alpha = transparent ? color >>> 24 : 255;
    var red = alpha ? (color >>> 16) & 255 : 0;
    var green = alpha ? (color >>> 8) & 255 : 0;
    var blue = alpha ? color & 255 : 0;
    try {
      var image = this._ctx.getImageData(0, 0, width, height);
      var pixels = image.data, seed = (y * width + x) * 4;
      var oldRed = pixels[seed], oldGreen = pixels[seed + 1], oldBlue = pixels[seed + 2];
      var oldAlpha = transparent ? pixels[seed + 3] : 255;
      if (red === oldRed && green === oldGreen && blue === oldBlue && alpha === oldAlpha) return;
      var pending = [];
      var minX = x, maxX = x, minY = y, maxY = y;
      function matches(index) {
        return pixels[index] === oldRed && pixels[index + 1] === oldGreen && pixels[index + 2] === oldBlue &&
          (!transparent || pixels[index + 3] === oldAlpha);
      }
      function fillSpan(col, row) {
        var start = col, end = col, offset = row * width * 4;
        while (start > 0 && matches(offset + (start - 1) * 4)) start--;
        while (end + 1 < width && matches(offset + (end + 1) * 4)) end++;
        for (var p = offset + start * 4; p <= offset + end * 4; p += 4) {
          pixels[p] = red; pixels[p + 1] = green; pixels[p + 2] = blue; pixels[p + 3] = alpha;
        }
        minX = Math.min(minX, start); maxX = Math.max(maxX, end);
        minY = Math.min(minY, row); maxY = Math.max(maxY, row);
        pending.push(start, end, row);
        return end + 1;
      }
      fillSpan(x, y);
      while (pending.length) {
        var row = pending.pop(), end = pending.pop(), start = pending.pop();
        for (var dy = -1; dy <= 1; dy += 2) {
          var neighbor = row + dy;
          if (neighbor < 0 || neighbor >= height) continue;
          var offset = neighbor * width * 4;
          for (var col = start; col <= end;) {
            col = matches(offset + col * 4) ? fillSpan(col, neighbor) : col + 1;
          }
        }
      }
      this._ctx.putImageData(image, 0, 0, minX, minY, maxX - minX + 1, maxY - minY + 1);
    } catch (_) {}
  };
  BitmapData.prototype.compare = function (other) {
    if (!(other instanceof BitmapData)) throw new TypeError('Expected a BitmapData to compare');
    if (this._disposed || other._disposed) {
      var error = new Error('Invalid BitmapData');
      error.name = 'ArgumentError';
      error.errorID = 2015;
      throw error;
    }
    var width = this.width, height = this.height;
    if (width !== other.width) return -3;
    if (height !== other.height) return -4;
    if (this === other || !width || !height) return 0;
    if (!this._ensure() || !other._ensure()) throw new Error('BitmapData pixels are unavailable');

    // Bound each readback to about one MiB when the stride permits it.
    // Equal images need no result canvas, and untouched stripes start clear.
    var rows = Math.max(1, Math.floor(262144 / width));
    var result = null;
    for (var y = 0; y < height; y += rows) {
      var count = Math.min(rows, height - y);
      var image = this._ctx.getImageData(0, y, width, count);
      var pixels = image.data, right = other._ctx.getImageData(0, y, width, count).data;
      var changed = false;
      for (var i = 0; i < pixels.length; i += 4) {
        var r = (pixels[i] - right[i]) & 255;
        var g = (pixels[i + 1] - right[i + 1]) & 255;
        var b = (pixels[i + 2] - right[i + 2]) & 255;
        var a = ((this.transparent ? pixels[i + 3] : 255) - (other.transparent ? right[i + 3] : 255)) & 255;
        var rgbChanged = !!(r || g || b);
        if (rgbChanged || a) changed = true;
        pixels[i] = rgbChanged ? r : a ? 255 : 0;
        pixels[i + 1] = rgbChanged ? g : pixels[i];
        pixels[i + 2] = rgbChanged ? b : pixels[i];
        pixels[i + 3] = rgbChanged ? 255 : a;
      }
      if (!changed) continue;
      if (!result) {
        result = new BitmapData(width, height, true);
        if (!result._ensure()) throw new Error('BitmapData result pixels are unavailable');
      }
      result._ctx.putImageData(image, 0, y);
    }
    return result || 0;
  };
  BitmapData.prototype.pixelDissolve = function (source, sourceRect, destPoint, randomSeed, numPixels, fillColor) {
    if (!(source instanceof BitmapData) || !sourceRect || !destPoint) {
      throw new TypeError('Expected a source bitmap, source rectangle and destination point');
    }
    numPixels |= 0;
    if (numPixels < 0) throw new TypeError('numPixels must be nonnegative');
    var fill = source === this;
    var sx = sourceRect.x | 0, sy = sourceRect.y | 0;
    var dx = fill ? sx : destPoint.x | 0, dy = fill ? sy : destPoint.y | 0;
    var left = Math.max(0, -sx, -dx), top = Math.max(0, -sy, -dy);
    var width = Math.min(sourceRect.width | 0, source.width - sx, this.width - dx) - left;
    var height = Math.min(sourceRect.height | 0, source.height - sy, this.height - dy) - top;
    if (width <= 0 || height <= 0 || !this._ensure() || !source._ensure()) return 0;

    var length = width * height;
    // The reference uses an even-bit power-of-two permutation. Advance the
    // raw cursor until it hits the rectangle, leaving zero for the origin.
    var half = 2 ** Math.max(1, Math.ceil(Math.log2(length) / 2));
    var period = half * half;
    var cursor = (randomSeed | 0) % period;
    var steps = Math.min(numPixels, length);
    var transparent = this.transparent, sourceAlpha = source.transparent;
    var a = transparent ? fillColor >>> 24 : 255;
    var r = a ? (fillColor >>> 16) & 255 : 0;
    var g = a ? (fillColor >>> 8) & 255 : 0;
    var b = a ? fillColor & 255 : 0;
    try {
      var readWidth = steps ? width : 1, readHeight = steps ? height : 1;
      var destination = this._ctx.getImageData(dx + left, dy + top, readWidth, readHeight);
      var pixels = destination.data;
      var original = fill ? null : source._ctx.getImageData(sx + left, sy + top, readWidth, readHeight).data;
      function replace(index) {
        var p = index * 4;
        pixels[p] = fill ? r : original[p];
        pixels[p + 1] = fill ? g : original[p + 1];
        pixels[p + 2] = fill ? b : original[p + 2];
        pixels[p + 3] = fill ? a : transparent && sourceAlpha ? original[p + 3] : 255;
      }
      replace(0);
      if (length > 1) {
        for (var step = 0; step < steps; step++) {
          var index;
          do {
            cursor = (cursor + 1 + period) % period;
            var low = cursor % half, high = Math.floor(cursor / half);
            index = (high ^ ((low * low + 1) % half)) * half + low;
          } while (!index || index >= length);
          replace(index);
        }
      }
      this._ctx.putImageData(destination, dx + left, dy + top);
    } catch (_) {}
    return cursor | 0;
  };
  function bitmapShadowPlan(filter) {
    if (filter instanceof GlowFilter) return effectShadowPlan(filter, 'glow');
    if (filter instanceof DropShadowFilter) return effectShadowPlan(filter, 'shadow');
    return null;
  }

  function bitmapContourPlan(filter) {
    if (filter instanceof BevelFilter) return effectContourPlan(filter, 'bevel');
    if (filter instanceof GradientBevelFilter) return effectContourPlan(filter, 'gradientBevel');
    if (filter instanceof GradientGlowFilter) return effectContourPlan(filter, 'gradientGlow');
    return null;
  }

  function bitmapFilterMargins(blur, effect) {
    if (!blur || effect?.inner) return { left: 0, right: 0, top: 0, bottom: 0 };
    var x = Math.ceil(blur.radiusX) * blur.passes, y = Math.ceil(blur.radiusY) * blur.passes;
    var dx = effect?.dx || 0, dy = effect?.dy || 0;
    if (effect?.twoDirections) {
      x += Math.ceil(Math.abs(dx)); y += Math.ceil(Math.abs(dy));
      return { left: x, right: x, top: y, bottom: y };
    }
    return { left: Math.max(0, x - Math.floor(dx)), right: Math.max(0, x + Math.ceil(dx)),
      top: Math.max(0, y - Math.floor(dy)), bottom: Math.max(0, y + Math.ceil(dy)) };
  }

  BitmapData.prototype.generateFilterRect = function (sourceRect, filter) {
    if (sourceRect == null || filter == null) throw new TypeError('Expected a source rectangle and filter');
    var rect = new Rectangle(sourceRect.x, sourceRect.y, sourceRect.width, sourceRect.height);
    if (rect.width > 0 && rect.height > 0) {
      var effect = bitmapShadowPlan(filter) || bitmapContourPlan(filter);
      if (effect?.inner) return rect.intersection(new Rectangle(0, 0, this.width, this.height));
      var blur = effect?.blur || (filter instanceof BlurFilter ? effectBlurPlan(filter, false) : null);
      var margin = bitmapFilterMargins(blur, effect);
      rect.x -= margin.left; rect.y -= margin.top;
      rect.width += margin.left + margin.right;
      rect.height += margin.top + margin.bottom;
    }
    return rect;
  };
  BitmapData.prototype.applyFilter = function (source, sourceRect, destPoint, filter) {
    if (source == null || sourceRect == null || destPoint == null || filter == null) {
      throw new TypeError('Expected a source bitmap, source rectangle, destination point and filter');
    }
    var blur = filter instanceof BlurFilter ? effectBlurPlan(filter, false) : null;
    var shadow = bitmapShadowPlan(filter);
    var contour = bitmapContourPlan(filter);
    var colorMatrix = filter instanceof ColorMatrixFilter;
    var convolution = filter instanceof ConvolutionFilter;
    var displacement = filter instanceof DisplacementMapFilter;
    if (!blur && !shadow && !contour && !colorMatrix && !convolution && !displacement) return;
    if (displacement && source.transparent !== this.transparent) {
      throw new Error('DisplacementMapFilter requires matching bitmap transparency');
    }

    var sx = Math.floor(+sourceRect.x), sy = Math.floor(+sourceRect.y);
    var width = Math.floor(+sourceRect.width), height = Math.floor(+sourceRect.height);
    var dx = Math.floor(+destPoint.x) - sx, dy = Math.floor(+destPoint.y) - sy;
    if (![sx, sy, width, height, dx, dy].every(Number.isFinite) || width <= 0 || height <= 0) return;
    var left = Math.max(0, sx), top = Math.max(0, sy);
    var right = Math.min(source.width, sx + width), bottom = Math.min(source.height, sy + height);
    if (!(left < right && top < bottom)) return;

    var padX = blur ? Math.ceil(blur.radiusX) * blur.passes : 0;
    var padY = blur ? Math.ceil(blur.radiusY) * blur.passes : 0;
    var effect = shadow || contour;
    var margin = bitmapFilterMargins(blur || effect?.blur, effect);
    // Map the original source rectangle's origin to destPoint, intersecting
    // only the affected output with the destination bitmap.
    left = Math.max(left - margin.left, -dx);
    right = Math.min(right + margin.right, this.width - dx);
    top = Math.max(top - margin.top, -dy);
    bottom = Math.min(bottom + margin.bottom, this.height - dy);
    if (!(left < right && top < bottom) || !source._ensure?.() || !this._ensure()) return;

    var haloX = convolution ? Math.max(0, (filter.matrixX | 0) >> 1) : padX;
    var haloY = convolution ? Math.max(0, (filter.matrixY | 0) >> 1) : padY;
    var readLeft = left - haloX, readTop = top - haloY;
    var readRight = right + haloX, readBottom = bottom + haloY;
    if (convolution) {
      // Clamping refers to the source bitmap edges, even if some pixels are clear.
      readLeft = Math.max(0, readLeft); readTop = Math.max(0, readTop);
      readRight = Math.min(source.width, readRight); readBottom = Math.min(source.height, readBottom);
    }
    var readWidth = readRight - readLeft, readHeight = readBottom - readTop;
    try {
      // A snapshot lets overlapping self-filters read original pixels.
      var image = source._ctx.getImageData(readLeft, readTop, readWidth, readHeight);
      var data = image.data;
      if (blur && (padX || padY)) blurPixels(data, readWidth, readHeight, blur);
      else if (shadow) filterBitmapShadow(source._ctx, data, readLeft, readTop, readWidth, readHeight, shadow);
      else if (contour) filterBitmapContour(source._ctx, data, readLeft, readTop, readWidth, readHeight, contour);
      else if (colorMatrix) colorMatrixPixels(data, filter.matrix, true);
      else if (convolution) convolvePixels(data, readWidth, filter, { x: 0, y: 0, width: readWidth, height: readHeight });
      else if (displacement) displaceBitmapPixels(source, data, readLeft, readTop, readWidth, readHeight, filter);
      if (!this.transparent) {
        for (var row = top - readTop; row < bottom - readTop; row++) {
          for (var col = left - readLeft; col < right - readLeft; col++) {
            data[(row * readWidth + col) * 4 + 3] = 255;
          }
        }
      }
      this._ctx.putImageData(image, readLeft + dx, readTop + dy,
        left - readLeft, top - readTop, right - left, bottom - top);
    } catch (_) {}
  };
  BitmapData.prototype.copyPixels = function (source, sourceRect, destPoint, alphaBitmapData, alphaPoint, mergeAlpha) {
    if (!this._ensure() || !source || !sourceRect || !destPoint) return;
    if (!source._ensure || !source._ensure() || !source._ctx) return;
    var sourceRectX = Math.floor(+sourceRect.x || 0), sourceRectY = Math.floor(+sourceRect.y || 0);
    var sx = sourceRectX, sy = sourceRectY;
    var dx = Math.floor(+destPoint.x || 0), dy = Math.floor(+destPoint.y || 0);
    var width = Math.floor(+sourceRect.width || 0), height = Math.floor(+sourceRect.height || 0);
    if (width <= 0 || height <= 0) return;
    // Clip source first while carrying the matching destination offset.
    if (sx < 0) { var clipLeft = -sx; sx = 0; dx += clipLeft; width -= clipLeft; }
    if (sy < 0) { var clipTop = -sy; sy = 0; dy += clipTop; height -= clipTop; }
    width = Math.min(width, source.width - sx);
    height = Math.min(height, source.height - sy);
    // Then clip the destination and move the source origin by the same amount.
    if (dx < 0) { var dstLeft = -dx; dx = 0; sx += dstLeft; width -= dstLeft; }
    if (dy < 0) { var dstTop = -dy; dy = 0; sy += dstTop; height -= dstTop; }
    width = Math.min(width, this.width - dx);
    height = Math.min(height, this.height - dy);
    if (width <= 0 || height <= 0) return;
    var alphaOriginX = 0, alphaOriginY = 0;
    if (alphaBitmapData) {
      if (!alphaBitmapData._ensure || !alphaBitmapData._ensure() || !alphaBitmapData._ctx) return;
      alphaOriginX = (alphaPoint ? Math.floor(+alphaPoint.x || 0) : 0) + (sx - sourceRectX);
      alphaOriginY = (alphaPoint ? Math.floor(+alphaPoint.y || 0) : 0) + (sy - sourceRectY);
      if (alphaOriginX < 0) { var maskLeft = -alphaOriginX; alphaOriginX = 0; sx += maskLeft; dx += maskLeft; width -= maskLeft; }
      if (alphaOriginY < 0) { var maskTop = -alphaOriginY; alphaOriginY = 0; sy += maskTop; dy += maskTop; height -= maskTop; }
      width = Math.min(width, alphaBitmapData.width - alphaOriginX);
      height = Math.min(height, alphaBitmapData.height - alphaOriginY);
      if (width <= 0 || height <= 0) return;
    }
    try {
      var sourceImage = source._ctx.getImageData(sx, sy, width, height);
      var destImage = this._ctx.getImageData(dx, dy, width, height);
      var sourcePixels = sourceImage.data, destPixels = destImage.data;
      var alphaPixels = alphaBitmapData ? alphaBitmapData._ctx.getImageData(alphaOriginX, alphaOriginY, width, height).data : null;
      for (var row = 0; row < height; row++) {
        for (var col = 0; col < width; col++) {
          var index = (row * width + col) * 4;
          var sr = sourcePixels[index], sg = sourcePixels[index + 1], sb = sourcePixels[index + 2];
          var sa = sourcePixels[index + 3] / 255;
          if (alphaBitmapData) {
            sa *= alphaPixels[index + 3] / 255;
          }
          if (mergeAlpha) {
            var da = this.transparent ? destPixels[index + 3] / 255 : 1;
            var outA = sa + da * (1 - sa);
            if (outA > 0) {
              destPixels[index] = (sr * sa + destPixels[index] * da * (1 - sa)) / outA;
              destPixels[index + 1] = (sg * sa + destPixels[index + 1] * da * (1 - sa)) / outA;
              destPixels[index + 2] = (sb * sa + destPixels[index + 2] * da * (1 - sa)) / outA;
            } else destPixels[index] = destPixels[index + 1] = destPixels[index + 2] = 0;
            destPixels[index + 3] = this.transparent ? Math.round(outA * 255) : 255;
          } else {
            destPixels[index] = sr; destPixels[index + 1] = sg; destPixels[index + 2] = sb;
            // A direct copy replaces the destination pixel, including alpha.
            // Opaque BitmapData still stores every resulting pixel as opaque.
            destPixels[index + 3] = this.transparent ? Math.round(sa * 255) : 255;
          }
        }
      }
      this._ctx.putImageData(destImage, dx, dy);
    } catch (_) {}
  };
  var BitmapDataChannel = { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8 };
  function bitmapChannelIndex(channel) {
    return channel === BitmapDataChannel.RED ? 0 : channel === BitmapDataChannel.GREEN ? 1 :
      channel === BitmapDataChannel.BLUE ? 2 : channel === BitmapDataChannel.ALPHA ? 3 : -1;
  }
  BitmapData.prototype.copyChannel = function (source, sourceRect, destPoint, sourceChannel, destChannel) {
    if (!source || !sourceRect || !destPoint) throw new TypeError('source, sourceRect, and destPoint are required');
    var sourceIndex = bitmapChannelIndex(sourceChannel), destIndex = bitmapChannelIndex(destChannel);
    if (sourceIndex < 0 || destIndex < 0) throw new RangeError('Invalid BitmapData channel');
    if (!this._ensure() || !source._ensure || !source._ensure() || !source._ctx) return;
    var sourceRectX = Math.floor(+sourceRect.x || 0), sourceRectY = Math.floor(+sourceRect.y || 0);
    var sx = sourceRectX, sy = sourceRectY;
    var dx = Math.floor(+destPoint.x || 0), dy = Math.floor(+destPoint.y || 0);
    var width = Math.floor(+sourceRect.width || 0), height = Math.floor(+sourceRect.height || 0);
    if (width <= 0 || height <= 0) return;
    if (sx < 0) { var clipLeft = -sx; sx = 0; dx += clipLeft; width -= clipLeft; }
    if (sy < 0) { var clipTop = -sy; sy = 0; dy += clipTop; height -= clipTop; }
    width = Math.min(width, source.width - sx);
    height = Math.min(height, source.height - sy);
    if (dx < 0) { var dstLeft = -dx; dx = 0; sx += dstLeft; width -= dstLeft; }
    if (dy < 0) { var dstTop = -dy; dy = 0; sy += dstTop; height -= dstTop; }
    width = Math.min(width, this.width - dx);
    height = Math.min(height, this.height - dy);
    if (width <= 0 || height <= 0) return;
    try {
      var src = source._ctx.getImageData(sx, sy, width, height).data;
      var dest = this._ctx.getImageData(dx, dy, width, height);
      for (var i = sourceIndex, j = destIndex; i < src.length; i += 4, j += 4) {
        dest.data[j] = src[i];
      }
      if (!this.transparent) {
        for (var a = 3; a < dest.data.length; a += 4) dest.data[a] = 255;
      }
      this._ctx.putImageData(dest, dx, dy);
    } catch (_) {}
  };
  BitmapData.prototype.threshold = function (source, sourceRect, destPoint, operation, threshold, color, mask, copySource) {
    if (!source || !sourceRect || !destPoint) throw new TypeError('source, sourceRect, and destPoint are required');
    var op = String(operation);
    if (['<', '<=', '>', '>=', '==', '!='].indexOf(op) < 0) throw new RangeError('Invalid threshold operation: ' + op);
    if (!this._ensure() || !source._ensure || !source._ensure() || !source._ctx) return 0;
    var sx = Math.floor(+sourceRect.x || 0), sy = Math.floor(+sourceRect.y || 0);
    var dx = Math.floor(+destPoint.x || 0), dy = Math.floor(+destPoint.y || 0);
    var width = Math.floor(+sourceRect.width || 0), height = Math.floor(+sourceRect.height || 0);
    if (width <= 0 || height <= 0) return 0;
    if (sx < 0) { var srcLeft = -sx; sx = 0; dx += srcLeft; width -= srcLeft; }
    if (sy < 0) { var srcTop = -sy; sy = 0; dy += srcTop; height -= srcTop; }
    width = Math.min(width, source.width - sx);
    height = Math.min(height, source.height - sy);
    if (dx < 0) { var dstLeft = -dx; dx = 0; sx += dstLeft; width -= dstLeft; }
    if (dy < 0) { var dstTop = -dy; dy = 0; sy += dstTop; height -= dstTop; }
    width = Math.min(width, this.width - dx);
    height = Math.min(height, this.height - dy);
    if (width <= 0 || height <= 0) return 0;
    var thresholdValue = Number(threshold) >>> 0;
    var maskValue = mask == null ? 0xffffffff : Number(mask) >>> 0;
    var colorValue = color == null ? 0 : Number(color) >>> 0;
    var count = 0;
    try {
      var src = source._ctx.getImageData(sx, sy, width, height).data;
      var dest = this._ctx.getImageData(dx, dy, width, height);
      var dst = dest.data;
      for (var i = 0; i < src.length; i += 4) {
        var oldR = dst[i], oldG = dst[i + 1], oldB = dst[i + 2], oldA = dst[i + 3];
        var sourcePixel = (((src[i + 3] << 24) | (src[i] << 16) | (src[i + 1] << 8) | src[i + 2]) >>> 0);
        var lhs = (sourcePixel & maskValue) >>> 0, rhs = (thresholdValue & maskValue) >>> 0;
        var matches = op === '<' ? lhs < rhs : op === '<=' ? lhs <= rhs :
          op === '>' ? lhs > rhs : op === '>=' ? lhs >= rhs : op === '==' ? lhs === rhs : lhs !== rhs;
        var out = i;
        if (matches) {
          dst[out] = (colorValue >>> 16) & 255;
          dst[out + 1] = (colorValue >>> 8) & 255;
          dst[out + 2] = colorValue & 255;
          dst[out + 3] = this.transparent ? (colorValue >>> 24) & 255 : 255;
        } else if (copySource) {
          dst[out] = src[i]; dst[out + 1] = src[i + 1]; dst[out + 2] = src[i + 2];
          dst[out + 3] = this.transparent ? src[i + 3] : 255;
        } else continue;
        if (dst[out] !== oldR || dst[out + 1] !== oldG || dst[out + 2] !== oldB || dst[out + 3] !== oldA) count++;
      }
      this._ctx.putImageData(dest, dx, dy);
    } catch (_) {}
    return count;
  };
  BitmapData.prototype.paletteMap = function (source, sourceRect, destPoint, redArray, greenArray, blueArray, alphaArray) {
    if (!source || !sourceRect || !destPoint) throw new TypeError('source, sourceRect, and destPoint are required');
    if (!this._ensure() || !source._ensure || !source._ensure() || !source._ctx) return;
    var sx = Math.floor(+sourceRect.x || 0), sy = Math.floor(+sourceRect.y || 0);
    var dx = Math.floor(+destPoint.x || 0), dy = Math.floor(+destPoint.y || 0);
    var width = Math.floor(+sourceRect.width || 0), height = Math.floor(+sourceRect.height || 0);
    if (width <= 0 || height <= 0) return;
    if (sx < 0) { var srcLeft = -sx; sx = 0; dx += srcLeft; width -= srcLeft; }
    if (sy < 0) { var srcTop = -sy; sy = 0; dy += srcTop; height -= srcTop; }
    width = Math.min(width, source.width - sx);
    height = Math.min(height, source.height - sy);
    if (dx < 0) { var dstLeft = -dx; dx = 0; sx += dstLeft; width -= dstLeft; }
    if (dy < 0) { var dstTop = -dy; dy = 0; sy += dstTop; height -= dstTop; }
    width = Math.min(width, this.width - dx);
    height = Math.min(height, this.height - dy);
    if (width <= 0 || height <= 0) return;
    function lookup(table, index, fallback) {
      if (table == null) return fallback >>> 0;
      var value = table[index];
      return value == null ? 0 : Number(value) >>> 0;
    }
    try {
      var src = source._ctx.getImageData(sx, sy, width, height).data;
      var dest = this._ctx.getImageData(dx, dy, width, height);
      for (var i = 0; i < src.length; i += 4) {
        var r = src[i], g = src[i + 1], b = src[i + 2], a = src[i + 3];
        var mapped = (lookup(redArray, r, r << 16) + lookup(greenArray, g, g << 8) +
          lookup(blueArray, b, b) + lookup(alphaArray, a, a << 24)) >>> 0;
        dest.data[i] = (mapped >>> 16) & 255;
        dest.data[i + 1] = (mapped >>> 8) & 255;
        dest.data[i + 2] = mapped & 255;
        dest.data[i + 3] = this.transparent ? (mapped >>> 24) & 255 : 255;
      }
      this._ctx.putImageData(dest, dx, dy);
    } catch (_) {}
  };
  BitmapData.prototype.getPixels = function (rect) {
    if (!rect) throw new TypeError('rect is required');
    var x = Math.floor(+rect.x || 0), y = Math.floor(+rect.y || 0);
    var width = Math.floor(+rect.width || 0), height = Math.floor(+rect.height || 0);
    var left = Math.max(0, x), top = Math.max(0, y);
    var right = Math.min(this.width, x + width), bottom = Math.min(this.height, y + height);
    var result = new ByteArray();
    result.endian = Endian.BIG_ENDIAN;
    if (right <= left || bottom <= top || !this._ensure()) return result;
    try {
      var image = this._ctx.getImageData(left, top, right - left, bottom - top).data;
      for (var i = 0; i < image.length; i += 4) {
        var alpha = this.transparent ? image[i + 3] : 255;
        result.writeUnsignedInt(((alpha << 24) | (image[i] << 16) | (image[i + 1] << 8) | image[i + 2]) >>> 0);
      }
    } catch (_) {}
    return result;
  };
  BitmapData.prototype.setPixels = function (rect, inputByteArray) {
    if (!rect || !inputByteArray) throw new TypeError('rect and inputByteArray are required');
    if (typeof inputByteArray.readUnsignedInt !== 'function') throw new TypeError('inputByteArray must provide readUnsignedInt');
    var x = Math.floor(+rect.x || 0), y = Math.floor(+rect.y || 0);
    var width = Math.floor(+rect.width || 0), height = Math.floor(+rect.height || 0);
    var left = Math.max(0, x), top = Math.max(0, y);
    var right = Math.min(this.width, x + width), bottom = Math.min(this.height, y + height);
    if (right <= left || bottom <= top || !this._ensure()) return;
    var clippedWidth = right - left, clippedHeight = bottom - top;
    var image;
    try { image = this._ctx.getImageData(left, top, clippedWidth, clippedHeight); }
    catch (_) { return; }
    var values = image.data, completed = 0;
    for (var row = 0; row < clippedHeight; row++) {
      for (var col = 0; col < clippedWidth; col++) {
        var available = inputByteArray.bytesAvailable;
        if (available == null && inputByteArray.length != null && inputByteArray.position != null) {
          available = inputByteArray.length - inputByteArray.position;
        }
        if (available != null && available < 4) {
          this._ctx.putImageData(image, left, top);
          var eof = new Error('ByteArray ended before all BitmapData pixels were set');
          eof.name = 'EOFError';
          throw eof;
        }
        var pixel = Number(inputByteArray.readUnsignedInt()) >>> 0;
        var i = completed * 4;
        values[i] = (pixel >>> 16) & 255;
        values[i + 1] = (pixel >>> 8) & 255;
        values[i + 2] = pixel & 255;
        values[i + 3] = this.transparent ? (pixel >>> 24) & 255 : 255;
        completed++;
      }
    }
    this._ctx.putImageData(image, left, top);
  };
  BitmapData.prototype.getVector = function (rect) {
    if (!rect) throw new TypeError('rect is required');
    var x = Math.floor(+rect.x || 0), y = Math.floor(+rect.y || 0);
    var width = Math.floor(+rect.width || 0), height = Math.floor(+rect.height || 0);
    var left = Math.max(0, x), top = Math.max(0, y);
    var right = Math.min(this.width, x + width), bottom = Math.min(this.height, y + height);
    var clippedWidth = Math.max(0, right - left), clippedHeight = Math.max(0, bottom - top);
    var result = Vector(clippedWidth * clippedHeight, false);
    if (!clippedWidth || !clippedHeight || !this._ensure()) return result;
    try {
      var image = this._ctx.getImageData(left, top, clippedWidth, clippedHeight).data;
      for (var i = 0, out = 0; i < image.length; i += 4, out++) {
        var alpha = this.transparent ? image[i + 3] : 255;
        result[out] = ((alpha << 24) | (image[i] << 16) | (image[i + 1] << 8) | image[i + 2]) >>> 0;
      }
    } catch (_) {}
    return result;
  };
  BitmapData.prototype.setVector = function (rect, inputVector) {
    if (!rect || inputVector == null) throw new TypeError('rect and inputVector are required');
    if (typeof inputVector.length !== 'number') throw new TypeError('inputVector must be array-like');
    var x = Math.floor(+rect.x || 0), y = Math.floor(+rect.y || 0);
    var width = Math.floor(+rect.width || 0), height = Math.floor(+rect.height || 0);
    var left = Math.max(0, x), top = Math.max(0, y);
    var right = Math.min(this.width, x + width), bottom = Math.min(this.height, y + height);
    var clippedWidth = Math.max(0, right - left), clippedHeight = Math.max(0, bottom - top);
    if (!clippedWidth || !clippedHeight || !this._ensure()) return;
    var image;
    try { image = this._ctx.getImageData(left, top, clippedWidth, clippedHeight); }
    catch (_) { return; }
    var count = clippedWidth * clippedHeight, available = Math.min(count, Math.max(0, inputVector.length | 0));
    for (var i = 0; i < available; i++) {
      var value = Number(inputVector[i]) >>> 0, at = i * 4;
      image.data[at] = (value >>> 16) & 255;
      image.data[at + 1] = (value >>> 8) & 255;
      image.data[at + 2] = value & 255;
      image.data[at + 3] = this.transparent ? (value >>> 24) & 255 : 255;
    }
    this._ctx.putImageData(image, left, top);
    if (available < count) {
      var rangeError = new RangeError('inputVector does not contain enough pixels');
      throw rangeError;
    }
  };
  BitmapData.prototype.merge = function (source, sourceRect, destPoint, redMultiplier, greenMultiplier, blueMultiplier, alphaMultiplier) {
    if (!source || !sourceRect || !destPoint) throw new TypeError('source, sourceRect, and destPoint are required');
    if (!this._ensure() || !source._ensure || !source._ensure() || !source._ctx) return;
    var sx = Math.floor(+sourceRect.x || 0), sy = Math.floor(+sourceRect.y || 0);
    var dx = Math.floor(+destPoint.x || 0), dy = Math.floor(+destPoint.y || 0);
    var width = Math.floor(+sourceRect.width || 0), height = Math.floor(+sourceRect.height || 0);
    if (width <= 0 || height <= 0) return;
    if (sx < 0) { var srcLeft = -sx; sx = 0; dx += srcLeft; width -= srcLeft; }
    if (sy < 0) { var srcTop = -sy; sy = 0; dy += srcTop; height -= srcTop; }
    width = Math.min(width, source.width - sx);
    height = Math.min(height, source.height - sy);
    if (dx < 0) { var dstLeft = -dx; dx = 0; sx += dstLeft; width -= dstLeft; }
    if (dy < 0) { var dstTop = -dy; dy = 0; sy += dstTop; height -= dstTop; }
    width = Math.min(width, this.width - dx);
    height = Math.min(height, this.height - dy);
    if (width <= 0 || height <= 0) return;
    function multiplier(value) { return Math.max(0, Math.min(256, Number(value) >>> 0)); }
    var multipliers = [multiplier(redMultiplier), multiplier(greenMultiplier), multiplier(blueMultiplier), multiplier(alphaMultiplier)];
    try {
      var src = source._ctx.getImageData(sx, sy, width, height).data;
      var dest = this._ctx.getImageData(dx, dy, width, height);
      var dst = dest.data;
      for (var i = 0; i < src.length; i += 4) {
        for (var channel = 0; channel < 4; channel++) {
          if (channel === 3 && !this.transparent) { dst[i + channel] = 255; continue; }
          var weight = multipliers[channel];
          dst[i + channel] = Math.floor((src[i + channel] * weight + dst[i + channel] * (256 - weight)) / 256);
        }
      }
      this._ctx.putImageData(dest, dx, dy);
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
  BitmapData.prototype.getColorBoundsRect = function (mask, color, findColor) {
    if (findColor == null) findColor = true;
    var empty = new Rectangle(0, 0, 0, 0);
    if (!this._ensure() || !this.width || !this.height) return empty;
    var maskValue = Number(mask) >>> 0, colorValue = Number(color) >>> 0;
    try {
      var image = this._ctx.getImageData(0, 0, this.width, this.height).data;
      var minX = this.width, minY = this.height, maxX = -1, maxY = -1;
      for (var i = 0; i < image.length; i += 4) {
        var alpha = this.transparent ? image[i + 3] : 255;
        var value = ((alpha << 24) | (image[i] << 16) | (image[i + 1] << 8) | image[i + 2]) >>> 0;
        var matches = ((value & maskValue) >>> 0) === colorValue;
        if (matches !== !!findColor) continue;
        var pixelIndex = i >> 2, x = pixelIndex % this.width, y = (pixelIndex / this.width) | 0;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      if (maxX < minX || maxY < minY) return empty;
      return new Rectangle(minX, minY, maxX - minX + 1, maxY - minY + 1);
    } catch (_) { return empty; }
  };
  BitmapData.prototype.hitTest = function (firstPoint, firstAlphaThreshold, secondObject, secondBitmapDataPoint, secondAlphaThreshold) {
    if (!firstPoint || !secondObject) return false;
    var firstX = Math.floor(+firstPoint.x || 0), firstY = Math.floor(+firstPoint.y || 0);
    var firstThreshold = Math.max(0, Math.min(255, firstAlphaThreshold | 0));
    var secondThreshold = secondAlphaThreshold == null ? 1 : Math.max(0, Math.min(255, secondAlphaThreshold | 0));
    function alphaAt(bitmap, x, y, image) {
      if (!bitmap.transparent) return 255;
      var index = ((y * bitmap.width + x) << 2) + 3;
      return image[index] || 0;
    }
    function imageData(bitmap) {
      if (!bitmap._ensure || !bitmap._ensure() || !bitmap._ctx) return null;
      try { return bitmap._ctx.getImageData(0, 0, bitmap.width, bitmap.height).data; }
      catch (_) { return null; }
    }
    var firstImage = imageData(this);
    if (!firstImage) return false;
    var second = secondObject instanceof Bitmap ? secondObject.bitmapData : secondObject;
    if (second && second._ensure && typeof second.width === 'number' && typeof second.height === 'number') {
      var secondImage = imageData(second);
      if (!secondImage) return false;
      var secondPoint = secondObject instanceof Bitmap
        ? { x: +secondObject.x || 0, y: +secondObject.y || 0 }
        : (secondBitmapDataPoint || { x: 0, y: 0 });
      var secondX = Math.floor(+secondPoint.x || 0), secondY = Math.floor(+secondPoint.y || 0);
      var left = Math.max(firstX, secondX), top = Math.max(firstY, secondY);
      var right = Math.min(firstX + this.width, secondX + second.width);
      var bottom = Math.min(firstY + this.height, secondY + second.height);
      for (var gy = top; gy < bottom; gy++) for (var gx = left; gx < right; gx++) {
        var ax = gx - firstX, ay = gy - firstY, bx = gx - secondX, by = gy - secondY;
        if (alphaAt(this, ax, ay, firstImage) >= firstThreshold && alphaAt(second, bx, by, secondImage) >= secondThreshold) return true;
      }
      return false;
    }
    if (secondObject && typeof secondObject.width === 'number' && typeof secondObject.height === 'number') {
      var rectLeft = Math.floor(+secondObject.x || 0), rectTop = Math.floor(+secondObject.y || 0);
      var rectRight = Math.ceil(rectLeft + (+secondObject.width || 0));
      var rectBottom = Math.ceil(rectTop + (+secondObject.height || 0));
      var overlapLeft = Math.max(firstX, rectLeft), overlapTop = Math.max(firstY, rectTop);
      var overlapRight = Math.min(firstX + this.width, rectRight), overlapBottom = Math.min(firstY + this.height, rectBottom);
      if (overlapLeft >= overlapRight || overlapTop >= overlapBottom) return false;
      if (!this.transparent) return true;
      for (var ry = overlapTop; ry < overlapBottom; ry++) for (var rx = overlapLeft; rx < overlapRight; rx++) {
        if (alphaAt(this, rx - firstX, ry - firstY, firstImage) >= firstThreshold) return true;
      }
      return false;
    }
    if (typeof secondObject.x === 'number' && typeof secondObject.y === 'number') {
      var px = Math.floor(secondObject.x) - firstX, py = Math.floor(secondObject.y) - firstY;
      return px >= 0 && py >= 0 && px < this.width && py < this.height &&
        alphaAt(this, px, py, firstImage) >= firstThreshold;
    }
    return false;
  };
  function setBitmapDrawSmoothing(ctx, smoothing, quality) {
    ctx.imageSmoothingEnabled = !!smoothing;
    if (quality === StageQuality.LOW || quality === StageQuality.MEDIUM) {
      ctx.imageSmoothingQuality = quality;
    } else if (quality) {
      ctx.imageSmoothingQuality = 'high';
    }
  }
  var avm1BitmapSources = new WeakMap();
  function drawBitmapData(target, source, matrix, colorTransform, blendMode, clipRect, smoothing, quality) {
    if (!source || typeof source !== 'object' || !target._ensure()) return;
    var left = 0, top = 0, right = target.width, bottom = target.height;
    if (clipRect) {
      left = Math.max(left, clipRect.x);
      top = Math.max(top, clipRect.y);
      right = Math.min(right, clipRect.x + clipRect.width);
      bottom = Math.min(bottom, clipRect.y + clipRect.height);
    }
    if (!(right > left && bottom > top)) return;
    matrix = matrix || new Matrix();
    var displaySource = source instanceof DisplayObject;
    var drawAvm1Source = avm1BitmapSources.get(source);
    var backing = source.bitmapData;
    var image = source._canvas || source._img || (backing && (backing._canvas || backing._img)) || source;
    var rasterized = displaySource || drawAvm1Source || colorTransform || image === target._canvas;
    var rasterX = Math.floor(left), rasterY = Math.floor(top);
    // Isolate source effects and snapshot self-draws before modifying the destination.
    if (rasterized) {
      var scratch = makeEffectCanvas({
        width: Math.ceil(right) - rasterX,
        height: Math.ceil(bottom) - rasterY,
      });
      var sourceCtx = scratch && scratch.getContext('2d', colorTransform ? { willReadFrequently: true } : undefined);
      if (!sourceCtx) return;
      setBitmapDrawSmoothing(sourceCtx, smoothing, quality);
      sourceCtx.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx - rasterX, matrix.ty - rasterY);
      if (displaySource) renderDisplayTree(sourceCtx, source, 0, false, null, true, false, true);
      else if (drawAvm1Source) drawAvm1Source(sourceCtx, source, {
        a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, tx: (matrix.tx - rasterX) * 20, ty: (matrix.ty - rasterY) * 20,
      });
      else {
        try { sourceCtx.drawImage(image, 0, 0); } catch (_) { return; }
      }
      if (colorTransform) applyDisplayEffects(sourceCtx, colorTransform, null);
      image = scratch;
    }

    var ctx = target._ctx;
    ctx.save();
    try {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (clipRect) {
        ctx.beginPath();
        ctx.rect(left, top, right - left, bottom - top);
        ctx.clip();
      }
      ctx.globalCompositeOperation = blendModeToCanvas(blendMode) || 'source-over';
      setBitmapDrawSmoothing(ctx, smoothing, quality);
      if (rasterized) ctx.drawImage(image, rasterX, rasterY);
      else {
        setCanvasMatrix(ctx, matrix);
        ctx.drawImage(image, 0, 0);
      }
    } catch (_) {
      // Some DOM sources may not have loaded yet.
    } finally {
      ctx.restore();
    }
  }
  BitmapData.prototype.draw = function (source, matrix, colorTransform, blendMode, clipRect, smoothing) {
    drawBitmapData(this, source, matrix, colorTransform, blendMode, clipRect, smoothing, null);
  };
  BitmapData.prototype.drawWithQuality = function (source, matrix, colorTransform, blendMode, clipRect, smoothing, quality) {
    drawBitmapData(this, source, matrix, colorTransform, blendMode, clipRect, smoothing, quality);
  };
  BitmapData.prototype.noise = function (randomSeed, low, high, channelOptions, grayScale) {
    if (!this._ensure()) return;
    low = low === undefined ? 0 : low & 255;
    high = high === undefined ? 255 : Math.max(low, high & 255);
    channelOptions = channelOptions === undefined ? 7 : channelOptions | 0;
    var state = randomSeed | 0;
    if (state <= 0) state = 1 - state;
    var range = high - low + 1;
    function byte() {
      // Park–Miller, whose integer product is exactly representable in JS.
      state = (state * 16807) % 2147483647;
      return low + state % range;
    }
    var noiseAlpha = this.transparent && (channelOptions & BitmapDataChannel.ALPHA);
    try {
      var image = this._ctx.createImageData(this.width, this.height), d = image.data;
      for (var i = 0; i < d.length; i += 4) {
        if (grayScale) d[i] = d[i + 1] = d[i + 2] = byte();
        else {
          d[i] = channelOptions & BitmapDataChannel.RED ? byte() : 0;
          d[i + 1] = channelOptions & BitmapDataChannel.GREEN ? byte() : 0;
          d[i + 2] = channelOptions & BitmapDataChannel.BLUE ? byte() : 0;
        }
        d[i + 3] = noiseAlpha ? byte() : 255;
      }
      this._ctx.putImageData(image, 0, 0);
    } catch (_) {}
  };
  // Gradient noise follows the W3C SVG 1.1 feTurbulence reference.
  // Copyright © 2015 W3C® (MIT, ERCIM, Keio, Beihang).
  // https://www.w3.org/TR/SVG11/filters.html#feTurbulenceElement
  BitmapData.prototype.perlinNoise = function (baseX, baseY, numOctaves, randomSeed, stitch, fractalNoise, channelOptions, grayScale, offsets) {
    if (!this._ensure()) return;
    channelOptions = channelOptions === undefined ? 7 : channelOptions | 0;
    var state = randomSeed | 0;
    state = state <= 0 ? 1 - state % 2147483646 : Math.min(state, 2147483646);
    function next() {
      state = (state * 16807) % 2147483647;
      return state;
    }
    var permutation = new Uint8Array(256);
    var gradients = Array.from({ length: 4 }, function () { return new Float64Array(512); });
    for (var channel = 0; channel < 4; channel++) {
      for (var i = 0; i < 256; i++) {
        var gx = next() % 512 - 256, gy = next() % 512 - 256;
        var length = Math.sqrt(gx * gx + gy * gy);
        gradients[channel][2 * i] = gx / length;
        gradients[channel][2 * i + 1] = gy / length;
        permutation[i] = i;
      }
    }
    for (var i = 255; i > 0; i--) {
      var other = next() % 256, value = permutation[i];
      permutation[i] = permutation[other];
      permutation[other] = value;
    }

    baseX = +baseX;
    baseY = +baseY;
    var freqX = baseX === 0 ? 0 : 1 / baseX;
    var freqY = baseY === 0 ? 0 : 1 / baseY;
    function snap(frequency, lowerFrequency, size) {
      if (frequency === 0) return 0;
      var low = Math.floor(size * lowerFrequency) / size;
      var high = Math.ceil(size * frequency) / size;
      return frequency / low < high / frequency ? low : high;
    }
    if (stitch) {
      freqX = snap(freqX, freqX, this.width);
      // The reference uses the adjusted X frequency for Y's lower candidate.
      freqY = snap(freqY, freqX, this.height);
    }
    var periodX = stitch ? Math.trunc(this.width * freqX + 0.5) : 0;
    var periodY = stitch ? Math.trunc(this.height * freqY + 0.5) : 0;
    var octaves = [];
    // Beyond 1024 doublings the frequency multiplier is no longer finite.
    var count = Math.min(numOctaves >>> 0, 1024);
    for (var octave = 0, ratio = 1; octave < count; octave++, ratio *= 2) {
      var offset = Array.isArray(offsets) ? offsets[octave] : null;
      octaves.push({
        x: offset instanceof Point ? offset.x : 0,
        y: offset instanceof Point ? offset.y : 0,
        ratio: ratio, width: periodX * ratio, height: periodY * ratio,
      });
    }
    function fade(t) { return t * t * (3 - 2 * t); }
    function lerp(t, a, b) { return a + t * (b - a); }
    function dot(gradient, index, x, y) { return x * gradient[2 * index] + y * gradient[2 * index + 1]; }
    function lattice(fraction) {
      return Math.trunc(Math.max(-2147483648, Math.min(2147483647, fraction))) || 0;
    }
    function wrap(coordinate, period) {
      return (stitch && coordinate >= 4096 + period ? coordinate - period : coordinate) & 255;
    }
    function sample(gradient, x, y) {
      var sum = 0;
      for (var i = 0; i < octaves.length; i++) {
        var step = octaves[i];
        var tx = (x + step.x) * freqX * step.ratio + 4096;
        var ty = (y + step.y) * freqY * step.ratio + 4096;
        var ix = lattice(tx), iy = lattice(ty);
        var rx = tx - ix, ry = ty - iy;
        var px = permutation[wrap(ix, step.width)], nx = permutation[wrap(ix + 1, step.width)];
        var py = wrap(iy, step.height), ny = wrap(iy + 1, step.height);
        var sx = fade(rx), sy = fade(ry);
        var top = lerp(sx, dot(gradient, permutation[(px + py) & 255], rx, ry),
          dot(gradient, permutation[(nx + py) & 255], rx - 1, ry));
        var bottom = lerp(sx, dot(gradient, permutation[(px + ny) & 255], rx, ry - 1),
          dot(gradient, permutation[(nx + ny) & 255], rx - 1, ry - 1));
        var value = lerp(sy, top, bottom);
        sum += (fractalNoise ? value : Math.abs(value)) / step.ratio;
      }
      return Math.trunc(fractalNoise ? (sum * 255 + 255 + 0.5) / 2 : sum * 255 + 0.5);
    }
    try {
      var image = this._ctx.createImageData(this.width, this.height), data = image.data;
      var sampleAlpha = this.transparent && (channelOptions & BitmapDataChannel.ALPHA);
      for (var y = 0, i = 0; y < this.height; y++) {
        for (var x = 0; x < this.width; x++, i += 4) {
          var bank = 0;
          if (grayScale) {
            data[i] = data[i + 1] = data[i + 2] = sample(gradients[bank++], x, y);
          } else {
            for (var c = 0; c < 3; c++) {
              data[i + c] = channelOptions & (1 << c) ? sample(gradients[bank++], x, y) : 0;
            }
          }
          data[i + 3] = sampleAlpha ? sample(gradients[bank], x, y) : 255;
        }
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
    this._volume = vol == null ? 1 : +vol;
    this._pan = pan == null ? 0 : +pan;
    this._leftToLeft = 1;
    this._leftToRight = 0;
    this._rightToLeft = 0;
    this._rightToRight = 1;
    this._channels = [];
  }
  function soundTransformProperty(name) {
    return {
      enumerable: true, configurable: true,
      get: function () { return this['_' + name]; },
      set: function (value) {
        this['_' + name] = +value || 0;
        var channels = this._channels || [];
        for (var i = 0; i < channels.length; i++) channels[i]._applyTransform();
      },
    };
  }
  Object.defineProperties(SoundTransform.prototype, {
    volume: soundTransformProperty('volume'), pan: soundTransformProperty('pan'),
    leftToLeft: soundTransformProperty('leftToLeft'), leftToRight: soundTransformProperty('leftToRight'),
    rightToLeft: soundTransformProperty('rightToLeft'), rightToRight: soundTransformProperty('rightToRight'),
  });
  var activeMixerSounds = new Map();
  var mixerTransform = new SoundTransform();
  function applyMixerVolume(audio, volume) {
    if (!audio) return;
    try { audio.volume = Math.max(0, Math.min(1, (+volume || 0) * mixerTransform.volume)); } catch (_) {}
  }
  function registerMixerSound(stop, media, updateVolume) {
    updateVolume = updateVolume || function () { applyMixerVolume(media(), 1); };
    activeMixerSounds.set(stop, { media: media, updateVolume: updateVolume });
    updateVolume();
    return function () { activeMixerSounds.delete(stop); };
  }
  function SoundMixer() {}
  function copyMixerTransform(source) {
    var copy = new SoundTransform(source.volume, source.pan);
    copy.leftToLeft = source.leftToLeft;
    copy.leftToRight = source.leftToRight;
    copy.rightToLeft = source.rightToLeft;
    copy.rightToRight = source.rightToRight;
    return copy;
  }
  Object.defineProperty(SoundMixer, 'soundTransform', {
    get: function () { return copyMixerTransform(mixerTransform); },
    set: function (value) {
      if (value == null) throw new TypeError('Parameter sndTransform must be non-null.');
      mixerTransform = copyMixerTransform(value);
      if (mixerGraph) applyMixerStereo(mixerGraph);
      for (var sound of activeMixerSounds.values()) sound.updateVolume();
    },
  });
  SoundMixer.stopAll = function () {
    for (var stop of Array.from(activeMixerSounds.keys())) stop();
  };

  var mixerGraph = null;
  var mixerInputCount = 0;
  var mixerMediaNodes = new WeakMap();
  var mixerMediaCorsModes = new WeakMap();
  function rememberMixerMedia(audio) {
    // Changing the attribute later does not establish access to the current response.
    if (!mixerMediaCorsModes.has(audio)) mixerMediaCorsModes.set(audio, audio.crossOrigin != null);
  }
  function soundAudioContext() {
    var AudioContextClass = typeof AudioContext !== 'undefined' ? AudioContext
      : typeof webkitAudioContext !== 'undefined' ? webkitAudioContext : null;
    if (!AudioContextClass) return null;
    return SoundChannel._audioContext || (SoundChannel._audioContext = new AudioContextClass());
  }
  function soundMixerGraph(context) {
    if (mixerGraph && mixerGraph.context === context) return mixerGraph;
    if (!context.createGain || !context.createChannelSplitter || !context.createAnalyser) return null;
    var input = context.createGain(), split = context.createChannelSplitter(2);
    var left = context.createAnalyser(), right = context.createAnalyser();
    if (!left.getFloatTimeDomainData || !right.getFloatTimeDomainData) return null;
    input.channelCount = 2;
    input.channelCountMode = 'explicit';
    var output = input, matrix = null;
    if (context.createChannelMerger) {
      var stereo = context.createChannelSplitter(2);
      output = context.createChannelMerger(2);
      input.connect(stereo);
      matrix = [];
      for (var route = 0; route < 4; route++) {
        var gain = context.createGain();
        stereo.connect(gain, route >> 1);
        gain.connect(output, 0, route & 1);
        matrix.push(gain);
      }
    }
    output.connect(context.destination);
    output.connect(split);
    split.connect(left, 0);
    split.connect(right, 1);
    mixerGraph = { context: context, input: input, left: left, right: right, matrix: matrix };
    applyMixerStereo(mixerGraph);
    return mixerGraph;
  }
  function applyMixerStereo(graph) {
    if (!graph.matrix) return;
    var pan = Math.max(-1, Math.min(1, mixerTransform.pan || 0));
    var left = Math.sqrt(1 - pan), right = Math.sqrt(1 + pan);
    var routes = [mixerTransform.leftToLeft, mixerTransform.leftToRight,
      mixerTransform.rightToLeft, mixerTransform.rightToRight];
    for (var route = 0; route < routes.length; route++) {
      graph.matrix[route].gain.value = Number.isFinite(routes[route]) ? routes[route] * (route & 1 ? right : left) : 0;
    }
  }
  function mediaOrigin(audio) {
    var src = audio.currentSrc || audio.src, page = global.location?.href;
    if (!src || !page) return null;
    try {
      var base = new URL(page), url = new URL(src, global.document?.baseURI || base);
      return { sameOrigin: url.origin === base.origin, protocol: url.protocol };
    } catch (_) { return false; }
  }
  function analyzableMedia(audio) {
    var origin = mediaOrigin(audio);
    return origin === null || !!(origin && (origin.protocol === 'data:' ||
      (origin.sameOrigin && origin.protocol !== 'file:') || mixerMediaCorsModes.get(audio)));
  }
  SoundMixer.areSoundsInaccessible = function () {
    for (var sound of activeMixerSounds.values()) {
      var audio = sound.media();
      if (!audio || audio.paused !== false || audio.ended || audio.error || mixerMediaCorsModes.get(audio) !== false ||
          !(audio.readyState >= 2)) continue;
      var origin = mediaOrigin(audio);
      if (origin && !origin.sameOrigin && (origin.protocol === 'https:' || origin.protocol === 'http:')) return true;
    }
    return false;
  };
  function resumeSoundContext(context) {
    if (context.state === 'suspended' && context.resume) {
      var resume = context.resume();
      if (resume && resume.catch) resume.catch(function () {});
    }
  }
  function routeMixerMedia(audio) {
    try {
      rememberMixerMedia(audio);
      if (!analyzableMedia(audio)) return null;
      var context = soundAudioContext();
      // Do not divert already permitted HTML playback into a locked graph.
      if (context && context.state === 'suspended' && !global.navigator?.userActivation?.isActive) return null;
      var graph = context && soundMixerGraph(context);
      if (!graph) return null;
      var source = mixerMediaNodes.get(audio);
      if (!source) {
        source = context.createMediaElementSource(audio);
        mixerMediaNodes.set(audio, source);
      }
      resumeSoundContext(context);
      source.connect(graph.input);
      mixerInputCount++;
      return function () {
        mixerInputCount--;
        try { source.disconnect(graph.input); } catch (_) {}
      };
    } catch (_) { return null; }
  }
  function mixerWaveform(analyser, rate) {
    var ratio = rate / 44100;
    var available = Math.ceil(511 * ratio) + 1;
    analyser.fftSize = Math.max(32, Math.pow(2, Math.ceil(Math.log2(available))));
    var buffer = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(buffer);
    var wave = new Float32Array(512), first = buffer.length - available;
    for (var i = 0; i < wave.length; i++) {
      var offset = first + i * ratio, before = Math.floor(offset);
      wave[i] = buffer[before] + (buffer[Math.min(before + 1, buffer.length - 1)] - buffer[before]) * (offset - before);
    }
    return wave;
  }
  function mixerFFT(wave) {
    // Flash-compatible spectrum spacing uses 512 captured samples padded to 2048.
    var size = 2048, real = new Float64Array(size), imaginary = new Float64Array(size);
    real.set(wave);
    for (var i = 1, reversed = 0; i < size; i++) {
      var bit = size >> 1;
      while (reversed & bit) { reversed ^= bit; bit >>= 1; }
      reversed ^= bit;
      if (i < reversed) { var swap = real[i]; real[i] = real[reversed]; real[reversed] = swap; }
    }
    for (var span = 2; span <= size; span <<= 1) {
      var half = span >> 1;
      for (var j = 0; j < half; j++) {
        var angle = -2 * Math.PI * j / span, cos = Math.cos(angle), sin = Math.sin(angle);
        for (var i = j; i < size; i += span) {
          var paired = i + half;
          var r = cos * real[paired] - sin * imaginary[paired];
          var m = sin * real[paired] + cos * imaginary[paired];
          real[paired] = real[i] - r; imaginary[paired] = imaginary[i] - m;
          real[i] += r; imaginary[i] += m;
        }
      }
    }
    return real.subarray(0, 512).map(function (value, k) {
      // Flash's spectrum uses the log of the raw FFT magnitude and floors quiet bins.
      return Math.log(Math.max(1, Math.hypot(value, imaginary[k]))) / 4;
    });
  }
  SoundMixer.computeSpectrum = function (output, fft, stretchFactor) {
    if (!(output instanceof ByteArray)) throw new TypeError('computeSpectrum requires a ByteArray');
    if (SoundMixer.areSoundsInaccessible()) return;
    var rate = mixerGraph && mixerGraph.context.sampleRate || 44100;
    var stretch = Math.max(0, stretchFactor | 0);
    output.length = 2048;
    output.position = 0;
    for (var side of ['left', 'right']) {
      var samples = null;
      if (mixerInputCount && mixerGraph && mixerGraph.context.state !== 'suspended') {
        try { samples = mixerWaveform(mixerGraph[side], rate); } catch (_) {}
      }
      if (fft && samples) samples = mixerFFT(samples);
      for (var i = 0; i < 256; i++) {
        var index = stretch ? Math.floor(i / Math.max(1, stretch - 1)) : i * 2;
        var value = samples ? samples[index] : 0;
        output.writeFloat(Math.min(1, Math.max(-1, value || 0)));
      }
    }
    output.position = 0;
  };

  function SoundChannel() {
    EventDispatcher.call(this);
    this._position = 0;
    this._soundTransform = null;
    this._audio = null;
    this._audioContext = null;
    this._panner = null;
    this._sourceNode = null;
    this._splitter = null;
    this._merger = null;
    this._routeGains = null;
    this._leftAnalyser = null;
    this._rightAnalyser = null;
    this.soundTransform = new SoundTransform();
  }
  SoundChannel.prototype = Object.create(EventDispatcher.prototype);
  SoundChannel.prototype.constructor = SoundChannel;
  SoundChannel.prototype.stop = function () {
    this._stopped = true;
    if (this._releaseStreamEvents) this._releaseStreamEvents();
    if (this._mixerRouted) { mixerInputCount--; this._mixerRouted = false; }
    if (this._releaseMixerSound) { this._releaseMixerSound(); this._releaseMixerSound = null; }
    if (this._swoofSoundScope) {
      this._swoofSoundScope.channels.delete(this);
      this._swoofSoundScope = null;
    }
    if (this._audio) {
      if (this._mediaError) {
        try { this._audio.removeEventListener('error', this._mediaError); } catch (_) {}
        this._mediaError = null;
      }
      if (this._ended) {
        try { this._audio.removeEventListener('ended', this._ended); } catch (_) {}
        this._ended = null;
      }
      try { if (this._sourceNode) this._sourceNode.disconnect(); } catch (_) {}
      try { if (this._panner) this._panner.disconnect(); } catch (_) {}
      try { if (this._splitter) this._splitter.disconnect(); } catch (_) {}
      try { if (this._merger) this._merger.disconnect(); } catch (_) {}
      if (this._routeGains) for (var i = 0; i < this._routeGains.length; i++) {
        try { this._routeGains[i].disconnect(); } catch (_) {}
      }
      this._position = (this._audio.currentTime || 0) * 1000;
      try { this._audio.pause(); this._audio.currentTime = 0; } catch (_) {}
      this._audio = null;
      this._audioContext = null;
      this._sourceNode = this._panner = this._splitter = this._merger = this._routeGains = null;
      this._leftAnalyser = this._rightAnalyser = null;
    }
    var transform = this._soundTransform;
    if (transform && transform._channels) {
      var index = transform._channels.indexOf(this);
      if (index >= 0) transform._channels.splice(index, 1);
    }
  };
  SoundChannel.prototype._applyTransform = function () {
    var audio = this._audio, transform = this.soundTransform;
    if (!audio || !transform) return;
    applyMixerVolume(audio, transform.volume);
    try {
      if (!this._sourceNode && analyzableMedia(audio)) {
        var context = soundAudioContext();
        if (!context) return;
        var graph = soundMixerGraph(context);
        var destination = graph ? graph.input : context.destination;
        resumeSoundContext(context);
        this._audioContext = context;
        this._sourceNode = context.createMediaElementSource(audio);
        this._panner = context.createStereoPanner ? context.createStereoPanner() : null;
        if (context.createChannelSplitter && context.createAnalyser) {
          this._splitter = context.createChannelSplitter(2);
          this._leftAnalyser = context.createAnalyser();
          this._rightAnalyser = context.createAnalyser();
          this._leftAnalyser.fftSize = this._rightAnalyser.fftSize = 256;
          this._sourceNode.connect(this._splitter);
          this._splitter.connect(this._leftAnalyser, 0);
          this._splitter.connect(this._rightAnalyser, 1);
        }
        if (this._splitter && context.createChannelMerger && context.createGain) {
          this._merger = context.createChannelMerger(2);
          this._routeGains = [context.createGain(), context.createGain(), context.createGain(), context.createGain()];
          this._splitter.connect(this._routeGains[0], 0); this._routeGains[0].connect(this._merger, 0, 0);
          this._splitter.connect(this._routeGains[1], 0); this._routeGains[1].connect(this._merger, 0, 1);
          this._splitter.connect(this._routeGains[2], 1); this._routeGains[2].connect(this._merger, 0, 0);
          this._splitter.connect(this._routeGains[3], 1); this._routeGains[3].connect(this._merger, 0, 1);
          if (this._panner) { this._merger.connect(this._panner); this._panner.connect(destination); }
          else this._merger.connect(destination);
        } else if (this._panner) {
          this._sourceNode.connect(this._panner);
          this._panner.connect(destination);
        } else this._sourceNode.connect(destination);
        if (graph) { this._mixerRouted = true; mixerInputCount++; }
      }
      if (this._routeGains) {
        var coeffs = [transform.leftToLeft, transform.leftToRight, transform.rightToLeft, transform.rightToRight];
        for (var gi = 0; gi < this._routeGains.length; gi++) this._routeGains[gi].gain.value = isFinite(+coeffs[gi]) ? +coeffs[gi] : 0;
      }
      if (this._panner) this._panner.pan.value = Math.max(-1, Math.min(1, +transform.pan || 0));
    } catch (_) {}
  };
  Object.defineProperty(SoundChannel.prototype, 'soundTransform', {
    get: function () { return this._soundTransform || (this._soundTransform = new SoundTransform()); },
    set: function (value) {
      var old = this._soundTransform;
      if (old && old._channels) {
        var oldIndex = old._channels.indexOf(this);
        if (oldIndex >= 0) old._channels.splice(oldIndex, 1);
      }
      this._soundTransform = value || new SoundTransform();
      if (this._soundTransform._channels && this._soundTransform._channels.indexOf(this) < 0) this._soundTransform._channels.push(this);
      this._applyTransform();
    },
    configurable: true,
  });
  Object.defineProperty(SoundChannel.prototype, 'position', {
    get: function () { return this._audio ? (this._audio.currentTime || 0) * 1000 : this._position; },
    configurable: true,
  });
  function channelPeak(analyser) {
    if (!analyser || !analyser.getFloatTimeDomainData) return 0;
    var samples = new Float32Array(analyser.fftSize || 256);
    try { analyser.getFloatTimeDomainData(samples); } catch (_) { return 0; }
    var peak = 0;
    for (var i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
    return peak;
  }
  Object.defineProperty(SoundChannel.prototype, 'leftPeak', { get: function () { return channelPeak(this._leftAnalyser); } });
  Object.defineProperty(SoundChannel.prototype, 'rightPeak', { get: function () { return channelPeak(this._rightAnalyser); } });

  function createMovieSoundScope(getHost) {
    var scope = { channels: new Set(), loads: new Set(), stopped: false };
    function MovieSound(request, context) {
      this._swoofSoundScope = scope;
      this._swoofSoundHost = getHost;
      Sound.call(this, request, context);
    }
    MovieSound.prototype = Object.create(Sound.prototype, { constructor: { value: MovieSound } });
    Object.defineProperty(MovieSound, Symbol.hasInstance, { value: function (value) {
      return Function.prototype[Symbol.hasInstance].call(this === MovieSound ? Sound : this, value);
    } });
    MovieSound.__swoofQualifiedName = 'flash.media.Sound';
    return { Sound: MovieSound, stopAll: function () {
      scope.stopped = true;
      for (var channel of scope.channels) channel.stop();
      for (var sound of scope.loads) sound._cancelSoundLoad();
    } };
  }

  function soundHost(sound) {
    var host = sound._swoofSoundHost;
    return typeof host === 'function' ? host() : host || global.__swoof;
  }

  function ID3Info() {
    this.album = this.artist = this.comment = this.genre =
      this.songName = this.track = this.year = null;
  }

  function id3Latin1(bytes) {
    var chunks = [];
    for (var i = 0; i < bytes.length; i += 8192) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
    }
    return chunks.join('');
  }

  function id3Size(bytes, start, shift, width) {
    var size = 0;
    for (var i = start; i < start + (width || 4); i++) {
      if (shift === 7 && bytes[i] >= 128) return -1;
      size = size * (1 << shift) + bytes[i];
    }
    return size;
  }

  function id3Unsync(bytes) {
    var result = new Uint8Array(bytes.length);
    var end = 0;
    for (var i = 0; i < bytes.length; i++) {
      result[end++] = bytes[i];
      if (bytes[i] === 255 && bytes[i + 1] === 0) i++;
    }
    return result.subarray(0, end);
  }

  function id3Text(bytes, encoding) {
    if (encoding === 0) return id3Latin1(bytes).split(String.fromCharCode(0))[0];
    var label = encoding === 3 ? 'utf-8' : encoding === 2 || bytes[0] === 254 ? 'utf-16be' : 'utf-16le';
    return new TextDecoder(label).decode(bytes).split(String.fromCharCode(0))[0];
  }

  var id3Fields = {
    TALB: 'album', TPE1: 'artist', COMM: 'comment', TCON: 'genre',
    TIT2: 'songName', TRCK: 'track', TYER: 'year', TDRC: 'year',
    TAL: 'album', TP1: 'artist', COM: 'comment', TCO: 'genre',
    TT2: 'songName', TRK: 'track', TYE: 'year',
  };
  // ID3v2.3 Appendix A lists the original ID3v1 genres and Winamp extensions.
  var id3Genres = ('Blues|Classic Rock|Country|Dance|Disco|Funk|Grunge|Hip-Hop|Jazz|Metal|' +
    'New Age|Oldies|Other|Pop|R&B|Rap|Reggae|Rock|Techno|Industrial|' +
    'Alternative|Ska|Death Metal|Pranks|Soundtrack|Euro-Techno|Ambient|Trip-Hop|Vocal|Jazz+Funk|' +
    'Fusion|Trance|Classical|Instrumental|Acid|House|Game|Sound Clip|Gospel|Noise|' +
    'AlternRock|Bass|Soul|Punk|Space|Meditative|Instrumental Pop|Instrumental Rock|Ethnic|Gothic|' +
    'Darkwave|Techno-Industrial|Electronic|Pop-Folk|Eurodance|Dream|Southern Rock|Comedy|Cult|Gangsta|' +
    'Top 40|Christian Rap|Pop/Funk|Jungle|Native American|Cabaret|New Wave|Psychadelic|Rave|Showtunes|' +
    'Trailer|Lo-Fi|Tribal|Acid Punk|Acid Jazz|Polka|Retro|Musical|Rock & Roll|Hard Rock|' +
    'Folk|Folk-Rock|National Folk|Swing|Fast Fusion|Bebob|Latin|Revival|Celtic|Bluegrass|' +
    'Avantgarde|Gothic Rock|Progressive Rock|Psychedelic Rock|Symphonic Rock|Slow Rock|Big Band|Chorus|Easy Listening|Acoustic|' +
    'Humour|Speech|Chanson|Opera|Chamber Music|Sonata|Symphony|Booty Bass|Primus|Porn Groove|' +
    'Satire|Slow Jam|Club|Tango|Samba|Folklore|Ballad|Power Ballad|Rhythmic Soul|Freestyle|' +
    'Duet|Punk Rock|Drum Solo|A cappella|Euro-House|Dance Hall').split('|');

  function readSoundId3v2(bytes) {
    if (bytes.length < 10 || bytes[0] !== 73 || bytes[1] !== 68 || bytes[2] !== 51) return null;
    var version = bytes[3];
    if (version < 2 || version > 4) return null;
    var flags = bytes[5], size = id3Size(bytes, 6, 7);
    if (size <= 0 || size > bytes.length - 10) return null;
    var shortFrames = version === 2;
    if (shortFrames && (flags & 64)) return null; // ID3v2.2 tag compression was never specified.
    var tag = bytes.subarray(10, 10 + size);
    if (version < 4 && (flags & 128)) tag = id3Unsync(tag);
    var start = 0;
    if (flags & 64) {
      if (tag.length < 4) return null;
      var extendedSize = id3Size(tag, 0, version === 4 ? 7 : 8);
      if (extendedSize < 6) return null;
      start = extendedSize + (version === 3 ? 4 : 0);
    }
    var info = null;
    var idWidth = shortFrames ? 3 : 4;
    var headerWidth = shortFrames ? 6 : 10;
    while (start + headerWidth <= tag.length) {
      var id = id3Latin1(tag.subarray(start, start + idWidth));
      if (!/^[A-Z0-9]+$/.test(id)) break;
      var length = id3Size(tag, start + idWidth, version === 4 ? 7 : 8, idWidth);
      var format = shortFrames ? 0 : tag[start + 9];
      start += headerWidth;
      if (length < 0 || start + length > tag.length) break;
      var data = tag.subarray(start, start + length);
      start += length;
      if ((version === 3 && (format & 0xe0)) || (version === 4 && (format & 0x4c))) continue;
      if (version === 4 && ((flags & 128) || (format & 2))) data = id3Unsync(data);
      if (version === 4 && (format & 1)) data = data.subarray(4);
      var comment = id === 'COM' || id === 'COMM';
      if (!data.length || data[0] > (shortFrames ? 1 : 3) ||
          (!comment && (id[0] !== 'T' || id === 'TXX' || id === 'TXXX'))) continue;
      var encoding = data[0], textStart = 1;
      if (comment) {
        var stride = encoding === 1 || encoding === 2 ? 2 : 1;
        textStart = 4;
        while (textStart + stride <= data.length) {
          var terminator = data[textStart] === 0 && (stride === 1 || data[textStart + 1] === 0);
          textStart += stride;
          if (terminator) break;
        }
      }
      if (textStart >= data.length) continue;
      var value = id3Text(data.subarray(textStart), encoding);
      if (!value) continue;
      if (!info) info = new ID3Info();
      if (info[id] == null) info[id] = value;
      var property = id3Fields[id];
      if (property && info[property] == null) info[property] = value;
    }
    return info;
  }

  function readSoundId3(bytes) {
    var info = readSoundId3v2(bytes);
    if (bytes.length < 128) return info;
    var tail = bytes.subarray(bytes.length - 128);
    if (tail[0] !== 84 || tail[1] !== 65 || tail[2] !== 71) return info;
    var hasTrack = tail[125] === 0 && tail[126] !== 0;
    var fields = [
      ['songName', 3, 33], ['artist', 33, 63], ['album', 63, 93],
      ['year', 93, 97], ['comment', 97, hasTrack ? 125 : 127],
    ];
    for (var [name, start, end] of fields) {
      var value = id3Text(tail.subarray(start, end), 0).trimEnd();
      if (!value) continue;
      if (!info) info = new ID3Info();
      if (info[name] == null) info[name] = value;
    }
    var genre = id3Genres[tail[127]];
    if (hasTrack || genre) {
      if (!info) info = new ID3Info();
      if (hasTrack && info.track == null) info.track = String(tail[126]);
      if (genre && info.genre == null) info.genre = genre;
    }
    return info;
  }

  var soundUrlPrefixLimit = 65536;
  async function readUrlSoundPrefix(url, signal) {
    var response = await global.fetch(url, {
      headers: { Range: 'bytes=0-' + (soundUrlPrefixLimit - 1) },
      signal: signal,
    });
    if (!response.body) return null;
    var reader = response.body.getReader();
    var length = 0, ended = false;
    try {
      if (signal.aborted || (response.status !== 200 && response.status !== 206)) return null;
      var range = /^bytes 0-(\d+)\/(\d+|\*)$/.exec(response.headers.get('Content-Range') || '');
      // A CORS response may hide Content-Range. The request starts at zero,
      // but without its total we cannot treat a partial response as the file.
      if (response.status === 206 && response.headers.has('Content-Range') && !range) return null;
      var buffer = new Uint8Array(soundUrlPrefixLimit);
      while (length < buffer.length) {
        var chunk = await reader.read();
        if (chunk.done) { ended = true; break; }
        var bytes = chunk.value.subarray(0, buffer.length - length);
        buffer.set(bytes, length);
        length += bytes.length;
      }
      var prefix = buffer.subarray(0, length);
      var whole = response.status === 200 ? ended : range && Number(range[1]) + 1 === length && Number(range[2]) === length;
      return { bytes: prefix, whole: Boolean(whole) };
    } finally {
      if (!ended) reader.cancel().catch(function () {});
      reader.releaseLock();
    }
  }

  async function readUrlSoundId3Footer(url, signal) {
    var response = await global.fetch(url, { headers: { Range: 'bytes=-128' }, signal: signal });
    if (!response.body) return null;
    var reader = response.body.getReader();
    var ended = false;
    try {
      // A 200 response means the server ignored the range. Cancel before reading.
      var range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') || '');
      if (signal.aborted || response.status !== 206 || !range) return null;
      var start = Number(range[1]), end = Number(range[2]), total = Number(range[3]);
      if (!Number.isSafeInteger(total) || total < 128 || start !== total - 128 || end !== total - 1) return null;
      var footer = new Uint8Array(128), length = 0;
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) { ended = true; break; }
        if (chunk.value.length > footer.length - length) return null;
        footer.set(chunk.value, length);
        length += chunk.value.length;
      }
      return length === footer.length ? readSoundId3(footer) : null;
    } finally {
      if (!ended) reader.cancel().catch(function () {});
      reader.releaseLock();
    }
  }

  var extractionAudioContext;
  function decodeSoundForExtraction(bytes) {
    var Context = global.OfflineAudioContext || global.webkitOfflineAudioContext;
    if (!Context || !bytes.length) return null;
    try {
      if (!extractionAudioContext) extractionAudioContext = new Context(2, 1, 44100);
      // Web Audio takes ownership of this ArrayBuffer.
      return Promise.resolve(extractionAudioContext.decodeAudioData(new Uint8Array(bytes).buffer))
        .catch(function () { return null; });
    } catch (_) {
      return null;
    }
  }

  function SoundLoaderContext(bufferTime, checkPolicyFile) {
    this.bufferTime = bufferTime === undefined ? 1000 : Number(bufferTime);
    this.checkPolicyFile = !!checkPolicyFile;
  }

  function Sound(request, context) {
    EventDispatcher.call(this);
    this.length = 0;
    this.url = null;
    this.bytesLoaded = 0;
    this.bytesTotal = 0;
    this.isStreaming = false;
    this._id = null;
    this._channel = null;
    this._channels = new Set();
    this._audio = null;
    this._id3 = null;
    this._extractionPcm = null;
    this._extractionPosition = 0;
    if (request != null) this.load(request, context);
  }
  Sound.prototype = Object.create(EventDispatcher.prototype);
  Sound.prototype.constructor = Sound;
  Object.defineProperties(Sound.prototype, {
    duration: { get: function () { return this.length; } },
    position: { get: function () { return this._channel ? this._channel.position : 0; } },
    id3: { get: function () { return this._id3; } },
    isBuffering: { get: function () {
      for (var channel of this._channels) {
        if (channel._streamBuffering) return true;
      }
      return false;
    } },
  });
  Sound.prototype.setVolume = function (value) {
    this._volume = Math.max(0, Math.min(100, +value || 0));
    if (this._channel) this._channel.soundTransform.volume = this._volume / 100;
  };
  Sound.prototype.getVolume = function () { return this._volume == null ? 100 : this._volume; };
  Sound.prototype.load = function (req, context) {
    var self = this;
    var scope = this._swoofSoundScope;
    if (scope && scope.stopped) return;
    this._cancelSoundLoad();
    var generation = this._loadGeneration;
    this._closedSound = false;
    this._loadingSound = true;
    this._streamBufferTime = Math.max(0, Number(context?.bufferTime ?? 1000) || 0) / 1000;
    this.length = this.bytesLoaded = this.bytesTotal = 0;
    this._id3 = null;
    if (scope) scope.loads.add(this);
    var url = req && (req.url || req) || this.url;
    if (!url || typeof Audio === 'undefined') {
      setTimeout(function () {
        if (!self._finishSoundLoad(generation)) return;
        try { self.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, 'No audio source available')); } catch (_) {}
      }, 0);
      return;
    }
    this.url = url;
    var policy = context && context.checkPolicyFile && Security._checkPolicyFiles(url);
    if (policy) {
      this._loadPolicy = policy.then(function () {
        if (self._loadGeneration !== generation) return;
        self._loadPolicy = null;
        self._loadAudio(url, generation);
      });
    } else this._loadAudio(url, generation);
  };
  Sound.prototype.loadCompressedDataFromByteArray = function (bytes, bytesLength) {
    var scope = this._swoofSoundScope;
    if (scope && scope.stopped) return;
    if (!(bytes instanceof ByteArray)) throw new TypeError('Expected a ByteArray');
    var length = bytesLength >>> 0;
    if (length > bytes.bytesAvailable) throw new RangeError('Not enough bytes to read the MP3 data');
    var begin = bytes.position;
    var raw = bytes._getU8().subarray(begin, begin + length);
    var url = 'data:audio/mpeg;base64,' + btoa(id3Latin1(raw));
    var info = readSoundId3(raw);
    bytes.position = begin + length;
    this._cancelSoundLoad();
    var generation = this._loadGeneration;
    this._closedSound = false;
    this._loadingSound = true;
    if (scope) scope.loads.add(this);
    this.url = null;
    this.length = 0;
    this.bytesLoaded = this.bytesTotal = length;
    this._id3 = info;
    this._loadAudio(url, generation, decodeSoundForExtraction(raw));
    if (info && this._loadGeneration === generation) {
      this.dispatchEvent(new Event(Event.ID3));
    }
  };
  Sound.prototype.extract = function (target, length, startPosition) {
    if (!(target instanceof ByteArray)) throw new TypeError('Expected a ByteArray target');
    var pcm = this._extractionPcm;
    if (!pcm || !Number.isFinite(+length) || length <= 0) return 0;
    var position = startPosition === undefined || +startPosition === -1
      ? this._extractionPosition : Math.trunc(+startPosition);
    if (!Number.isFinite(position) || position < 0) return 0;
    position = Math.min(position, pcm.length);
    var count = Math.min(Math.floor(+length), pcm.length - position);
    if (!count) return 0;
    var left = pcm.getChannelData(0);
    var right = pcm.numberOfChannels === 1 ? left : pcm.getChannelData(1);
    var end = position + count;
    for (var i = position; i < end; i++) {
      target.writeFloat(left[i]);
      target.writeFloat(right[i]);
    }
    this._extractionPosition = end;
    return count;
  };
  Sound.prototype._probeSoundBytes = function (url, generation) {
    if (typeof global.fetch !== 'function' || typeof global.AbortController !== 'function') return;
    try {
      var resolved = new URL(url, global.location?.href);
      if (!/^https?:$/.test(resolved.protocol) || !/\.mp3$/i.test(resolved.pathname)) return;
    } catch (_) { return; }
    var controller = new global.AbortController();
    var self = this;
    this._soundByteProbe = controller;
    function active() {
      return !controller.signal.aborted && self._loadGeneration === generation;
    }
    readUrlSoundPrefix(resolved.href, controller.signal).then(async function (result) {
      if (!result || !active()) return;
      var info = result.whole ? readSoundId3(result.bytes) : readSoundId3v2(result.bytes);
      var bytes = result.bytes;
      var hasV2Header = bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51;
      if (!result.whole && bytes.length >= 3 && !hasV2Header) {
        info = await readUrlSoundId3Footer(resolved.href, controller.signal);
        if (!active()) return;
      }
      if (info) {
        self._id3 = info;
        self.dispatchEvent(new Event(Event.ID3));
      }
      if (!result.whole || !active()) return;
      var pcm = await decodeSoundForExtraction(result.bytes);
      if (active() && pcm?.numberOfChannels > 0 && pcm.sampleRate === 44100) self._extractionPcm = pcm;
    }).catch(function () {}).finally(function () {
      if (self._soundByteProbe !== controller) return;
      self._soundByteProbe = null;
      if (!self._loadingSound) self._swoofSoundScope?.loads.delete(self);
    });
  };
  Sound.prototype._finishSoundLoad = function (generation) {
    if (this._loadGeneration !== generation || !this._loadingSound) return false;
    this._loadingSound = false;
    if (!this._soundByteProbe) this._swoofSoundScope?.loads.delete(this);
    if (this._audio) {
      this._audio.oncanplaythrough = this._audio.onerror = this._audio.onloadstart =
        this._audio.onloadedmetadata = this._audio.onprogress = this._audio.onsuspend = null;
    }
    return true;
  };
  Sound.prototype._cancelSoundLoad = function () {
    this._loadGeneration = (this._loadGeneration || 0) + 1;
    this._loadPolicy = null;
    this._soundByteProbe?.abort();
    this._soundByteProbe = null;
    this._swoofSoundScope?.loads.delete(this);
    this._streamBufferTime = null;
    this._extractionPcm = null;
    this._extractionPosition = 0;
    this._finishSoundLoad(this._loadGeneration);
    if (!this._audio) return;
    try {
      this._audio.pause();
      this._audio.removeAttribute?.('src');
      this._audio.load?.();
    } catch (_) {}
    this._audio = null;
  };
  function soundMediaFullyBuffered(audio) {
    var duration = audio?.duration, buffered = audio?.buffered;
    return Number.isFinite(duration) && duration > 0 && buffered?.length === 1 &&
      buffered.start(0) <= 0.001 && buffered.end(0) >= duration - 0.001;
  }

  Sound.prototype._loadAudio = function (url, generation, extractionDecode) {
    var self = this;
    try {
      var audio = new Audio();
      audio.preload = 'auto';
      this._audio = audio;
      var started = global.performance?.now?.();
      var opened = false, playable = false, hasNativeTotal = this.bytesTotal > 0;
      var extractionPending = !!extractionDecode;
      function active() { return self._loadingSound && self._loadGeneration === generation; }
      function open() {
        if (!active() || opened) return;
        opened = true;
        try { self.dispatchEvent(new Event(Event.OPEN)); } catch (_) {}
        if (active() && self.url) self._probeSoundBytes(url, generation);
      }
      function update(event) {
        if (!active()) return;
        open();
        if (!active()) return;
        var duration = audio.duration;
        if (Number.isFinite(duration)) self.length = duration * 1000;
        var loaded = self.bytesLoaded, total = self.bytesTotal;
        if (Number.isSafeInteger(event?.loaded) && event.loaded > loaded) loaded = event.loaded;
        if (event?.lengthComputable && Number.isSafeInteger(event.total) && event.total > 0) {
          hasNativeTotal = true;
          total = Math.max(total, event.total);
        }
        if (started != null) {
          var entries = global.performance.getEntriesByName?.(audio.currentSrc || audio.src, 'resource') || [];
          for (var entry of entries) {
            if (entry.initiatorType === 'audio' && entry.startTime >= started &&
                entry.responseStatus === 200 && entry.decodedBodySize > 0) {
              loaded = Math.max(loaded, entry.decodedBodySize);
              total = Math.max(total, entry.decodedBodySize);
              hasNativeTotal = true;
            }
          }
        }
        if (total) total = Math.max(loaded, total);
        if (loaded !== self.bytesLoaded || total !== self.bytesTotal) {
          self.bytesLoaded = loaded;
          self.bytesTotal = total;
          try { self.dispatchEvent(new ProgressEvent(ProgressEvent.PROGRESS, false, false, loaded, total)); } catch (_) {}
        }
        if (!active() || !playable || extractionPending) return;
        // Media readiness alone does not establish that download is complete.
        if (!(hasNativeTotal && loaded >= total) && !soundMediaFullyBuffered(audio)) return;
        if (self._finishSoundLoad(generation)) {
          try { self.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
        }
      }
      audio.onloadstart = open;
      audio.onprogress = audio.onsuspend = audio.onloadedmetadata = update;
      audio.oncanplaythrough = function () { playable = true; update(); };
      audio.onerror = function () {
        if (!self._finishSoundLoad(generation)) return;
        self._soundByteProbe?.abort();
        var message = audio.error?.message || 'Could not load audio: ' + url;
        try { self.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, message)); } catch (_) {}
      };
      if (extractionDecode) {
        function settleExtraction(pcm) {
          if (!active()) return;
          extractionPending = false;
          if (pcm?.numberOfChannels > 0 && pcm.sampleRate === 44100) self._extractionPcm = pcm;
          // Native media remains authoritative for whether playback is ready.
          if (playable) update();
        }
        extractionDecode.then(settleExtraction);
      }
      audio.src = url;
    } catch (error) {
      setTimeout(function () {
        if (!self._finishSoundLoad(generation)) return;
        try { self.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, error.message)); } catch (_) {}
      }, 0);
    }
  };
  /** AS2: attachSound(id) then start(). id is library linkage / character id. */
  Sound.prototype.attachSound = function (id) {
    var host = soundHost(this);
    var symbol = host?.exportAssets?.find(function (symbol) { return symbol.name === id; });
    this._id = symbol ? symbol.id : id;
    var asset = host?.assets?.find(function (asset) { return asset.id === this._id; }, this);
    if (asset?.sampleRate) this.length = asset.sampleCount / asset.sampleRate * 1000;
    else this.length = 0;
  };
  Sound.prototype.start = function (secondsOffset, loops) {
    return this.play((Number(secondsOffset) || 0) * 1000, loops);
  };
  Sound.prototype.play = function (startTime, loops, sndTransform) {
    var self = this, ch = new SoundChannel();
    var scope = this._swoofSoundScope;
    if (scope && scope.stopped) { ch.stop(); return ch; }
    if (scope) { scope.channels.add(ch); ch._swoofSoundScope = scope; }
    this._channels.add(ch);
    var release = registerMixerSound(function () { ch.stop(); }, function () { return ch._audio; },
      function () { applyMixerVolume(ch._audio, ch.soundTransform.volume); });
    ch._releaseMixerSound = function () { self._channels.delete(ch); release(); };
    ch.soundTransform = sndTransform || new SoundTransform(this.getVolume() / 100, 0);
    this._channel = ch;
    var policy = this._loadPolicy;
    if (policy) {
      var generation = this._loadGeneration;
      policy.then(function () {
        if (ch._stopped) return;
        if (self._loadGeneration === generation) self._playAudio(ch, startTime, loops);
        else ch.stop();
      });
    } else this._playAudio(ch, startTime, loops);
    return ch;
  };
  Sound.prototype._playAudio = function (ch, startTime, loops) {
    var id = this._id;
    var loaded = soundHost(this)?.loaded;
    var src = this._audio;
    var urlPlayback = !!src && this._streamBufferTime != null;
    if (!src && loaded && id != null && loaded[id]) src = loaded[id];
    if (!src && this.url && !this._closedSound && typeof Audio !== 'undefined') {
      try { src = new Audio(this.url); urlPlayback = true; } catch (_) { src = null; }
    }
    if (!src || typeof Audio === 'undefined') { ch.stop(); return; }
    try {
      var a = src.cloneNode ? src.cloneNode(true) : new Audio(src.src || src);
      var repeatCount = Math.max(0, loops | 0);
      var repeatsLeft = repeatCount;
      var startSeconds = (+startTime || 0) / 1000;
      a.loop = false;
      if (startSeconds) a.currentTime = startSeconds;
      ch._audio = a;
      ch._urlSoundPlayback = urlPlayback;
      rememberMixerMedia(a);
      ch._applyTransform();
      var self = this;
      function startPlayback() {
        var play = a.play();
        if (play && play.catch) play.catch(function () { if (ch._audio === a) ch.stop(); });
      }
      ch._ended = function () {
        if (ch._stopped || ch._audio !== a) return;
        if (repeatsLeft > 1) {
          repeatsLeft--;
          try { a.currentTime = startSeconds; startPlayback(); } catch (_) { ch.stop(); }
          return;
        }
        ch.stop();
        try { ch.dispatchEvent(new Event(Event.SOUND_COMPLETE)); } catch (_) {}
        if (self._channel === ch && typeof self.onSoundComplete === 'function') self.onSoundComplete();
      };
      a.addEventListener('ended', ch._ended);
      ch._mediaError = function () { if (ch._audio === a) ch.stop(); };
      a.addEventListener('error', ch._mediaError);
      if (this._streamBufferTime == null || typeof a.readyState !== 'number') startPlayback();
      else startBufferedSound(ch, a, this._streamBufferTime, startPlayback);
    } catch (_) { ch.stop(); }
  };
  function startBufferedSound(channel, audio, seconds, play) {
    var readinessEvents = ['loadeddata', 'canplay', 'canplaythrough', 'progress', 'seeked'];
    function clearReadiness() {
      for (var type of readinessEvents) audio.removeEventListener(type, check);
    }
    function waiting() { channel._streamBuffering = true; }
    function playing() { channel._streamBuffering = false; }
    function check() {
      if (channel._stopped || audio.seeking || audio.readyState < 2) return;
      var position = audio.currentTime || 0;
      var requiredEnd = Math.min(Number.isFinite(audio.duration) ? audio.duration : Infinity, position + seconds);
      var buffered = audio.buffered;
      var ready = seconds === 0 || requiredEnd <= position;
      for (var i = 0; !ready && i < buffered?.length; i++) {
        ready = buffered.start(i) <= position + 0.001 && buffered.end(i) >= requiredEnd - 0.001;
      }
      if (!ready) return;
      clearReadiness();
      try { play(); } catch (_) { channel.stop(); }
    }
    channel._releaseStreamEvents = function () {
      clearReadiness();
      audio.removeEventListener('waiting', waiting);
      audio.removeEventListener('playing', playing);
      channel._streamBuffering = false;
      channel._releaseStreamEvents = null;
    };
    for (var type of readinessEvents) audio.addEventListener(type, check);
    audio.addEventListener('waiting', waiting);
    audio.addEventListener('playing', playing);
    waiting();
    check();
  }
  Sound.prototype.stop = function () {
    if (this._channel) this._channel.stop();
    this._channel = null;
  };
  Sound.prototype.close = function () {
    this._closedSound = true;
    this._cancelSoundLoad();
    for (var channel of this._channels) {
      var audio = channel._audio;
      if (channel._urlSoundPlayback && audio && !audio.paused && !audio.seeking &&
          !channel._streamBuffering && soundMediaFullyBuffered(audio)) continue;
      channel.stop();
      try { audio?.removeAttribute?.('src'); audio?.load?.(); } catch (_) {}
    }
    if (this._channel?._stopped) this._channel = null;
  };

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
  var mouseCursorCanvas = null;
  var mouseCursorStageWrap = null;
  var mouseCursorTarget = null;
  var mouseCursorLegacyControl = false;
  var registeredMouseCursors = new Map();
  var mouseCursorAnimation = null;
  function MouseCursorData() {
    this.data = null;
    this.frameRate = 0;
    this.hotSpot = new Point();
  }
  function mouseCursorFrameStyle(bitmap, hotSpot) {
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
  function syncMouseCursorAnimation(cursor) {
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
  function cursorFlag(field, fallback) {
    return {
      get: function () { return this[field] ?? fallback; },
      set: function (value) {
        this[field] = !!value;
        if (this === mouseCursorTarget) updateMouseCursor();
      },
    };
  }
  function cssMouseCursor() {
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
  function updateMouseCursor() {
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
  function setMouseCursorTarget(target, legacyControl = false) {
    mouseCursorTarget = target;
    mouseCursorLegacyControl = legacyControl;
    updateMouseCursor();
  }
  var Mouse = {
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
  var keyboardDown = Object.create(null);
  var keyboardLastCode = 0;
  var keyboardLastChar = 0;
  var Key = {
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
  var namedKeyboardCodes = Object.assign(Object.create(null), {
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
  function keyboardCode(e) {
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
  function keyboardCharCode(e) {
    if (!e) return 0;
    if (e.charCode) return e.charCode | 0;
    if (e.key === 'Space' || e.key === 'Spacebar') return Keyboard.SPACE;
    return typeof e.key === 'string' && e.key.length === 1 ? e.key.charCodeAt(0) : 0;
  }
  function updateKeyboardLocks(e) {
    if (typeof e.getModifierState !== 'function') return;
    Keyboard.capsLock = !!e.getModifierState('CapsLock');
    Keyboard.numLock = !!e.getModifierState('NumLock');
  }
  function clearKeyboardState() {
    Object.keys(keyboardDown).forEach(function (code) { delete keyboardDown[code]; });
    releaseKeyboardButton(false);
  }
  function releaseKeyboardButton(activate, nativeEvent) {
    var capture = _keyboardButtonCapture;
    if (!capture) return;
    _keyboardButtonCapture = null;
    var button = capture.button, x = stageSingleton.mouseX, y = stageSingleton.mouseY;
    setMovieClipButtonState(button, mouseCursorTarget === button ? '_over' : '_up');
    dispatchButtonEvent(button, MouseEvent.MOUSE_UP, x, y, nativeEvent);
    if (activate && buttonIsKeyboardTarget(button)) dispatchButtonEvent(button, MouseEvent.CLICK, x, y, nativeEvent);
  }
  function setMovieClipButtonState(clip, label) {
    if (clip instanceof MovieClip && clip.buttonMode && clip.enabled !== false) {
      clip._swoofLocalTimeline?.gotoButtonState?.(label);
    }
  }
  function buttonIsKeyboardTarget(button) {
    var buttonMode = button instanceof SimpleButton || button instanceof Sprite && button.buttonMode;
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
      try { target.dispatchEvent(event); } catch (_) {}
      if (code === 9) advanceStageFocus(!!e.shiftKey, e);
      if ((code === Keyboard.ENTER || code === Keyboard.SPACE) && buttonIsKeyboardTarget(target)) {
        if (!_keyboardButtonCapture && !e.repeat && !e.defaultPrevented) {
          _keyboardButtonCapture = { button: target, code: code };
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
      try { target.dispatchEvent(event); } catch (_) {}
      if (_keyboardButtonCapture && code === _keyboardButtonCapture.code) {
        releaseKeyboardButton(!e.defaultPrevented, e);
        if (e.preventDefault) e.preventDefault();
      }
    }, true);
    window.addEventListener('blur', clearKeyboardState, true);
  }

  function StageClass() {
    DisplayObjectContainer.call(this);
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
    this.loaderInfo = new LoaderInfo();
  }
  StageClass.prototype = Object.create(DisplayObjectContainer.prototype);
  StageClass.prototype.constructor = StageClass;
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

  function isStageDescendant(stage, target) {
    var node = target;
    while (node) {
      if (node === stage) return true;
      node = node.parent || null;
    }
    return false;
  }

  function stageTabOrder(stage) {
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

  var stageRenderPending = false, dispatchingStageRender = false;
  StageClass.prototype.invalidate = function () { stageRenderPending = true; };
  function dispatchPendingStageRender() {
    if (!stageRenderPending || dispatchingStageRender) return;
    stageRenderPending = false;
    dispatchingStageRender = true;
    try { stageSingleton.dispatchEvent(new Event(Event.RENDER)); }
    finally { dispatchingStageRender = false; }
  }

  var stageSingleton = new StageClass();
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    var stagePage = typeof document !== 'undefined' ? document : null;
    var stageWindowFocused = stagePage?.hasFocus?.() ?? true;
    var stageWindowActive = stageWindowFocused && !stagePage?.hidden;
    function updateStageActivation() {
      var active = stageWindowFocused && !stagePage?.hidden;
      if (active === stageWindowActive) return;
      stageWindowActive = active;
      stageSingleton.dispatchEvent(new Event(active ? Event.ACTIVATE : Event.DEACTIVATE));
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
  function keyboardFocusTarget() {
    var active = typeof document !== 'undefined' ? document.activeElement : null;
    var overlayTarget = active && active._swoofTextField;
    if (overlayTarget && typeof overlayTarget.dispatchEvent === 'function') return overlayTarget;
    var focused = stageSingleton.focus;
    if (focused && isStageDescendant(stageSingleton, focused)) return focused;
    if (focused) stageSingleton.focus = null;
    return stageSingleton;
  }
  function advanceStageFocus(reverse, nativeEvent) {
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
  function allowStageMouseFocusChange(target) {
    var previous = stageSingleton.focus;
    if (previous === target) return true;
    var focusEvent = new FocusEvent(FocusEvent.MOUSE_FOCUS_CHANGE, true, true, target);
    try { (previous || stageSingleton).dispatchEvent(focusEvent); } catch (_) {}
    return !focusEvent.defaultPrevented;
  }
  function focusCanvasPointerTarget(target) {
    var previous = stageSingleton.focus;
    target = target && target !== stageSingleton && isStageDescendant(stageSingleton, target) ? target : null;
    if (previous === target || (!target && !previous?.tabEnabled)) return;
    if (allowStageMouseFocusChange(target)) {
      stageSingleton.focus = target?.tabEnabled && isStageDescendant(stageSingleton, target) ? target : null;
    }
  }
  function PerspectiveProjection() {
    this._fieldOfView = 55;
    this._focalLength = 1;
    this.projectionCenter = new Point((stageSingleton.stageWidth || 0) / 2, (stageSingleton.stageHeight || 0) / 2);
    this._updateFocalLength();
  }
  PerspectiveProjection.prototype._updateFocalLength = function () {
    var width = +(this._defaultStage || stageSingleton).stageWidth || 0;
    var halfAngle = Math.max(0.001, Math.min(179.999, +this._fieldOfView || 55)) * Math.PI / 360;
    this._focalLength = width > 0 ? (width / 2) / Math.tan(halfAngle) : 1;
  };
  Object.defineProperty(PerspectiveProjection.prototype, 'fieldOfView', {
    get: function () { return this._fieldOfView; },
    set: function (value) {
      this._fieldOfView = Math.max(0.001, Math.min(179.999, +value || 55));
      this._manualFocalLength = false;
      this._updateFocalLength();
    },
  });
  Object.defineProperty(PerspectiveProjection.prototype, 'focalLength', {
    get: function () { return this._focalLength; },
    set: function (value) {
      this._focalLength = Math.max(0.001, +value || 1);
      this._manualFocalLength = true;
    },
  });
  PerspectiveProjection.prototype.clone = function () {
    var copy = new PerspectiveProjection();
    copy.fieldOfView = this.fieldOfView;
    copy.focalLength = this.focalLength;
    copy.projectionCenter = this.projectionCenter ? this.projectionCenter.clone() : null;
    return copy;
  };
  PerspectiveProjection.prototype.toMatrix3D = function () { return this.toMatrix3DToOutput(); };
  PerspectiveProjection.prototype.toMatrix3DToOutput = function (output) {
    if (output != null && !(output instanceof Matrix3D)) throw new TypeError('Expected a Matrix3D output');
    if (!output) output = new Matrix3D();
    var f = this.focalLength, center = this.projectionCenter;
    output.rawData = [f, 0, 0, 0, 0, f, 0, 0, center?.x || 0, center?.y || 0, 1, 1, 0, 0, 0, f];
    return output;
  };
  var defaultPerspectiveByRoot = new WeakMap();
  function defaultPerspectiveProjection(owner) {
    if (!owner || owner._rootOverride !== owner) return null;
    var stage = owner.stage;
    if (!stage) return null;
    var width = Number(stage.stageWidth) || 0, height = Number(stage.stageHeight) || 0;
    var state = defaultPerspectiveByRoot.get(owner);
    if (!state) {
      var projection = new PerspectiveProjection();
      state = { projection: projection, width: null, height: null };
      defaultPerspectiveByRoot.set(owner, state);
    }
    state.projection._defaultStage = stage;
    if (state.width !== width || state.height !== height) {
      var center = state.projection.projectionCenter;
      if (state.width === null || (center?.x === state.width / 2 && center.y === state.height / 2)) {
        state.projection.projectionCenter = new Point(width / 2, height / 2);
      }
      if (!state.projection._manualFocalLength) state.projection._updateFocalLength();
      state.width = width;
      state.height = height;
    }
    return state.projection;
  }
  var stageLayoutCanvas = null, stageLayoutBaseWidth = 0, stageLayoutBaseHeight = 0;
  function applyStageLayout() {
    if (typeof document === 'undefined') return;
    var canvas = document.getElementById && document.getElementById('stage');
    var wrap = document.getElementById && document.getElementById('stage-wrap');
    if (!canvas || !wrap || !canvas.style || !wrap.style) return;
    if (canvas !== stageLayoutCanvas) {
      stageLayoutCanvas = canvas;
      stageLayoutBaseWidth = canvas.width || stageSingleton.stageWidth || 1;
      stageLayoutBaseHeight = canvas.height || stageSingleton.stageHeight || 1;
    }
    var body = document.body;
    var width = stageLayoutBaseWidth || stageSingleton.stageWidth || 1;
    var height = stageLayoutBaseHeight || stageSingleton.stageHeight || 1;
    var viewWidth = typeof window !== 'undefined' ? window.innerWidth : width;
    var viewHeight = typeof window !== 'undefined' ? window.innerHeight : height;
    viewWidth = Math.max(1, viewWidth || width); viewHeight = Math.max(1, viewHeight || height);
    var mode = stageSingleton.scaleMode;
    var cssWidth = width, cssHeight = height, wrapWidth = width, wrapHeight = height;
    var left = 0, top = 0;
    if (mode === StageScaleMode.NO_SCALE) {
      if (canvas.width !== viewWidth) canvas.width = viewWidth;
      if (canvas.height !== viewHeight) canvas.height = viewHeight;
      stageSingleton.stageWidth = viewWidth;
      stageSingleton.stageHeight = viewHeight;
      cssWidth = wrapWidth = viewWidth; cssHeight = wrapHeight = viewHeight;
    } else {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      stageSingleton.stageWidth = width;
      stageSingleton.stageHeight = height;
    }
    if (mode === StageScaleMode.EXACT_FIT) {
      cssWidth = wrapWidth = viewWidth; cssHeight = wrapHeight = viewHeight;
    } else if (mode === StageScaleMode.NO_BORDER) {
      var cover = Math.max(viewWidth / width, viewHeight / height);
      cssWidth = width * cover; cssHeight = height * cover;
      wrapWidth = viewWidth; wrapHeight = viewHeight;
      left = (viewWidth - cssWidth) / 2; top = (viewHeight - cssHeight) / 2;
    } else if (mode === StageScaleMode.SHOW_ALL) {
      var fit = Math.min(1, viewWidth / width, viewHeight / height);
      cssWidth = wrapWidth = width * fit; cssHeight = wrapHeight = height * fit;
    }
    wrap.style.aspectRatio = 'auto';
    wrap.style.width = wrapWidth + 'px'; wrap.style.height = wrapHeight + 'px';
    wrap.style.overflow = mode === StageScaleMode.NO_BORDER ? 'hidden' : 'visible';
    canvas.style.width = cssWidth + 'px'; canvas.style.height = cssHeight + 'px';
    canvas.style.marginLeft = left + 'px'; canvas.style.marginTop = top + 'px';
    if (body && body.style) {
      var align = String(stageSingleton.align || '').toUpperCase();
      body.style.justifyContent = align.indexOf('L') >= 0 ? 'flex-start' : align.indexOf('R') >= 0 ? 'flex-end' : 'center';
      body.style.alignItems = align.indexOf('T') >= 0 ? 'flex-start' : align.indexOf('B') >= 0 ? 'flex-end' : 'center';
    }
  }
  Object.defineProperty(StageClass.prototype, 'scaleMode', {
    get: function () { return this._scaleMode; },
    set: function (value) {
      var mode = String(value || StageScaleMode.SHOW_ALL);
      this._scaleMode = Object.keys(StageScaleMode).some(function (key) { return StageScaleMode[key] === mode; }) ? mode : StageScaleMode.SHOW_ALL;
      if (this === stageSingleton) applyStageLayout();
    },
    configurable: true,
  });
  Object.defineProperty(StageClass.prototype, 'align', {
    get: function () { return this._align; },
    set: function (value) { this._align = String(value || '').toUpperCase(); if (this === stageSingleton) applyStageLayout(); },
    configurable: true,
  });
  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', applyStageLayout);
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
  var _textLinkCapture = null;
  var _keyboardButtonCapture = null;
  var _buttonPointerId = null;
  var _hoveredButton = null;
  var canvasAuthoredTarget = null;
  var stagePrimaryDispatches = new WeakSet();
  var lastPrimaryClick = null;
  var canvasAuthoredTouchPick = null;
  var canvasTimelineOrder = null;
  var cancelLoadedPointerInput = null;
  var activeCanvasTouches = new Map();
  var activeTouchDrag = null;
  var activeMouseDrag = null;

  function primaryClickType(button, e) {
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
  function createSpriteDrag(sprite, x, y, lockCenter, bounds) {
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
  function advanceTouchDrag(contact) {
    var drag = activeTouchDrag;
    if (drag?.contact === contact && !advanceSpriteDrag(drag, contact.x, contact.y)) activeTouchDrag = null;
  }
  function advanceSpriteDrag(drag, stageX, stageY) {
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
  var bitmapMaskBase64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function bitmapStencilHasPixel(image, x, y, width) {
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

  function pointerMaskContains(mask, x, y) {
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
  function pointerPassesOwnMask(node, x, y) {
    var mask = displayMasks.get(node);
    return !displayMaskOwners.has(node) && pointPassesScrollRect(node, x, y) &&
      (!mask || pointerMaskContains(mask, x, y));
  }
  function pointerPassesDisplayMasks(clip, x, y) {
    for (var node = clip; node; node = node.parent) {
      if (!pointerPassesOwnMask(node, x, y)) return false;
    }
    return true;
  }
  function pointerHitsLinkedChildArtwork(control, x, y) {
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
  function timelineAuthoredAbove(authored, candidate, timeline) {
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
  function canvasProgrammaticPointerAt(x, y, touch, secondary) {
    var target = topmostPointerTarget(stageSingleton, x, y, false, touch, null, secondary);
    return target && canvasTimelineOrder?.(x, y, touch, target, secondary) ? null : target;
  }
  function canvasWheelTextAt(x, y, authoredTextContains) {
    var wheelHit = { textContains: authoredTextContains, authoredButton: canvasAuthoredTouchPick?.(x, y, false, 'wheel')?.target };
    var target = topmostPointerTarget(stageSingleton, x, y, false, false, wheelHit, 'wheel');
    return target instanceof TextField ? target : null;
  }
  function topmostPointerTarget(node, x, y, contextMenu, touch, wheelHit, secondary) {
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
  function dispatchButtonEvent(button, type, x, y, nativeEvent, relatedObject, delta) {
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
  function topmostTextLinkAt(node, x, y) {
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
  function activateTextLink(hit) {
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
  function dispatchButtonRoll(target, type, x, y, nativeEvent, relatedObject) {
    var relatedAncestors = new Set();
    for (var node = relatedObject; node; node = node.parent) relatedAncestors.add(node);
    for (var current = target; current && current !== stageSingleton && !relatedAncestors.has(current); current = current.parent) {
      dispatchButtonEvent(current, type, x, y, nativeEvent, relatedObject);
    }
  }
  function updateButtonHover(next, x, y, nativeEvent, reportMove) {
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
  if (typeof document !== 'undefined') {
    var _bindMouse = function () {
      var canvas = document.getElementById('stage');
      if (!canvas) return;
      mouseCursorCanvas = canvas;
      mouseCursorStageWrap = document.getElementById('stage-wrap');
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
      cancelActiveTouches = function () {
        var canceled = Array.from(touches.values());
        touches.clear();
        activeTouchDrag = null;
        pendingGestureTap = null;
        endGesture();
        for (var contact of canceled) {
          if (contact.mode === MultitouchInputMode.TOUCH_POINT) dispatchTouch(TouchEvent.TOUCH_END, contact, true);
        }
      };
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
  // Flash `stage` global / _getlex("stage")
  try { global.stage = stageSingleton; } catch (_) {}

  /**
   * Paint an AS3 display list subtree (graphics + Bitmap + children).
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} node
   * @param {number} [depth]
   */
  function matrix3DCanvasTransform(matrix3D, projection) {
    var data = matrix3D && matrix3D.rawData;
    if (!data || data.length < 16) return null;
    var m0 = +data[0] || 0, m1 = +data[1] || 0, m2 = +data[2] || 0, m3 = +data[3] || 0;
    var m4 = +data[4] || 0, m5 = +data[5] || 0, m6 = +data[6] || 0, m7 = +data[7] || 0;
    var m12 = +data[12] || 0, m13 = +data[13] || 0, m14 = +data[14] || 0;
    var m15 = data[15] == null ? 1 : (+data[15] || 0);
    if (!projection) return [m0, m1, m4, m5, m12, m13];

    var focal = +projection.focalLength || 0;
    if (!(focal > 0)) return [m0, m1, m4, m5, m12, m13];
    var center = projection.projectionCenter || {};
    var cx = +center.x || 0, cy = +center.y || 0;
    // Project the local z=0 plane into 2D. Canvas only accepts affine
    // transforms, so evaluate the exact projective transform and its Jacobian
    // at the local origin; this preserves 3D rotation, depth scaling, and
    // translation while approximating perspective variation across the object.
    var w = m15;
    var denominator = focal * w + m14;
    if (!(denominator > 0.0001)) return null;
    var nx = focal * m12 + cx * m14;
    var ny = focal * m13 + cy * m14;
    var u = nx / denominator, v = ny / denominator;
    var dwDx = focal * m3 + m2, dwDy = focal * m7 + m6;
    var duDx = ((focal * m0 + cx * m2) * denominator - nx * dwDx) / (denominator * denominator);
    var duDy = ((focal * m4 + cx * m6) * denominator - nx * dwDy) / (denominator * denominator);
    var dvDx = ((focal * m1 + cy * m2) * denominator - ny * dwDx) / (denominator * denominator);
    var dvDy = ((focal * m5 + cy * m6) * denominator - ny * dwDy) / (denominator * denominator);
    if (![duDx, duDy, dvDx, dvDy, u, v].every(Number.isFinite)) return null;
    return [duDx, dvDx, duDy, dvDy, u, v];
  }

  function matrix3DProjectPoint(matrix3D, projection, x, y, depth = 0) {
    var data = matrix3D && matrix3D.rawData;
    if (!data || data.length < 16) return null;
    var focal = projection && +projection.focalLength;
    if (!(focal > 0)) return null;
    var center = projection.projectionCenter || {};
    var cx = +center.x || 0, cy = +center.y || 0;
    var X = (+data[0] || 0) * x + (+data[4] || 0) * y + (+data[12] || 0);
    var Y = (+data[1] || 0) * x + (+data[5] || 0) * y + (+data[13] || 0);
    var Z = (+data[2] || 0) * x + (+data[6] || 0) * y + (+data[14] || 0);
    var W = (+data[3] || 0) * x + (+data[7] || 0) * y + (data[15] == null ? 1 : (+data[15] || 0));
    if (depth) {
      X += (+data[8] || 0) * depth;
      Y += (+data[9] || 0) * depth;
      Z += (+data[10] || 0) * depth;
      W += (+data[11] || 0) * depth;
    }
    var denominator = focal * W + Z;
    if (!(denominator > 0.0001)) return null;
    var px = (focal * X + cx * Z) / denominator;
    var py = (focal * Y + cy * Z) / denominator;
    return Number.isFinite(px) && Number.isFinite(py) ? [px, py] : null;
  }

  function matrix3DProjectionDenominator(matrix3D, projection, x, y, depth = 0) {
    var data = matrix3D && matrix3D.rawData;
    var focal = projection && +projection.focalLength;
    if (!data || data.length < 16 || !(focal > 0)) return null;
    var z = (+data[2] || 0) * x + (+data[6] || 0) * y + (+data[14] || 0);
    var w = (+data[3] || 0) * x + (+data[7] || 0) * y + (data[15] == null ? 1 : (+data[15] || 0));
    return focal * w + z + (depth ? (focal * (+data[11] || 0) + (+data[10] || 0)) * depth : 0);
  }

  function matrix3DNearPlane(projection) {
    return Math.max(0.01, (+projection.focalLength || 0) * 0.001);
  }

  function displayMatrix3DInfo(object) {
    var matrix3D = object?.transform?.matrix3D;
    if (!matrix3D) return null;
    for (var node = object; node; node = node.parent) {
      var projection = node.transform?.perspectiveProjection;
      if (projection) {
        return +projection.focalLength > 0
          ? { matrix: matrix3D, projection: projectionInParentSpace(projection, node, object) } : null;
      }
    }
    return null;
  }

  function projectionInParentSpace(projection, owner, object) {
    if (owner === object || owner === object.parent) return projection;
    var relation = new Matrix();
    for (var node = object.parent; node && node !== owner; node = node.parent) {
      if (node.transform?.matrix3D) return projection;
      var viewport = node._scrollRect;
      if (viewport) relation.translate(-Math.trunc(viewport.x), -Math.trunc(viewport.y));
      relation.concat(displayObjectMatrix(node));
    }
    var determinant = relation.a * relation.d - relation.b * relation.c;
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) return projection;
    return { focalLength: projection.focalLength,
      projectionCenter: relation.invert().transformPoint(projection.projectionCenter || new Point()) };
  }

  function matrix3DProjectedPolygon(object, bounds) {
    var info = displayMatrix3DInfo(object);
    if (!info || !(bounds.width > 0 && bounds.height > 0)) return null;
    var near = matrix3DNearPlane(info.projection);
    var poly = [
      { x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.width, y: bounds.y },
      { x: bounds.x + bounds.width, y: bounds.y + bounds.height }, { x: bounds.x, y: bounds.y + bounds.height },
    ];
    var clipped = [];
    for (var i = 0; i < poly.length; i++) {
      var a = poly[i], b = poly[(i + 1) % poly.length];
      var da = matrix3DProjectionDenominator(info.matrix, info.projection, a.x, a.y);
      var db = matrix3DProjectionDenominator(info.matrix, info.projection, b.x, b.y);
      var insideA = da != null && da >= near, insideB = db != null && db >= near;
      if (insideA) clipped.push(a);
      if (insideA !== insideB && da != null && db != null && db !== da) {
        var t = (near - da) / (db - da);
        clipped.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    var result = [];
    clipped.forEach(function (p) {
      var projected = matrix3DProjectPoint(info.matrix, info.projection, p.x, p.y);
      if (projected) result.push(new Point(projected[0], projected[1]));
    });
    return result;
  }

  function matrix3DProjectedBounds(object) {
    if (!displayMatrix3DInfo(object)) return null;
    var polygon = matrix3DProjectedPolygon(object, localDisplayBounds(object));
    if (!polygon || !polygon.length) return new Rectangle(0, 0, 0, 0);
    return rectangleFromPoints(polygon);
  }

  function matrix3DUnprojectPoint(object, x, y) {
    var info = displayMatrix3DInfo(object);
    if (!info) return null;
    if (object.parent && object.parent.globalToLocal) {
      var parentPoint = object.parent.globalToLocal(new Point(x, y));
      x = parentPoint.x; y = parentPoint.y;
    }
    return matrix3DUnprojectInParent(info, x, y, true);
  }

  function matrix3DUnprojectInParent(info, x, y, requireVisible) {
    var d = info.matrix.rawData, projection = info.projection;
    var f = +projection.focalLength, center = projection.projectionCenter || {};
    var cx = +center.x || 0, cy = +center.y || 0;
    // Invert the planar projective transform as two linear equations in x/y.
    var wx = f * (+d[3] || 0) + (+d[2] || 0);
    var wy = f * (+d[7] || 0) + (+d[6] || 0);
    var w0 = f * (d[15] == null ? 1 : (+d[15] || 0)) + (+d[14] || 0);
    var a = f * (+d[0] || 0) + cx * (+d[2] || 0) - x * wx;
    var b = f * (+d[4] || 0) + cx * (+d[6] || 0) - x * wy;
    var c = f * (+d[12] || 0) + cx * (+d[14] || 0) - x * w0;
    var e = f * (+d[1] || 0) + cy * (+d[2] || 0) - y * wx;
    var g = f * (+d[5] || 0) + cy * (+d[6] || 0) - y * wy;
    var h = f * (+d[13] || 0) + cy * (+d[14] || 0) - y * w0;
    var det = a * g - b * e;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-10) return null;
    var lx = (b * h - c * g) / det, ly = (c * e - a * h) / det;
    var denominator = matrix3DProjectionDenominator(info.matrix, projection, lx, ly);
    if (!Number.isFinite(lx) || !Number.isFinite(ly) || denominator == null ||
        (requireVisible && denominator < matrix3DNearPlane(projection)) || Math.abs(denominator) < 1e-10) return null;
    return new Point(lx, ly);
  }

  function drawAdaptivePerspectiveTriangle(ctx, image, matrix3D, projection, vertices, target, nearPlane, sourcePadding, depth, state) {
    var midpoints = [
      [0, 1], [1, 2], [2, 0],
    ].map(function (edge) {
      var a = vertices[edge[0]], b = vertices[edge[1]];
      var point = {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        denominator: (a.denominator + b.denominator) / 2,
      };
      return { point: point, projected: matrix3DProjectPoint(matrix3D, projection, point.x, point.y), edge: edge };
    });
    var center = {
      x: (vertices[0].x + vertices[1].x + vertices[2].x) / 3,
      y: (vertices[0].y + vertices[1].y + vertices[2].y) / 3,
    };
    center.denominator = matrix3DProjectionDenominator(matrix3D, projection, center.x, center.y);
    var projectedCenter = matrix3DProjectPoint(matrix3D, projection, center.x, center.y);
    var error = 0;
    for (var i = 0; i < midpoints.length; i++) {
      var midpoint = midpoints[i];
      if (!midpoint.projected) { error = Infinity; break; }
      var a = target[midpoint.edge[0]], b = target[midpoint.edge[1]];
      error = Math.max(error, Math.hypot(
        midpoint.projected[0] - (a[0] + b[0]) / 2,
        midpoint.projected[1] - (a[1] + b[1]) / 2
      ));
    }
    if (projectedCenter) {
      var affineCenter = [
        (target[0][0] + target[1][0] + target[2][0]) / 3,
        (target[0][1] + target[1][1] + target[2][1]) / 3,
      ];
      error = Math.max(error, Math.hypot(projectedCenter[0] - affineCenter[0], projectedCenter[1] - affineCenter[1]));
    } else error = Infinity;

    if (error > state.tolerance && depth < state.maxDepth && state.triangleCount + 4 <= state.maxTriangles) {
      var ab = midpoints[0].point, bc = midpoints[1].point, ca = midpoints[2].point;
      var pab = midpoints[0].projected, pbc = midpoints[1].projected, pca = midpoints[2].projected;
      if (!pab || !pbc || !pca) return;
      drawAdaptivePerspectiveTriangle(ctx, image, matrix3D, projection, [vertices[0], ab, ca], [target[0], pab, pca], nearPlane, sourcePadding, depth + 1, state);
      drawAdaptivePerspectiveTriangle(ctx, image, matrix3D, projection, [ab, vertices[1], bc], [pab, target[1], pbc], nearPlane, sourcePadding, depth + 1, state);
      drawAdaptivePerspectiveTriangle(ctx, image, matrix3D, projection, [ca, bc, vertices[2]], [pca, pbc, target[2]], nearPlane, sourcePadding, depth + 1, state);
      drawAdaptivePerspectiveTriangle(ctx, image, matrix3D, projection, [ab, bc, ca], [pab, pbc, pca], nearPlane, sourcePadding, depth + 1, state);
      return;
    }
    if (state.triangleCount >= state.maxTriangles) return;
    state.triangleCount++;
    drawPerspectiveTriangle(ctx, image,
      vertices.map(function (point) { return [point.x + sourcePadding, point.y + sourcePadding]; }), target);
  }

  function drawClippedPerspectiveTriangle(ctx, image, matrix3D, projection, sourcePoints, nearPlane, sourcePadding, state) {
    var polygon = sourcePoints.map(function (point) {
      return { x: point[0], y: point[1], denominator: matrix3DProjectionDenominator(matrix3D, projection, point[0], point[1]) };
    });
    if (polygon.some(function (point) { return point.denominator == null || !Number.isFinite(point.denominator); })) return;
    var clipped = [];
    for (var i = 0; i < polygon.length; i++) {
      var a = polygon[i], b = polygon[(i + 1) % polygon.length];
      var aInside = a.denominator >= nearPlane, bInside = b.denominator >= nearPlane;
      if (aInside) clipped.push(a);
      if (aInside !== bInside) {
        var denominatorDelta = b.denominator - a.denominator;
        if (Math.abs(denominatorDelta) < 1e-12) continue;
        var t = (nearPlane - a.denominator) / denominatorDelta;
        clipped.push({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          denominator: nearPlane,
        });
      }
    }
    if (clipped.length < 3) return;
    var first = clipped[0];
    for (var fan = 1; fan + 1 < clipped.length; fan++) {
      var vertices = [first, clipped[fan], clipped[fan + 1]];
      var target = vertices.map(function (point) {
        return matrix3DProjectPoint(matrix3D, projection, point.x, point.y);
      });
      if (target.some(function (point) { return !point || !Number.isFinite(point[0]) || !Number.isFinite(point[1]); })) continue;
      drawAdaptivePerspectiveTriangle(ctx, image, matrix3D, projection, vertices, target, nearPlane, sourcePadding, 0, state);
    }
  }

  function drawPerspectiveTriangle(ctx, image, source, target) {
    var sx0 = source[0][0], sy0 = source[0][1];
    var sx1 = source[1][0], sy1 = source[1][1];
    var sx2 = source[2][0], sy2 = source[2][1];
    var tx0 = target[0][0], ty0 = target[0][1];
    var tx1 = target[1][0], ty1 = target[1][1];
    var tx2 = target[2][0], ty2 = target[2][1];
    var det = (sx1 - sx0) * (sy2 - sy0) - (sx2 - sx0) * (sy1 - sy0);
    if (Math.abs(det) < 0.000001) return;
    var a = ((tx1 - tx0) * (sy2 - sy0) - (tx2 - tx0) * (sy1 - sy0)) / det;
    var c = ((tx2 - tx0) * (sx1 - sx0) - (tx1 - tx0) * (sx2 - sx0)) / det;
    var b = ((ty1 - ty0) * (sy2 - sy0) - (ty2 - ty0) * (sy1 - sy0)) / det;
    var d = ((ty2 - ty0) * (sx1 - sx0) - (ty1 - ty0) * (sx2 - sx0)) / det;
    var e = tx0 - a * sx0 - c * sy0;
    var f = ty0 - b * sx0 - d * sy0;
    var centerX = (tx0 + tx1 + tx2) / 3, centerY = (ty0 + ty1 + ty2) / 3;
    function expand(x, y) {
      var dx = x - centerX, dy = y - centerY, length = Math.sqrt(dx * dx + dy * dy) || 1;
      return [x + dx / length * 0.6, y + dy / length * 0.6];
    }
    var p0 = expand(tx0, ty0), p1 = expand(tx1, ty1), p2 = expand(tx2, ty2);
    ctx.save();
    try {
      ctx.beginPath();
      ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]); ctx.closePath();
      ctx.clip();
      ctx.transform(a, b, c, d, e, f);
      ctx.drawImage(image, 0, 0);
    } catch (_) {}
    ctx.restore();
  }

  var perspectiveSourceCanvasCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function renderPerspectiveNode(ctx, node, depth, inheritedProjection, matrix3D, projection, maskPass, skipNodeAlpha) {
    var width = ctx.canvas && (ctx.canvas.width | 0), height = ctx.canvas && (ctx.canvas.height | 0);
    if (!(width > 0 && height > 0)) return false;
    var pad = 4;
    var source = perspectiveSourceCanvasCache && perspectiveSourceCanvasCache.get(node);
    if (source && (source.width !== width + pad * 2 || source.height !== height + pad * 2)) source = null;
    if (!source) {
      source = makeEffectCanvas({ width: width + pad * 2, height: height + pad * 2 });
      if (source && perspectiveSourceCanvasCache) perspectiveSourceCanvasCache.set(node, source);
    }
    if (!source) return false;
    var sourceCtx = source.getContext('2d');
    if (!sourceCtx) return false;
    if (sourceCtx.setTransform) sourceCtx.setTransform(1, 0, 0, 1, 0, 0);
    if (sourceCtx.clearRect) sourceCtx.clearRect(0, 0, source.width, source.height);
    sourceCtx.save();
    sourceCtx.translate(pad, pad);
    renderDisplayTree(sourceCtx, node, depth, true, inheritedProjection, true, maskPass, false, null, skipNodeAlpha);
    sourceCtx.restore();

    // Subdivide only where the exact projective midpoint differs from the
    // triangle's affine mapping by more than half a pixel. The depth and
    // triangle limits bound work for transforms near the camera plane.
    var nearPlane = matrix3DNearPlane(projection);
    var state = { tolerance: 0.5, maxDepth: 5, maxTriangles: 4096, triangleCount: 0 };
    var left = -pad, top = -pad, right = width + pad, bottom = height + pad;
    drawClippedPerspectiveTriangle(ctx, source, matrix3D, projection,
      [[left, top], [right, top], [right, bottom]], nearPlane, pad, state);
    drawClippedPerspectiveTriangle(ctx, source, matrix3D, projection,
      [[left, top], [right, bottom], [left, bottom]], nearPlane, pad, state);
    return true;
  }

  function setCanvasMatrix(ctx, matrix) {
    ctx.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty);
  }

  function maskAncestorMatrix(parent) {
    var matrix = new Matrix();
    for (var current = parent; current; current = current.parent) {
      if (displayMatrix3DInfo(current)) return null;
      matrix.concat(displayObjectMatrix(current));
    }
    return matrix;
  }

  function maskCanvasMatrix(mask, target, canvasMatrix) {
    var detached = !mask.parent && detachedAuthoredMaskBases.get(mask);
    if (!detached && (!mask.parent || mask.parent === target.parent)) return canvasMatrix;
    var maskParent = detached ? detached.matrix.clone() : maskAncestorMatrix(mask.parent);
    var targetParent = maskAncestorMatrix(target.parent);
    if (!maskParent || !targetParent || !(targetParent.a * targetParent.d - targetParent.b * targetParent.c)) {
      return canvasMatrix;
    }
    return maskParent.concat(targetParent.invert()).concat(canvasMatrix);
  }

  function paintStageMask(ctx, mask) {
    ctx.save();
    try {
      setCanvasMatrix(ctx, maskCanvasMatrix(mask, { parent: null }, new Matrix()));
      renderDisplayTree(ctx, mask, 0, true, null, false, true);
    } finally {
      ctx.restore();
    }
  }

  function hasNativeDisplayContent(node) {
    if (node.visible === false || displayMaskOwners.has(node)) return false;
    var graphics = node.graphics;
    if (graphics && (graphics._cmds?.length || graphics._paint && graphics._paint !== Graphics.prototype._paint) ||
        node._swoofTimelineCanvas || node.bitmapData ||
        node instanceof TextField || node instanceof TextLine || node instanceof SimpleButton) return true;
    return !!node._children?.some(hasNativeDisplayContent);
  }

  function cacheableVector(node) {
    var graphics = node.graphics;
    var requested = node instanceof DisplayObject ? node._cacheAsBitmap : node.cacheAsBitmap;
    return !!(requested && !(node._children && node._children.length) && !(node instanceof SimpleButton) &&
      !(node.transform && node.transform.matrix3D) && !node._swoofTimelineCanvas && !node.bitmapData &&
      !(node instanceof TextField) && graphics && graphics._paint === Graphics.prototype._paint &&
      Array.isArray(graphics._cmds) && graphics._cmds.every(function (command) {
        return !command.fill || typeof command.fill.color === 'string';
      }));
  }

  function renderAffineCache(ctx, node, depth, cacheVector, skipNodeTransform, skipNodeAlpha) {
    var matrix = node.cacheAsBitmapMatrix;
    if (!(matrix instanceof Matrix) || !ctx.setTransform || !ctx.transform) return false;
    var determinant = matrix.a * matrix.d - matrix.b * matrix.c;
    if (!determinant || !Number.isFinite(determinant)) return false;
    var commands = cacheVector && node.graphics._cmds;
    var bitmap = node instanceof Bitmap && !node._children?.length && !node._swoofTimelineCanvas && node.bitmapData;
    var image = bitmap && (bitmap._lockedDisplayImage || (!bitmap._canvas && bitmap._img));
    if (image && image.complete === false) image = null;
    if ((!commands && !image) || node._swoofStandaloneArtworkId || node.transform?.matrix3D) return false;
    // Strokes with device-space hinting or width need the final stage transform.
    if (commands && commands.some(function (command) {
      var line = command.line;
      return line && (line.pixelHinting || !line.width || line.scaleMode !== 'normal');
    })) return false;
    var local = bitmap ? new Rectangle(0, 0, bitmap.width, bitmap.height) : node.graphics.getBounds();
    var bounds = rasterBounds(local.x, local.y, local.width, local.height, matrix);
    if (!bounds) return false;
    var left = bounds.left - 1, top = bounds.top - 1;
    var width = bounds.right - left + 1, height = bounds.bottom - top + 1;
    if (!canCacheEffectRaster(width, height)) return false;
    var key = ['affine', commands, commands && commands.length, image, width, height, left, top, !!node.smoothing,
      matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty];
    var canvas = effectRasterCache(node, key);
    if (!canvas) {
      canvas = makeEffectCanvas({ width: width, height: height });
      var paint = canvas && canvas.getContext('2d');
      if (!paint) return false;
      setCanvasMatrix(paint, matrix.clone().translate(-left, -top));
      renderDisplayTree(paint, node, depth, true, null, true, false, false, null, true);
      effectRasterCache(node, key, canvas);
    }
    var uncache = new Matrix(1, 0, 0, 1, left, top).concat(matrix.clone().invert());
    if (!skipNodeTransform) uncache.concat(displayObjectMatrix(node));
    ctx.save();
    try {
      ctx.transform(uncache.a, uncache.b, uncache.c, uncache.d, uncache.tx, uncache.ty);
      if (!skipNodeAlpha) ctx.globalAlpha *= Math.max(0, Math.min(1, +node.alpha || 0));
      ctx.imageSmoothingEnabled = bitmap ? !!node.smoothing : true;
      ctx.drawImage(canvas, 0, 0);
    } catch (_) { return false; }
    finally { ctx.restore(); }
    return true;
  }

  function renderLocalDisplacement(ctx, node, depth, projection, matrix, filters, sourceLocal, maskMatrix) {
    var bounds;
    if (node instanceof Bitmap) {
      var data = node.bitmapData;
      if (!data) return false;
      bounds = new Rectangle(0, 0, data.width, data.height);
    } else if (node.graphics?._paint === Graphics.prototype._paint) {
      bounds = node.graphics.getBounds();
    }
    if (!bounds) return false;
    var left = Math.floor(bounds.x), top = Math.floor(bounds.y);
    var width = Math.ceil(bounds.x + bounds.width) - left;
    var height = Math.ceil(bounds.y + bounds.height) - top;
    if (!canCacheEffectRaster(width, height)) return false;
    var canvas = makeEffectCanvas({ width: width, height: height });
    var localCtx = canvas?.getContext('2d', { willReadFrequently: true });
    if (!localCtx?.getImageData || !localCtx.putImageData) return false;
    try {
      localCtx.setTransform(1, 0, 0, 1, -left, -top);
      renderDisplayTree(localCtx, node, depth, true, projection, true, false, sourceLocal);
      for (var filter of filters) {
        if (filter instanceof DisplacementMapFilter) {
          var image = localCtx.getImageData(0, 0, width, height);
          displaceBitmapPixels({ _ctx: localCtx, width: width, height: height }, image.data,
            0, 0, width, height, filter, left, top);
          localCtx.putImageData(image, 0, 0);
          continue;
        }
        var effect = bitmapShadowPlan(filter) || bitmapContourPlan(filter);
        var blur = effect?.blur || (filter instanceof BlurFilter ? effectBlurPlan(filter, false) : null);
        var margins = bitmapFilterMargins(blur, effect);
        var paddedWidth = width + margins.left + margins.right;
        var paddedHeight = height + margins.top + margins.bottom;
        if (paddedWidth !== width || paddedHeight !== height) {
          if (!canCacheEffectRaster(paddedWidth, paddedHeight)) return false;
          var expanded = makeEffectCanvas({ width: paddedWidth, height: paddedHeight });
          var expandedCtx = expanded?.getContext('2d', { willReadFrequently: true });
          if (!expandedCtx) return false;
          expandedCtx.drawImage(canvas, margins.left, margins.top);
          canvas = expanded;
          localCtx = expandedCtx;
          // Keep mapPoint in object-local coordinates as the buffer origin moves.
          left -= margins.left;
          top -= margins.top;
          width = paddedWidth;
          height = paddedHeight;
        }
        applyDisplayEffects(localCtx, null, [filter]);
      }
      if (maskMatrix) {
        var maskCanvas = makeEffectCanvas({ width: width, height: height });
        var maskCtx = maskCanvas?.getContext('2d');
        if (!maskCtx) return false;
        var stencilMatrix = maskMatrix.clone();
        stencilMatrix.tx -= left;
        stencilMatrix.ty -= top;
        setCanvasMatrix(maskCtx, stencilMatrix);
        renderDisplayTree(maskCtx, node.mask, depth + 1, true, projection, false, true);
        localCtx.save();
        try {
          localCtx.setTransform(1, 0, 0, 1, 0, 0);
          localCtx.globalCompositeOperation = 'destination-in';
          localCtx.drawImage(maskCanvas, 0, 0);
        } finally { localCtx.restore(); }
      }
    } catch (_) { return false; }
    ctx.save();
    try {
      setCanvasMatrix(ctx, matrix);
      var composite = sourceLocal ? null : blendModeToCanvas(node.blendMode);
      if (composite) ctx.globalCompositeOperation = composite;
      ctx.drawImage(canvas, left, top);
    } catch (_) { return false; }
    finally { ctx.restore(); }
    return true;
  }

  function renderIsolatedDisplay(ctx, node, depth, projection, skipNodeTransform, ct, filters, sourceLocal, cacheVector, opaque, overlayText) {
    // Rasterize in destination pixels so children outside their parent's local
    // viewport are retained when the parent moves them back onto the stage.
    var canvasMatrix = null;
    if (ctx.getTransform && ctx.setTransform) {
      var current = ctx.getTransform();
      canvasMatrix = new Matrix(current.a, current.b, current.c, current.d, current.e, current.f);
    }
    var groupAlpha = opaque != null || cacheVector;
    var colorAppliesAlpha = !!ct && node instanceof DisplayObject;
    var transform = node.transform;
    var leafMatrix = canvasMatrix && !(transform && transform.matrix3D) &&
      (skipNodeTransform ? canvasMatrix : displayObjectMatrix(node).clone().concat(canvasMatrix));
    var commands = node.graphics && node.graphics._cmds;
    var leaf = !(node._children && node._children.length) && !(node instanceof SimpleButton);
    if (leaf && leafMatrix && !ct && opaque == null &&
        filters?.some(function (filter) { return filter instanceof DisplacementMapFilter; }) &&
        filters.every(function (filter) {
          return filter instanceof DisplacementMapFilter || filter instanceof ColorMatrixFilter || filter instanceof ConvolutionFilter ||
            filter instanceof GlowFilter || filter instanceof BlurFilter || filter instanceof DropShadowFilter ||
            filter instanceof BevelFilter || filter instanceof GradientGlowFilter || filter instanceof GradientBevelFilter;
        })) {
      var mask = node.mask, localMask = null;
      var determinant = leafMatrix.a * leafMatrix.d - leafMatrix.b * leafMatrix.c;
      if (mask && (!mask.parent || mask.parent === node.parent) && !displayMatrix3DInfo(mask) &&
          !authoredMaskSources.has(mask) && !mask._children?.length && Number.isFinite(determinant) && determinant !== 0) {
        localMask = canvasMatrix.clone().concat(leafMatrix.clone().invert());
      }
      if ((!mask || localMask) &&
          renderLocalDisplacement(ctx, node, depth, projection, leafMatrix, filters, sourceLocal, localMask)) return true;
    }
    var cacheKey = null;
    if (cacheVector && leafMatrix && !node.mask && !ct && !(filters && filters.length)) {
      cacheKey = [ctx.canvas.width, ctx.canvas.height, commands, commands.length, opaque, node.width, node.height,
        leafMatrix.a, leafMatrix.b, leafMatrix.c, leafMatrix.d, leafMatrix.tx, leafMatrix.ty];
    }
    var sourceCanvas = cacheKey && effectRasterCache(node, cacheKey);
    if (!sourceCanvas) {
      sourceCanvas = makeEffectCanvas(ctx.canvas);
      var sourceCtx = sourceCanvas && sourceCanvas.getContext('2d', ct || filters?.length ? { willReadFrequently: true } : undefined);
      if (!sourceCtx) return false;
      if (canvasMatrix && sourceCtx.setTransform) setCanvasMatrix(sourceCtx, canvasMatrix);
      var isolatedOverlay = null;
      if (overlayText && opaque != null && !node.mask && !ct && !(filters && filters.length) &&
          (!node.blendMode || node.blendMode === BlendMode.NORMAL)) {
        isolatedOverlay = function (field, fieldCtx) {
          var originalAlpha = fieldCtx.globalAlpha;
          var rootAlpha = node.alpha == null ? 1 : Math.max(0, +node.alpha || 0);
          fieldCtx.globalAlpha *= ctx.globalAlpha * rootAlpha;
          try { return overlayText(field, fieldCtx); }
          finally { fieldCtx.globalAlpha = originalAlpha; }
        };
      }
      renderDisplayTree(sourceCtx, node, depth, true, projection, skipNodeTransform, false, sourceLocal, isolatedOverlay, groupAlpha || colorAppliesAlpha);
      if (canvasMatrix && sourceCtx.setTransform) sourceCtx.setTransform(1, 0, 0, 1, 0, 0);
      if (opaque != null) {
        var bounds = null;
        if (leafMatrix && leaf) {
          var local = localDisplayBounds(node);
          bounds = rasterBounds(local.x, local.y, local.width, local.height, leafMatrix);
        }
        paintOpaqueBackground(sourceCtx, opaque, bounds);
      }
      applyDisplayEffects(sourceCtx, ct, filters);
      if (node.mask) {
        var maskCanvas = makeEffectCanvas(ctx.canvas);
        var maskCtx = maskCanvas && maskCanvas.getContext('2d');
        if (maskCtx) {
          if (canvasMatrix) setCanvasMatrix(maskCtx, maskCanvasMatrix(node.mask, node, canvasMatrix));
          renderDisplayTree(maskCtx, node.mask, depth + 1, true, projection, false, true);
          sourceCtx.save();
          sourceCtx.globalCompositeOperation = 'destination-in';
          try { sourceCtx.drawImage(maskCanvas, 0, 0); } catch (_) {}
          sourceCtx.restore();
        }
      }
      if (cacheKey) effectRasterCache(node, cacheKey, sourceCanvas);
    }
    ctx.save();
    if (canvasMatrix) ctx.setTransform(1, 0, 0, 1, 0, 0);
    var composite = sourceLocal ? null : blendModeToCanvas(node.blendMode);
    if (composite) ctx.globalCompositeOperation = composite;
    if (groupAlpha && !colorAppliesAlpha && !sourceLocal && node.alpha != null) {
      ctx.globalAlpha *= Math.max(0, Math.min(1, +node.alpha || 0));
    }
    try { ctx.drawImage(sourceCanvas, 0, 0); } catch (_) {}
    ctx.restore();
    return true;
  }

  var skipTimelinePaintedBranches = false;
  function renderTimelineStage() {
    var previous = skipTimelinePaintedBranches;
    skipTimelinePaintedBranches = true;
    try { renderDisplayTree.apply(null, arguments); }
    finally { skipTimelinePaintedBranches = previous; }
  }
  function renderDisplayTree(ctx, node, depth, skipEffects, inheritedProjection, skipNodeTransform, maskPass, sourceLocal, overlayText, skipNodeAlpha, authoredMaskPainted, recordOpaqueGraphics) {
    if (!ctx || !node || node.visible === false || (!sourceLocal && !maskPass && displayMaskOwners.has(node))) return;
    if (skipTimelinePaintedBranches && !maskPass && !sourceLocal && node._swoofTimelinePaintOwner &&
        node._swoofTimelinePaintParent === node.parent) return;
    if ((depth | 0) > 64) return;
    var ct = sourceLocal ? null : (node.transform?._colorTransform || node.colorTransform);
    var filters = node.filters;
    var scroll = node._scrollRect;
    if (scroll && !(scroll.width > 0 && scroll.height > 0)) return;
    var hasCt = ct && (ct.redMultiplier !== 1 || ct.greenMultiplier !== 1 || ct.blueMultiplier !== 1 ||
      ct.redOffset || ct.greenOffset || ct.blueOffset || ct.alphaOffset || ct.alphaMultiplier > 1 ||
      (!(node instanceof DisplayObject) && ct.alphaMultiplier !== 1));
    if (hasCt && node._swoofTimelineBitmapEffects && !hasNativeDisplayContent(node)) hasCt = false;
    if (!skipEffects && !maskPass) {
      var ownsSurface = sourceLocal || !node._swoofTimelineBitmapEffects;
      var vectorLeaf = ownsSurface && !scroll && cacheableVector(node);
      var opaque = ownsSurface ? node.opaqueBackground : null;
      var needsMask = node.mask && (!authoredMaskSources.has(node) || hasNativeDisplayContent(node));
      if (ownsSurface && !scroll && !sourceLocal && node._cacheAsBitmap && opaque == null && !node.mask && !hasCt &&
          !filters?.length && (!node.blendMode || node.blendMode === BlendMode.NORMAL) &&
          renderAffineCache(ctx, node, depth | 0, vectorLeaf, skipNodeTransform, skipNodeAlpha)) return;
      var cacheVector = vectorLeaf && ctx.getTransform && ctx.setTransform && ctx.canvas &&
        canCacheEffectRaster(ctx.canvas.width, ctx.canvas.height);
      if (ownsSurface && !cacheVector) effectRasterCache.delete(node);
      if (opaque != null || cacheVector || needsMask || hasCt || (filters && filters.length) ||
          (!sourceLocal && node.blendMode && node.blendMode !== BlendMode.NORMAL)) {
        if (renderIsolatedDisplay(ctx, node, depth | 0, inheritedProjection, skipNodeTransform, hasCt ? ct : null,
            filters, sourceLocal, cacheVector, opaque, overlayText)) return;
      }
    }
    var x = +node.x || 0;
    var y = +node.y || 0;
    var sx = readDisplayScale(node, 'scaleX');
    var sy = readDisplayScale(node, 'scaleY');
    var rot = ((+node.rotation || 0) * Math.PI) / 180;
    var tm = node.transform && node.transform.matrix;
    var tm3d = node.transform && node.transform.matrix3D;
    var projection = (tm3d && displayMatrix3DInfo(node)?.projection) || node.transform?.perspectiveProjection || inheritedProjection;
    var m3dTransform = tm3d ? matrix3DCanvasTransform(tm3d, projection) : null;
    if (!skipNodeTransform && tm3d && projection) {
      var raw3d = tm3d.rawData || [];
      if ((+raw3d[2] || +raw3d[6] || +raw3d[3] || +raw3d[7]) &&
          renderPerspectiveNode(ctx, node, depth, projection, tm3d, projection, maskPass, skipNodeAlpha)) {
        return;
      }
      if (matrix3DProjectionDenominator(tm3d, projection, 0, 0) < matrix3DNearPlane(projection)) return;
    }
    if (maskPass || sourceLocal || tm3d || node.mask || hasCt ||
        filters && filters.length || node.blendMode && node.blendMode !== BlendMode.NORMAL) {
      overlayText = null;
      recordOpaqueGraphics = null;
    }
    var useMatrix = !!(tm && (node.transform._matrixExplicit || tm.a !== 1 || tm.b || tm.c || tm.d !== 1 || tm.tx || tm.ty));
    var alpha = sourceLocal || maskPass || skipNodeAlpha || node.alpha == null ? 1 : +node.alpha;
    ctx.save();
    ctx.globalAlpha *= alpha > 0 ? Math.min(1, alpha) : 0;
    if (skipNodeTransform) {
      // The caller is rasterizing this subtree before applying its root matrix.
    } else if (m3dTransform) ctx.transform.apply(ctx, m3dTransform);
    else if (useMatrix) ctx.transform(tm.a, tm.b, tm.c, tm.d, tm.tx, tm.ty);
    else if (!skipNodeTransform) {
      ctx.translate(x, y);
      if (rot) ctx.rotate(rot);
      if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
    }

    if (scroll) {
      ctx.beginPath();
      ctx.rect(0, 0, scroll.width, scroll.height);
      ctx.clip();
      ctx.translate(-Math.trunc(scroll.x), -Math.trunc(scroll.y));
      overlayText = null;
      recordOpaqueGraphics = null;
    }

    if (!maskPass && node._swoofStandaloneArtworkId && ctx.getTransform) {
      var localScale = null;
      if (!skipNodeTransform && !tm3d) {
        if (useMatrix) localScale = tm;
        else if (!rot) localScale = { a: sx, b: 0, c: 0, d: sy };
      }
      authoredMaskSources.get(node)?.paintStandalone(ctx, node, localScale);
    }
    var maskSource = maskPass && !authoredMaskPainted && authoredMaskSources.get(node);
    if (maskSource && ctx.getTransform) {
      maskSource.paint(ctx, node);
      authoredMaskPainted = true;
    }
    if (node._swoofTimelineCanvas) {
      try { ctx.drawImage(node._swoofTimelineCanvas, 0, 0); } catch (_) {}
    }
    if (node.graphics && typeof node.graphics._paint === 'function') {
      try {
        node.graphics._paint(ctx, maskPass);
        if (recordOpaqueGraphics) recordOpaqueGraphics(node, ctx);
      } catch (_) {}
    }
    if (node instanceof Bitmap || (node.bitmapData && node.bitmapData._img)) {
      var data = node.bitmapData;
      var img = bitmapDisplayImage(data) || node._img;
      if (img) {
        ctx.imageSmoothingEnabled = !!node.smoothing;
        try { ctx.drawImage(img, 0, 0); } catch (_) {}
      }
    }
    if (node instanceof TextField && (!node._swoofAuthoredText || sourceLocal)) {
      try {
        if (!overlayText || node.type !== TextFieldType.INPUT || node.mouseEnabled === false ||
            ctx.globalAlpha <= 0 || !overlayText(node, ctx)) paintTextField(ctx, node);
        else node._swoofLinkRegions = [];
      } catch (_) {}
    }
    if (node instanceof TextLine) paintFteLine(ctx, node);
    if (node instanceof SimpleButton) {
      var state = simpleButtonState(node);
      if (state) renderDisplayTree(ctx, state, (depth | 0) + 1, false, projection, false, maskPass,
        undefined, undefined, undefined, authoredMaskPainted, recordOpaqueGraphics);
    }
    var kids = node._children;
    if (kids && kids.length) {
      var inlineOpacity = maskPass ? null : textLineState.get(node)?.graphicOpacity;
      for (var i = 0; i < kids.length; i++) {
        var child = kids[i], formatAlpha = inlineOpacity?.get(child);
        var parentAlpha = ctx.globalAlpha;
        if (formatAlpha != null) ctx.globalAlpha *= formatAlpha;
        renderDisplayTree(ctx, child, (depth | 0) + 1, false, projection, false, maskPass, undefined,
          node.mouseChildren === false ? null : overlayText, undefined, authoredMaskPainted, recordOpaqueGraphics);
        if (formatAlpha != null) ctx.globalAlpha = parentAlpha;
      }
    }
    ctx.restore();
  }

  function simpleButtonState(button) {
    if (!button.enabled) return button.upState;
    var over = _hoveredButton === button;
    if ((Mouse._isDown && _buttonCapture === button && over) ||
        (_keyboardButtonCapture && _keyboardButtonCapture.button === button)) {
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

  function rasterBounds(x, y, width, height, matrix) {
    if (!(width > 0 && height > 0)) return null;
    var originX = matrix.a * x + matrix.c * y + matrix.tx;
    var originY = matrix.b * x + matrix.d * y + matrix.ty;
    var ax = matrix.a * width, ay = matrix.b * width;
    var bx = matrix.c * height, by = matrix.d * height;
    return {
      left: Math.floor(originX + Math.min(0, ax) + Math.min(0, bx)),
      top: Math.floor(originY + Math.min(0, ay) + Math.min(0, by)),
      right: Math.ceil(originX + Math.max(0, ax) + Math.max(0, bx)),
      bottom: Math.ceil(originY + Math.max(0, ay) + Math.max(0, by)),
    };
  }

  var effectRasters = new Map();
  function canCacheEffectRaster(width, height) {
    return width > 0 && height > 0 && width * height <= 1048576;
  }
  function effectRasterCache(owner, key, canvas) {
    var record = effectRasters.get(owner);
    if (record && !canvas) {
      if (!key.every(function (value, i) { return value === record.key[i]; })) return null;
      effectRasters.delete(owner);
      effectRasters.set(owner, record);
      return record.canvas;
    }
    if (!canvas || !canCacheEffectRaster(canvas.width, canvas.height)) return null;
    effectRasters.delete(owner);
    if (effectRasters.size >= 8) effectRasters.delete(effectRasters.keys().next().value);
    effectRasters.set(owner, { key: key, canvas: canvas });
    return canvas;
  }
  effectRasterCache.delete = function (owner) { effectRasters.delete(owner); };

  function paintOpaqueBackground(ctx, color, bounds) {
    if (color == null) return;
    if (!bounds) {
      var width = ctx.canvas.width, height = ctx.canvas.height;
      var pixels;
      try { pixels = ctx.getImageData(0, 0, width, height).data; } catch (_) { return; }
      bounds = { left: width, top: height, right: 0, bottom: 0 };
      for (var i = 0; i < width * height; i++) {
        if (!pixels[i * 4 + 3]) continue;
        var x = i % width, y = Math.floor(i / width);
        bounds.left = Math.min(bounds.left, x);
        bounds.top = Math.min(bounds.top, y);
        bounds.right = Math.max(bounds.right, x + 1);
        bounds.bottom = y + 1;
      }
    }
    if (!(bounds.right > bounds.left && bounds.bottom > bounds.top)) return;
    if (typeof color === 'object') color = (color.r << 16) | (color.g << 8) | color.b;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = cssColor(color, 1);
    ctx.fillRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
    ctx.restore();
  }

  function colorMatrixPixels(data, matrix, includeTransparent) {
    for (var p = 0; p < data.length; p += 4) {
      if (!includeTransparent && data[p + 3] === 0) continue;
      var r = data[p], g = data[p + 1], b = data[p + 2], a = data[p + 3];
      data[p] = matrix[0] * r + matrix[1] * g + matrix[2] * b + matrix[3] * a + matrix[4];
      data[p + 1] = matrix[5] * r + matrix[6] * g + matrix[7] * b + matrix[8] * a + matrix[9];
      data[p + 2] = matrix[10] * r + matrix[11] * g + matrix[12] * b + matrix[13] * a + matrix[14];
      data[p + 3] = matrix[15] * r + matrix[16] * g + matrix[17] * b + matrix[18] * a + matrix[19];
    }
  }

  function applyPixelColorMatrix(ctx, matrix, bounds) {
    try {
      var left = bounds ? Math.max(0, bounds.left) : 0;
      var top = bounds ? Math.max(0, bounds.top) : 0;
      var right = bounds ? Math.min(ctx.canvas.width, bounds.right) : ctx.canvas.width;
      var bottom = bounds ? Math.min(ctx.canvas.height, bounds.bottom) : ctx.canvas.height;
      if (right <= left || bottom <= top) return;
      var image = ctx.getImageData(left, top, right - left, bottom - top);
      colorMatrixPixels(image.data, matrix, false);
      ctx.putImageData(image, left, top);
    } catch (error) {
      return error?.name === 'SecurityError';
    }
  }

  function convolvePixels(data, width, filter, region) {
    var columns = filter.matrixX | 0, rows = filter.matrixY | 0;
    if (columns <= 0 || rows <= 0 || !Array.isArray(filter.matrix)) return;
    var centerX = Math.floor(columns / 2), centerY = Math.floor(rows / 2);
    var taps = [];
    for (var i = 0; i < Math.min(filter.matrix.length, columns * rows); i++) {
      var weight = +filter.matrix[i];
      if (weight) taps.push({ x: i % columns - centerX, y: Math.floor(i / columns) - centerY, weight: weight });
    }
    var fill = filter.defaultColor;
    if (!fill) {
      var color = filter.color >>> 0;
      fill = { r: (color >> 16) & 255, g: (color >> 8) & 255, b: color & 255,
        a: Math.min(1, Math.max(0, +filter.alpha || 0)) * 255 };
    }
    var divisor = +filter.divisor || 1, bias = +filter.bias || 0;
    var left = region.x, top = region.y;
    var right = left + region.width - 1, bottom = top + region.height - 1;

    var source = data.slice();
    for (var y = top; y <= bottom; y++) {
      for (var x = left; x <= right; x++) {
        var red = 0, green = 0, blue = 0, alpha = 0;
        for (var t = 0; t < taps.length; t++) {
          var tap = taps[t], srcX = x + tap.x, srcY = y + tap.y;
          if (srcX < left || srcX > right || srcY < top || srcY > bottom) {
            if (filter.clamp) {
              srcX = Math.max(left, Math.min(right, srcX));
              srcY = Math.max(top, Math.min(bottom, srcY));
            } else {
              red += fill.r * tap.weight;
              green += fill.g * tap.weight;
              blue += fill.b * tap.weight;
              alpha += fill.a * tap.weight;
              continue;
            }
          }
          var sample = (srcY * width + srcX) * 4;
          red += source[sample] * tap.weight;
          green += source[sample + 1] * tap.weight;
          blue += source[sample + 2] * tap.weight;
          alpha += source[sample + 3] * tap.weight;
        }
        var target = (y * width + x) * 4;
        data[target] = red / divisor + bias;
        data[target + 1] = green / divisor + bias;
        data[target + 2] = blue / divisor + bias;
        if (!filter.preserveAlpha) data[target + 3] = alpha / divisor + bias;
      }
    }
  }

  function displacementSourceWindow(start, length, size, scale, wrap) {
    var radius = Math.ceil(Math.abs(scale) / 2);
    var left = start - radius, right = start + length + radius;
    if (wrap && (left < 0 || right > size)) return [0, size];
    return [Math.max(0, left), Math.min(size, right)];
  }

  function displaceBitmapPixels(source, output, left, top, width, height, filter, localOriginX = 0, localOriginY = 0) {
    var map = filter.mapBitmap;
    var chX = bitmapChannelIndex(filter.componentX >>> 0), chY = bitmapChannelIndex(filter.componentY >>> 0);
    var scaleX = chX >= 0 && Number.isFinite(+filter.scaleX) ? +filter.scaleX : 0;
    var scaleY = chY >= 0 && Number.isFinite(+filter.scaleY) ? +filter.scaleY : 0;
    if (!(scaleX || scaleY) || !map?._ensure?.()) return;

    // Integer bitmap pixels sample their centers. Map coordinates stay in
    // source space, independently of sourceRect clipping and destPoint.
    var point = filter._mapPoint;
    var mapLeft = Math.floor(left + localOriginX + 0.5 - point.x);
    var mapTop = Math.floor(top + localOriginY + 0.5 - point.y);
    var startX = Math.max(0, -mapLeft), startY = Math.max(0, -mapTop);
    var endX = Math.min(width, map.width - mapLeft), endY = Math.min(height, map.height - mapTop);
    if (!(startX < endX && startY < endY)) return;
    var mapWidth = endX - startX;
    var mapData = map._ctx.getImageData(mapLeft + startX, mapTop + startY, mapWidth, endY - startY).data;

    var wrap = filter.mode === DisplacementMapFilterMode.WRAP;
    var [sx, right] = displacementSourceWindow(left + startX, mapWidth, source.width, scaleX, wrap);
    var [sy, bottom] = displacementSourceWindow(top + startY, endY - startY, source.height, scaleY, wrap);
    var sourceWidth = right - sx;
    var pixels = source._ctx.getImageData(sx, sy, sourceWidth, bottom - sy).data;
    var fill = effectColor(filter.color, filter.alpha);
    function edge(value, size) {
      return wrap ? ((value % size) + size) % size : Math.min(size - 1, Math.max(0, value));
    }
    for (var row = startY; row < endY; row++) {
      for (var col = startX; col < endX; col++) {
        var mapIndex = ((row - startY) * mapWidth + col - startX) * 4;
        var x = left + col + (scaleX ? (mapData[mapIndex + chX] - 128) * (scaleX / 256) : 0);
        var y = top + row + (scaleY ? (mapData[mapIndex + chY] - 128) * (scaleY / 256) : 0);
        var target = (row * width + col) * 4;
        if (x < -0.5 || y < -0.5 || x > source.width - 0.5 || y > source.height - 0.5) {
          if (filter.mode === DisplacementMapFilterMode.IGNORE) continue;
          if (filter.mode === DisplacementMapFilterMode.COLOR) {
            output[target] = fill.r; output[target + 1] = fill.g; output[target + 2] = fill.b;
            output[target + 3] = fill.a * 255;
            continue;
          }
        }
        var baseX = Math.floor(x), baseY = Math.floor(y);
        var fx = x - baseX, fy = y - baseY;
        var red = 0, green = 0, blue = 0, alpha = 0;
        for (var iy = 0; iy < 2; iy++) {
          var sampleY = edge(baseY + iy, source.height) - sy;
          for (var ix = 0; ix < 2; ix++) {
            var weight = (ix ? fx : 1 - fx) * (iy ? fy : 1 - fy);
            if (!weight) continue;
            var sampleX = edge(baseX + ix, source.width) - sx;
            var sample = (sampleY * sourceWidth + sampleX) * 4;
            var opacity = pixels[sample + 3] * weight;
            red += pixels[sample] * opacity;
            green += pixels[sample + 1] * opacity;
            blue += pixels[sample + 2] * opacity;
            alpha += opacity;
          }
        }
        output[target] = alpha ? red / alpha : 0;
        output[target + 1] = alpha ? green / alpha : 0;
        output[target + 2] = alpha ? blue / alpha : 0;
        output[target + 3] = alpha;
      }
    }
  }

  function applyPixelConvolution(ctx, filter) {
    var width = ctx.canvas.width, height = ctx.canvas.height;
    try {
      var image = ctx.getImageData(0, 0, width, height);
      // Display effects sample the visible rectangle, including holes inside it.
      var region = effectPixelRegion(image.data, width, height, 0, 0);
      if (!region) return;
      convolvePixels(image.data, width, filter, region);
      ctx.putImageData(image, 0, 0);
    } catch (_) {}
  }

  // A centered box kernel with fractional edge taps and transparent padding.
  function blurRasterAxis(source, destination, length, lines, step, lineStep, radius, offset) {
    var whole = Math.floor(radius), fraction = radius - whole;
    var divisor = 2 * radius + 1;
    for (var line = 0; line < lines; line++) {
      var start = line * lineStep + (offset || 0);
      var sum = 0;
      for (var i = 0; i <= whole && i < length; i++) sum += source[start + i * step];
      for (var i = 0; i < length; i++) {
        var left = i - whole - 1, right = i + whole + 1;
        var edge = fraction && ((left >= 0 ? source[start + left * step] : 0) +
          (right < length ? source[start + right * step] : 0)) * fraction;
        destination[start + i * step] = (sum + edge) / divisor;
        if (i >= whole) sum -= source[start + (i - whole) * step];
        if (right < length) sum += source[start + right * step];
      }
    }
  }

  function effectBlurPlan(filter, authored) {
    var quality = authored ? filter.passes : filter.quality;
    return {
      passes: Math.max(0, Math.min(authored ? 31 : 15, quality | 0)),
      radiusX: (Math.max(1, Math.min(255, +filter.blurX || 0)) - 1) / 2,
      radiusY: (Math.max(1, Math.min(255, +filter.blurY || 0)) - 1) / 2,
    };
  }

  function effectPixelRegion(data, width, height, padX, padY) {
    var left = width, right = -1, top = height, bottom = -1;
    for (var p = 3; p < data.length; p += 4) {
      if (!data[p]) continue;
      var index = p >> 2, x = index % width, y = Math.floor(index / width);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = y;
    }
    if (right < left) return null;
    left = Math.max(0, left - padX); right = Math.min(width - 1, right + padX);
    top = Math.max(0, top - padY); bottom = Math.min(height - 1, bottom + padY);
    return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
  }

  function blurEffectRaster(raster, width, height, channels, plan) {
    if (!plan.passes || !(plan.radiusX || plan.radiusY)) return raster;
    var scratch = new Float32Array(raster.length), swap;
    var rowStride = width * channels;
    for (var pass = 0; pass < plan.passes; pass++) {
      if (plan.radiusX) {
        for (var channel = 0; channel < channels; channel++) {
          blurRasterAxis(raster, scratch, width, height, channels, rowStride, plan.radiusX, channel);
        }
        swap = raster; raster = scratch; scratch = swap;
      }
      if (plan.radiusY) {
        for (var channel = 0; channel < channels; channel++) {
          blurRasterAxis(raster, scratch, height, width, rowStride, channels, plan.radiusY, channel);
        }
        swap = raster; raster = scratch; scratch = swap;
      }
    }
    return raster;
  }

  function blurPixels(data, width, height, plan) {
    var region = effectPixelRegion(data, width, height,
      Math.ceil(plan.radiusX) * plan.passes, Math.ceil(plan.radiusY) * plan.passes);
    if (!region) return;
    var raster = new Float32Array(region.width * region.height * 4);
    var i = 0;
    for (var y = region.y; y < region.y + region.height; y++) {
      for (var x = region.x; x < region.x + region.width; x++) {
        var p = (y * width + x) * 4, alpha = data[p + 3] / 255;
        raster[i++] = data[p] * alpha;
        raster[i++] = data[p + 1] * alpha;
        raster[i++] = data[p + 2] * alpha;
        raster[i++] = alpha;
      }
    }
    raster = blurEffectRaster(raster, region.width, region.height, 4, plan);
    i = 0;
    for (var y = region.y; y < region.y + region.height; y++) {
      for (var x = region.x; x < region.x + region.width; x++) {
        var p = (y * width + x) * 4, alpha = raster[i + 3];
        data[p] = alpha > 0 ? raster[i] / alpha : 0;
        data[p + 1] = alpha > 0 ? raster[i + 1] / alpha : 0;
        data[p + 2] = alpha > 0 ? raster[i + 2] / alpha : 0;
        data[p + 3] = alpha * 255;
        i += 4;
      }
    }
    return region;
  }

  function applyPixelBlur(ctx, filter) {
    var plan = effectBlurPlan(filter, filter.type === 'blur');
    if (!plan.passes || !(plan.radiusX || plan.radiusY)) return;
    try {
      var width = ctx.canvas.width, height = ctx.canvas.height;
      var image = ctx.getImageData(0, 0, width, height);
      var region = blurPixels(image.data, width, height, plan);
      if (region) ctx.putImageData(image, 0, 0, region.x, region.y, region.width, region.height);
    } catch (_) {}
  }

  function sampleAlpha(plane, width, height, x, y) {
    var left = Math.floor(x), top = Math.floor(y);
    var fx = x - left, fy = y - top;
    var sum = 0;
    for (var row = 0; row <= 1; row++) {
      var sy = top + row;
      if (sy < 0 || sy >= height) continue;
      for (var col = 0; col <= 1; col++) {
        var sx = left + col;
        if (sx >= 0 && sx < width) sum += plane[sy * width + sx] * (col ? fx : 1 - fx) * (row ? fy : 1 - fy);
      }
    }
    return sum;
  }

  function effectColor(color, alpha) {
    if (color && typeof color === 'object') return { r: color.r, g: color.g, b: color.b, a: color.a / 255 };
    return { r: (color >>> 16) & 255, g: (color >>> 8) & 255, b: color & 255, a: Math.max(0, Math.min(1, +alpha || 0)) };
  }

  function effectShadowPlan(filter, kind) {
    var authored = filter.type === 'glow' || filter.type === 'dropShadow';
    var angle = (+filter.angle || 0) * (authored ? 1 : Math.PI / 180);
    var distance = kind === 'glow' ? 0 : (+filter.distance || 0);
    var dx = Math.cos(angle) * distance, dy = Math.sin(angle) * distance;
    var knockout = !!filter.knockout;
    var showSource = !knockout && !filter.hideObject && filter.compositeSource !== false;
    return {
      blur: effectBlurPlan(filter, authored),
      dx: Number.isFinite(dx) && Math.abs(dx) > 1e-8 ? dx : 0,
      dy: Number.isFinite(dy) && Math.abs(dy) > 1e-8 ? dy : 0,
      inner: !!filter.inner, showSource: showSource, cutOuter: showSource || knockout,
      color: effectColor(filter.color, filter.alpha),
      strength: Math.max(0, Math.min(255, +filter.strength || 0)),
    };
  }

  function shadowCoverage(data, width, region, blur) {
    var coverage = new Float32Array(region.width * region.height);
    for (var y = 0; y < region.height; y++) {
      var row = (region.y + y) * width + region.x;
      for (var x = 0; x < region.width; x++) coverage[y * region.width + x] = data[(row + x) * 4 + 3] / 255;
    }
    return blurEffectRaster(coverage, region.width, region.height, 1, blur);
  }

  function compositeShadowPixels(data, width, region, coverage, coverageRegion, shadow) {
    var color = shadow.color;
    for (var y = region.y; y < region.y + region.height; y++) {
      var row = y * width;
      for (var x = region.x; x < region.x + region.width; x++) {
        var p = (row + x) * 4, sourceAlpha = data[p + 3] / 255;
        var blur = sampleAlpha(coverage, coverageRegion.width, coverageRegion.height,
          x - shadow.dx - coverageRegion.x, y - shadow.dy - coverageRegion.y);
        var signal = shadow.inner ? 1 - blur : blur;
        var effectAlpha = color.a * Math.max(0, Math.min(1, signal * shadow.strength));
        // Hidden source may leave the full shadow. Knockout cuts its silhouette.
        var effectWeight = effectAlpha * (shadow.inner ? sourceAlpha : shadow.cutOuter ? 1 - sourceAlpha : 1);
        var sourceWeight = shadow.showSource ? sourceAlpha * (shadow.inner ? 1 - effectAlpha : 1) : 0;
        var alpha = effectWeight + sourceWeight;
        data[p + 3] = alpha * 255;
        if (data[p + 3]) {
          data[p] = (data[p] * sourceWeight + color.r * effectWeight) / alpha;
          data[p + 1] = (data[p + 1] * sourceWeight + color.g * effectWeight) / alpha;
          data[p + 2] = (data[p + 2] * sourceWeight + color.b * effectWeight) / alpha;
        } else data[p] = data[p + 1] = data[p + 2] = 0;
      }
    }
  }

  function shiftedBitmapCoverage(ctx, left, top, width, height, dx, dy, blur) {
    var padX = Math.ceil(blur.radiusX) * blur.passes, padY = Math.ceil(blur.radiusY) * blur.passes;
    var maskLeft = Math.floor(left - dx) - padX, maskTop = Math.floor(top - dy) - padY;
    // A separate shifted alpha snapshot avoids allocating the intervening
    // pixels for large shadow distances and preserves in-place filtering.
    var maskWidth = Math.ceil(left + width - dx) + padX - maskLeft;
    var maskHeight = Math.ceil(top + height - dy) + padY - maskTop;
    var maskRegion = { x: 0, y: 0, width: maskWidth, height: maskHeight };
    var mask = ctx.getImageData(maskLeft, maskTop, maskWidth, maskHeight);
    var coverage = shadowCoverage(mask.data, maskWidth, maskRegion, blur);
    maskRegion.x = maskLeft - left; maskRegion.y = maskTop - top;
    maskRegion.coverage = coverage;
    return maskRegion;
  }

  function filterBitmapShadow(ctx, data, left, top, width, height, shadow) {
    if (shadow.showSource && (!shadow.strength || !shadow.color.a)) return;
    var region = { x: 0, y: 0, width: width, height: height };
    var maskRegion = shiftedBitmapCoverage(ctx, left, top, width, height, shadow.dx, shadow.dy, shadow.blur);
    compositeShadowPixels(data, width, region, maskRegion.coverage, maskRegion, shadow);
  }

  function applyPixelShadow(ctx, filter, kind) {
    var shadow = effectShadowPlan(filter, kind), blur = shadow.blur;
    if (shadow.showSource && (!shadow.strength || !shadow.color.a)) return;
    try {
      var width = ctx.canvas.width, height = ctx.canvas.height;
      var image = ctx.getImageData(0, 0, width, height), data = image.data;
      var region = effectPixelRegion(data, width, height,
        Math.ceil(blur.radiusX) * blur.passes + Math.ceil(Math.abs(shadow.dx)),
        Math.ceil(blur.radiusY) * blur.passes + Math.ceil(Math.abs(shadow.dy)));
      if (!region) return;
      var coverage = shadowCoverage(data, width, region, blur);
      compositeShadowPixels(data, width, region, coverage, region, shadow);
      ctx.putImageData(image, 0, 0, region.x, region.y, region.width, region.height);
    } catch (_) {}
  }

  function filterGradient(filter, authored) {
    var colors = filter.colors || [], alphas = filter.alphas || [], ratios = filter.ratios || [];
    var count = Math.min(colors.length, ratios.length, authored ? colors.length : alphas.length);
    if (!count) return null;
    var stops = [];
    for (var i = 0; i < count; i++) {
      var color = effectColor(colors[i], alphas[i]);
      color.ratio = Math.max(0, Math.min(255, +ratios[i] || 0));
      stops.push(color);
    }
    stops.sort(function (a, b) { return a.ratio - b.ratio; });
    var lut = [], lower = 0;
    for (var ratio = 0; ratio <= 255; ratio++) {
      while (lower + 1 < stops.length && stops[lower + 1].ratio <= ratio) lower++;
      var a = stops[lower], b = stops[lower + 1];
      if (!b || ratio <= a.ratio) {
        lut.push(a);
        continue;
      }
      var t = (ratio - a.ratio) / (b.ratio - a.ratio);
      lut.push({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t,
        b: a.b + (b.b - a.b) * t, a: a.a + (b.a - a.a) * t });
    }
    return lut;
  }

  function effectContourPlan(filter, kind) {
    var authored = filter.type === kind;
    var gradient = kind !== 'bevel';
    var mode = authored ? (filter.onTop ? 'full' : filter.inner ? 'inner' : 'outer') : filter.type;
    var omitSource = filter.knockout || (authored && filter.compositeSource === false);
    var angle = (+filter.angle || 0) * (authored ? 1 : Math.PI / 180);
    var distance = +filter.distance || 0;
    var dx = Math.cos(angle) * distance, dy = Math.sin(angle) * distance;
    var strength = Math.max(0, Math.min(255, +filter.strength || 0));
    var ramp = gradient ? filterGradient(filter, authored) : null;
    return {
      dx: Number.isFinite(dx) && Math.abs(dx) > 1e-8 ? dx : 0,
      dy: Number.isFinite(dy) && Math.abs(dy) > 1e-8 ? dy : 0,
      mode: mode, inner: mode === 'inner', twoDirections: kind !== 'gradientGlow',
      omitSource: omitSource, strength: strength, ramp: ramp,
      enabled: gradient ? strength > 0 && !!ramp : !!omitSource || (strength > 0 && !!distance),
      highlight: !gradient && effectColor(filter.highlightColor, filter.highlightAlpha),
      shadow: !gradient && effectColor(filter.shadowColor, filter.shadowAlpha),
      blur: {
        radiusX: Math.round(Math.max(0, Math.min(255, +filter.blurX || 0)) / 2),
        radiusY: Math.round(Math.max(0, Math.min(255, +filter.blurY || 0)) / 2),
        passes: Math.max(0, Math.min(15, (authored ? filter.passes : filter.quality) | 0)),
      },
    };
  }

  function compositeContourPixels(data, width, region, shifted, opposite, effect) {
    var ramp = effect.ramp, mode = effect.mode;
    for (var y = region.y; y < region.y + region.height; y++) {
      for (var x = region.x; x < region.x + region.width; x++) {
        var p = (y * width + x) * 4, sourceAlpha = data[p + 3] / 255;
        var alphaShift = sampleAlpha(shifted.coverage, shifted.width, shifted.height,
          x - effect.dx - shifted.x, y - effect.dy - shifted.y);
        var contour = opposite ? sampleAlpha(opposite.coverage, opposite.width, opposite.height,
          x + effect.dx - opposite.x, y + effect.dy - opposite.y) - alphaShift : alphaShift;
        var signal = Math.max(opposite ? -1 : 0, Math.min(1, contour * effect.strength));
        var ratio = opposite ? 128 - signal * (signal >= 0 ? 128 : 127) : 255 * signal;
        var color = ramp ? ramp[Math.round(ratio)] : signal >= 0 ? effect.highlight : effect.shadow;
        var effectAlpha = ramp ? color.a : Math.abs(signal) * color.a;
        // Work in premultiplied contributions, then return Canvas straight RGB.
        var effectWeight = effectAlpha * (mode === 'inner' ? sourceAlpha : mode === 'outer' ? 1 - sourceAlpha : 1);
        var sourceWeight = effect.omitSource ? 0 : sourceAlpha * (mode === 'outer' ? 1 : 1 - effectAlpha);
        var alpha = effectWeight + sourceWeight;
        if (alpha) {
          data[p] = (data[p] * sourceWeight + color.r * effectWeight) / alpha;
          data[p + 1] = (data[p + 1] * sourceWeight + color.g * effectWeight) / alpha;
          data[p + 2] = (data[p + 2] * sourceWeight + color.b * effectWeight) / alpha;
        } else data[p] = data[p + 1] = data[p + 2] = 0;
        data[p + 3] = alpha * 255;
      }
    }
  }

  function filterBitmapContour(ctx, data, left, top, width, height, effect) {
    if (!effect.enabled) return;
    var region = { x: 0, y: 0, width: width, height: height };
    var shifted = shiftedBitmapCoverage(ctx, left, top, width, height, effect.dx, effect.dy, effect.blur);
    var opposite = null;
    if (effect.twoDirections) opposite = effect.dx || effect.dy
      ? shiftedBitmapCoverage(ctx, left, top, width, height, -effect.dx, -effect.dy, effect.blur) : shifted;
    // Match the display compositor's empty-contour behavior even when the
    // user's gradient assigns opacity to the neutral ramp position.
    if (effect.ramp?.[opposite ? 128 : 0].a &&
        !data.some(function (value, index) { return (index & 3) === 3 && value !== 0; }) &&
        !shifted.coverage.some(Boolean) && !opposite?.coverage.some(Boolean)) return;
    compositeContourPixels(data, width, region, shifted, opposite, effect);
  }

  function applyPixelContourFilter(ctx, filter, kind) {
    var effect = effectContourPlan(filter, kind), blur = effect.blur;
    if (!effect.enabled) return;
    var width = ctx.canvas.width, height = ctx.canvas.height;
    try {
      var image = ctx.getImageData(0, 0, width, height), data = image.data;
      var region = effectPixelRegion(data, width, height,
        Math.ceil(Math.abs(effect.dx)) + blur.radiusX * blur.passes,
        Math.ceil(Math.abs(effect.dy)) + blur.radiusY * blur.passes);
      if (!region) return;
      region.coverage = shadowCoverage(data, width, region, blur);
      compositeContourPixels(data, width, region, region, effect.twoDirections ? region : null, effect);
      ctx.putImageData(image, 0, 0);
    } catch (_) {}
  }

  function applyDisplayEffects(ctx, ct, filters, colorBounds) {
    if (!ctx || !ctx.canvas) return;
    var colorReadbackBlocked = false;
    if (ct && (ct.redMultiplier !== 1 || ct.greenMultiplier !== 1 || ct.blueMultiplier !== 1 ||
        ct.alphaMultiplier !== 1 || ct.redOffset || ct.greenOffset || ct.blueOffset || ct.alphaOffset)) {
      colorReadbackBlocked = applyPixelColorMatrix(ctx, [
        ct.redMultiplier, 0, 0, 0, ct.redOffset,
        0, ct.greenMultiplier, 0, 0, ct.greenOffset,
        0, 0, ct.blueMultiplier, 0, ct.blueOffset,
        0, 0, 0, ct.alphaMultiplier, ct.alphaOffset,
      ], colorBounds) === true;
    }
    if (!Array.isArray(filters)) return colorReadbackBlocked;
    for (var i = 0; i < filters.length; i++) {
      var filter = filters[i];
      if (!filter) continue;
      var kind = filter._swoofFilterKind || filter.type;
      if (kind === 'blur') {
        applyPixelBlur(ctx, filter);
      } else if (kind === 'glow' || kind === 'shadow' || kind === 'dropShadow') {
        applyPixelShadow(ctx, filter, kind);
      } else if (kind === 'bevel' || kind === 'gradientGlow' || kind === 'gradientBevel') {
        applyPixelContourFilter(ctx, filter, kind);
      } else if (kind === 'convolution') {
        applyPixelConvolution(ctx, filter);
      } else if ((!filter.type || filter.type === 'colorMatrix') && Array.isArray(filter.matrix) && filter.matrix.length >= 20) {
        applyPixelColorMatrix(ctx, filter.matrix);
      }
    }
    return colorReadbackBlocked;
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

  function applyHtmlTextStyle(sheet, tag, classes, style) {
    var rule = sheet._styles.get(tag);
    for (var name of String(classes || '').split(/\s+/)) {
      var classRule = sheet._styles.get('.' + name);
      if (classRule) rule = { ...rule, ...classRule };
    }
    if (!rule) return;
    var format = sheet.transform({ ...rule });
    if (!format) return;
    for (var key of ['size', 'color', 'bold', 'italic', 'underline', 'letterSpacing', 'kerning']) {
      if (format[key] != null) style[key] = format[key];
    }
    if (format.font) {
      style.font = format.font;
      style.explicitFace = true;
    }
    var paragraphFormat;
    for (var key of ['align', 'leftMargin', 'rightMargin', 'indent', 'leading']) {
      if (format[key] == null) continue;
      if (!paragraphFormat) paragraphFormat = { ...style.paragraphFormat };
      paragraphFormat[key] = format[key];
    }
    if (paragraphFormat) style.paragraphFormat = paragraphFormat;
  }

  function parseHtmlTextLines(markup, baseStyle, sheet, condenseWhite) {
    var align, listStyle, lines = [{ runs: [] }], style = Object.assign({}, baseStyle), stack = [], trailingParagraph = false;
    var paragraphStart, lastContentLine = -1, hasEmptyParagraphs = false, pendingWhite;
    function newLine(continuation) {
      pendingWhite = null;
      lines.push({ runs: [], align: align, listStyle: listStyle, format: style.paragraphFormat, continuation: continuation });
    }
    function syncEmptyLineFormat() {
      var line = lines[lines.length - 1];
      if (!line.runs.length) line.format = style.paragraphFormat;
    }
    function addRun(text, style) {
      trailingParagraph = false;
      lastContentLine = lines.length - 1;
      var runs = lines[lines.length - 1].runs, last = runs[runs.length - 1];
      if (last && !last.tab && last.style.bold === style.bold && last.style.italic === style.italic &&
          last.style.underline === style.underline && last.style.font === style.font &&
          last.style.explicitFace === style.explicitFace &&
          last.style.size === style.size && last.style.color === style.color &&
          last.style.letterSpacing === style.letterSpacing && last.style.kerning === style.kerning &&
          last.style.href === style.href && last.style.target === style.target) last.text += text;
      else runs.push({ text: text, style: Object.assign({}, style) });
    }
    function flushWhite() {
      if (pendingWhite) addRun(' ', pendingWhite);
      pendingWhite = null;
    }
    function addText(value) {
      value = decodeTextEntities(value);
      if (condenseWhite) {
        value = value.replace(/[ \t\f\r\n]+/g, ' ');
        if (value.startsWith(' ')) {
          if (!pendingWhite && lines[lines.length - 1].runs.length) pendingWhite = style;
          value = value.slice(1);
        }
        if (!value) return;
        flushWhite();
        if (value.endsWith(' ')) {
          pendingWhite = style;
          value = value.slice(0, -1);
        }
        addRun(value, style);
        return;
      }
      var parts = value.split(/\r\n|\r|\n/);
      for (var i = 0; i < parts.length; i++) {
        if (parts[i]) addRun(parts[i], style);
        if (i < parts.length - 1) { newLine(true); trailingParagraph = false; }
      }
    }
    function attrsFrom(source) {
      var attrs = Object.create(null), re = /([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, match;
      while ((match = re.exec(source))) attrs[match[1].toLowerCase()] = match[2] == null ? (match[3] == null ? match[4] : match[3]) : match[2];
      return attrs;
    }
    var tokens = String(markup || '').match(/<[^>]*>|[^<]+/g) || [];
    for (var ti = 0; ti < tokens.length; ti++) {
      var token = tokens[ti];
      if (token.charAt(0) !== '<') { addText(token); continue; }
      var tagMatch = /^<\s*(\/)?\s*([a-z0-9]+)\b([^>]*)>/i.exec(token);
      if (!tagMatch) continue;
      var closing = !!tagMatch[1], tag = tagMatch[2].toLowerCase();
      if (tag === 'br' || tag === 'sbr') { newLine(true); trailingParagraph = false; continue; }
      if (tag === 'tab') {
        if (!closing) {
          flushWhite();
          lines[lines.length - 1].runs.push({ text: '\t', tab: true, style: Object.assign({}, style) });
          trailingParagraph = false;
          lastContentLine = lines.length - 1;
        }
        continue;
      }
      if (tag === 'p' || tag === 'div' || tag === 'li') {
        var paragraphAlign = closing ? '' : String(attrsFrom(tagMatch[3]).align || '').toLowerCase();
        align = ['left', 'center', 'right'].includes(paragraphAlign) ? paragraphAlign : undefined;
        listStyle = tag === 'li' && !closing ? style : null;
        var line = lines[lines.length - 1];
        var emptyParagraph = closing && tag === 'p' && paragraphStart === line && !line.runs.length && lastContentLine >= 0;
        if (emptyParagraph) {
          line.emptyParagraph = true;
          hasEmptyParagraphs = true;
          newLine();
        } else if (line.runs.length) {
          newLine();
          trailingParagraph = closing;
        } else {
          line.align = align;
          line.listStyle = listStyle;
          line.continuation = false;
        }
        paragraphStart = tag === 'p' && !closing ? lines[lines.length - 1] : null;
        if (!sheet) continue;
      }
      if (tag !== 'b' && tag !== 'strong' && tag !== 'i' && tag !== 'em' && tag !== 'u' &&
          tag !== 'font' && tag !== 'a' && tag !== 'textformat' && !sheet) continue;
      if (closing) {
        for (var si = stack.length - 1; si >= 0; si--) if (stack[si].tag === tag) {
          style = stack[si].previous;
          stack.length = si;
          syncEmptyLineFormat();
          break;
        }
        continue;
      }
      var next = Object.assign({}, style), attrs = attrsFrom(tagMatch[3]);
      if (tag === 'b' || tag === 'strong') next.bold = true;
      else if (tag === 'i' || tag === 'em') next.italic = true;
      else if (tag === 'u') next.underline = true;
      else if (tag === 'font') {
        if (attrs.color) {
          next.color = attrs.color;
          next.explicitFontColor = true;
        }
        if (attrs.face) {
          next.font = attrs.face;
          next.explicitFace = true;
        }
        if (attrs.kerning === '0' || attrs.kerning === '1') next.kerning = attrs.kerning === '1';
        if (attrs.letterspacing?.trim() && Number.isFinite(+attrs.letterspacing)) next.letterSpacing = +attrs.letterspacing;
        if (attrs.size) {
          var parsedSize = parseFloat(attrs.size);
          if (/^\s*[+-]/.test(attrs.size)) parsedSize += style.size || 12;
          if (Number.isFinite(parsedSize) && parsedSize > 0) next.size = parsedSize;
        }
      } else if (tag === 'a') {
        next.href = attrs.href || '';
        next.target = attrs.target || '';
        if (next.href) {
          if (!next.explicitFontColor) next.color = '#0000ee';
          next.underline = true;
        }
      } else if (tag === 'textformat') {
        next.paragraphFormat = Object.assign({}, style.paragraphFormat);
        for (var key of ['leftMargin', 'rightMargin', 'indent', 'blockIndent', 'leading']) {
          var attribute = attrs[key.toLowerCase()];
          if (attribute?.trim() && Number.isFinite(+attribute)) next.paragraphFormat[key] = +attribute / 20;
        }
        if (attrs.tabstops) {
          var stops = attrs.tabstops.split(',').filter(function (value) { return value.trim(); })
            .map(function (value) { return +value / 20; })
            .filter(function (value) { return Number.isFinite(value) && value >= 0; });
          if (stops.length) next.paragraphFormat.tabStops = [...new Set(stops)].sort(function (a, b) { return a - b; });
        }
      }
      if (sheet) applyHtmlTextStyle(sheet, tag, attrs.class, next);
      stack.push({ tag: tag, previous: style });
      style = next;
      if (tag === 'textformat' || sheet) syncEmptyLineFormat();
    }
    if (trailingParagraph) lines.pop();
    if (hasEmptyParagraphs) lines = lines.filter(function (line, index) {
      return index <= lastContentLine || !line.emptyParagraph;
    });
    return lines;
  }

  var textMeasurementContext;
  function getTextMeasurementContext() {
    if (textMeasurementContext) return textMeasurementContext;
    try {
      var canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1)
        : typeof document !== 'undefined' ? document.createElement('canvas') : null;
      textMeasurementContext = canvas && canvas.getContext('2d');
    } catch (_) {}
    return textMeasurementContext;
  }

  function setTextRunFont(ctx, style) {
    var name = String(style.font || 'Arial');
    var family = flashDeviceFontAlias(name) || '"' + name.replace(/["\\]/g, '\\$&') + '"';
    ctx.font = (style.italic ? 'italic ' : '') + (style.bold ? 'bold ' : '') + style.size + 'px ' + family;
    if ('letterSpacing' in ctx) ctx.letterSpacing = style.letterSpacing + 'px';
    if ('fontKerning' in ctx) ctx.fontKerning = style.kerning == null ? 'auto' : style.kerning ? 'normal' : 'none';
  }

  var embeddedFontLookups = new WeakMap();
  var embeddedFontFamilies = new WeakMap();
  var embeddedGlyphPaths = new WeakMap();
  function embeddedFontStyle(font) {
    return (font.bold ? 1 : 0) | (font.italic ? 2 : 0);
  }

  function embeddedTextFont(style) {
    var definitions = style.embeddedFontDefinitions;
    var exportedId = style.embeddedFontAliases?.[style.font];
    var linked = exportedId == null ? null : definitions?.[exportedId];
    if (linked?.type === 'font' && linked.codes?.length && linked.layout) return linked;
    var name = style.font.toLowerCase();
    var font = style.embeddedFont;
    var primary = font?.codes && font.layout && name === String(font.name).toLowerCase() ? font : null;
    var requestedStyle = embeddedFontStyle(style);
    if (primary && ((!style.explicitFace && !requestedStyle) || embeddedFontStyle(primary) === requestedStyle)) return primary;
    if (!definitions) return primary;
    var families = embeddedFontFamilies.get(definitions);
    if (!families) {
      families = new Map();
      for (var candidate of Object.values(definitions)) {
        if (candidate?.type !== 'font' || !candidate.name || !candidate.codes?.length || !candidate.layout) continue;
        var family = candidate.name.toLowerCase();
        if (!families.has(family)) families.set(family, new Map());
        var faces = families.get(family), key = embeddedFontStyle(candidate);
        if (!faces.has(key)) faces.set(key, candidate);
      }
      embeddedFontFamilies.set(definitions, families);
    }
    var variants = families.get(name);
    return variants?.get(requestedStyle) || primary || variants?.values().next().value;
  }

  function measureEmbeddedTextRun(text, style) {
    var font = embeddedTextFont(style);
    if (!font) return null;
    var lookup = embeddedFontLookups.get(font);
    if (!lookup) {
      lookup = { codes: new Map(), pairs: new Map() };
      font.codes.forEach(function (code, index) { lookup.codes.set(code, index); });
      for (var pair of font.layout.kerning || []) lookup.pairs.set(pair[0] * 65536 + pair[1], pair[2]);
      embeddedFontLookups.set(font, lookup);
    }
    var scale = style.size / (font.version === 3 ? 20480 : 1024);
    var advance = 0, index = 0, previous = -1, glyphs = [];
    for (var character of text) {
      var code = character.codePointAt(0);
      var glyphIndex = lookup.codes.get(code);
      if (glyphIndex === undefined) return null;
      var outline = font.glyphs[glyphIndex];
      if (!outline?.path?.length && /\S/u.test(character)) return null;
      if (style.kerning && previous >= 0) advance += lookup.pairs.get(previous * 65536 + code) || 0;
      glyphs.push({ outline: outline, index: index, x: advance * scale + style.letterSpacing * glyphs.length });
      advance += font.layout.advances[glyphIndex] || 0;
      index += character.length;
      previous = code;
    }
    return { text: text, style: style, width: advance * scale + style.letterSpacing * glyphs.length, ascent: font.layout.ascent * scale,
      descent: font.layout.descent * scale, embeddedGlyphs: glyphs, embeddedScale: scale };
  }

  function paintEmbeddedTextRun(ctx, run, x, baseline, colorRanges, color) {
    if (!run.embeddedGlyphs || typeof Path2D === 'undefined') return false;
    for (var glyph of run.embeddedGlyphs) {
      if (!glyph.outline?.path?.length) continue;
      var path = embeddedGlyphPaths.get(glyph.outline);
      if (!path) {
        path = new Path2D();
        for (var command of glyph.outline.path) {
          if (command[0] === 'M') path.moveTo(command[1], command[2]);
          else if (command[0] === 'L') path.lineTo(command[1], command[2]);
          else if (command[0] === 'Q') path.quadraticCurveTo(command[1], command[2], command[3], command[4]);
          else if (command[0] === 'Z') path.closePath();
        }
        embeddedGlyphPaths.set(glyph.outline, path);
      }
      ctx.save();
      if (colorRanges) ctx.fillStyle = textPaintColor(colorRanges, run.start + glyph.index, color);
      ctx.translate(x + glyph.x, baseline);
      ctx.scale(run.embeddedScale, run.embeddedScale);
      ctx.fill(path, 'nonzero');
      ctx.restore();
    }
    return true;
  }

  function measureTextRun(ctx, text, style) {
    var displayText = style.password ? '*'.repeat(Array.from(text).length) : text;
    var embedded = measureEmbeddedTextRun(displayText, style);
    if (embedded) {
      if (style.password) {
        embedded.displayText = displayText;
        embedded.text = text;
        // Map the masked glyphs back to the input's UTF-16 positions.
        var index = 0;
        for (var glyph of embedded.embeddedGlyphs) {
          glyph.index = index;
          index += text.codePointAt(index) > 0xffff ? 2 : 1;
        }
      }
      return embedded;
    }
    var metrics = null;
    var canMeasure = ctx && typeof ctx.measureText === 'function';
    if (canMeasure) {
      setTextRunFont(ctx, style);
      metrics = ctx.measureText(displayText);
    }
    var width = metrics && Number.isFinite(metrics.width) ? metrics.width : Array.from(text).length * style.size * 0.5;
    var spacedGlyphs;
    if (style.letterSpacing && (!canMeasure || !('letterSpacing' in ctx))) {
      spacedGlyphs = [];
      width = 0;
      var index = 0;
      for (var character of displayText) {
        spacedGlyphs.push({ text: character, index: index, x: width });
        var advance = canMeasure ? ctx.measureText(character).width : NaN;
        width += (Number.isFinite(advance) ? advance : style.size * 0.5) + style.letterSpacing;
        index += text.codePointAt(index) > 0xffff ? 2 : 1;
      }
    }
    return {
      text: text, displayText: displayText, style: style, width: width, spacedGlyphs: spacedGlyphs,
      ascent: metrics && Number.isFinite(metrics.fontBoundingBoxAscent) ? metrics.fontBoundingBoxAscent : style.size * 0.9,
      descent: metrics && Number.isFinite(metrics.fontBoundingBoxDescent) ? metrics.fontBoundingBoxDescent : style.size * 0.3,
    };
  }

  function styledTextParagraphs(field, baseStyle) {
    if (field._htmlTextExplicit) {
      return parseHtmlTextLines(field.htmlText, baseStyle, field.styleSheet, field._htmlCondenseWhite)
        .map(function (line, index, lines) {
          return Object.assign({}, line, { terminator: index + 1 < lines.length ? '\n' : '' });
        });
    }
    var parts = String(field.text || '').split(/(\r\n|\r|\n)/), paragraphs = [];
    for (var i = 0; i < parts.length; i += 2) {
      paragraphs.push({ runs: parts[i] ? [{ text: parts[i], style: baseStyle }] : [], terminator: parts[i + 1] || '' });
    }
    return paragraphs;
  }

  function measureHtmlTab(style, position, tabStops, measure) {
    var stop = tabStops?.find(function (value) { return value > position; });
    if (stop == null) {
      var last = tabStops?.[tabStops.length - 1] ?? 0;
      var interval = measure('    ', style).width || style.size * 2;
      stop = last + (Math.floor((position - last) / interval) + 1) * interval;
    }
    var run = measure('', style);
    run.text = '\t';
    run.tab = true;
    run.width = stop - position;
    return run;
  }

  function wrapTextParagraph(paragraph, measure, availableWidth, tabStops) {
    var tokens = [], offset = 0;
    for (var run of paragraph.runs) {
      if (run.tab && !run.style.password) {
        tokens.push({ start: offset++, tab: run });
        continue;
      }
      // Keep nonbreaking spaces in the word on either side.
      var pieces = run.style.password ? [run.text] : run.text.match(/[^\t \f\v]+|[\t \f\v]+/g) || [];
      for (var piece of pieces) {
        var space = !run.style.password && /^[\t \f\v]/.test(piece);
        var last = tokens[tokens.length - 1];
        if (!last || last.space !== space) {
          last = { start: offset, space: space, runs: [], width: 0 };
          tokens.push(last);
        }
        var measured = measure(piece, run.style);
        measured.start = offset;
        last.runs.push(measured);
        last.width += measured.width;
        offset += piece.length;
      }
    }

    var rows = [], current = [], start = 0, currentWidth = 0;
    function finish(end) {
      while (current.length && !current[current.length - 1].tab && !current[current.length - 1].style.password &&
             /^[\t \f\v]+$/.test(current[current.length - 1].text)) current.pop();
      rows.push({ runs: current, start: start, end: end });
      current = [];
      start = end;
      currentWidth = 0;
    }
    function append(run) {
      current.push(run);
      currentWidth += run.width;
    }
    for (var token of tokens) {
      if (token.tab) {
        var tab = measureHtmlTab(token.tab.style, currentWidth, tabStops, measure);
        tab.start = token.start;
        append(tab);
        continue;
      }
      var room = availableWidth(rows.length);
      if (token.space && current.length === 0) continue;
      if (!token.space && current.length && currentWidth + token.width > room) {
        finish(token.start);
        room = availableWidth(rows.length);
      }
      if (token.space || token.width <= room || room <= 0) {
        token.runs.forEach(append);
        continue;
      }
      // Split an overlong word on Unicode code points, keeping UTF-16 offsets.
      var position = token.start;
      for (var part of token.runs) {
        var chunk = null;
        for (var character of part.text) {
          var candidate = measure((chunk ? chunk.text : '') + character, part.style);
          if ((current.length || chunk) && currentWidth + candidate.width > availableWidth(rows.length)) {
            if (chunk) append(chunk);
            finish(position);
            candidate = measure(character, part.style);
          }
          chunk = candidate;
          position += character.length;
          chunk.start = position - chunk.text.length;
        }
        if (chunk) append(chunk);
      }
    }
    finish(offset + paragraph.terminator.length);
    return rows;
  }

  function justifyTextRow(runs, extraWidth) {
    if (!(extraWidth > 0) || runs.some(function (run) { return run.tab; })) return 0;
    var spaces = runs.filter(function (run) { return /^ +$/.test(run.text); });
    var count = spaces.reduce(function (sum, run) { return sum + run.text.length; }, 0);
    if (!count) return 0;
    var addedSpacing = extraWidth / count;
    for (var run of spaces) {
      run.justifiedSpacing = addedSpacing;
      run.width += run.text.length * addedSpacing;
    }
    return extraWidth;
  }

  function alignTextRow(line, align, width, rightMargin) {
    if (align === 'center') {
      var room = Math.max(0, width - rightMargin - line.x);
      line.x += Math.max(0, room - line.width) / 2;
    } else if (align === 'right' || align === 'end') line.x = width - rightMargin - line.width;
  }

  /** Build the same rows and metrics for the script API and Canvas paint. */
  function layoutTextField(field, ctx, fitAuthoredField = false) {
    var fixedSize = fixedTextFieldSizes.get(field), baseSize = fixedSize || field;
    var width = Math.max(0, +baseSize.width || 0), height = Math.max(0, +baseSize.height || 0);
    var fitHeight = fitAuthoredField || (!!fixedSize && textFieldFitsContent(field));
    var fitWidth = fitHeight && !field.wordWrap;
    var format = field.defaultTextFormat || {};
    var letterSpacing = +format.letterSpacing;
    var baseStyle = {
      size: +format.size > 0 ? +format.size : 12,
      font: String(format.font || 'Arial'),
      bold: !!format.bold, italic: !!format.italic, underline: !!format.underline,
      kerning: format.kerning == null ? null : !!format.kerning,
      embeddedFont: field.embedFonts ? field._swoofEmbeddedFont : null,
      embeddedFontDefinitions: field.embedFonts ? field._swoofEmbeddedFontDefinitions : null,
      embeddedFontAliases: field.embedFonts ? field._swoofEmbeddedFontAliases : null,
      letterSpacing: Number.isFinite(letterSpacing) ? letterSpacing : 0,
      color: format.color != null ? format.color : field.textColor,
      password: !!(field.displayAsPassword || field.password),
    };
    var align = String(format.align || 'left').toLowerCase();
    var margin = Math.max(0, +format.leftMargin || 0), right = Math.max(0, +format.rightMargin || 0);
    var indent = +format.indent || 0, leading = +format.leading || 0;
    var state = [field.text, field._htmlTextExplicit && field.htmlText, field._htmlCondenseWhite, field.wordWrap, width, height, fitHeight,
      baseStyle.size, baseStyle.font, baseStyle.bold, baseStyle.italic, baseStyle.underline, baseStyle.color,
      baseStyle.kerning, baseStyle.embeddedFont, baseStyle.embeddedFontDefinitions, baseStyle.embeddedFontAliases, baseStyle.letterSpacing,
      align, margin, right, indent, leading, baseStyle.password, field.styleSheet, field.styleSheet?._revision];
    var cached = field._swoofTextLayout;
    if (!ctx && cached && state.every(function (value, i) { return value === cached.state[i]; })) return cached;
    ctx = ctx || getTextMeasurementContext();
    if (ctx) ctx.textBaseline = 'alphabetic';
    var paragraphs = styledTextParagraphs(field, baseStyle);
    var lines = [], position = 0, y = 0, widestLine = 0, horizontalOverflow = 0;
    var fittedWidth = 0, fittedAlignments = [];
    function measure(text, style) { return measureTextRun(ctx, text, style); }
    for (var paragraph of paragraphs) {
      var paragraphFormat = paragraph.format || {};
      var bullet = !baseStyle.password && paragraph.listStyle ? measure('\u2022', paragraph.listStyle) : null;
      var bulletAdvance = bullet ? bullet.width + measure(' ', bullet.style).width : 0;
      var leftMargin = Math.max(0, paragraphFormat.leftMargin ?? margin) + (paragraphFormat.blockIndent || 0) + bulletAdvance;
      var rightMargin = Math.max(0, paragraphFormat.rightMargin ?? right);
      var firstIndent = paragraph.continuation ? 0 : (paragraphFormat.indent ?? indent);
      var lineLeading = paragraphFormat.leading ?? leading;
      var lineAlign = width > 0 || fitWidth ? paragraph.align || paragraphFormat.align || align : 'left';
      var availableWidth = function (index) {
        return width > 0 ? Math.max(0, width - leftMargin - rightMargin - (index === 0 ? firstIndent : 0)) : Infinity;
      };
      var source = paragraph.runs.map(function (run) { return run.text; }).join('') + paragraph.terminator;
      var offset = 0, lineAdvance = 0;
      var rows = field.wordWrap && width > 0 ? wrapTextParagraph(paragraph, measure, availableWidth, paragraphFormat.tabStops)
        : [{ runs: paragraph.runs.map(function (run) {
          var measured = run.tab && !run.style.password ? measureHtmlTab(run.style, lineAdvance, paragraphFormat.tabStops, measure)
            : measure(run.text, run.style);
          measured.start = offset;
          offset += run.text.length;
          lineAdvance += measured.width;
          return measured;
        }), start: 0, end: source.length }];
      for (var ri = 0; ri < rows.length; ri++) {
        var row = rows[ri], lineWidth = 0, ascent = 0, descent = 0;
        var marker = ri === 0 && !paragraph.continuation ? bullet : null;
        var metrics = row.runs.length ? row.runs : [measure('', baseStyle)];
        for (var run of metrics) {
          lineWidth += run.width;
          ascent = Math.max(ascent, run.ascent);
          descent = Math.max(descent, run.descent);
        }
        if (marker) {
          ascent = Math.max(ascent, marker.ascent);
          descent = Math.max(descent, marker.descent);
        }
        for (var painted of row.runs) painted.start += position;
        var room = availableWidth(ri), x = leftMargin + (ri === 0 ? firstIndent : 0);
        if (lineAlign === 'justify' && ri + 1 < rows.length && !baseStyle.password) {
          lineWidth += justifyTextRow(row.runs, room - lineWidth);
        }
        var lineHeight = Math.max(1, ascent + descent + lineLeading);
        var line = { runs: row.runs, text: source.slice(row.start, row.end), start: position + row.start,
          paragraphStart: position, paragraphEnd: position + source.length,
          marker: marker, markerAdvance: bulletAdvance, x: x, y: y, width: lineWidth,
          height: lineHeight, ascent: ascent, descent: descent, leading: lineLeading };
        lines.push(line);
        if (fitWidth) {
          fittedWidth = Math.max(fittedWidth, x + lineWidth + rightMargin);
          if (lineAlign !== 'left') fittedAlignments.push({ line: line, align: lineAlign, rightMargin: rightMargin });
        } else alignTextRow(line, lineAlign, width, rightMargin);
        y += lineHeight;
        widestLine = Math.max(widestLine, lineWidth + (marker ? bulletAdvance : 0));
        horizontalOverflow = Math.max(horizontalOverflow, lineWidth - room);
      }
      position += source.length;
    }
    if (fitWidth) {
      width = fittedWidth;
      for (var entry of fittedAlignments) alignTextRow(entry.line, entry.align, width, entry.rightMargin);
    }
    if (fitHeight) height = y;
    var firstAtEnd = height > 0 ? lines.length - 1 : 0;
    while (firstAtEnd > 0 && lines[lines.length - 1].y - lines[firstAtEnd - 1].y < height) firstAtEnd--;
    return field._swoofTextLayout = {
      state: state, lines: lines, width: width, height: height,
      textWidth: widestLine, textHeight: y, maxScrollV: firstAtEnd + 1,
      maxScrollH: fitWidth || field.wordWrap ? 0 : Math.max(0, Math.ceil(horizontalOverflow)),
    };
  }

  function textFirstVisibleLine(field, layout) {
    return Math.max(0, Math.min(layout.maxScrollV - 1, ((+field.scrollV || 1) | 0) - 1));
  }

  function textHorizontalScroll(field, layout) {
    return Math.max(0, Math.min(layout.maxScrollH, +field._scrollH || 0));
  }

  function commitAvm1CanvasTextViewport(field) {
    if (field._swoofDetached) return;
    var authored = authoredCanvasTextViewports.get(field);
    if (authored) {
      // Input or a pointer callback can write a new offset after this field was painted.
      var vertical, horizontal;
      if (Object.is(field.scrollV, authored.requestedV)) vertical = field.scrollV = authored.scrollV;
      if (Object.is(field.scrollH, authored.requestedH)) horizontal = field.scrollH = authored.scrollH;
      commitAvm1TextFieldScroll(field, vertical, horizontal);
    } else if (field._swoofTextLayout) {
      var layout = field._swoofTextLayout;
      commitAvm1TextFieldScroll(field, textFirstVisibleLine(field, layout) + 1, textHorizontalScroll(field, layout));
    }
  }

  function scrollCanvasText(field, delta) {
    if (field.type !== TextFieldType.DYNAMIC || !field.multiline || !field.mouseWheelEnabled || field.selectable === false) return false;
    var limit = authoredCanvasTextViewports.get(field)?.maxScrollV ?? field._swoofTextLayout?.maxScrollV;
    if (!(limit > 1)) return false;
    var previous = Math.max(1, Math.min(limit, (+field.scrollV || 1) | 0));
    var next = Math.max(1, Math.min(limit, previous - delta));
    if (next === previous) return false;
    field.scrollV = next;
    if (field._swoofAvm1TextField) commitAvm1TextFieldScroll(field, next);
    else {
      try { field.dispatchEvent(new Event(Event.SCROLL, false, false)); } catch (_) {}
    }
    return true;
  }

  function textPaintColor(ranges, index, color) {
    var low = 0, high = ranges?.length || 0;
    while (low < high) {
      var middle = (low + high) >>> 1, range = ranges[middle];
      if (index < range.start) high = middle;
      else if (index >= range.end) low = middle + 1;
      else { color = range.color; break; }
    }
    return typeof color === 'string' ? color : cssColor(color, 1);
  }

  function paintRangedDeviceText(ctx, run, x, y, ranges, color) {
    var start = 0, index = 0, segment = '', segmentColor = textPaintColor(ranges, run.start, color);
    for (var character of run.text) {
      var characterColor = textPaintColor(ranges, run.start + index, color);
      if (characterColor !== segmentColor) {
        ctx.fillStyle = segmentColor;
        ctx.fillText(segment, x + textRunAdvance(run, start, ctx), y);
        start = index;
        segment = '';
        segmentColor = characterColor;
      }
      segment += run.style.password ? '*' : character;
      index += character.length;
    }
    ctx.fillStyle = segmentColor;
    ctx.fillText(segment, x + textRunAdvance(run, start, ctx), y);
  }

  function paintTextGlyphRun(ctx, run, x, baseline, appliedColor, colorRanges) {
    var color = appliedColor ?? run.style.color;
    ctx.fillStyle = textPaintColor(null, 0, color);
    if (run.tab || paintEmbeddedTextRun(ctx, run, x, baseline, colorRanges, color)) return;
    setTextRunFont(ctx, run.style);
    if (run.spacedGlyphs) {
      for (var glyph of run.spacedGlyphs) {
        if (colorRanges) ctx.fillStyle = textPaintColor(colorRanges, run.start + glyph.index, color);
        ctx.fillText(glyph.text, x + glyph.x, baseline - run.ascent);
      }
    } else if (colorRanges && run.text.length) {
      paintRangedDeviceText(ctx, run, x, baseline - run.ascent, colorRanges, color);
    } else ctx.fillText(run.displayText ?? run.text, x, baseline - run.ascent);
  }

  /** Paint plain or a small supported htmlText subset into the Canvas display tree. */
  function paintTextField(ctx, field, fitAuthoredField, appliedColor, colorRanges = textFieldColorRanges.get(field)) {
    field._swoofLinkRegions = [];
    ctx.save();
    var layout = layoutTextField(field, ctx, fitAuthoredField);
    var width = layout.width, height = layout.height;
    if (field.background && width && height) { ctx.fillStyle = cssColor(field.backgroundColor, 1); ctx.fillRect(0, 0, width, height); }
    if (field.border && width && height) { ctx.strokeStyle = cssColor(field.borderColor, 1); ctx.lineWidth = 1; ctx.strokeRect(0.5, 0.5, Math.max(0, width - 1), Math.max(0, height - 1)); }
    ctx.textBaseline = 'top';
    if (width > 0 && height > 0) { ctx.beginPath(); ctx.rect(0, 0, width, height); ctx.clip(); }
    var first = textFirstVisibleLine(field, layout);
    field.scrollV = first + 1;
    field.scrollH = textHorizontalScroll(field, layout);
    for (var i = first; i < layout.lines.length; i++) {
      var line = layout.lines[i];
      var y = line.y - layout.lines[first].y;
      if (height > 0 && y >= height) break;
      var x = line.x - field.scrollH;
      var baseline = y + line.ascent;
      if (line.marker) paintTextGlyphRun(ctx, line.marker, x - line.markerAdvance, baseline, appliedColor);
      for (var run of line.runs) {
        var runY = baseline - run.ascent;
        paintTextGlyphRun(ctx, run, x, baseline, appliedColor, colorRanges);
        if (run.style.underline && ctx.fillRect) ctx.fillRect(x, runY + run.style.size + 1, run.width, Math.max(1, run.style.size / 16));
        if (!run.style.password && run.style.href && run.width > 0) {
          var linkX = Math.max(0, x), linkY = Math.max(0, y);
          var linkRight = width > 0 ? Math.min(width, x + run.width) : x + run.width;
          var linkBottom = height > 0 ? Math.min(height, y + line.height) : y + line.height;
          if (linkRight > linkX && linkBottom > linkY) field._swoofLinkRegions.push({
            x: linkX, y: linkY, width: linkRight - linkX, height: linkBottom - linkY,
            href: run.style.href, target: run.style.target || '',
          });
        }
        x += run.width;
      }
    }
    ctx.restore();
  }

  var authoredTextFields = new WeakMap();
  var authoredCanvasTextViewports = new WeakMap();
  function authoredTextFormatNumber(value, fallback = 0) {
    var number = +(value ?? fallback);
    return Number.isFinite(number) ? number : fallback;
  }
  function authoredTextBounds(bounds, clip) {
    if (!bounds || !(clip?._swoofAuthoredText || clip?._swoofAvm1TextField)) return bounds;
    var width = +clip.width, height = +clip.height;
    width = Number.isFinite(width) ? Math.max(0, width) : bounds.w;
    height = Number.isFinite(height) ? Math.max(0, height) : bounds.h;
    var x = bounds.x;
    if (textFieldUsesCenteredAutoSize(clip)) {
      var fixedWidth = +(fixedTextFieldSizes.get(clip)?.width ?? bounds.w);
      if (Number.isFinite(fixedWidth)) x = (x || 0) + (Math.max(0, fixedWidth) - width) / 2;
    }
    return x === bounds.x && width === bounds.w && height === bounds.h ? bounds : { x: x, y: bounds.y, w: width, h: height };
  }

  function paintAuthoredText(ctx, info, matrix, clip, content, html, font, fontDefinitions,
    bounds = authoredTextBounds(info.bounds, clip)) {
    if (!bounds) return false;
    var liveTextField = clip?._swoofAuthoredText || clip?._swoofAvm1TextField;
    var wordWrap = liveTextField ? clip.wordWrap : info.wordWrap;
    var fitAuthoredField = (liveTextField && textFieldFitsContent(clip)) ||
      (info.autoSize === true && info.readOnly && !wordWrap && clip?.type !== TextFieldType.INPUT);
    var canPaintWidth = bounds.w > 0 || (fitAuthoredField && !wordWrap);
    var canPaintHeight = bounds.h > 0 || fitAuthoredField;
    if (bounds !== info.bounds && !(canPaintWidth && canPaintHeight)) {
      authoredCanvasTextViewports.delete(clip);
      return true;
    }
    var field = authoredTextFields.get(info);
    if (!field) {
      field = new TextField();
      authoredTextFields.set(info, field);
    }
    field.width = bounds.w;
    field.height = bounds.h;
    field.background = liveTextField ? clip.background : false;
    field.backgroundColor = liveTextField ? clip.backgroundColor : 0xffffff;
    field.border = liveTextField ? clip.border : info.border;
    field.borderColor = liveTextField ? clip.borderColor : 0;
    field.multiline = info.multiline;
    field.wordWrap = wordWrap;
    field.styleSheet = clip?.styleSheet;
    field.displayAsPassword = !!(clip?.password ?? clip?.displayAsPassword ?? info.password);
    field._swoofEmbeddedFont = font;
    field._swoofEmbeddedFontDefinitions = fontDefinitions;
    field.embedFonts = !!font && clip?.embedFonts !== false;
    var format = field.defaultTextFormat;
    var deviceFont = !field.embedFonts && clip?.defaultTextFormat?.font;
    format.font = deviceFont || info.font || 'Arial';
    var liveFontSize = +clip?.defaultTextFormat?.size;
    format.size = Number.isFinite(liveFontSize) && liveFontSize > 0 ? liveFontSize : (info.fontSize || 12);
    format.color = clip?.textColor ?? info.color;
    format.bold = field.embedFonts ? null : (clip?.defaultTextFormat?.bold ?? info.bold);
    format.italic = field.embedFonts ? null : (clip?.defaultTextFormat?.italic ?? info.italic);
    format.align = clip?.defaultTextFormat?.align || info.align;
    format.leftMargin = authoredTextFormatNumber(clip?.defaultTextFormat?.leftMargin, info.leftMargin);
    format.rightMargin = authoredTextFormatNumber(clip?.defaultTextFormat?.rightMargin, info.rightMargin);
    format.indent = authoredTextFormatNumber(clip?.defaultTextFormat?.indent, info.indent);
    var leading = +(clip?.defaultTextFormat?.leading ?? info.leading ?? 0);
    format.leading = Number.isFinite(leading) ? leading : (info.leading || 0);
    format.kerning = clip?.defaultTextFormat?.kerning;
    format.letterSpacing = clip?.defaultTextFormat?.letterSpacing;
    var requestedH = clip?.scrollH, requestedV = clip?.scrollV;
    field.scrollH = requestedH ?? clip?.hscroll ?? 0;
    field.scrollV = requestedV ?? clip?.scroll ?? 1;
    if (html) {
      field.condenseWhite = !!clip?._htmlCondenseWhite;
      if (!field._htmlTextExplicit || field.htmlText !== content || field._htmlCondenseWhite !== field.condenseWhite) {
        field.htmlText = content;
      }
    } else if (field._htmlTextExplicit || field.text !== content) field.text = content;
    ctx.save();
    try {
      ctx.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx / 20, matrix.ty / 20);
      ctx.translate(bounds.x || 0, bounds.y || 0);
      var colorRanges = !html && content === clip?.text ? textFieldColorRanges.get(clip) : undefined;
      paintTextField(ctx, field, fitAuthoredField, clip?._swoofAppliedTextColor, colorRanges);
      if (clip instanceof TextField) authoredCanvasTextViewports.set(clip, {
        requestedV: requestedV, requestedH: requestedH, scrollV: field.scrollV, scrollH: field.scrollH,
        maxScrollV: field._swoofTextLayout.maxScrollV,
      });
    } finally { ctx.restore(); }
    return true;
  }

  function SharedObject() { EventDispatcher.call(this); }
  SharedObject.prototype = Object.create(EventDispatcher.prototype);
  SharedObject.prototype.constructor = SharedObject;
  Object.assign(SharedObject, {
    getLocal: function (name, localPath, secure) {
      var key = 'swoof.so.' + String(name || 'default') + (localPath ? '.' + localPath : '');
      var data = {};
      try {
        if (typeof localStorage !== 'undefined') {
          var raw = localStorage.getItem(key);
          if (raw) data = JSON.parse(raw) || {};
        }
      } catch (_) { data = {}; }
      return Object.assign(new SharedObject(), {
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
      });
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
  });

  var nav = typeof navigator !== 'undefined' ? navigator : {};
  var screenInfo = typeof screen !== 'undefined' ? screen : {};
  var platformInfo = ((nav.userAgentData && nav.userAgentData.platform) || nav.platform || '') +
    ' ' + (nav.userAgent || '');
  var playerPlatform = 'LNX';
  if (/Android/i.test(platformInfo)) playerPlatform = 'AND';
  else if (/\bWin/i.test(platformInfo)) playerPlatform = 'WIN';
  else if (/Mac|iPhone|iPad|iPod/i.test(platformInfo)) playerPlatform = 'MAC';
  var manufacturerOS = { AND: 'Android', WIN: 'Windows', MAC: 'Macintosh', LNX: 'Linux' }[playerPlatform];
  var Capabilities = {
    // Final public Adobe Flash Player release, independent of LoaderInfo.swfVersion.
    get version() { return playerPlatform + ' 32,0,0,465'; },
    get manufacturer() { return 'Adobe ' + manufacturerOS; },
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
  var policyRequests = new Map();
  function resolvePolicyURL(value) {
    try {
      var url = new URL(String(value || '').trim(), global.location?.href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      url.hash = '';
      return url;
    } catch (_) { return null; }
  }

  function fetchPolicyFile(policy) {
    if (policy.result) return policy.result;
    var url = policy.url.href;
    policy.result = Promise.resolve().then(function () { return fetch(url); }).then(function (response) {
      if (!response.ok) return false;
      return response.text();
    }).then(function (xml) {
      var domains = [];
      if (xml !== false) {
        var re = /<allow-access-from\b[^>]*\bdomain\s*=\s*["']([^"']+)["'][^>]*>/gi;
        var match;
        while ((match = re.exec(xml))) domains.push(match[1].trim().toLowerCase());
      }
      policyFiles[url] = domains;
      return xml !== false;
    }).catch(function () { policyFiles[url] = []; return false; });
    return policy.result;
  }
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
      if (!String(url || '').trim()) return;
      var target = resolvePolicyURL(url);
      if (target && !policyRequests.has(target.href)) {
        policyRequests.set(target.href, { url: target, scope: target.pathname.slice(0, target.pathname.lastIndexOf('/') + 1) });
      }
    },
    _checkPolicyFiles: function (url) {
      var resource = resolvePolicyURL(url);
      if (!resource || typeof fetch !== 'function' || resource.origin === global.location?.origin) return;
      var pending = [];
      for (var policy of policyRequests.values()) {
        if (resource.origin === policy.url.origin && resource.pathname.startsWith(policy.scope)) {
          pending.push(fetchPolicyFile(policy));
        }
      }
      if (pending.length) return Promise.all(pending);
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

  // ApplicationDomain keeps loaded definitions local while resolving parent
  // definitions on demand. The main domain also sees its runtime's packages
  // and the AVM2 registry installed by the bundle.
  var avm2DefinitionLookup;
  function lookupDefinitionPath(root, parts) {
    var value = root;
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i] || value == null || !Object.prototype.hasOwnProperty.call(value, parts[i])) return undefined;
      value = value[parts[i]];
    }
    return value;
  }
  var MIN_DOMAIN_MEMORY_LENGTH = 1024;
  var domainMemoryUsers = new WeakMap();

  function changeDomainMemoryUsers(bytes, delta) {
    if (!bytes) return;
    var users = (domainMemoryUsers.get(bytes) || 0) + delta;
    if (users) domainMemoryUsers.set(bytes, users);
    else domainMemoryUsers.delete(bytes);
  }

  function checkDomainMemoryLength(bytes, length) {
    if (length < MIN_DOMAIN_MEMORY_LENGTH && domainMemoryUsers.has(bytes)) {
      throw new RangeError('Cannot shrink installed domain memory below ' + MIN_DOMAIN_MEMORY_LENGTH + ' bytes');
    }
  }

  function ApplicationDomain(parentDomain) {
    this.parentDomain = parentDomain == null
      ? (ApplicationDomain.currentDomain || null)
      : parentDomain;
    this._domainMemory = null;
    this._domainMemoryScratch = null;
    this._definitions = Object.create(null);
  }
  ApplicationDomain.prototype.hasDefinition = function (name) {
    try { this.getDefinition(name); return true; } catch (_) { return false; }
  };
  ApplicationDomain.prototype.getDefinition = function (name) {
    var qualified = String(name == null ? '' : name).replace(/::/g, '.').replace(/:/g, '.');
    if (Object.prototype.hasOwnProperty.call(this._definitions, qualified)) return this._definitions[qualified];
    if (this.parentDomain && this.parentDomain !== this && this.parentDomain.hasDefinition(qualified)) {
      return this.parentDomain.getDefinition(qualified);
    }
    // Child domains inherit the main domain's runtime and bundle definitions.
    if (this === ApplicationDomain.currentDomain) {
      var parts = qualified.split('.');
      if (parts[0] === 'flash' && parts.length > 1) {
        var packaged = lookupDefinitionPath(asPackages, parts.slice(1));
        if (packaged !== undefined) return packaged;
      }
      if (avm2DefinitionLookup) {
        var registered = avm2DefinitionLookup(qualified);
        if (registered !== undefined) return registered;
      }
      if (Object.prototype.hasOwnProperty.call(builtins, qualified)) return builtins[qualified];
      var value = lookupDefinitionPath(global, parts);
      if (value !== undefined) return value;
    }
    throw new ReferenceError('Definition not found: ' + qualified);
  };
  ApplicationDomain.prototype._registerDefinition = function (name, definition) {
    var qualified = String(name == null ? '' : name).replace(/::/g, '.').replace(/:/g, '.');
    if (!qualified) throw new TypeError('Definition name must not be empty.');
    // Flash domains do not replace definitions already visible in an ancestor.
    if (this.parentDomain && this.parentDomain !== this && this.parentDomain.hasDefinition(qualified)) {
      return this.parentDomain.getDefinition(qualified);
    }
    if (!Object.prototype.hasOwnProperty.call(this._definitions, qualified)) {
      this._definitions[qualified] = definition;
    }
    return this._definitions[qualified];
  };
  Object.defineProperty(ApplicationDomain.prototype, 'domainMemory', {
    enumerable: true,
    get: function () { return this._domainMemory; },
    set: function (memory) {
      if (memory == null) memory = null;
      else {
        if (!(memory instanceof ByteArray)) throw new TypeError('ApplicationDomain.domainMemory must be a ByteArray');
        if (memory.length < MIN_DOMAIN_MEMORY_LENGTH) throw new RangeError('Domain memory requires at least ' + MIN_DOMAIN_MEMORY_LENGTH + ' bytes');
      }
      if (memory === this._domainMemory) return;
      changeDomainMemoryUsers(this._domainMemory, -1);
      this._domainMemory = memory;
      changeDomainMemoryUsers(memory, 1);
    },
  });
  ApplicationDomain.prototype._getDomainMemoryView = function () {
    if (this._domainMemory) return this._domainMemory._getDomainMemoryView();
    if (!this._domainMemoryScratch) this._domainMemoryScratch = new DataView(new ArrayBuffer(MIN_DOMAIN_MEMORY_LENGTH));
    return this._domainMemoryScratch;
  };
  ApplicationDomain.currentDomain = new ApplicationDomain(null);
  Object.defineProperty(ApplicationDomain, 'MIN_DOMAIN_MEMORY_LENGTH', { value: MIN_DOMAIN_MEMORY_LENGTH });

  function LoaderContext(checkPolicyFile, applicationDomain, securityDomain) {
    this.checkPolicyFile = Boolean(checkPolicyFile);
    this.applicationDomain = applicationDomain == null ? null : applicationDomain;
    this.securityDomain = securityDomain == null ? null : securityDomain;
    this._allowCodeImport = true;
    this.parameters = null;
  }
  Object.defineProperty(LoaderContext.prototype, 'allowCodeImport', {
    enumerable: true,
    get: function () { return this._allowCodeImport; },
    set: function (value) { this._allowCodeImport = Boolean(value); },
  });
  Object.defineProperty(LoaderContext.prototype, 'allowLoadBytesCodeExecution', {
    get: function () { return this.allowCodeImport; },
    set: function (value) { this.allowCodeImport = value; },
  });

  function URLRequest(url) {
    this.url = url || '';
    this.method = 'GET';
    this.data = null;
    this.contentType = null;
    this.requestHeaders = [];
    this.digest = null;
  }
  function URLRequestHeader(name, value) {
    this.name = name == null ? '' : String(name);
    this.value = value == null ? '' : String(value);
  }
  function URLVariables(source) {
    if (source != null && String(source) !== '') URLVariables.prototype.decode.call(this, source);
  }
  URLVariables.prototype.decode = function (source) {
    for (var part of String(source).split('&')) {
      var equals = part.indexOf('=');
      if (equals < 0) {
        var error = new Error('Error #2101: URLVariables requires a URL-encoded name/value pair.');
        error.errorID = 2101;
        throw error;
      }
      var name = decodeURIComponent(part.slice(0, equals).replace(/\+/g, ' '));
      var value = decodeURIComponent(part.slice(equals + 1).replace(/\+/g, ' '));
      var current = Object.prototype.hasOwnProperty.call(this, name) ? this[name] : undefined;
      if (Array.isArray(current)) current.push(value);
      else Object.defineProperty(this, name, { configurable: true, enumerable: true, writable: true,
        value: current == null ? value : [current, value] });
    }
  };
  URLVariables.prototype.toString = function () {
    var out = [];
    for (var name of Object.keys(this)) {
      var value = this[name];
      if (typeof value === 'function') continue;
      var key = encodeURIComponent(name) + '=';
      for (var item of Array.isArray(value) ? value : [value]) out.push(key + encodeURIComponent(String(item)));
    }
    return out.join('&');
  };
  var localConnectionReceivers = new Map();
  var localConnectionStates = new WeakMap();
  var localConnectionRestricted = new Set(['send', 'connect', 'close', 'allowDomain', 'allowInsecureDomain',
    'client', 'domain', 'onStatus', 'prototype', 'addEventListener', 'removeEventListener', 'dispatchEvent',
    'hasEventListener', 'willTrigger']);

  function LocalConnection() {
    EventDispatcher.call(this);
    this.client = this;
    localConnectionStates.set(this, {
      domain: securityHost(global.location && (global.location.hostname || global.location.host)) || 'localhost',
      secure: !!global.location && global.location.protocol === 'https:',
      allowed: [], insecure: [], registration: null, legacy: false,
    });
  }
  LocalConnection.prototype = Object.create(EventDispatcher.prototype);
  LocalConnection.prototype.constructor = LocalConnection;
  Object.defineProperty(LocalConnection.prototype, 'domain', { get: function () { return localConnectionStates.get(this).domain; } });

  function localConnectionArgument(message) {
    var error = new Error(message);
    error.name = 'ArgumentError';
    return error;
  }

  function localConnectionName(value) {
    if (value == null) throw new TypeError('A LocalConnection name must be non-null');
    var name = String(value);
    if (!name || /[\x00-\x1f\x7f]/.test(name)) throw localConnectionArgument('Invalid LocalConnection name');
    return name;
  }

  LocalConnection.prototype.connect = function (value) {
    var name = localConnectionName(value);
    var state = localConnectionStates.get(this);
    if (name.includes(':')) throw localConnectionArgument('A receiving LocalConnection name cannot contain a colon');
    var key = name.startsWith('_') ? name : state.domain + ':' + name;
    if (state.registration || localConnectionReceivers.has(key)) throw localConnectionArgument('LocalConnection name is already in use');
    state.registration = { receiver: this, key: key };
    localConnectionReceivers.set(key, state.registration);
  };
  LocalConnection.prototype.close = function () {
    var state = localConnectionStates.get(this);
    if (!state.registration) throw localConnectionArgument('LocalConnection is not connected');
    localConnectionReceivers.delete(state.registration.key);
    state.registration = null;
  };
  LocalConnection.prototype.allowDomain = function (...domains) {
    localConnectionStates.get(this).allowed.push(...domains.map(String));
  };
  LocalConnection.prototype.allowInsecureDomain = function (...domains) {
    localConnectionStates.get(this).insecure.push(...domains.map(String));
  };

  function localConnectionCallback(client, name) {
    if (client == null || typeof client !== 'object') return null;
    for (var target = client; target && target !== Object.prototype && target !== EventDispatcher.prototype &&
         target !== LocalConnection.prototype && target !== Avm1LocalConnection.prototype; target = Object.getPrototypeOf(target)) {
      var property = Object.getOwnPropertyDescriptor(target, name);
      if (property) return typeof property.value === 'function' ? property.value : null;
    }
    return null;
  }

  function localConnectionAllows(receiver, sender) {
    var state = localConnectionStates.get(receiver);
    var insecure = state.secure && !sender.secure;
    if (state.legacy) {
      var policy = localConnectionCallback(receiver, insecure ? 'allowInsecureDomain' : 'allowDomain');
      if (policy) return policy.call(receiver, sender.domain) === true;
    }
    return (!insecure && state.domain === sender.domain) || (insecure ? state.insecure : state.allowed)
      .some(function (rule) { return domainMatches(rule, sender.domain); });
  }

  LocalConnection.prototype.send = function (connectionName, methodName, ...args) {
    var name = localConnectionName(connectionName);
    var method = localConnectionName(methodName);
    if (localConnectionRestricted.has(method) || Object.prototype.hasOwnProperty.call(Object.prototype, method)) {
      throw localConnectionArgument('Restricted LocalConnection method ' + method);
    }
    var sender = this;
    var state = localConnectionStates.get(sender);
    var separator = name.indexOf(':');
    var key;
    if (separator >= 0) {
      var host = name.slice(0, separator).toLowerCase();
      var connection = name.slice(separator + 1);
      if (!host || !connection || connection.includes(':')) throw localConnectionArgument('Invalid qualified LocalConnection name');
      key = host + ':' + connection;
    } else key = name.startsWith('_') ? name : state.domain + ':' + name;
    var payload = new ByteArray();
    payload.writeObject(args);
    if (payload.length > 40 * 1024) throw localConnectionArgument('LocalConnection message exceeds 40 KiB');
    payload.position = 0;
    var registration = localConnectionReceivers.get(key);
    setTimeout(function () {
      var level = 'error';
      if (registration && localConnectionReceivers.get(key) === registration) {
        var receiver = registration.receiver;
        var receiverState = localConnectionStates.get(receiver);
        if (state.legacy) level = 'status';
        try {
          if (localConnectionAllows(receiver, state) && localConnectionReceivers.get(key) === registration) {
            var client = receiverState.legacy ? receiver : receiver.client;
            var callback = localConnectionCallback(client, method);
            if (callback) {
              var decoded = payload.readObject();
              level = 'status';
              callback.apply(client, decoded);
            }
          }
        } catch (error) {
          if (!receiverState.legacy) EventDispatcher.prototype.dispatchEvent.call(receiver,
            new AsyncErrorEvent(AsyncErrorEvent.ASYNC_ERROR, false, false, error && error.message, error));
        }
      }
      if (state.legacy) {
        var onStatus = localConnectionCallback(sender, 'onStatus');
        if (onStatus) onStatus.call(sender, { level: level, code: '' });
        else if (typeof System.onStatus === 'function') System.onStatus({ level: level, code: '' });
      } else EventDispatcher.prototype.dispatchEvent.call(sender, new StatusEvent(StatusEvent.STATUS, false, false, '', level));
    }, 0);
  };

  function Avm1LocalConnection() {
    LocalConnection.call(this);
    localConnectionStates.get(this).legacy = true;
  }
  Avm1LocalConnection.prototype = Object.create(LocalConnection.prototype, { constructor: { value: Avm1LocalConnection } });
  Object.defineProperty(Avm1LocalConnection.prototype, 'domain', { value: function () { return localConnectionStates.get(this).domain; } });
  Avm1LocalConnection.prototype.allowDomain = Avm1LocalConnection.prototype.allowInsecureDomain = undefined;
  Avm1LocalConnection.prototype.connect = function (name) {
    try { LocalConnection.prototype.connect.call(this, name); return true; } catch (_) { return false; }
  };
  Avm1LocalConnection.prototype.send = function (...args) {
    try { LocalConnection.prototype.send.apply(this, args); return true; } catch (_) { return false; }
  };
  Avm1LocalConnection.prototype.close = function () {
    if (localConnectionStates.get(this).registration) LocalConnection.prototype.close.call(this);
  };

  var pendingSocketFailures = new WeakMap();
  function Socket(host, port) {
    EventDispatcher.call(this);
    this.endian = Endian.BIG_ENDIAN;
    this.objectEncoding = ByteArray.defaultObjectEncoding;
    this.timeout = 20000;
    if (host != null || (port | 0) !== 0) this.connect(host, port);
  }
  Socket.prototype = Object.create(EventDispatcher.prototype, { constructor: { value: Socket } });
  Object.defineProperties(Socket.prototype, {
    connected: { get: function () { return false; } },
    bytesAvailable: { get: function () { return 0; } },
    bytesPending: { get: function () { return 0; } },
  });
  function socketNotOpen() { throw new Error('Socket is not open'); }
  Socket.prototype.connect = function (host, port) {
    port |= 0;
    if (port < 0 || port > 65535) {
      var error = new Error('Socket port is outside the TCP range');
      error.name = 'SecurityError';
      throw error;
    }
    var previous = pendingSocketFailures.get(this);
    if (previous != null) clearTimeout(previous);
    // The browser host has no raw TCP transport. Deliver the ordinary
    // failure event so ActionScript can continue through its offline path.
    var socket = this;
    var failure = setTimeout(function () {
      if (pendingSocketFailures.get(socket) !== failure) return;
      pendingSocketFailures.delete(socket);
      socket.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false,
        'Raw TCP sockets are unavailable in this browser.'));
    }, 0);
    pendingSocketFailures.set(socket, failure);
  };
  Socket.prototype.close = function () {
    var failure = pendingSocketFailures.get(this);
    if (failure == null) socketNotOpen();
    pendingSocketFailures.delete(this);
    clearTimeout(failure);
  };
  for (var socketOperation of [
    'flush', 'readBoolean', 'readByte', 'readBytes', 'readDouble', 'readFloat', 'readInt', 'readMultiByte',
    'readObject', 'readShort', 'readUnsignedByte', 'readUnsignedInt', 'readUnsignedShort', 'readUTF', 'readUTFBytes',
    'writeBoolean', 'writeByte', 'writeBytes', 'writeDouble', 'writeFloat', 'writeInt', 'writeMultiByte',
    'writeObject', 'writeShort', 'writeUnsignedInt', 'writeUTF', 'writeUTFBytes',
  ]) Socket.prototype[socketOperation] = socketNotOpen;

  var URLLoaderDataFormat = { TEXT: 'text', BINARY: 'binary', VARIABLES: 'variables' };

  function URLLoader(request) {
    EventDispatcher.call(this);
    this.data = null;
    this.dataFormat = URLLoaderDataFormat.TEXT;
    this.bytesLoaded = 0;
    this.bytesTotal = 0;
    this.status = 0;
    this._xhr = null;
    this._loadGeneration = 0;
    if (request != null) this.load(request);
  }
  URLLoader.prototype = Object.create(EventDispatcher.prototype);
  URLLoader.prototype.constructor = URLLoader;

  function notifyURLLoader(loader, event) {
    try { loader.dispatchEvent(event); } catch (_) {}
  }

  function requestBody(data) {
    if (data == null) return null;
    if (data instanceof URLVariables || Object.getPrototypeOf(data) === Object.prototype) {
      return URLVariables.prototype.toString.call(data);
    }
    if (data instanceof ByteArray) return data._getU8().slice();
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return data;
    return String(data);
  }

  function requestQueryURL(url, query) {
    if (!query) return url;
    var start = url.indexOf('#');
    var fragment = start < 0 ? '' : url.slice(start);
    var base = start < 0 ? url : url.slice(0, start);
    var separator = !base.includes('?') ? '?' : /[?&]$/.test(base) ? '' : '&';
    return base + separator + query + fragment;
  }

  function responseAddress(url) {
    try {
      var absolute = new URL(url, global.location?.href);
      absolute.hash = '';
      return absolute.href;
    } catch (_) { return url.split('#')[0]; }
  }

  function xhrResponseBytes(xhr) {
    if (xhr.response instanceof ArrayBuffer) return new Uint8Array(xhr.response);
    if (ArrayBuffer.isView(xhr.response)) return new Uint8Array(xhr.response.buffer, xhr.response.byteOffset, xhr.response.byteLength);
    var text = xhr.response || '';
    try { text = xhr.responseText ?? text; } catch (_) {}
    return new TextEncoder().encode(String(text));
  }

  function urlLoaderText(bytes) {
    var encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
      bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    return new TextDecoder(encoding).decode(bytes);
  }

  URLLoader.prototype.load = function (request) {
    this.close();
    var generation = this._loadGeneration;
    this.status = 0;
    this.bytesLoaded = 0;
    this.bytesTotal = 0;
    this.data = null;
    var url = request && request.url;
    var method = String(request?.method || 'GET').toUpperCase();
    var body = null;
    var form = request?.data instanceof URLVariables ||
      (request?.data != null && Object.getPrototypeOf(request.data) === Object.prototype);
    try {
      if (!url) throw new Error('No URL');
      url = String(url);
      body = requestBody(request.data);
      if (method === 'GET' || method === 'HEAD') {
        if (body != null && typeof body !== 'string') throw new Error('Binary data requires a request body');
        url = requestQueryURL(url, body);
        body = null;
      }
    } catch (error) {
      this._deferError(generation, error.message);
      return;
    }
    var self = this;
    var policy = Security._checkPolicyFiles(url);
    if (policy) {
      policy.then(function () {
        if (self._loadGeneration === generation) self._loadRequest(request, url, method, body, form, generation);
      });
    } else this._loadRequest(request, url, method, body, form, generation);
  };

  URLLoader.prototype._deferError = function (generation, message) {
    var self = this;
    setTimeout(function () {
      if (self._loadGeneration !== generation) return;
      notifyURLLoader(self, new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, message, 2032));
    }, 0);
  };

  URLLoader.prototype._loadRequest = function (request, url, method, body, form, generation) {
    var self = this;
    var xhr, opened = false, responseStatus = null, lastProgress = null;
    var address = responseAddress(url);
    var http = /^https?:/i.test(address);
    function current() { return self._loadGeneration === generation && self._xhr === xhr; }
    function dispatch(event) { notifyURLLoader(self, event); }
    function checkResponse(success) {
      if (!current()) return false;
      var status = xhr.status | 0;
      if (!opened && (success || status >= 200 && status < 300)) {
        opened = true;
        dispatch(new Event(Event.OPEN));
        if (!current()) return false;
      }
      if (status && !responseStatus) {
        self.status = status;
        var headers = String(xhr.getAllResponseHeaders?.() || '').split(/\r?\n/).flatMap(function (line) {
          var colon = line.indexOf(':');
          return colon > 0 ? [new URLRequestHeader(line.slice(0, colon).trim(), line.slice(colon + 1).trim())] : [];
        });
        var responseURL = xhr.responseURL || address;
        responseStatus = { status: status, url: responseURL, headers: headers,
          redirected: responseAddress(responseURL) !== address };
        dispatch(new HTTPStatusEvent(HTTPStatusEvent.HTTP_RESPONSE_STATUS, false, false,
          status, responseURL, headers, responseStatus.redirected));
      }
      return current();
    }
    function progress(loaded, total) {
      self.bytesLoaded = Math.max(lastProgress?.loaded || 0, loaded);
      self.bytesTotal = total;
      if (lastProgress?.loaded === self.bytesLoaded && lastProgress.total === total) return;
      lastProgress = { loaded: self.bytesLoaded, total: total };
      dispatch(new ProgressEvent(ProgressEvent.PROGRESS, false, false, self.bytesLoaded, total));
    }
    function statusEvent() {
      if (!responseStatus && !http) return;
      var details = responseStatus || { status: 0, url: address, headers: [], redirected: false };
      dispatch(new HTTPStatusEvent(HTTPStatusEvent.HTTP_STATUS, false, false,
        details.status, details.url, details.headers, details.redirected));
    }
    function fail(message) {
      if (!current()) return;
      statusEvent();
      if (!current()) return;
      self._xhr = null;
      notifyURLLoader(self, new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, message, 2032));
    }

    try {
      xhr = new XMLHttpRequest();
      this._xhr = xhr;
      xhr.open(method, url, true);
      xhr.responseType = 'arraybuffer';
      var hasContentType = false;
      for (var header of request.requestHeaders || []) {
        if (header?.name == null || typeof xhr.setRequestHeader !== 'function') continue;
        var name = String(header.name);
        if (name.toLowerCase() === 'content-type') hasContentType = true;
        xhr.setRequestHeader(name, String(header.value ?? ''));
      }
      if (body != null && !hasContentType && (request.contentType || form)) {
        xhr.setRequestHeader('Content-Type', request.contentType || 'application/x-www-form-urlencoded; charset=UTF-8');
      }

      xhr.onreadystatechange = function () {
        if (xhr.readyState === 2) checkResponse(false);
      };
      xhr.onprogress = function (event) {
        if (!checkResponse(xhr.status === 0 && !http) || xhr.status >= 400) return;
        progress(Math.max(0, Number(event.loaded) || 0), event.lengthComputable === false ? 0 : Number(event.total) || 0);
      };
      xhr.onload = function (event) {
        var status = xhr.status | 0;
        var success = status >= 200 && status < 300 || status === 0 && !http;
        if (!checkResponse(success)) return;
        if (!success) { fail('HTTP ' + status); return; }

        var bytes = xhrResponseBytes(xhr);
        var loaded = event?.loaded ?? Math.max(lastProgress?.loaded || 0, bytes.length);
        var total = (event?.lengthComputable && event.total) || lastProgress?.total || loaded;
        progress(loaded, total);
        if (!current()) return;

        var data;
        try {
          if (self.dataFormat === URLLoaderDataFormat.BINARY) {
            data = new ByteArray();
            data.length = bytes.length;
            data._getU8().set(bytes);
          } else {
            var text = urlLoaderText(bytes);
            data = self.dataFormat === URLLoaderDataFormat.VARIABLES ? new URLVariables(text) : text;
          }
        } catch (error) { fail(error.message); return; }

        statusEvent();
        if (!current()) return;
        self._xhr = null;
        self.data = data;
        dispatch(new Event(Event.COMPLETE));
      };
      xhr.onerror = function () { fail('Error #2032: Stream Error'); };
      xhr.ontimeout = function () { fail('Error #2032: Request timed out'); };
      xhr.onabort = function () { fail('Error #2032: Request aborted'); };
      xhr.send(body);
    } catch (error) {
      if (this._loadGeneration !== generation) return;
      this._xhr = null;
      this._deferError(generation, error.message);
    }
  };

  URLLoader.prototype.close = function () {
    this._loadGeneration++;
    var xhr = this._xhr;
    this._xhr = null;
    if (xhr) {
      try { xhr.abort(); } catch (_) {}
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

  function getDefinitionByName(name) {
    return ApplicationDomain.currentDomain.getDefinition(name);
  }

  var qualifiedBuiltinNames = new WeakMap();
  function getQualifiedClassName(value) {
    if (value === null) return 'null';
    if (value === undefined) return 'void';
    if (typeof value === 'number') {
      if (!Number.isInteger(value)) return 'Number';
      if (value >= -2147483648 && value <= 2147483647) return 'int';
      return value > 2147483647 && value <= 4294967295 ? 'uint' : 'Number';
    }
    if (typeof value === 'string') return 'String';
    if (typeof value === 'boolean') return 'Boolean';
    if (value === asInt) return 'int';
    if (value === asUint) return 'uint';
    var ctor = typeof value === 'function' ? value : Object.getPrototypeOf(value)?.constructor;
    if (ctor && Object.prototype.hasOwnProperty.call(ctor, '__swoofQualifiedName')) {
      var name = ctor.__swoofQualifiedName;
      var split = name.lastIndexOf('.');
      return split < 0 ? name : name.slice(0, split) + '::' + name.slice(split + 1);
    }
    if (qualifiedBuiltinNames.has(ctor)) return qualifiedBuiltinNames.get(ctor);
    if (typeof value === 'function') {
      if (value === Object || value === Array || value === String || value === Date ||
          value === Number || value === Boolean || value === RegExp || value === Error) return value.name;
      return 'Function';
    }
    return ctor && ctor.name || 'Object';
  }

  function describeType(value) {
    var isClass = typeof value === 'function' && (qualifiedBuiltinNames.has(value) ||
      Object.hasOwn(value, '__swoofQualifiedName') || value === Object || value === Array ||
      value === Number || value === Boolean || value === String || value === Function ||
      value === Date || value === RegExp || value === Error || value === asInt || value === asUint);
    var type = isClass ? value : value == null ? null : Object.getPrototypeOf(value)?.constructor;
    var name = getQualifiedClassName(value);
    function escape(value) {
      return String(value).replace(/[&<"\r\n\t]/g, function (char) {
        return { '&': '&amp;', '<': '&lt;', '"': '&quot;', '\r': '&#xD;', '\n': '&#xA;', '\t': '&#x9;' }[char];
      });
    }
    function tag(name, attrs, content) {
      var attributes = Object.keys(attrs).map(function (key) { return ' ' + key + '="' + escape(attrs[key]) + '"'; }).join('');
      return content ? '<' + name + attributes + '>' + content + '</' + name + '>' : '<' + name + attributes + '/>';
    }
    function reflection(ctor) {
      return ctor && Object.hasOwn(ctor, '__avm2Reflection') ? ctor.__avm2Reflection : null;
    }
    function metadata(annotations) {
      return (annotations || []).map(function (annotation) {
        return tag('metadata', { name: annotation[0] }, annotation[1].map(function (entry) {
          return tag('arg', { key: entry[0], value: entry[1] });
        }).join(''));
      }).join('');
    }
    function parameters(args) {
      return args.map(function (arg, index) {
        return tag('parameter', { index: index + 1, type: arg[0], optional: arg[1] });
      }).join('');
    }
    function members(types, column) {
      var seen = new Map();
      for (var owner of types) {
        for (var [kind, member, memberType, annotations, args] of reflection(owner)?.[column] || []) {
          var existing = seen.get(member);
          if (existing && existing.tag === 'accessor' && (kind === 2 || kind === 3)) {
            if (existing.kind !== kind && existing.attrs.access !== 'readwrite') {
              existing.attrs.access = 'readwrite';
              existing.content += metadata(annotations);
            }
            continue;
          }
          if (existing) continue;
          var attrs = { name: member };
          var content = metadata(annotations);
          var element = kind === 0 ? 'variable' : kind === 6 ? 'constant' : kind === 1 ? 'method' : 'accessor';
          if (kind === 1) {
            attrs.returnType = memberType;
            attrs.declaredBy = getQualifiedClassName(owner);
            content = parameters(args) + content;
          } else {
            attrs.type = memberType;
            if (element === 'accessor') {
              attrs.access = kind === 2 ? 'readonly' : 'writeonly';
              attrs.declaredBy = getQualifiedClassName(owner);
            }
          }
          seen.set(member, { kind: kind, tag: element, attrs: attrs, content: content });
        }
      }
      return Array.from(seen.values(), function (entry) { return tag(entry.tag, entry.attrs, entry.content); }).join('');
    }
    var lineage = [];
    if (type) {
      for (var proto = type.prototype; proto; proto = Object.getPrototypeOf(proto)) {
        if (typeof proto.constructor === 'function') lineage.push(proto.constructor);
      }
    }
    if (type && !lineage.length) lineage.push(type);
    if (type && Object.hasOwn(type, '__avm2InterfaceTraits')) lineage.length = 1;
    var interfaces = new Set();
    function addInterfaces(ctor) {
      if (!Object.hasOwn(ctor, '__avm2Interfaces')) return;
      for (var iface of ctor.__avm2Interfaces) {
        if (interfaces.has(iface)) continue;
        interfaces.add(iface);
        addInterfaces(iface);
      }
    }
    for (var ancestor of lineage) addInterfaces(ancestor);
    var definition = reflection(type);
    var instance = lineage.slice(1).map(function (ancestor) {
      return tag('extendsClass', { type: getQualifiedClassName(ancestor) });
    }).join('');
    instance += Array.from(interfaces, function (iface) {
      return tag('implementsInterface', { type: getQualifiedClassName(iface) });
    }).join('');
    if (isClass && definition?.[1].length) instance += tag('constructor', {}, parameters(definition[1]));
    instance += members(lineage, 2) + metadata(definition?.[4]);
    var attributes = { name: name };
    if (isClass) attributes.base = 'Class';
    else if (lineage[1]) attributes.base = getQualifiedClassName(lineage[1]);
    attributes.isDynamic = isClass || Boolean(type) && (definition ? !(definition[0] & 1) : type === Object || type === Array || type === Function);
    attributes.isFinal = isClass || Boolean(definition?.[0] & 2);
    attributes.isStatic = isClass;
    var classDescription = isClass
      ? tag('extendsClass', { type: 'Class' }) + tag('extendsClass', { type: 'Object' }) +
        members([type], 3) + tag('factory', { type: name }, instance)
      : instance;
    return new XML(tag('type', attributes, classDescription));
  }

  function getTimer() {
    return Date.now() & 0x7fffffff;
  }

  // Base type identity for AVM2 type checks. The browser's Proxy is a
  // separate host primitive used by ByteArray and other runtime objects.
  function FlashProxy() {}

  var Endian = {
    BIG_ENDIAN: 'bigEndian',
    LITTLE_ENDIAN: 'littleEndian',
  };

  var linkedBinaryData = new Map();
  function decodeBase64Bytes(encoded) {
    var text = atob(encoded);
    var bytes = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes;
  }
  function bytesForLinkedClass(ctor) {
    if (!ctor) return null;
    var localData = Object.prototype.hasOwnProperty.call(ctor, '__swoofBinaryData');
    if (!localData && !Object.prototype.hasOwnProperty.call(ctor, '__swoofQualifiedName')) return null;
    var name = ctor.__swoofQualifiedName;
    var bytes = localData ? ctor.__swoofBinaryData : linkedBinaryData.get(name);
    if (typeof bytes === 'string') {
      bytes = decodeBase64Bytes(bytes);
      if (localData) ctor.__swoofBinaryData = bytes;
      else linkedBinaryData.set(name, bytes);
    }
    return bytes || null;
  }

  /**
   * flash.utils.ByteArray — growable binary buffer with AS3 read/write API.
   * Indexed access `ba[i]` reads/writes unsigned bytes (0..255).
   */
  function ByteArray(value) {
    if (!new.target) {
      if (value == null || value instanceof ByteArray) return value == null ? null : value;
      throw new TypeError('Cannot coerce value to ByteArray');
    }
    var ctor = new.target;
    var initialBytes = compiledSwfEntries.has(value) ? value : bytesForLinkedClass(ctor);
    var compiled = compiledSwfEntries.has(initialBytes) ? initialBytes : null;
    var u8 = compiled ? null : new Uint8Array(initialBytes || 0);
    var buf = u8 && u8.buffer;
    var view = buf && new DataView(buf);
    var pos = 0;
    var len = compiled ? compiled.length : u8.length;
    var byteArray, domainView;
    var little = false; // AS3 default: BIG_ENDIAN
    var objectEncoding = 3;

    function setBuffer(bytes) {
      u8 = bytes;
      buf = u8.buffer;
      view = new DataView(buf, u8.byteOffset, u8.length);
      domainView = null;
    }

    function readableBytes() {
      if (!u8) setBuffer(compiled.getBytes());
      return u8;
    }

    function writableBytes() {
      if (compiled) {
        setBuffer(readableBytes().slice());
        compiledSwfByteArrays.delete(byteArray);
        compiled = null;
      }
      return u8;
    }

    function ensure(writeEnd) {
      writableBytes();
      if (writeEnd <= buf.byteLength) return;
      var cap = buf.byteLength || 16;
      while (cap < writeEnd) cap = cap < 1024 ? cap * 2 : (cap + (cap >> 1));
      var next = new ArrayBuffer(cap);
      new Uint8Array(next).set(u8);
      setBuffer(new Uint8Array(next));
    }

    function setLen(n) {
      n = n | 0;
      if (n < 0) n = 0;
      checkDomainMemoryLength(byteArray, n);
      if (n !== len) ensure(n);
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
      get objectEncoding() { return objectEncoding; },
      set objectEncoding(v) {
        v = Number(v) | 0;
        if (v !== 0 && v !== 3) throw new RangeError('Unsupported ByteArray objectEncoding');
        objectEncoding = v;
      },

      clear: function () {
        checkDomainMemoryLength(byteArray, 0);
        compiledSwfByteArrays.delete(byteArray);
        compiled = null;
        setBuffer(new Uint8Array(0));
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
        readableBytes();
        var v = view.getInt8(pos);
        pos += 1;
        return v;
      },
      readUnsignedByte: function () {
        if (pos >= len) return 0;
        return readableBytes()[pos++];
      },
      readShort: function () {
        if (pos + 2 > len) return 0;
        readableBytes();
        var v = view.getInt16(pos, little);
        pos += 2;
        return v;
      },
      readUnsignedShort: function () {
        if (pos + 2 > len) return 0;
        readableBytes();
        var v = view.getUint16(pos, little);
        pos += 2;
        return v;
      },
      readInt: function () {
        if (pos + 4 > len) return 0;
        readableBytes();
        var v = view.getInt32(pos, little);
        pos += 4;
        return v;
      },
      readUnsignedInt: function () {
        if (pos + 4 > len) return 0;
        readableBytes();
        var v = view.getUint32(pos, little);
        pos += 4;
        return v;
      },
      readFloat: function () {
        if (pos + 4 > len) return 0;
        readableBytes();
        var v = view.getFloat32(pos, little);
        pos += 4;
        return v;
      },
      readDouble: function () {
        if (pos + 8 > len) return 0;
        readableBytes();
        var v = view.getFloat64(pos, little);
        pos += 8;
        return v;
      },
      readBytes: function (bytes, offset, length) {
        offset = offset | 0;
        length = length == null ? (len - pos) : length | 0;
        if (!bytes) return;
        readableBytes();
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
        var slice = readableBytes().subarray(pos, end);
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
          readableBytes();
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

      writeObject: function (value) {
        if (objectEncoding === 0) {
          var self0 = this, refs0 = new Map(), previousEndian0 = little;
          function amf0ShortString(text) {
            text = String(text);
            var encoded = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text) : new Uint8Array(unescape(encodeURIComponent(text)).split('').map(function (c) { return c.charCodeAt(0); }));
            if (encoded.length > 0xffff) throw new RangeError('AMF0 short string is too long');
            self0.writeUnsignedShort(encoded.length); self0.writeBytes(encoded);
          }
          function amf0String(text) {
            text = String(text);
            var encoded = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text) : new Uint8Array(unescape(encodeURIComponent(text)).split('').map(function (c) { return c.charCodeAt(0); }));
            if (encoded.length <= 0xffff) { self0.writeUnsignedByte(2); self0.writeUnsignedShort(encoded.length); }
            else { self0.writeUnsignedByte(12); self0.writeUnsignedInt(encoded.length); }
            self0.writeBytes(encoded);
          }
          function amf0Reference(object) {
            if (refs0.has(object)) {
              var ref = refs0.get(object);
              if (ref > 0xffff) throw new RangeError('AMF0 reference table is full');
              self0.writeUnsignedByte(7); self0.writeUnsignedShort(ref); return true;
            }
            if (refs0.size > 0xffff) throw new RangeError('AMF0 reference table is full');
            refs0.set(object, refs0.size); return false;
          }
          function amf0Properties(object, keys, depth) {
            for (var pi = 0; pi < keys.length; pi++) {
              amf0ShortString(keys[pi]); amf0Write(object[keys[pi]], depth + 1);
            }
            self0.writeUnsignedShort(0); self0.writeUnsignedByte(9);
          }
          function amf0Write(item, depth) {
            if (depth > 100) throw new RangeError('AMF0 object nesting is too deep');
            if (item === undefined) { self0.writeUnsignedByte(6); return; }
            if (item === null) { self0.writeUnsignedByte(5); return; }
            if (typeof item === 'boolean') { self0.writeUnsignedByte(1); self0.writeUnsignedByte(item ? 1 : 0); return; }
            if (typeof item === 'number') { self0.writeUnsignedByte(0); self0.writeDouble(item); return; }
            if (typeof item === 'string') { amf0String(item); return; }
            if (typeof item !== 'object') { self0.writeUnsignedByte(6); return; }
            if (item instanceof Date) {
              if (amf0Reference(item)) return;
              self0.writeUnsignedByte(11); self0.writeDouble(item.getTime()); self0.writeUnsignedShort(0); return;
            }
            if (item instanceof XML || item instanceof XMLDocument) {
              if (amf0Reference(item)) return;
              var xmlText = item.toXMLString(), xmlBytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(xmlText) : new Uint8Array(unescape(encodeURIComponent(xmlText)).split('').map(function (c) { return c.charCodeAt(0); }));
              self0.writeUnsignedByte(15); self0.writeUnsignedInt(xmlBytes.length); self0.writeBytes(xmlBytes); return;
            }
            if (item instanceof ArrayBuffer || ArrayBuffer.isView(item)) {
              item = ArrayBuffer.isView(item) ? Array.from(new Uint8Array(item.buffer, item.byteOffset, item.byteLength)) : Array.from(new Uint8Array(item));
            }
            if (Array.isArray(item)) {
              if (amf0Reference(item)) return;
              var arrayKeys = Object.keys(item), dense = arrayKeys.every(function (key) {
                var index = Number(key); return key !== '' && Number.isInteger(index) && index >= 0 && index < item.length && String(index) === key;
              }) && arrayKeys.length === item.length;
              if (dense) {
                self0.writeUnsignedByte(10); self0.writeUnsignedInt(item.length);
                for (var ai = 0; ai < item.length; ai++) amf0Write(item[ai], depth + 1);
              } else {
                self0.writeUnsignedByte(8); self0.writeUnsignedInt(arrayKeys.length + 1);
                for (var ak = 0; ak < arrayKeys.length; ak++) { amf0ShortString(arrayKeys[ak]); amf0Write(item[arrayKeys[ak]], depth + 1); }
                amf0ShortString('length'); amf0Write(item.length, depth + 1);
                self0.writeUnsignedShort(0); self0.writeUnsignedByte(9);
              }
              return;
            }
            if (amf0Reference(item)) return;
            var ctor = item.constructor, alias = ctor && ctor.__swoofQualifiedName;
            if (alias) { self0.writeUnsignedByte(16); amf0ShortString(alias); }
            else self0.writeUnsignedByte(3);
            amf0Properties(item, Object.keys(item), depth);
          }
          little = false;
          try { amf0Write(value, 0); }
          finally { little = previousEndian0; }
          return;
        }
        if (objectEncoding !== 3) throw new Error('Unsupported ByteArray objectEncoding');
        if (this._amf3WriteContext) {
          this._amf3WriteContext.writeValue(value, 0);
          return;
        }
        var strings = new Map(), objects = new Map(), traits = new Map(), self = this;
        function writeU29(n) {
          n = Number(n) >>> 0;
          if (n < 0x80) self.writeUnsignedByte(n);
          else if (n < 0x4000) { self.writeUnsignedByte(((n >> 7) & 0x7f) | 0x80); self.writeUnsignedByte(n & 0x7f); }
          else if (n < 0x200000) { self.writeUnsignedByte(((n >> 14) & 0x7f) | 0x80); self.writeUnsignedByte(((n >> 7) & 0x7f) | 0x80); self.writeUnsignedByte(n & 0x7f); }
          else { self.writeUnsignedByte(((n >> 22) & 0x7f) | 0x80); self.writeUnsignedByte(((n >> 15) & 0x7f) | 0x80); self.writeUnsignedByte(((n >> 8) & 0x7f) | 0x80); self.writeUnsignedByte(n & 0xff); }
        }
        function writeAmfString(s) {
          s = String(s);
          if (!s.length) { writeU29(1); return; }
          if (strings.has(s)) { writeU29(strings.get(s) << 1); return; }
          var bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s) : new Uint8Array(unescape(encodeURIComponent(s)).split('').map(function (c) { return c.charCodeAt(0); }));
          strings.set(s, strings.size);
          writeU29((bytes.length << 1) | 1);
          self.writeBytes(bytes);
        }
        function writeValue(v, depth) {
          if (depth > 100) throw new RangeError('AMF3 object nesting is too deep');
          if (v === undefined) { self.writeUnsignedByte(0); return; }
          if (v === null) { self.writeUnsignedByte(1); return; }
          if (v === false) { self.writeUnsignedByte(2); return; }
          if (v === true) { self.writeUnsignedByte(3); return; }
          if (typeof v === 'number') {
            if (Number.isInteger(v) && v >= -0x10000000 && v <= 0x0fffffff) { self.writeUnsignedByte(4); writeU29(v & 0x1fffffff); }
            else { self.writeUnsignedByte(5); self.writeDouble(v); }
            return;
          }
          if (typeof v === 'string') { self.writeUnsignedByte(6); writeAmfString(v); return; }
          if (typeof v !== 'object') { self.writeUnsignedByte(1); return; }
          if (v instanceof Date) {
            self.writeUnsignedByte(8);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            writeU29(1);
            self.writeDouble(v.getTime());
            return;
          }
          if (v instanceof XML || v instanceof XMLDocument) {
            var xmlMarker = v instanceof XMLDocument ? 7 : 11;
            self.writeUnsignedByte(xmlMarker);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            var xmlString = String(v);
            var xmlBytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(xmlString)
              : new Uint8Array(unescape(encodeURIComponent(xmlString)).split('').map(function (c) { return c.charCodeAt(0); }));
            if (xmlBytes.length > 0x0fffffff) throw new RangeError('AMF3 XML value is too large');
            writeU29((xmlBytes.length << 1) | 1);
            self.writeBytes(xmlBytes);
            return;
          }
          if (v.__swoofDictionary === true) {
            self.writeUnsignedByte(17);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            var dictionaryEntries = v._getEntries();
            writeU29((dictionaryEntries.length << 1) | 1);
            self.writeUnsignedByte(v.weakKeys ? 1 : 0);
            for (var di = 0; di < dictionaryEntries.length; di++) {
              writeValue(dictionaryEntries[di][0], depth + 1);
              writeValue(dictionaryEntries[di][1], depth + 1);
            }
            return;
          }
          var vectorType = v.__swoofVectorType;
          if (vectorType) {
            var vectorMarker = vectorType === 'int' ? 13 : vectorType === 'uint' ? 14 :
              vectorType === 'Number' ? 15 : vectorType === 'Object' ? 16 : 0;
            if (!vectorMarker) throw new Error('Unsupported AMF3 Vector element type: ' + vectorType);
            self.writeUnsignedByte(vectorMarker);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            writeU29((v.length << 1) | 1);
            self.writeUnsignedByte(v.fixed ? 1 : 0);
            if (vectorMarker === 16) writeAmfString(v.__swoofVectorTypeName || 'Object');
            for (var vi = 0; vi < v.length; vi++) {
              if (vectorMarker === 13) self.writeInt(Number(v[vi]) | 0);
              else if (vectorMarker === 14) self.writeUnsignedInt(Number(v[vi]) >>> 0);
              else if (vectorMarker === 15) self.writeDouble(Number(v[vi]));
              else writeValue(v[vi], depth + 1);
            }
            return;
          }
          if (Array.isArray(v)) {
            self.writeUnsignedByte(9);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            writeU29((v.length << 1) | 1);
            var arrayKeys = Object.keys(v);
            for (var ak = 0; ak < arrayKeys.length; ak++) {
              var arrayKey = arrayKeys[ak], arrayIndex = Number(arrayKey);
              if (arrayKey !== '' && Number.isInteger(arrayIndex) && arrayIndex >= 0 &&
                  arrayIndex < v.length && String(arrayIndex) === arrayKey) continue;
              writeAmfString(arrayKey);
              writeValue(v[arrayKey], depth + 1);
            }
            writeAmfString('');
            for (var i = 0; i < v.length; i++) writeValue(v[i], depth + 1);
          } else {
            self.writeUnsignedByte(10);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            var ctor = v.constructor, className = ctor && ctor.__swoofQualifiedName || '';
            var hasWriteExternal = typeof v.writeExternal === 'function';
            var hasReadExternal = typeof v.readExternal === 'function';
            if (className && (hasWriteExternal || hasReadExternal) && !(hasWriteExternal && hasReadExternal)) {
              throw new TypeError('AMF3 externalizable class must implement both writeExternal and readExternal: ' + className);
            }
            var externalizable = !!(className && hasWriteExternal && hasReadExternal);
            var dynamic = !externalizable && (className ? ctor.__swoofDynamic !== false : true);
            var sealedNames = [], slotMap = !externalizable && className && ctor.__avm2InstanceSlots;
            if (slotMap) for (var slotName in slotMap) if (Object.prototype.hasOwnProperty.call(v, slotName)) sealedNames.push(slotName);
            var dynamicKeys = dynamic ? Object.keys(v).filter(function (key) { return sealedNames.indexOf(key) < 0; }) : [];
            var traitKey = JSON.stringify([className, externalizable, dynamic, sealedNames]);
            var traitIndex = traits.get(traitKey);
            if (traitIndex != null) {
              writeU29((traitIndex << 2) | 1);
            } else {
              traitIndex = traits.size;
              traits.set(traitKey, traitIndex);
              writeU29((sealedNames.length << 4) | (externalizable ? 4 : 0) | (dynamic ? 8 : 0) | 3);
              writeAmfString(className);
              for (var sn = 0; sn < sealedNames.length; sn++) writeAmfString(sealedNames[sn]);
            }
            if (externalizable) {
              v.writeExternal(self);
              return;
            }
            for (var si = 0; si < sealedNames.length; si++) writeValue(v[sealedNames[si]], depth + 1);
            if (dynamic) {
              for (var j = 0; j < dynamicKeys.length; j++) {
                writeAmfString(dynamicKeys[j]);
                writeValue(v[dynamicKeys[j]], depth + 1);
              }
              writeAmfString('');
            }
          }
        }
        var previousEndian = little;
        little = false;
        this._amf3WriteContext = { writeValue: writeValue };
        try { writeValue(value, 0); }
        finally { delete this._amf3WriteContext; little = previousEndian; }
      },
      readObject: function () {
        if (objectEncoding === 0) {
          var self0 = this, refs0 = [], previousEndian0 = little;
          function amf0Require(count, kind) {
            if (self0.bytesAvailable < count) throw new RangeError('Unexpected end of AMF0 ' + kind);
          }
          function amf0String(long) {
            var length = long ? self0.readUnsignedInt() : self0.readUnsignedShort();
            amf0Require(length, 'string');
            return self0.readUTFBytes(length);
          }
          function amf0Properties(target, depth) {
            while (true) {
              amf0Require(2, 'object property name');
              var length = self0.readUnsignedShort();
              if (length === 0) {
                amf0Require(1, 'object terminator');
                var next = self0.readUnsignedByte();
                if (next === 9) return;
                target[''] = amf0Read(depth + 1, next);
                continue;
              }
              amf0Require(length, 'object property name');
              var key = self0.readUTFBytes(length);
              target[key] = amf0Read(depth + 1);
            }
          }
          function amf0Class(name) {
            if (!name) return Object;
            try { return ApplicationDomain.currentDomain.getDefinition(name); } catch (_) {}
            return Object;
          }
          function amf0Read(depth, marker) {
            if (depth > 100) throw new RangeError('AMF0 object nesting is too deep');
            if (marker == null) { amf0Require(1, 'value marker'); marker = self0.readUnsignedByte(); }
            switch (marker) {
              case 0: amf0Require(8, 'number'); return self0.readDouble();
              case 1: amf0Require(1, 'boolean'); return self0.readUnsignedByte() !== 0;
              case 2: return amf0String(false);
              case 3: {
                var object = {}; refs0.push(object); amf0Properties(object, depth); return object;
              }
              case 5: return null;
              case 6: return undefined;
              case 7: {
                amf0Require(2, 'object reference');
                var reference = refs0[self0.readUnsignedShort()];
                if (reference === undefined) throw new Error('Invalid AMF0 object reference');
                return reference;
              }
              case 8: {
                amf0Require(4, 'ECMA array length');
                var associativeLength = self0.readUnsignedInt();
                if (associativeLength > 0x1000000) throw new RangeError('AMF0 ECMA array is too large');
                var associative = []; refs0.push(associative);
                amf0Properties(associative, depth);
                return associative;
              }
              case 10: {
                amf0Require(4, 'strict array length');
                var denseLength = self0.readUnsignedInt();
                if (denseLength > 0x1000000 || denseLength > self0.bytesAvailable) throw new RangeError('Invalid AMF0 strict array length');
                var array = new Array(denseLength); refs0.push(array);
                for (var ai = 0; ai < denseLength; ai++) array[ai] = amf0Read(depth + 1);
                return array;
              }
              case 11: {
                amf0Require(10, 'date');
                var date = new Date(self0.readDouble()); self0.readShort(); refs0.push(date); return date;
              }
              case 12: return amf0String(true);
              case 15: {
                amf0Require(4, 'XML length');
                var xmlLength = self0.readUnsignedInt(); amf0Require(xmlLength, 'XML value');
                var xml = new XMLDocument(self0.readUTFBytes(xmlLength)); refs0.push(xml); return xml;
              }
              case 16: {
                var className = amf0String(false), Class = amf0Class(className);
                var typed = Class === Object ? {} : Object.create(Class.prototype || Object.prototype);
                refs0.push(typed); amf0Properties(typed, depth); return typed;
              }
              case 17: {
                var previousEncoding = objectEncoding;
                objectEncoding = 3;
                try { return self0.readObject(); }
                finally { objectEncoding = previousEncoding; }
              }
              default: throw new Error('Unsupported AMF0 value marker: ' + marker);
            }
          }
          little = false;
          try { return amf0Read(0); }
          finally { little = previousEndian0; }
        }
        if (objectEncoding !== 3) throw new Error('Unsupported ByteArray objectEncoding');
        if (this._amf3ReadContext) return this._amf3ReadContext.readValue(0);
        var strings = [], objects = [], traits = [], self = this;
        function requireBytes(count, description) {
          if (self.bytesAvailable < count) throw new RangeError('Unexpected end of AMF3 ' + description);
        }
        function readU29() {
          requireBytes(1, 'U29');
          var b = self.readUnsignedByte();
          if (!(b & 0x80)) return b;
          requireBytes(1, 'U29');
          var n = (b & 0x7f) << 7; b = self.readUnsignedByte();
          if (!(b & 0x80)) return n | b;
          requireBytes(1, 'U29');
          n = (n | (b & 0x7f)) << 7; b = self.readUnsignedByte();
          if (!(b & 0x80)) return n | b;
          requireBytes(1, 'U29');
          return ((n | (b & 0x7f)) << 8) | self.readUnsignedByte();
        }
        function readAmfString() {
          var header = readU29();
          if (!(header & 1)) {
            var stringRef = strings[header >> 1];
            if (stringRef === undefined) throw new Error('Invalid AMF3 string reference');
            return stringRef;
          }
          var length = header >> 1;
          if (!length) return '';
          requireBytes(length, 'string');
          var bytes = new Uint8Array(length);
          self.readBytes(bytes, 0, length);
          var value = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8').decode(bytes) : decodeURIComponent(escape(String.fromCharCode.apply(null, bytes)));
          strings.push(value);
          return value;
        }
        function resolveAmfClass(typeName, kind) {
          if (!typeName || typeName === 'Object' || typeName === '*') return Object;
          var resolved;
          try { resolved = ApplicationDomain.currentDomain.getDefinition(typeName); } catch (_) {}
          if (typeof resolved !== 'function') throw new ReferenceError('AMF3 ' + kind + ' type not found: ' + typeName);
          return resolved;
        }
        function readXmlValue(xmlDocument) {
          var header = readU29();
          if (!(header & 1)) {
            var xmlRef = objects[header >> 1];
            if (xmlRef === undefined) throw new Error('Invalid AMF3 object reference');
            return xmlRef;
          }
          var xmlLength = header >> 1;
          requireBytes(xmlLength, 'XML value');
          var xmlBytes = new Uint8Array(xmlLength);
          self.readBytes(xmlBytes, 0, xmlLength);
          var xmlString;
          try {
            xmlString = typeof TextDecoder !== 'undefined'
              ? new TextDecoder('utf-8', { fatal: true }).decode(xmlBytes)
              : decodeURIComponent(escape(String.fromCharCode.apply(null, xmlBytes)));
          } catch (_) { throw new TypeError('Invalid UTF-8 in AMF3 XML value'); }
          var xml = xmlDocument ? new XMLDocument(xmlString) : new XML(xmlString);
          objects.push(xml);
          return xml;
        }
        function coerceVectorObject(value, type) {
          if (value == null || type === Object) return value;
          if (type === String && typeof value === 'string' || type === Number && typeof value === 'number' || type === Boolean && typeof value === 'boolean') return value;
          if (typeof type !== 'function') throw new TypeError('Invalid AMF3 Vector element type');
          if (value instanceof type) return value;
          if (typeof value === 'object' && type.prototype && Object.getPrototypeOf(value) === Object.prototype) {
            try { Object.setPrototypeOf(value, type.prototype); } catch (_) {}
            if (value instanceof type) return value;
          }
          throw new TypeError('AMF3 Vector element does not match ' + (type.name || 'class'));
        }
        function readValue(depth) {
          if (depth > 100) throw new RangeError('AMF3 object nesting is too deep');
          requireBytes(1, 'value marker');
          var marker = self.readUnsignedByte();
          switch (marker) {
            case 0: return undefined;
            case 1: return null;
            case 2: return false;
            case 3: return true;
            case 4: var integer = readU29(); return integer & 0x10000000 ? integer | 0xe0000000 : integer;
            case 5: requireBytes(8, 'double'); return self.readDouble();
            case 6: return readAmfString();
            case 7: return readXmlValue(true);
            case 8: {
              var dateHeader = readU29();
              if (!(dateHeader & 1)) {
                var dateRef = objects[dateHeader >> 1];
                if (dateRef === undefined) throw new Error('Invalid AMF3 object reference');
                return dateRef;
              }
              requireBytes(8, 'date');
              var date = new Date(self.readDouble());
              objects.push(date);
              return date;
            }
            case 13: case 14: case 15: case 16: {
              var vectorMarker = marker;
              var vectorHeader = readU29();
              if (!(vectorHeader & 1)) {
                var vectorRef = objects[vectorHeader >> 1];
                if (vectorRef === undefined) throw new Error('Invalid AMF3 object reference');
                return vectorRef;
              }
              var vectorLength = vectorHeader >> 1;
              requireBytes(1, 'Vector fixed flag');
              var vectorFixed = self.readUnsignedByte() !== 0;
              var vectorTypeName = vectorMarker === 16 ? readAmfString() :
                (vectorMarker === 13 ? 'int' : vectorMarker === 14 ? 'uint' : 'Number');
              var vectorElementClass = vectorMarker === 16 ? resolveAmfClass(vectorTypeName, 'Vector') : null;
              var minBytes = vectorMarker === 13 || vectorMarker === 14 ? vectorLength * 4
                : vectorMarker === 15 ? vectorLength * 8 : vectorLength;
              if (vectorLength > self.bytesAvailable || minBytes > self.bytesAvailable) throw new RangeError('Unexpected end of AMF3 Vector');
              var vector = Vector(vectorLength, vectorFixed);
              var vectorTag = vectorMarker === 13 ? 'int' : vectorMarker === 14 ? 'uint' : vectorMarker === 15 ? 'Number' : 'Object';
              Object.defineProperty(vector, '__swoofVectorType', { value: vectorTag, writable: true, configurable: true, enumerable: false });
              Object.defineProperty(vector, '__swoofVectorTypeName', { value: vectorTypeName, writable: true, configurable: true, enumerable: false });
              if (vectorElementClass) Object.defineProperty(vector, '__swoofVectorElementClass', { value: vectorElementClass, writable: true, configurable: true, enumerable: false });
              objects.push(vector);
              for (var vi = 0; vi < vectorLength; vi++) {
                if (vectorMarker === 13) vector[vi] = self.readInt();
                else if (vectorMarker === 14) vector[vi] = self.readUnsignedInt();
                else if (vectorMarker === 15) vector[vi] = self.readDouble();
                else vector[vi] = coerceVectorObject(readValue(depth + 1), vectorElementClass);
              }
              return vector;
            }
            case 17: {
              var dictionaryHeader = readU29();
              if (!(dictionaryHeader & 1)) {
                var dictionaryRef = objects[dictionaryHeader >> 1];
                if (dictionaryRef === undefined) throw new Error('Invalid AMF3 object reference');
                return dictionaryRef;
              }
              var dictionaryLength = dictionaryHeader >> 1;
              requireBytes(1, 'Dictionary weakKeys flag');
              var weakKeys = self.readUnsignedByte() !== 0;
              if (dictionaryLength * 2 > self.bytesAvailable) throw new RangeError('Unexpected end of AMF3 Dictionary');
              var dictionary = new Dictionary(weakKeys);
              objects.push(dictionary);
              for (var di = 0; di < dictionaryLength; di++) {
                var key = readValue(depth + 1);
                var value = readValue(depth + 1);
                dictionary.set(key, value);
              }
              return dictionary;
            }
            case 9: {
              var arrayHeader = readU29();
              if (!(arrayHeader & 1)) {
                var arrayRef = objects[arrayHeader >> 1];
                if (arrayRef === undefined) throw new Error('Invalid AMF3 object reference');
                return arrayRef;
              }
              var denseLength = arrayHeader >> 1;
              if (denseLength > self.bytesAvailable) throw new RangeError('Unexpected end of AMF3 dense array');
              var array = new Array(denseLength);
              objects.push(array);
              var key = readAmfString();
              while (key) {
                array[key] = readValue(depth + 1);
                key = readAmfString();
              }
              for (var a = 0; a < denseLength; a++) array[a] = readValue(depth + 1);
              return array;
            }
            case 11: return readXmlValue(false);
            case 10: {
              var objectHeader = readU29();
              if (!(objectHeader & 1)) {
                var objectRef = objects[objectHeader >> 1];
                if (objectRef === undefined) throw new Error('Invalid AMF3 object reference');
                return objectRef;
              }
              var objectTrait;
              if (!(objectHeader & 2)) {
                var traitRefIndex = objectHeader >> 2;
                objectTrait = traits[traitRefIndex];
                if (!objectTrait) throw new Error('Invalid AMF3 trait reference');
              } else {
                var externalizable = !!(objectHeader & 4);
                var dynamic = !!(objectHeader & 8);
                var sealedCount = objectHeader >> 4;
                if (externalizable && (dynamic || sealedCount !== 0)) throw new Error('Invalid AMF3 externalizable trait flags');
                if (sealedCount > self.bytesAvailable) throw new RangeError('Unexpected end of AMF3 sealed trait names');
                var className = readAmfString(), sealedNames = [], seenNames = Object.create(null);
                for (var tn = 0; tn < sealedCount; tn++) {
                  var sealedName = readAmfString();
                  if (!sealedName || seenNames[sealedName]) throw new Error('Invalid AMF3 sealed trait name');
                  seenNames[sealedName] = true;
                  sealedNames.push(sealedName);
                }
                objectTrait = { className: className, externalizable: externalizable, dynamic: dynamic, sealedNames: sealedNames };
                traits.push(objectTrait);
              }
              var objectClass = objectTrait.className ? resolveAmfClass(objectTrait.className, 'class') : Object;
              var object = objectClass === Object ? {} : Object.create(objectClass.prototype || Object.prototype);
              if (objectTrait.externalizable) {
                if (typeof object.readExternal !== 'function') throw new TypeError('AMF3 externalizable class lacks readExternal: ' + objectTrait.className);
                objects.push(object);
                object.readExternal(self);
                return object;
              }
              for (var si = 0; si < objectTrait.sealedNames.length; si++) object[objectTrait.sealedNames[si]] = undefined;
              objects.push(object);
              for (var sf = 0; sf < objectTrait.sealedNames.length; sf++) {
                object[objectTrait.sealedNames[sf]] = readValue(depth + 1);
              }
              var name;
              if (!objectTrait.dynamic) return object;
              while ((name = readAmfString()) !== '') object[name] = readValue(depth + 1);
              return object;
            }
            default: throw new Error('Unsupported AMF3 value marker');
          }
        }
        var previousEndian = little;
        little = false;
        this._amf3ReadContext = { readValue: readValue };
        try { return readValue(0); }
        finally { delete this._amf3ReadContext; little = previousEndian; }
      },

      toString: function () {
        var save = pos;
        pos = 0;
        var s = this.readUTFBytes(len);
        pos = save;
        return s;
      },

      /** Internal: expose bytes for writeBytes from another BA. */
      _getU8: function () { return writableBytes().subarray(0, len); },
      _getDomainMemoryView: function () {
        writableBytes();
        if (!domainView || domainView.buffer !== buf || domainView.byteLength !== len) {
          domainView = new DataView(buf, 0, len);
        }
        return domainView;
      },
    };

    // Keep a live _u8 view synced for callers that poke it
    Object.defineProperty(api, '_u8', {
      get: function () { return writableBytes().subarray(0, len); },
      enumerable: false,
    });

    // The AS3 proxy target must retain its class identity for `instanceof`
    // checks emitted by AVM2 coercion and isType operations.
    Object.setPrototypeOf(api, ctor ? ctor.prototype : ByteArray.prototype);
    byteArray = new Proxy(api, {
      get: function (t, p) {
        if (typeof p === 'symbol') return t[p];
        if (p in t) return t[p];
        var i = +p;
        if (p !== '' && Number.isFinite(i) && i === (i | 0) && i >= 0) {
          return i < len ? readableBytes()[i] : 0;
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
    if (compiled) compiledSwfByteArrays.set(byteArray, compiled);
    return byteArray;
  }
  ByteArray.defaultObjectEncoding = 3;

  function xmlRoot(source, defaultXmlNamespace) {
    if (typeof DOMParser === 'undefined') return null;
    var wrapped = defaultXmlNamespace && !/^\s*<\?xml[\s?]/i.test(source);
    if (wrapped) {
      var uri = defaultXmlNamespace.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
      source = '<swoof-xml xmlns="' + uri + '">' + source + '</swoof-xml>';
    }
    var root = new DOMParser().parseFromString(source, 'application/xml').documentElement;
    if (!root || root.namespaceURI === 'http://www.mozilla.org/newlayout/xml/parsererror.xml') return null;
    if (!wrapped) return root;
    var nodes = Array.from(root.childNodes || []).filter(function (node) {
      return node.nodeType !== 3 || node.textContent.trim();
    });
    return nodes.length === 1 ? nodes[0] : null;
  }

  function XML(value, defaultXmlNamespace) {
    if (!(this instanceof XML)) return value instanceof XML ? value : new XML(value, defaultXmlNamespace);
    this._xmlSource = value == null ? '' : value instanceof XML ? value.toXMLString() : String(value);
    this._xmlNode = value instanceof XML && value._xmlNode ? value._xmlNode.cloneNode(true) : xmlRoot(this._xmlSource, defaultXmlNamespace);
  }
  function xmlValue(node) {
    var xml = Object.create(XML.prototype);
    xml._xmlNode = node;
    return xml;
  }
  XML.prototype.toString = function () {
    var node = this._xmlNode;
    if (!node) return this._xmlSource;
    if (node.nodeType === 2) return node.value;
    return Array.from(node.childNodes || []).some(function (child) { return child.nodeType === 1; })
      ? this.toXMLString() : node.textContent;
  };
  XML.prototype.toXMLString = function () {
    var node = this._xmlNode;
    if (!node) return this._xmlSource;
    if (node.nodeType === 2) {
      var entities = { '&': '&amp;', '<': '&lt;', '"': '&quot;', '\n': '&#xA;', '\r': '&#xD;', '\t': '&#x9;' };
      return node.value.replace(/[&<"\n\r\t]/g, function (char) { return entities[char]; });
    }
    return typeof XMLSerializer === 'undefined' ? this._xmlSource : new XMLSerializer().serializeToString(node);
  };

  function XMLList(value, defaultXmlNamespace) {
    if (!(this instanceof XMLList)) return value instanceof XMLList ? value : new XMLList(value, defaultXmlNamespace);
    var nodes = value instanceof XMLList ? value._xmlNodes.slice() :
      value instanceof XML ? (value._xmlNode ? [value._xmlNode] : []) : [];
    if (value != null && !(value instanceof XML || value instanceof XMLList)) {
      var root = xmlRoot('<xml-list>' + String(value) + '</xml-list>', defaultXmlNamespace);
      if (root) nodes = Array.from(root.childNodes);
    }
    setXmlListNodes(this, nodes);
  }
  function setXmlListNodes(list, nodes) {
    Object.defineProperty(list, '_xmlNodes', { value: nodes });
    for (var i = 0; i < nodes.length; i++) list[i] = xmlValue(nodes[i]);
  }
  XMLList.prototype._swoofSetXmlIndex = function (index, value) {
    if (!(value instanceof XML) || !value._xmlNode) {
      this[index] = value;
      return value;
    }
    var position = Math.min(index, this._xmlNodes.length);
    this._xmlNodes[position] = value._xmlNode;
    this[position] = value;
    return value;
  };
  XMLList.prototype.length = function () { return this._xmlNodes.length; };
  XMLList.prototype.toString = function () {
    if (this._xmlNodes.length > 1 && this._xmlNodes.some(function (node) { return node.nodeType === 1; })) return this.toXMLString();
    var list = this;
    return this._xmlNodes.map(function (_, i) { return String(list[i]); }).join('');
  };
  XMLList.prototype.toXMLString = function () {
    var list = this;
    return this._xmlNodes.map(function (_, i) { return list[i].toXMLString(); }).join('\n');
  };

  function xmlMatches(node, selector) {
    if (node.namespaceURI === 'http://www.w3.org/2000/xmlns/') return false;
    if (selector.name !== '*' && node.localName !== selector.name) return false;
    return selector.uris.includes(null) || selector.uris.includes(node.namespaceURI || '');
  }
  function xmlMatchesUnder(element, selector, descendants, result) {
    if (element.nodeType !== 1) return;
    var children = Array.from(element.childNodes || []);
    if (selector.attribute || !descendants) {
      var candidates = selector.attribute ? Array.from(element.attributes) : children;
      for (var node of candidates) if (xmlMatches(node, selector)) result.push(node);
    }
    if (descendants) {
      for (var child of children) {
        if (!selector.attribute && xmlMatches(child, selector)) result.push(child);
        if (child.nodeType === 1) xmlMatchesUnder(child, selector, true, result);
      }
    }
  }

  function xmlProperty(receiver, operation, selector, value) {
    var nodes = receiver instanceof XMLList ? receiver._xmlNodes : receiver._xmlNode ? [receiver._xmlNode] : [];
    if (operation === 'get' || operation === 'descendants') {
      var result = [];
      for (var node of nodes) xmlMatchesUnder(node, selector, operation === 'descendants', result);
      var list = Object.create(XMLList.prototype);
      setXmlListNodes(list, result);
      return list;
    }
    if (operation === 'set' && nodes.length > 1) throw new TypeError('Cannot assign a property on a multi-item XMLList');
    for (var element of nodes) {
      if (element.nodeType !== 1) continue;
      var matches = [];
      xmlMatchesUnder(element, selector, false, matches);
      if (operation === 'delete') {
        for (var match of matches) {
          if (selector.attribute) element.removeAttributeNode(match);
          else element.removeChild(match);
        }
      } else if (selector.attribute) {
        var text = value instanceof XMLList ? Array.from(value._xmlNodes, function (_, i) { return String(value[i]); }).join(' ') : String(value);
        if (matches.length) {
          matches[0].value = text;
          for (var i = 1; i < matches.length; i++) element.removeAttributeNode(matches[i]);
        } else if (selector.name !== '*') {
          var uri = selector.uris[0] || null;
          var prefix = selector.prefix || (uri && element.lookupPrefix(uri));
          element.setAttributeNS(uri, prefix ? prefix + ':' + selector.name : selector.name, text);
        } else throw new TypeError('Cannot create an unnamed XML attribute');
      } else {
        if (selector.name === '*' || value instanceof XML || value instanceof XMLList) {
          throw new TypeError('Wildcard and XML child replacement are unsupported');
        }
        var child = matches[0];
        if (!child) {
          var uri = selector.uris[0] || null;
          child = element.ownerDocument.createElementNS(uri, selector.name);
          element.appendChild(child);
        }
        child.textContent = String(value);
        for (var i = 1; i < matches.length; i++) element.removeChild(matches[i]);
      }
    }
    return operation === 'delete' ? true : value;
  }
  function xmlParent(node) {
    var parent = node?.ownerElement || node?.parentNode;
    return parent?.nodeType === 1 ? parent : null;
  }
  XML.prototype.parent = function () {
    var parent = xmlParent(this._xmlNode);
    return parent ? xmlValue(parent) : undefined;
  };
  XMLList.prototype.parent = function () {
    var parent = xmlParent(this._xmlNodes[0]);
    return parent && this._xmlNodes.every(function (node) { return xmlParent(node) === parent; })
      ? xmlValue(parent) : undefined;
  };
  XML.prototype.children = XMLList.prototype.children = function () {
    return xmlProperty(this, 'get', { name: '*', uris: [null], attribute: false });
  };
  XML.prototype.attribute = XMLList.prototype.attribute = function (name) {
    var qualified = name && typeof name === 'object' && 'localName' in name && 'uri' in name;
    return xmlProperty(this, 'get', { name: qualified ? name.localName : String(name), uris: [qualified ? name.uri : name === '*' ? null : ''], attribute: true });
  };
  XML.prototype._swoofXmlName = function () {
    return this._xmlNode?.localName ? [this._xmlNode.namespaceURI || '', this._xmlNode.localName] : null;
  };
  XMLList.prototype._swoofXmlName = function () {
    if (this._xmlNodes.length !== 1) throw new TypeError('XMLList.name requires exactly one item');
    return this[0]._swoofXmlName();
  };
  function* xmlNamespaceDeclarations(node) {
    for (var attribute of node?.attributes || []) {
      if (attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/') continue;
      yield [attribute.prefix === 'xmlns' ? attribute.localName : '', attribute.value];
    }
  }
  function* xmlScopedNamespaces(node) {
    var prefixes = new Set();
    for (var element = node?.nodeType === 1 ? node : xmlParent(node); element; element = xmlParent(element)) {
      for (var namespace of xmlNamespaceDeclarations(element)) {
        if (prefixes.has(namespace[0])) continue;
        prefixes.add(namespace[0]);
        yield namespace;
      }
    }
  }
  XML.prototype._swoofXmlNamespace = function (prefix) {
    var node = this._xmlNode;
    if (!arguments.length) {
      return node && (node.nodeType === 1 || node.nodeType === 2)
        ? [node.prefix || '', node.namespaceURI || ''] : null;
    }
    prefix = String(prefix);
    for (var namespace of xmlScopedNamespaces(node)) {
      if (namespace[0] === prefix) return namespace;
    }
    return undefined;
  };
  XMLList.prototype._swoofXmlNamespace = function (...args) {
    if (this._xmlNodes.length !== 1) throw new TypeError('XMLList.namespace requires exactly one item');
    return this[0]._swoofXmlNamespace(...args);
  };
  XML.prototype._swoofXmlNamespaces = function (declarationsOnly) {
    var node = this._xmlNode;
    if (!declarationsOnly) {
      var scope = Array.from(xmlScopedNamespaces(node));
      return scope.length ? scope : [['', '']];
    }
    var inherited = Array.from(xmlScopedNamespaces(xmlParent(node)));
    return Array.from(xmlNamespaceDeclarations(node)).filter(function ([prefix, uri]) {
      if (!prefix && !uri) return false;
      return !inherited.some(function ([parentPrefix, parentUri]) {
        return parentUri === uri && (!prefix || prefix === parentPrefix);
      });
    });
  };
  XMLList.prototype._swoofXmlNamespaces = function (declarationsOnly) {
    if (this._xmlNodes.length !== 1) throw new TypeError('XMLList namespace enumeration requires exactly one item');
    return this[0]._swoofXmlNamespaces(declarationsOnly);
  };
  function xmlNeedsNamespace(element, prefix, uri, local) {
    if (!local && Array.from(xmlNamespaceDeclarations(element)).some(function (entry) { return entry[0] === prefix; })) return false;
    if ((element.prefix || '') === prefix && (element.namespaceURI || '') === uri) return true;
    for (var attribute of element.attributes || []) {
      if (prefix && attribute.prefix === prefix && attribute.namespaceURI === uri) return true;
    }
    return Array.from(element.childNodes || []).some(function (child) {
      return child.nodeType === 1 && xmlNeedsNamespace(child, prefix, uri, false);
    });
  }
  function xmlRemoveNamespace(element, prefix, uri) {
    for (var attribute of Array.from(element.attributes || [])) {
      if (attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/' || attribute.value !== uri) continue;
      var declared = attribute.prefix === 'xmlns' ? attribute.localName : '';
      if (prefix !== undefined && declared !== prefix) continue;
      if (!xmlNeedsNamespace(element, declared, uri, true)) element.removeAttributeNode(attribute);
      break;
    }
    for (var child of element.childNodes || []) {
      if (child.nodeType === 1) xmlRemoveNamespace(child, prefix, uri);
    }
  }
  XML.prototype._swoofMutateXmlNamespace = function (add, prefix, uri) {
    var element = this._xmlNode;
    if (element?.nodeType !== 1) return this;
    if (!add) {
      xmlRemoveNamespace(element, prefix, uri);
    } else if (prefix !== undefined && (prefix || element.namespaceURI)) {
      var previous = this._swoofXmlNamespace(prefix)?.[1] ?? '';
      if (previous === uri || !xmlNeedsNamespace(element, prefix, previous, true)) {
        element.setAttributeNS('http://www.w3.org/2000/xmlns/', prefix ? 'xmlns:' + prefix : 'xmlns', uri);
      }
    }
    return this;
  };
  XMLList.prototype._swoofMutateXmlNamespace = function (...args) {
    if (this._xmlNodes.length !== 1) throw new TypeError('XMLList namespace mutation requires exactly one item');
    return this[0]._swoofMutateXmlNamespace(...args);
  };
  XML.prototype._swoofXmlProperty = XMLList.prototype._swoofXmlProperty = function (operation, selector, value) {
    return xmlProperty(this, operation, selector, value);
  };

  // Legacy XMLDocument retains its source-only serialization API.
  function XMLDocument(value) { this._xmlSource = value == null ? '' : String(value); }
  XMLDocument.prototype = Object.create(XML.prototype);
  XMLDocument.prototype.constructor = XMLDocument;

  /** flash.utils.Dictionary with identity-preserving access through the AVM2 runtime. */
  function Dictionary(weakKeys) {
    var strong = new Map();
    var weak = weakKeys ? new WeakMap() : null;
    // A numeric cursor is shared by hasnext, nextname and nextvalue. Deleted
    // positions are never reused while an enumeration might still hold them.
    var entries = new Map();
    var lastIndex = 0;
    var registry = weak && typeof WeakRef === 'function' && typeof FinalizationRegistry === 'function'
      ? new FinalizationRegistry(function (entry) {
        if (entries.get(entry.index) === entry) entries.delete(entry.index);
      }) : null;
    function table(key) {
      return weak && key !== null && (typeof key === 'object' || typeof key === 'function') ? weak : strong;
    }
    function entryKey(entry) { return entry.ref ? entry.ref.deref() : entry.key; }
    function nextIndex(index) {
      if (!entries.size) return 0;
      while (index < lastIndex) {
        var entry = entries.get(++index);
        if (entry && (!entry.ref || entry.ref.deref() !== undefined)) return index;
      }
      return 0;
    }
    var api = {
      get: function (k) { return table(k).get(k)?.value; },
      set: function (k, v) {
        var map = table(k);
        var previous = map.get(k);
        if (previous) previous.value = v;
        else {
          var entry = map === strong ? { key: k } : typeof WeakRef === 'function' ? { ref: new WeakRef(k) } : null;
          if (entry) {
            entry.index = ++lastIndex;
            entries.set(entry.index, entry);
            if (registry && entry.ref) registry.register(k, entry, entry);
          }
          // Values for weak keys must also stay behind the WeakMap barrier.
          map.set(k, { entry: entry, value: v });
        }
        return v;
      },
      delete: function (k) {
        var map = table(k);
        var record = map.get(k);
        if (record && record.entry) {
          if (registry && record.entry.ref) registry.unregister(record.entry);
          entries.delete(record.entry.index);
        }
        return map.delete(k);
      },
      clear: function () {
        if (registry) for (var entry of entries.values()) if (entry.ref) registry.unregister(entry);
        entries.clear();
        strong.clear();
        if (weak) weak = new WeakMap();
      },
      hasOwnProperty: function (k) { return table(k).has(k); },
    };
    Object.defineProperties(api, {
      weakKeys: { value: !!weakKeys, enumerable: true, configurable: true },
      __swoofDictionary: { value: true },
      _swoofNextIndex: { value: nextIndex },
      _swoofNextName: { value: function (index) { var entry = entries.get(index); return entry && entryKey(entry); } },
      _swoofNextValue: { value: function (index) {
        var entry = entries.get(index);
        if (!entry) return undefined;
        var key = entryKey(entry);
        return entry.ref && key === undefined ? undefined : api.get(key);
      } },
      _getEntries: { value: function () {
        var result = [];
        for (var index = nextIndex(0); index; index = nextIndex(index)) {
          var key = entryKey(entries.get(index));
          result.push([key, api.get(key)]);
        }
        return result;
      } },
    });
    try { Object.setPrototypeOf(api, Dictionary.prototype); } catch (_) {}
    return new Proxy(api, {
      get: function (t, p) {
        if (p in t) return t[p];
        return api.get(p);
      },
      set: function (t, p, v) {
        if (p in t && typeof t[p] === 'function') return true;
        api.set(p, v);
        return true;
      },
      has: function (t, p) { return p in t || api.hasOwnProperty(p); },
      deleteProperty: function (t, p) {
        var descriptor = Object.getOwnPropertyDescriptor(t, p);
        if (descriptor && !descriptor.configurable) return false;
        api.delete(p);
        return true;
      },
    });
  }

  function ContextMenuBuiltInItems() {
    this.forwardAndBack = this.loop = this.play = this.print = this.quality = this.rewind = this.save = this.zoom = true;
  }

  function ContextMenu() {
    EventDispatcher.call(this);
    this.customItems = [];
    this.builtInItems = new ContextMenuBuiltInItems();
  }
  ContextMenu.prototype = Object.create(EventDispatcher.prototype);
  ContextMenu.prototype.constructor = ContextMenu;
  ContextMenu.isSupported = typeof document !== 'undefined';
  ContextMenu.prototype.hideBuiltInItems = function () {
    for (var name in this.builtInItems) this.builtInItems[name] = false;
  };
  ContextMenu.prototype.clone = function () {
    var menu = new ContextMenu();
    Object.assign(menu.builtInItems, this.builtInItems);
    menu.customItems = this.customItems.map(function (item) { return item && typeof item.clone === 'function' ? item.clone() : item; });
    return menu;
  };

  function ContextMenuItem(caption, separatorBefore, enabled, visible) {
    EventDispatcher.call(this);
    if (typeof caption === 'function' || (caption == null && typeof separatorBefore === 'string')) {
      this.onSelect = caption;
      this.caption = separatorBefore || '';
      this.separatorBefore = false;
    } else {
      this.caption = caption == null ? '' : String(caption);
      this.separatorBefore = !!separatorBefore;
    }
    this.enabled = enabled !== false;
    this.visible = visible !== false;
  }
  ContextMenuItem.prototype = Object.create(EventDispatcher.prototype);
  ContextMenuItem.prototype.constructor = ContextMenuItem;
  ContextMenuItem.prototype.clone = function () {
    return new ContextMenuItem(this.caption, this.separatorBefore, this.enabled, this.visible);
  };

  var activeContextMenu = null;
  function closeContextMenu(restoreFocus) {
    if (!activeContextMenu) return;
    var previous = activeContextMenu;
    activeContextMenu = null;
    document.removeEventListener('pointerdown', previous.outside, true);
    if (typeof window !== 'undefined') {
      window.removeEventListener?.('blur', previous.dismiss);
      window.removeEventListener?.('resize', previous.dismiss);
    }
    previous.element.remove();
    if (restoreFocus) previous.focus?.focus?.({ preventScroll: true });
  }

  function openContextMenu(canvas, event, menu, owner, mouseTarget, avm1) {
    if (typeof document === 'undefined' || !document.body || !document.createElement) return false;
    closeContextMenu(false);
    try {
      if (avm1) menu.onSelect?.(owner, menu);
      else menu.dispatchEvent(new ContextMenuEvent(ContextMenuEvent.MENU_SELECT, false, false, mouseTarget, owner));
    } catch (error) { if (typeof console !== 'undefined') console.warn('swoof: context menu', error); }

    var rows = [], defaultRows = [], captions = new Set();
    var timeline = global.__swoof?.timeline;
    var defaults = menu.builtInItems || {};
    function builtIn(name, caption, select, checked) {
      if (defaults[name]) defaultRows.push({ caption: caption, select: select, checked: checked });
    }
    if (timeline) {
      builtIn('play', 'Play', function () { if (timeline.playing) timeline.stop(); else timeline.play(); }, !!timeline.playing);
      builtIn('loop', 'Loop', function () { timeline.loop = !timeline.loop; }, !!timeline.loop);
      builtIn('rewind', 'Rewind', function () { timeline.gotoAndStop(1); });
      var forwardAndBack = avm1 ? 'forward_back' : 'forwardAndBack';
      builtIn(forwardAndBack, 'Forward', function () { timeline.nextFrame(); });
      builtIn(forwardAndBack, 'Back', function () { timeline.prevFrame(); });
    }
    if (defaults.quality) {
      for (var quality of ['low', 'medium', 'high']) {
        defaultRows.push({ caption: quality[0].toUpperCase() + quality.slice(1) + ' quality', checked: stageSingleton.quality === quality,
          select: (function (value) { return function () { stageSingleton.quality = value; }; })(quality) });
      }
    }
    function captionKey(caption) { return caption.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); }
    for (var row of defaultRows) captions.add(captionKey(row.caption));
    for (var item of Array.isArray(menu.customItems) ? menu.customItems : []) {
      if (rows.length >= 15) break;
      if (!item) continue;
      var caption = String(item.caption ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
      if (!caption || caption.length > 100) continue;
      var key = captionKey(caption);
      if (key && captions.has(key)) continue;
      captions.add(key);
      if (item.visible === false) continue;
      rows.push({ caption: caption, disabled: item.enabled === false, separator: item.separatorBefore,
        select: (function (selected) { return function () {
          if (avm1) selected.onSelect?.(owner, selected);
          else selected.dispatchEvent?.(new ContextMenuEvent(ContextMenuEvent.MENU_ITEM_SELECT, false, false, mouseTarget, owner));
        }; })(item) });
    }
    if (rows.length && defaultRows.length) defaultRows[0].separator = true;
    rows.push(...defaultRows);
    if (!rows.length) return false;

    var element = document.createElement('div'), buttons = [];
    element.setAttribute('role', 'menu');
    element.setAttribute('aria-label', 'Game commands');
    element.tabIndex = -1;
    Object.assign(element.style, { position: 'fixed', zIndex: '2147483647', padding: '4px', color: '#171717', background: '#fff',
      border: '1px solid #aaa', borderRadius: '4px', boxShadow: '0 4px 14px #0004', font: '13px system-ui',
      maxWidth: 'calc(100vw - 8px)', maxHeight: 'calc(100vh - 8px)', overflow: 'auto' });
    function addRow(row) {
      if (row.separator && element.children.length) {
        var separator = document.createElement('hr');
        separator.setAttribute('role', 'separator');
        Object.assign(separator.style, { border: '0', borderTop: '1px solid #ddd', margin: '3px 0' });
        element.appendChild(separator);
      }
      var button = document.createElement('button');
      button.type = 'button';
      button.tabIndex = -1;
      button.disabled = !!row.disabled;
      button.setAttribute('role', row.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
      if (row.checked !== undefined) button.setAttribute('aria-checked', String(row.checked));
      button.textContent = row.checked ? '✓  ' + row.caption : row.caption;
      Object.assign(button.style, { display: 'block', width: '100%', padding: '5px 12px', textAlign: 'left', font: 'inherit',
        background: 'transparent', border: '0', color: row.disabled ? '#777' : 'inherit', overflowWrap: 'anywhere' });
      button.addEventListener('click', function () {
        closeContextMenu(true);
        try { row.select(); } catch (error) { if (typeof console !== 'undefined') console.warn('swoof: context menu item', error); }
      });
      button.addEventListener('pointerenter', function () { if (!button.disabled) button.focus({ preventScroll: true }); });
      element.appendChild(button);
      if (!button.disabled) buttons.push(button);
    }
    rows.forEach(addRow);
    element.addEventListener('keydown', function (e) {
      if (e.key === 'Tab') { closeContextMenu(true); return; }
      var index = buttons.indexOf(document.activeElement);
      if (e.key === 'Escape') closeContextMenu(true);
      else if (e.key === 'Home') buttons[0]?.focus();
      else if (e.key === 'End') buttons[buttons.length - 1]?.focus();
      else if (e.key === 'ArrowDown') buttons[(index + 1) % buttons.length]?.focus();
      else if (e.key === 'ArrowUp') buttons[(Math.max(index, 0) - 1 + buttons.length) % buttons.length]?.focus();
      else return;
      e.preventDefault();
    });
    var before = document.activeElement;
    var stageBounds = canvas.getBoundingClientRect();
    var keyboard = event.button !== 2 && !event.clientX && !event.clientY;
    var left = keyboard ? stageBounds.left + stageBounds.width / 2 : event.clientX;
    var top = keyboard ? stageBounds.top + stageBounds.height / 2 : event.clientY;
    document.body.appendChild(element);
    var bounds = element.getBoundingClientRect();
    element.style.left = Math.max(0, Math.min(left || 0, (global.innerWidth || stageBounds.right) - bounds.width)) + 'px';
    element.style.top = Math.max(0, Math.min(top || 0, (global.innerHeight || stageBounds.bottom) - bounds.height)) + 'px';
    var outside = function (e) { if (!element.contains(e.target)) closeContextMenu(false); };
    var dismiss = function () { closeContextMenu(false); };
    activeContextMenu = { element: element, focus: before === document.body ? canvas : before, outside: outside, dismiss: dismiss };
    document.addEventListener('pointerdown', outside, true);
    if (typeof window !== 'undefined') {
      window.addEventListener?.('blur', dismiss);
      window.addEventListener?.('resize', dismiss);
    }
    (buttons[0] || element).focus({ preventScroll: true });
    event.preventDefault();
    return true;
  }

  // AS2 Color (timeline tint) — not installed on globalThis; AVM2 games often
  // define their own `class Color extends ColorTransform`.
  function As2Color(target) {
    this._target = target && typeof target === 'object' ? target : null;
  }
  As2Color.prototype.setRGB = function (rgb) {
    if (!this._target) return;
    var transform = this._currentTransform();
    transform.color = rgb;
    this._applyTransform(transform);
  };
  As2Color.prototype.getRGB = function () {
    if (this._target) return this._currentTransform().color;
  };
  As2Color.prototype._currentTransform = function () {
    var target = this._target;
    var color = target._swoofAvm1ColorTransform || target.transform?._colorTransform || target.colorTransform;
    return color ? copyColorTransform(color) : new ColorTransform();
  };
  As2Color.prototype._applyTransform = function (transform) {
    var target = this._target;
    target._swoofAvm1ColorTransform = transform;
    if (!target.transform) target.transform = new Transform();
    if (target.transform._owner !== target) target.transform.colorTransform = transform;
    target.colorTransform = transform;
  };
  As2Color.prototype.setTransform = function (value) {
    if (!this._target || !value) return;
    if (value instanceof ColorTransform) {
      this._applyTransform(copyColorTransform(value));
      return;
    }
    var transform = this._currentTransform();
    var channels = ['red', 'green', 'blue', 'alpha'];
    var components = ['r', 'g', 'b', 'a'];
    for (var i = 0; i < channels.length; i++) {
      var mult = components[i] + 'a', offset = components[i] + 'b';
      if (Object.prototype.hasOwnProperty.call(value, mult)) {
        transform[channels[i] + 'Multiplier'] = (+value[mult] * 256 / 100 << 16 >> 16) / 256;
      }
      if (Object.prototype.hasOwnProperty.call(value, offset)) {
        transform[channels[i] + 'Offset'] = +value[offset] << 16 >> 16;
      }
    }
    this._applyTransform(transform);
  };
  As2Color.prototype.getTransform = function () {
    if (!this._target) return undefined;
    var color = this._currentTransform();
    return {
      ra: color.redMultiplier * 100, rb: color.redOffset,
      ga: color.greenMultiplier * 100, gb: color.greenOffset,
      ba: color.blueMultiplier * 100, bb: color.blueOffset,
      aa: color.alphaMultiplier * 100, ab: color.alphaOffset,
    };
  };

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
    IEventDispatcher: IEventDispatcher,
    TextEvent: TextEvent,
    MouseEvent: MouseEvent,
    TouchEvent: TouchEvent,
    TouchEventIntent: TouchEventIntent,
    GestureEvent: GestureEvent,
    GesturePhase: GesturePhase,
    PressAndTapGestureEvent: PressAndTapGestureEvent,
    TransformGestureEvent: TransformGestureEvent,
    KeyboardEvent: KeyboardEvent,
    FocusEvent: FocusEvent,
    IOErrorEvent: IOErrorEvent,
    ProgressEvent: ProgressEvent,
    HTTPStatusEvent: HTTPStatusEvent,
    StatusEvent: StatusEvent,
    AsyncErrorEvent: AsyncErrorEvent,
    TimerEvent: TimerEvent,
    SecurityErrorEvent: SecurityErrorEvent,
    Timer: Timer,
    StageScaleMode: StageScaleMode,
    StageAlign: StageAlign,
    StageQuality: StageQuality,
    TextFieldType: TextFieldType,
    TextFieldAutoSize: TextFieldAutoSize,
    AntiAliasType: AntiAliasType,
    GridFitType: GridFitType,
    BlendMode: BlendMode,
    DisplayObject: DisplayObject,
    InteractiveObject: InteractiveObject,
    DisplayObjectContainer: DisplayObjectContainer,
    Graphics: Graphics,
    GraphicsPathCommand: GraphicsPathCommand,
    GraphicsPathWinding: GraphicsPathWinding,
    Sprite: Sprite,
    Shape: Shape,
    MovieClip: MovieClip,
    FrameLabel: FrameLabel,
    SimpleButton: SimpleButton,
    BitmapData: BitmapData,
    BitmapDataChannel: BitmapDataChannel,
    Bitmap: Bitmap,
    TextField: TextField,
    TextFormat: TextFormat,
    StyleSheet: StyleSheet,
    TextLineMetrics: TextLineMetrics,
    Loader: Loader,
    LoaderInfo: LoaderInfo,
    Sound: Sound,
    SoundLoaderContext: SoundLoaderContext,
    SoundChannel: SoundChannel,
    SoundMixer: SoundMixer,
    SoundTransform: SoundTransform,
    ID3Info: ID3Info,
    BitmapFilter: BitmapFilter,
    ColorMatrixFilter: ColorMatrixFilter,
    ConvolutionFilter: ConvolutionFilter,
    DisplacementMapFilter: DisplacementMapFilter,
    DisplacementMapFilterMode: DisplacementMapFilterMode,
    BevelFilter: BevelFilter,
    GradientGlowFilter: GradientGlowFilter,
    GradientBevelFilter: GradientBevelFilter,
    BitmapFilterType: BitmapFilterType,
    BitmapFilterQuality: BitmapFilterQuality,
    BlurFilter: BlurFilter,
    DropShadowFilter: DropShadowFilter,
    GlowFilter: GlowFilter,
    Mouse: Mouse,
    MouseCursor: MouseCursor,
    MouseCursorData: MouseCursorData,
    Multitouch: Multitouch,
    MultitouchInputMode: MultitouchInputMode,
    Key: Key,
    Keyboard: Keyboard,
    Stage: StageClass,
    PerspectiveProjection: PerspectiveProjection,
    SharedObject: SharedObject,
    System: System,
    ApplicationDomain: ApplicationDomain,
    LoaderContext: LoaderContext,
    Security: Security,
    Capabilities: Capabilities,
    URLLoader: URLLoader,
    URLLoaderDataFormat: URLLoaderDataFormat,
    Socket: Socket,
    LocalConnection: LocalConnection,
    URLRequest: URLRequest,
    URLRequestHeader: URLRequestHeader,
    URLVariables: URLVariables,
    URLRequestMethod: URLRequestMethod,
    navigateToURL: navigateToURL,
    ExternalInterface: ExternalInterface,
    getTimer: getTimer,
    getQualifiedClassName: getQualifiedClassName,
    describeType: describeType,
    getDefinitionByName: getDefinitionByName,
    ByteArray: ByteArray,
    Endian: Endian,
    Dictionary: Dictionary,
    XML: XML,
    XMLList: XMLList,
    XMLDocument: XMLDocument,
    ContextMenuEvent: ContextMenuEvent,
    ContextMenu: ContextMenu,
    ContextMenuBuiltInItems: ContextMenuBuiltInItems,
    ContextMenuItem: ContextMenuItem,
    As2Color: As2Color,
    int: asInt,
    uint: asUint,
  };

  // ActionScript package root (games API paths like flash.geom.*) — not product branding
  var asPackages = {
    geom: {},
    events: {},
    display: {},
    media: {},
    filters: {},
    ui: {},
    system: {},
    utils: {},
    text: {},
    net: {},
    external: {},
    xml: {},
  };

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
  asPackages.events.IEventDispatcher = IEventDispatcher;
  asPackages.events.TextEvent = TextEvent;
  asPackages.events.MouseEvent = MouseEvent;
  asPackages.events.TouchEvent = TouchEvent;
  asPackages.events.TouchEventIntent = TouchEventIntent;
  asPackages.events.GestureEvent = GestureEvent;
  asPackages.events.GesturePhase = GesturePhase;
  asPackages.events.PressAndTapGestureEvent = PressAndTapGestureEvent;
  asPackages.events.TransformGestureEvent = TransformGestureEvent;
  asPackages.events.KeyboardEvent = KeyboardEvent;
  asPackages.events.FocusEvent = FocusEvent;
  asPackages.events.ContextMenuEvent = ContextMenuEvent;
  asPackages.events.IOErrorEvent = IOErrorEvent;
  asPackages.events.ProgressEvent = ProgressEvent;
  asPackages.events.HTTPStatusEvent = HTTPStatusEvent;
  asPackages.events.StatusEvent = StatusEvent;
  asPackages.events.AsyncErrorEvent = AsyncErrorEvent;
  asPackages.events.TimerEvent = TimerEvent;
  asPackages.events.SecurityErrorEvent = SecurityErrorEvent;
  asPackages.utils.Timer = Timer;
  asPackages.display.StageScaleMode = StageScaleMode;
  asPackages.display.StageAlign = StageAlign;
  asPackages.display.StageQuality = StageQuality;
  asPackages.display.PerspectiveProjection = PerspectiveProjection;
  asPackages.display.BlendMode = BlendMode;
  asPackages.display.DisplayObject = DisplayObject;
  asPackages.display.InteractiveObject = InteractiveObject;
  asPackages.display.DisplayObjectContainer = DisplayObjectContainer;
  asPackages.display.Graphics = Graphics;
  asPackages.display.GraphicsPathCommand = GraphicsPathCommand;
  asPackages.display.GraphicsPathWinding = GraphicsPathWinding;
  asPackages.display.Sprite = Sprite;
  asPackages.display.Shape = Shape;
  asPackages.display.MovieClip = MovieClip;
  asPackages.display.FrameLabel = FrameLabel;
  asPackages.display.SimpleButton = SimpleButton;
  asPackages.display.BitmapData = BitmapData;
  asPackages.display.BitmapDataChannel = BitmapDataChannel;
  asPackages.display.Bitmap = Bitmap;
  asPackages.display.Stage = StageClass;
  asPackages.display.Loader = Loader;
  asPackages.display.LoaderInfo = LoaderInfo;
  asPackages.text.TextField = TextField;
  asPackages.text.TextFormat = TextFormat;
  asPackages.text.StyleSheet = StyleSheet;
  asPackages.text.TextLineMetrics = TextLineMetrics;
  asPackages.text.TextFieldType = TextFieldType;
  asPackages.text.TextFieldAutoSize = TextFieldAutoSize;
  asPackages.text.AntiAliasType = AntiAliasType;
  asPackages.text.GridFitType = GridFitType;
  asPackages.text.engine = textEngine;
  Object.assign(builtins, textEngine);
  asPackages.media.Sound = Sound;
  asPackages.media.SoundLoaderContext = SoundLoaderContext;
  asPackages.media.SoundChannel = SoundChannel;
  asPackages.media.SoundMixer = SoundMixer;
  asPackages.media.ID3Info = ID3Info;
  asPackages.media.SoundTransform = SoundTransform;
  asPackages.filters.BitmapFilter = BitmapFilter;
  asPackages.filters.ColorMatrixFilter = ColorMatrixFilter;
  asPackages.filters.ConvolutionFilter = ConvolutionFilter;
  asPackages.filters.DisplacementMapFilter = DisplacementMapFilter;
  asPackages.filters.DisplacementMapFilterMode = DisplacementMapFilterMode;
  asPackages.filters.BevelFilter = BevelFilter;
  asPackages.filters.GradientGlowFilter = GradientGlowFilter;
  asPackages.filters.GradientBevelFilter = GradientBevelFilter;
  asPackages.filters.BitmapFilterType = BitmapFilterType;
  asPackages.filters.BitmapFilterQuality = BitmapFilterQuality;
  asPackages.filters.BlurFilter = BlurFilter;
  asPackages.filters.DropShadowFilter = DropShadowFilter;
  asPackages.filters.GlowFilter = GlowFilter;
  asPackages.ui.Mouse = Mouse;
  asPackages.ui.MouseCursor = MouseCursor;
  asPackages.ui.MouseCursorData = MouseCursorData;
  asPackages.ui.Multitouch = Multitouch;
  asPackages.ui.MultitouchInputMode = MultitouchInputMode;
  asPackages.ui.Keyboard = Keyboard;
  asPackages.ui.ContextMenu = ContextMenu;
  asPackages.ui.ContextMenuBuiltInItems = ContextMenuBuiltInItems;
  asPackages.ui.ContextMenuItem = ContextMenuItem;
  asPackages.system.System = System;
  asPackages.system.ApplicationDomain = ApplicationDomain;
  asPackages.system.LoaderContext = LoaderContext;
  asPackages.system.Security = Security;
  asPackages.system.Capabilities = Capabilities;
  asPackages.system.SharedObject = SharedObject;
  asPackages.net.SharedObject = SharedObject;
  asPackages.net.URLLoader = URLLoader;
  asPackages.net.URLLoaderDataFormat = URLLoaderDataFormat;
  asPackages.net.Socket = Socket;
  asPackages.net.LocalConnection = LocalConnection;
  asPackages.net.URLRequest = URLRequest;
  asPackages.net.URLRequestHeader = URLRequestHeader;
  asPackages.net.URLVariables = URLVariables;
  asPackages.net.URLRequestMethod = URLRequestMethod;
  asPackages.net.navigateToURL = navigateToURL;
  asPackages.external.ExternalInterface = ExternalInterface;
  asPackages.utils.getTimer = getTimer;
  Object.assign(asPackages.utils, rootTimers.scheduling);
  asPackages.utils.getQualifiedClassName = getQualifiedClassName;
  asPackages.utils.describeType = describeType;
  asPackages.utils.getDefinitionByName = getDefinitionByName;
  asPackages.utils.ByteArray = ByteArray;
  asPackages.utils.Endian = Endian;
  asPackages.utils.Dictionary = Dictionary;
  asPackages.utils.Proxy = FlashProxy;
  asPackages.xml.XMLDocument = XMLDocument;

  var globalPackages = global.flash || (global.flash = {});
  Object.keys(asPackages).forEach(function (name) {
    var entry = asPackages[name];
    if (typeof entry === 'object') {
      Object.keys(entry).forEach(function (key) {
        var ctor = entry[key];
        if (typeof ctor === 'function' && /^[A-Z]/.test(key)) qualifiedBuiltinNames.set(ctor, 'flash.' + name + '::' + key);
      });
    }
    globalPackages[name] = typeof entry === 'object'
      ? Object.assign(globalPackages[name] || {}, entry)
      : entry;
  });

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

  // Event sounds use the owning movie's character IDs and media elements.
  // Embedded movies may have the same IDs as the root or each other.
  function createTimelineAudio(getMovie) {
    var activeTimelineSounds = Object.create(null);
    function pauseSound(audio) {
      try {
        if (audio.__swoofSoundChannel) audio.__swoofSoundChannel.stop();
        else { audio.pause(); audio.currentTime = 0; }
      } catch (_) {}
    }
    function stopTimelineSound(id) {
      var list = activeTimelineSounds[id] || [];
      delete activeTimelineSounds[id];
      for (var audio of list.slice()) audio.__swoofStopTimelineSound();
    }
    function stopAllTimelineSounds() {
      var ids = Object.keys(activeTimelineSounds);
      for (var i = 0; i < ids.length; i++) stopTimelineSound(ids[i]);
    }

    /** Play a loaded audio asset by character id (timeline StartSound / AS2). */
    function playTimelineSound(id, loops, soundInfo) {
      soundInfo = soundInfo || {};
      if (soundInfo.syncStop) { stopTimelineSound(id); return null; }
      var movie = getMovie();
      var loaded = movie && movie.loaded;
      if (!loaded || loaded[id] == null) return null;
      var active = activeTimelineSounds[id] || (activeTimelineSounds[id] = []);
      if (soundInfo.syncNoMultiple && active.length) return active[0];
      var src = loaded[id];
      try {
        var a = src.cloneNode ? src.cloneNode(true) : new Audio(src.src);
        rememberMixerMedia(a);
        var assets = movie.assets || [];
        var sampleRate = 44100;
        for (var mi = 0; mi < assets.length; mi++) if (assets[mi].id === (id | 0)) { sampleRate = assets[mi].sampleRate || sampleRate; break; }
        var startTime = soundInfo.inPoint == null ? 0 : soundInfo.inPoint / sampleRate;
        var endTime = soundInfo.outPoint == null ? (a.duration || Infinity) : soundInfo.outPoint / sampleRate;
        var repeats = Math.max(0, soundInfo.loopCount == null ? (loops | 0) - 1 : soundInfo.loopCount | 0);
        var envelope = Array.isArray(soundInfo.envelope) ? soundInfo.envelope.slice().sort(function (x, y) { return x.position - y.position; }) : [];
        a.loop = false;
        if (startTime) a.currentTime = startTime;
        var envelopeChannel = null, envelopeScheduled = false;
        if (envelope.length) {
          envelopeChannel = new SoundChannel();
          envelopeChannel._audio = a;
          envelopeChannel._applyTransform();
          a.__swoofSoundChannel = envelopeChannel;
        }
        function envelopeLevelsAt(position) {
          if (!envelope.length) return [32768, 32768];
          var next = 0;
          while (next < envelope.length && envelope[next].position < position) next++;
          var before = envelope[Math.max(0, next - 1)] || envelope[0];
          var after = envelope[Math.min(envelope.length - 1, next)] || before;
          if (position <= envelope[0].position) return [envelope[0].leftLevel, envelope[0].rightLevel];
          var span = after.position - before.position;
          var t = span > 0 ? Math.max(0, Math.min(1, (position - before.position) / span)) : 1;
          return [
            before.leftLevel + (after.leftLevel - before.leftLevel) * t,
            before.rightLevel + (after.rightLevel - before.rightLevel) * t,
          ];
        }
        function normalizedLevel(value) { return Math.max(0, Math.min(1, (+value || 0) / 32768)); }
        function applyEnvelope() {
          if (!envelope.length) return;
          var position = (a.currentTime || 0) * 44100;
          var levels = envelopeLevelsAt(position), left = normalizedLevel(levels[0]), right = normalizedLevel(levels[1]);
          if (envelopeChannel && envelopeChannel._routeGains) {
            var values = [left, 0, 0, right];
            for (var gi = 0; gi < 4; gi++) envelopeChannel._routeGains[gi].gain.value = values[gi];
            applyMixerVolume(a, 1);
          } else {
            applyMixerVolume(a, (left + right) / 2);
          }
        }
        function scheduleEnvelope() {
          envelopeScheduled = false;
          var gains = envelopeChannel && envelopeChannel._routeGains;
          var context = envelopeChannel && envelopeChannel._audioContext;
          if (!envelope.length || !gains || !context || typeof context.currentTime !== 'number' || !gains[0].gain.setValueAtTime || !gains[0].gain.linearRampToValueAtTime) {
            applyEnvelope();
            return;
          }
          var now = context.currentTime, samplePosition = (a.currentTime || 0) * 44100;
          var levels = envelopeLevelsAt(samplePosition);
          var initialValues = [normalizedLevel(levels[0]), 0, 0, normalizedLevel(levels[1])];
          for (var gi = 0; gi < 4; gi++) {
            var param = gains[gi].gain;
            try {
              param.cancelScheduledValues(now);
              param.setValueAtTime(initialValues[gi], now);
            } catch (_) { return applyEnvelope(); }
          }
          for (var ei = 0; ei < envelope.length; ei++) {
            var point = envelope[ei];
            if (point.position <= samplePosition) continue;
            var at = now + (point.position - samplePosition) / 44100;
            try {
              gains[0].gain.linearRampToValueAtTime(normalizedLevel(point.leftLevel), at);
              gains[3].gain.linearRampToValueAtTime(normalizedLevel(point.rightLevel), at);
            } catch (_) { return applyEnvelope(); }
          }
          envelopeScheduled = true;
          applyMixerVolume(a, 1);
        }
        function release() {
          var at = active.indexOf(a);
          if (at < 0) return;
          active.splice(at, 1);
          unregister();
          if (unroute) unroute();
          if (!active.length && activeTimelineSounds[id] === active) delete activeTimelineSounds[id];
          pauseSound(a);
        }
        function startPlayback() {
          try {
            var promise = a.play();
            if (promise && promise.catch) promise.catch(release);
            scheduleEnvelope();
          } catch (_) { release(); }
        }
        function finishOrRepeat() {
          if (activeTimelineSounds[id] !== active || active.indexOf(a) < 0) return;
          if (repeats > 0) {
            repeats--;
            try { a.currentTime = startTime; } catch (_) { release(); return; }
            startPlayback();
          } else release();
        }
        a.addEventListener('timeupdate', function () {
          if (activeTimelineSounds[id] !== active || active.indexOf(a) < 0) return;
          if (!envelopeScheduled) applyEnvelope();
          if (a.currentTime >= endTime) {
            try { a.pause(); } catch (_) {}
            finishOrRepeat();
          }
        });
        a.addEventListener('ended', finishOrRepeat);
        var unregister = registerMixerSound(release, function () { return a; }, function () {
          if (!envelope.length || envelopeScheduled) applyMixerVolume(a, 1);
          else applyEnvelope();
        });
        var unroute = envelopeChannel && envelopeChannel._sourceNode ? null : routeMixerMedia(a);
        a.__swoofStopTimelineSound = release;
        active.push(a);
        startPlayback();
        return a;
      } catch (_) {
        return null;
      }
    }

    return { playSound: playTimelineSound, stopSound: stopTimelineSound, stopAll: stopAllTimelineSounds };
  }

  var rootTimelineAudio = createTimelineAudio(function () { return global.__swoof; });

  global.__swoof_swflib = {
    version: 2,
    qualifiedAvm2BuiltinName: function (type) { return qualifiedBuiltinNames.get(type); },
    bitmapDataFromImage: bitmapDataFromImage,
    registerAvm1BitmapSource: function (clip, draw) { avm1BitmapSources.set(clip, draw); },
    builtins: builtins,
    packages: asPackages,
    setAvm2DefinitionLookup: function (lookup) { avm2DefinitionLookup = lookup; },
    setLinkedBinaryData: function (entries) { linkedBinaryData = new Map(entries); },
    registerEmbeddedSwf: registerEmbeddedSwf,
    registerCompanionSwf: registerCompanionSwf,
    createMovieFontLookup: createMovieFontLookup,
    createMovieTextBlock: createMovieTextBlock,
    createMovieTextField: createMovieTextField,
    flashDeviceFontAlias: flashDeviceFontAlias,
    applyCsmTextSettings: applyCsmTextSettings,
    bindTextFieldSize: bindTextFieldSize,
    bindAvm1TextFieldSize: bindTextFieldSize,
    bindAvm1TextFieldScroll: bindAvm1TextFieldScroll,
    bindAvm1TextFieldFormat: bindAvm1TextFieldFormat,
    broadcastAvm1TextField: broadcastAvm1TextField,
    commitAvm1TextFieldScroll: commitAvm1TextFieldScroll,
    Avm1LocalConnection: Avm1LocalConnection,
    createMovieLoader: createMovieLoader,
    registerCompiledSwf: registerCompiledSwf,
    stage: stageSingleton,
    registerIndexedAuthoredChildren: function (container, materialize) {
      if (container instanceof DisplayObjectContainer) indexedAuthoredChildren.set(container, materialize);
    },
    dispatchPendingStageRender: dispatchPendingStageRender,
    allowStageMouseFocusChange: allowStageMouseFocusChange,
    enterFrameBeacon: enterFrameBeacon,
    setCanvasHoverRouting: function (isAuthoredTarget) { canvasAuthoredTarget = isAuthoredTarget; },
    hasStagePrimaryDispatch: function (event) { return stagePrimaryDispatches.has(event); },
    primaryClickType: primaryClickType,
    cancelPrimaryClickSequence: function (target) {
      if (lastPrimaryClick?.button === target) lastPrimaryClick = null;
    },
    setCanvasTouchRouting: function (pick) { canvasAuthoredTouchPick = pick; },
    setCanvasTimelineOrder: function (compare) { canvasTimelineOrder = compare; },
    canvasPointerTargetAt: canvasProgrammaticPointerAt,
    canvasWheelTextAt: canvasWheelTextAt,
    timelineAuthoredAbove: timelineAuthoredAbove,
    mapsPointerToMouse: mapsPointerToMouse,
    normalizeFlashWheelDelta: normalizeFlashWheelDelta,
    openContextMenu: openContextMenu,
    pointerPassesDisplayMasks: pointerPassesDisplayMasks,
    pointerHitsLinkedChildArtwork: pointerHitsLinkedChildArtwork,
    pointerMaskContains: pointerMaskContains,
    isDisplayMask: function (node) { return displayMaskOwners.has(node); },
    assignedDisplayMask: function (node) { return displayMasks.get(node); },
    registerAuthoredMaskSource: function (node, source) { authoredMaskSources.set(node, source); },
    registerAuthoredSpriteSizing: registerAuthoredSpriteSizing,
    paintStageMask: paintStageMask,
    bitmapStencilHasPixel: bitmapStencilHasPixel,
    setCanvasHoveredButton: function (button, cursorTarget, legacyControl) {
      _hoveredButton = button;
      setMouseCursorTarget(cursorTarget === undefined ? button : cursorTarget, legacyControl);
    },
    focusCanvasPointerTarget: focusCanvasPointerTarget,
    setMovieClipButtonState: setMovieClipButtonState,
    renderDisplayTree: renderDisplayTree,
    renderTimelineStage: renderTimelineStage,
    authoredTextBounds: authoredTextBounds,
    authoredTextFormatNumber: authoredTextFormatNumber,
    paintAuthoredText: paintAuthoredText,
    commitAvm1CanvasTextViewport: commitAvm1CanvasTextViewport,
    scrollCanvasText: scrollCanvasText,
    htmlTextToPlainText: htmlTextToPlainText,
    applyDisplayEffects: applyDisplayEffects,
    rasterBounds: rasterBounds,
    paintOpaqueBackground: paintOpaqueBackground,
    canCacheEffectRaster: canCacheEffectRaster,
    effectRasterCache: effectRasterCache,
    hitTestTextLink: topmostTextLinkAt,
    activateTextLink: activateTextLink,
    dispatchOffstageFrameConstructed: function (target) {
      if (hasDirectFrameListener(target, Event.FRAME_CONSTRUCTED)) dispatchDirectFrameEvent(target, Event.FRAME_CONSTRUCTED);
    },
    /** Dispatch frame pulse for Animator* / enterFrameBeacon / stage listeners. */
    pulseFrameEvents: function () {
      var registered = Array.from(enterFrameReceivers);
      var notified = new Set();
      function enterFrame(node) {
        if (notified.has(node)) return;
        notified.add(node);
        dispatchDirectFrameEvent(node, Event.ENTER_FRAME);
      }
      function pulse(node) {
        if (!node || typeof node.dispatchEvent !== 'function') return;
        if (hasDirectFrameListener(node, Event.ENTER_FRAME)) enterFrame(node);
        try {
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
      for (var receiver of registered) {
        if (!enterFrameReceivers.has(receiver)) continue;
        var target = weakFrameReceivers ? receiver.deref() : receiver;
        if (!target) enterFrameReceivers.delete(receiver);
        else if (!hasDirectFrameListener(target, Event.ENTER_FRAME)) unregisterEnterFrameReceiver(target);
        else enterFrame(target);
      }
    },
    createTimelineAudio: createTimelineAudio,
    createMovieSoundScope: createMovieSoundScope,
    createMovieTimers: createMovieTimers,
    registerMixerSound: registerMixerSound,
    routeMixerMedia: routeMixerMedia,
    playSound: rootTimelineAudio.playSound,
    stopSound: rootTimelineAudio.stopSound,
  };
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
