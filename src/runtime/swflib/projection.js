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
