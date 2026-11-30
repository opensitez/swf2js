export class ColorTransform {
  constructor(rm, gm, bm, am, ro, go, bo, ao) {
    this.redMultiplier = rm == null ? 1 : rm;
    this.greenMultiplier = gm == null ? 1 : gm;
    this.blueMultiplier = bm == null ? 1 : bm;
    this.alphaMultiplier = am == null ? 1 : am;
    this.redOffset = ro == null ? 0 : ro;
    this.greenOffset = go == null ? 0 : go;
    this.blueOffset = bo == null ? 0 : bo;
    this.alphaOffset = ao == null ? 0 : ao;
  }

  get color() {
    return ((this.redOffset << 16) | (this.greenOffset << 8) | this.blueOffset) >>> 0;
  }

  set color(value) {
    var rgb = value >>> 0;
    this.redOffset = rgb >>> 16 & 255;
    this.greenOffset = rgb >>> 8 & 255;
    this.blueOffset = rgb & 255;
    this.redMultiplier = this.greenMultiplier = this.blueMultiplier = 0;
  }

  concat(second) {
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
  }
}

export function copyColorTransform(value) {
  return new ColorTransform(value.redMultiplier, value.greenMultiplier, value.blueMultiplier,
    value.alphaMultiplier, value.redOffset, value.greenOffset, value.blueOffset, value.alphaOffset);
}

export class Matrix {
  constructor(a, b, c, d, tx, ty) {
    this._a = a == null ? 1 : +a;
    this._b = b == null ? 0 : +b;
    this._c = c == null ? 0 : +c;
    this._d = d == null ? 1 : +d;
    this._tx = tx == null ? 0 : +tx;
    this._ty = ty == null ? 0 : +ty;
    this._changeListener = null;
  }

  identity() {
    this.a = 1; this.b = 0; this.c = 0; this.d = 1; this.tx = 0; this.ty = 0;
    return this;
  }

  clone() {
    return new Matrix(this.a, this.b, this.c, this.d, this.tx, this.ty);
  }

  copyFrom(m) {
    if (!m) return this;
    this.a = m.a; this.b = m.b; this.c = m.c; this.d = m.d; this.tx = m.tx; this.ty = m.ty;
    return this;
  }

  concat(m) {
    if (!m) return this;
    var a = this.a * m.a + this.b * m.c;
    var b = this.a * m.b + this.b * m.d;
    var c = this.c * m.a + this.d * m.c;
    var d = this.c * m.b + this.d * m.d;
    var tx = this.tx * m.a + this.ty * m.c + m.tx;
    var ty = this.tx * m.b + this.ty * m.d + m.ty;
    this.a = a; this.b = b; this.c = c; this.d = d; this.tx = tx; this.ty = ty;
    return this;
  }

  translate(x, y) {
    this.tx += +x || 0;
    this.ty += +y || 0;
    return this;
  }

  scale(sx, sy) {
    sx = sx == null ? 1 : +sx;
    sy = sy == null ? sx : +sy;
    this.a *= sx; this.b *= sy; this.c *= sx; this.d *= sy;
    this.tx *= sx; this.ty *= sy;
    return this;
  }

  rotate(angle) {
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
  }

  invert() {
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
  }

  transformPoint(p) {
    p = p || new Point();
    return new Point(this.a * p.x + this.c * p.y + this.tx, this.b * p.x + this.d * p.y + this.ty);
  }

  deltaTransformPoint(p) {
    p = p || new Point();
    return new Point(this.a * p.x + this.c * p.y, this.b * p.x + this.d * p.y);
  }

  createBox(scaleX, scaleY, rotation, tx, ty) {
    this.identity();
    if (rotation) this.rotate(rotation);
    this.scale(scaleX == null ? 1 : scaleX, scaleY == null ? 1 : scaleY);
    this.translate(tx || 0, ty || 0);
    return this;
  }

  createGradientBox(width, height, rotation, tx, ty) {
    this.createBox((width || 0) / 1638.4, (height || 0) / 1638.4, rotation || 0,
      (tx || 0) + (width || 0) / 2, (ty || 0) + (height || 0) / 2);
    return this;
  }
}

export function matrixField(name) {
  return {
    enumerable: true, configurable: true,
    get: function () { return this['_' + name]; },
    set: function (value) {
      this['_' + name] = +value || 0;
      if (this._changeListener) this._changeListener(name);
    },
  };
}
// Keep these enumerable. Class accessors are not, and for-in walks them.
Object.defineProperties(Matrix.prototype, {
  a: matrixField('a'), b: matrixField('b'), c: matrixField('c'),
  d: matrixField('d'), tx: matrixField('tx'), ty: matrixField('ty'),
});

export class Point {
  constructor(x, y) {
    this.x = +x || 0;
    this.y = +y || 0;
  }

  get length() {
    return Math.sqrt(this.x * this.x + this.y * this.y);
  }

  clone() { return new Point(this.x, this.y); }
  setTo(x, y) { this.x = +x || 0; this.y = +y || 0; return this; }
  offset(dx, dy) { this.x += +dx || 0; this.y += +dy || 0; return this; }
  equals(p) { return !!p && this.x === p.x && this.y === p.y; }
  add(p) { return new Point(this.x + ((p && p.x) || 0), this.y + ((p && p.y) || 0)); }
  subtract(p) { return new Point(this.x - ((p && p.x) || 0), this.y - ((p && p.y) || 0)); }

  normalize(thickness) {
    var len = this.length;
    if (len) {
      thickness = thickness == null ? 1 : +thickness;
      this.x = (this.x / len) * thickness;
      this.y = (this.y / len) * thickness;
    }
    return this;
  }

  static distance(a, b) {
    var dx = ((a && a.x) || 0) - ((b && b.x) || 0);
    var dy = ((a && a.y) || 0) - ((b && b.y) || 0);
    return Math.sqrt(dx * dx + dy * dy);
  }

  static interpolate(a, b, f) {
    f = +f || 0;
    return new Point(((a && a.x) || 0) + ((((b && b.x) || 0) - ((a && a.x) || 0)) * f),
      ((a && a.y) || 0) + ((((b && b.y) || 0) - ((a && a.y) || 0)) * f));
  }

  static polar(len, angle) {
    return new Point((+len || 0) * Math.cos(+angle || 0), (+len || 0) * Math.sin(+angle || 0));
  }
}

export class Rectangle {
  constructor(x, y, w, h) {
    this.x = +x || 0; this.y = +y || 0; this.width = +w || 0; this.height = +h || 0;
  }

  get left() { return this.x; }
  set left(v) { this.width += this.x - v; this.x = v; }
  get top() { return this.y; }
  set top(v) { this.height += this.y - v; this.y = v; }
  get right() { return this.x + this.width; }
  set right(v) { this.width = v - this.x; }
  get bottom() { return this.y + this.height; }
  set bottom(v) { this.height = v - this.y; }
  get topLeft() { return new Point(this.x, this.y); }
  set topLeft(p) { if (p) { this.x = p.x; this.y = p.y; } }
  get bottomRight() { return new Point(this.right, this.bottom); }
  set bottomRight(p) { if (p) { this.right = p.x; this.bottom = p.y; } }
  get size() { return new Point(this.width, this.height); }
  set size(p) { if (p) { this.width = p.x; this.height = p.y; } }

  clone() {
    return new Rectangle(this.x, this.y, this.width, this.height);
  }

  setTo(x, y, w, h) {
    this.x = +x || 0; this.y = +y || 0; this.width = +w || 0; this.height = +h || 0;
    return this;
  }

  copyFrom(r) {
    if (!r) return this;
    return this.setTo(r.x, r.y, r.width, r.height);
  }

  contains(x, y) {
    return x >= this.x && y >= this.y && x < this.x + this.width && y < this.y + this.height;
  }

  containsPoint(p) {
    return !!p && this.contains(p.x, p.y);
  }

  containsRect(r) {
    return !!r && r.x >= this.x && r.y >= this.y &&
      r.x + r.width <= this.x + this.width && r.y + r.height <= this.y + this.height;
  }

  isEmpty() {
    return this.width <= 0 || this.height <= 0;
  }

  offset(dx, dy) {
    this.x += +dx || 0; this.y += +dy || 0;
    return this;
  }

  offsetPoint(p) {
    if (p) this.offset(p.x, p.y);
    return this;
  }

  inflate(dx, dy) {
    this.x -= +dx || 0; this.width += 2 * (+dx || 0);
    this.y -= +dy || 0; this.height += 2 * (+dy || 0);
    return this;
  }

  union(r) {
    if (!r || r.isEmpty()) return this.clone();
    if (this.isEmpty()) return r.clone();
    var x = Math.min(this.x, r.x);
    var y = Math.min(this.y, r.y);
    return new Rectangle(x, y,
      Math.max(this.right, r.x + r.width) - x,
      Math.max(this.bottom, r.y + r.height) - y);
  }

  intersection(r) {
    if (!r) return new Rectangle();
    var x = Math.max(this.x, r.x);
    var y = Math.max(this.y, r.y);
    var w = Math.min(this.right, r.x + r.width) - x;
    var h = Math.min(this.bottom, r.y + r.height) - y;
    if (w <= 0 || h <= 0) return new Rectangle();
    return new Rectangle(x, y, w, h);
  }

  intersects(r) {
    return !this.intersection(r).isEmpty();
  }
}

/**
 * AS3 `Vector.<Object>` — Array subclass with fixed-length + type tags.
 * Callable without `new` (Flash cast / construction style).
 */
class VectorBase extends Array {
  constructor(length = 0, fixed = false) {
    const count = length == null ? 0 : Number(length) | 0;
    if (count < 0) throw new RangeError('Vector length must not be negative');
    super(count);
    this.fixed = !!fixed;
    Object.defineProperty(this, '__swoofVectorType', {
      value: 'Object', writable: true, configurable: true, enumerable: false,
    });
    Object.defineProperty(this, '__swoofVectorTypeName', {
      value: 'Object', writable: true, configurable: true, enumerable: false,
    });
  }
}
Object.defineProperty(VectorBase, '__swoofVector', { value: true });

export const Vector = new Proxy(VectorBase, {
  apply(_target, _thisArg, args) {
    return Reflect.construct(VectorBase, args);
  },
  construct(_target, args) {
    return Reflect.construct(VectorBase, args);
  },
  get(target, prop, receiver) {
    if (prop === 'prototype') return VectorBase.prototype;
    return Reflect.get(target, prop, receiver);
  },
});

export class Vector3D {
  constructor(x, y, z, w) {
    this.x = +x || 0; this.y = +y || 0; this.z = +z || 0; this.w = w == null ? 0 : +w;
  }

  get length() {
    return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z);
  }

  get lengthSquared() {
    return this.x * this.x + this.y * this.y + this.z * this.z;
  }

  clone() { return new Vector3D(this.x, this.y, this.z, this.w); }

  setTo(x, y, z) {
    this.x = +x || 0; this.y = +y || 0; this.z = +z || 0;
    return this;
  }

  copyFrom(source) {
    if (source) { this.x = source.x; this.y = source.y; this.z = source.z; this.w = source.w; }
  }

  add(v) {
    return new Vector3D(this.x + v.x, this.y + v.y, this.z + v.z);
  }

  subtract(v) {
    return new Vector3D(this.x - v.x, this.y - v.y, this.z - v.z);
  }

  normalize() {
    var len = this.length;
    if (len) { this.x /= len; this.y /= len; this.z /= len; }
    return len;
  }

  scaleBy(s) {
    s = +s || 0;
    this.x *= s; this.y *= s; this.z *= s;
    return this;
  }

  incrementBy(v) {
    if (v) { this.x += v.x; this.y += v.y; this.z += v.z; }
    return this;
  }

  decrementBy(v) {
    if (v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; }
    return this;
  }

  dotProduct(v) {
    return v ? this.x * v.x + this.y * v.y + this.z * v.z : 0;
  }

  crossProduct(v) {
    v = v || new Vector3D();
    return new Vector3D(
      this.y * v.z - this.z * v.y,
      this.z * v.x - this.x * v.z,
      this.x * v.y - this.y * v.x
    );
  }

  negate() {
    this.x = -this.x; this.y = -this.y; this.z = -this.z;
  }

  project() {
    this.x /= this.w; this.y /= this.w; this.z /= this.w;
  }

  equals(v, allFour) {
    return !!v && this.x === v.x && this.y === v.y && this.z === v.z && (!allFour || this.w === v.w);
  }

  nearEquals(v, tolerance, allFour) {
    if (!v) return false;
    tolerance = Math.abs(+tolerance || 0);
    return Math.abs(this.x - v.x) < tolerance && Math.abs(this.y - v.y) < tolerance &&
      Math.abs(this.z - v.z) < tolerance && (!allFour || Math.abs(this.w - v.w) < tolerance);
  }

  toString() {
    return 'Vector3D(' + this.x + ', ' + this.y + ', ' + this.z + ', ' + this.w + ')';
  }

  static angleBetween(a, b) {
    if (!a || !b) return NaN;
    var denominator = a.length * b.length;
    if (!denominator) return NaN;
    return Math.acos(Math.max(-1, Math.min(1, a.dotProduct(b) / denominator)));
  }

  static distance(a, b) {
    var dx = ((a && a.x) || 0) - ((b && b.x) || 0);
    var dy = ((a && a.y) || 0) - ((b && b.y) || 0);
    var dz = ((a && a.z) || 0) - ((b && b.z) || 0);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
}
Vector3D.X_AXIS = new Vector3D(1, 0, 0);
Vector3D.Y_AXIS = new Vector3D(0, 1, 0);
Vector3D.Z_AXIS = new Vector3D(0, 0, 1);

export function _mat4Mul(a, b) {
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

export function matrix3DRotation(degrees, axis, pivot) {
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

export function matrix3DDeterminant(rawData) {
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

export function matrix3DQuaternion(r00, r10, r20, r01, r11, r21, r02, r12, r22) {
  // Extract a normalized quaternion using the largest stable diagonal branch.
  var qw, qx, qy, qz, trace = r00+r11+r22, s;
  if (trace > 0) { s=Math.sqrt(trace+1)*2; qw=0.25*s; qx=(r21-r12)/s; qy=(r02-r20)/s; qz=(r10-r01)/s; }
  else if (r00 > r11 && r00 > r22) { s=Math.sqrt(1+r00-r11-r22)*2; qw=(r21-r12)/s; qx=0.25*s; qy=(r01+r10)/s; qz=(r02+r20)/s; }
  else if (r11 > r22) { s=Math.sqrt(1+r11-r00-r22)*2; qw=(r02-r20)/s; qx=(r01+r10)/s; qy=0.25*s; qz=(r12+r21)/s; }
  else { s=Math.sqrt(1+r22-r00-r11)*2; qw=(r10-r01)/s; qx=(r02+r20)/s; qy=(r12+r21)/s; qz=0.25*s; }
  var length = Math.hypot(qx, qy, qz, qw);
  return length ? new Vector3D(qx / length, qy / length, qz / length, qw / length) : new Vector3D(0, 0, 0, 1);
}

export function matrix3DSlerp(a, b, percent) {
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

export function matrix3DInterpolateInto(output, from, to, percent) {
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

export class Matrix3D {
  constructor(v) {
    this.rawData = v && v.length === 16 ? v.slice() : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }

  clone() { return new Matrix3D(this.rawData.slice()); }

  identity() {
    this.rawData = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    return this;
  }

  append(m) {
    if (m && m.rawData) this.rawData = _mat4Mul(m.rawData, this.rawData);
    return this;
  }

  prepend(m) {
    if (m && m.rawData) this.rawData = _mat4Mul(this.rawData, m.rawData);
    return this;
  }

  appendTranslation(x, y, z) {
    return this.append(new Matrix3D([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, +x || 0, +y || 0, +z || 0, 1]));
  }

  prependTranslation(x, y, z) {
    return this.prepend(new Matrix3D([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, +x || 0, +y || 0, +z || 0, 1]));
  }

  appendScale(x, y, z) {
    return this.append(new Matrix3D([+x || 0, 0, 0, 0, 0, +y || 0, 0, 0, 0, 0, +z || 0, 0, 0, 0, 0, 1]));
  }

  prependScale(x, y, z) {
    return this.prepend(new Matrix3D([+x || 0, 0, 0, 0, 0, +y || 0, 0, 0, 0, 0, +z || 0, 0, 0, 0, 0, 1]));
  }

  appendRotation(degrees, axis, pivotPoint) {
    return this.append(matrix3DRotation(degrees, axis, pivotPoint));
  }

  prependRotation(degrees, axis, pivotPoint) {
    return this.prepend(matrix3DRotation(degrees, axis, pivotPoint));
  }

  copyFrom(m) {
    if (m && m.rawData) this.rawData = m.rawData.slice();
    return this;
  }

  copyRawDataFrom(v) {
    if (v && v.length) {
      for (var i = 0; i < 16; i++) this.rawData[i] = +v[i] || 0;
    }
    return this;
  }

  copyRawDataTo(v) {
    if (!v) return;
    for (var i = 0; i < 16; i++) v[i] = this.rawData[i];
  }

  transpose() {
    var d = this.rawData, transposed = new Array(16);
    for (var row = 0; row < 4; row++) for (var col = 0; col < 4; col++) transposed[col * 4 + row] = d[row * 4 + col];
    this.rawData = transposed;
  }

  invert() {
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
  }

  transformVector(v) {
    var d = this.rawData, x = +(v && v.x) || 0, y = +(v && v.y) || 0;
    var z = +(v && v.z) || 0, w = 1;
    return new Vector3D(d[0]*x+d[4]*y+d[8]*z+d[12]*w,
      d[1]*x+d[5]*y+d[9]*z+d[13]*w,
      d[2]*x+d[6]*y+d[10]*z+d[14]*w,
      d[3]*x+d[7]*y+d[11]*z+d[15]*w);
  }

  transformVectors(vin, vout) {
    if (!vin || !vout || typeof vin.length !== 'number' || typeof vout.length !== 'number') return;
    var d = this.rawData, length = vin.length - (vin.length % 3);
    for (var i = 0; i < length; i += 3) {
      var x = +vin[i] || 0, y = +vin[i + 1] || 0, z = +vin[i + 2] || 0;
      vout[i] = d[0]*x+d[4]*y+d[8]*z+d[12];
      vout[i + 1] = d[1]*x+d[5]*y+d[9]*z+d[13];
      vout[i + 2] = d[2]*x+d[6]*y+d[10]*z+d[14];
    }
  }

  decompose(orientationStyle) {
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
  }

  recompose(components, orientationStyle) {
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
  }

  interpolateTo(toMat, percent) {
    if (toMat == null) throw new TypeError('Error #2007: Parameter toMat must be non-null.');
    matrix3DInterpolateInto(this, this, toMat, percent);
  }

  static interpolate(thisMat, toMat, percent) {
    if (thisMat == null) throw new TypeError('Error #2007: Parameter fromMat must be non-null.');
    if (toMat == null) throw new TypeError('Error #2007: Parameter toMat must be non-null.');
    var output = thisMat.clone();
    matrix3DInterpolateInto(output, thisMat, toMat, percent);
    return output;
  }
}
Object.defineProperty(Matrix3D.prototype, 'determinant', {
  enumerable: true,
  get: function () { return matrix3DDeterminant(this.rawData); },
});
Object.defineProperty(Matrix3D.prototype, 'position', {
  enumerable: true, configurable: true,
  get: function () { return new Vector3D(this.rawData[12], this.rawData[13], this.rawData[14]); },
  set: function (v) { if (v) { this.rawData[12]=+v.x||0; this.rawData[13]=+v.y||0; this.rawData[14]=+v.z||0; } },
});
