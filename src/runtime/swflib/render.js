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

