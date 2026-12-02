import { displayObjectMatrix, localDisplayBounds, rectangleFromPoints } from './display.js';
import { Matrix, Point, Rectangle } from './geom.js';

export function matrix3DProjectPoint(matrix3D, projection, x, y, depth = 0) {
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

export function matrix3DProjectionDenominator(matrix3D, projection, x, y, depth = 0) {
  var data = matrix3D && matrix3D.rawData;
  var focal = projection && +projection.focalLength;
  if (!data || data.length < 16 || !(focal > 0)) return null;
  var z = (+data[2] || 0) * x + (+data[6] || 0) * y + (+data[14] || 0);
  var w = (+data[3] || 0) * x + (+data[7] || 0) * y + (data[15] == null ? 1 : (+data[15] || 0));
  return focal * w + z + (depth ? (focal * (+data[11] || 0) + (+data[10] || 0)) * depth : 0);
}

export function matrix3DNearPlane(projection) {
  return Math.max(0.01, (+projection.focalLength || 0) * 0.001);
}

export function displayMatrix3DInfo(object) {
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

export function projectionInParentSpace(projection, owner, object) {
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

export function matrix3DProjectedPolygon(object, bounds) {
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

export function matrix3DProjectedBounds(object) {
  if (!displayMatrix3DInfo(object)) return null;
  var polygon = matrix3DProjectedPolygon(object, localDisplayBounds(object));
  if (!polygon || !polygon.length) return new Rectangle(0, 0, 0, 0);
  return rectangleFromPoints(polygon);
}

export function matrix3DUnprojectPoint(object, x, y) {
  var info = displayMatrix3DInfo(object);
  if (!info) return null;
  if (object.parent && object.parent.globalToLocal) {
    var parentPoint = object.parent.globalToLocal(new Point(x, y));
    x = parentPoint.x; y = parentPoint.y;
  }
  return matrix3DUnprojectInParent(info, x, y, true);
}

export function matrix3DUnprojectInParent(info, x, y, requireVisible) {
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

export function maskAncestorMatrix(parent) {
  var matrix = new Matrix();
  for (var current = parent; current; current = current.parent) {
    if (displayMatrix3DInfo(current)) return null;
    matrix.concat(displayObjectMatrix(current));
  }
  return matrix;
}
