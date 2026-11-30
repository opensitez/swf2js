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

