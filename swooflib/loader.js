import { allowMovieRequest, movieNetworkActive, needsMovieAssetCors } from './movie-network.js';
import { Bitmap, BitmapData } from './bitmap.js';
import { ByteArray, decodeBase64Bytes } from './bytearray.js';
import { compiledSwfByteArrays, compiledSwfEntries } from './compiled-swf.js';
export { compiledSwfEntries, compiledSwfByteArrays };
import { DisplayObject, DisplayObjectContainer, InteractiveObject, authoredSpriteDimension, buttonArtworkBounds, displayBoundsInTarget, displayObjectMatrix, mapBounds, pointPassesScrollRects } from './display.js';
import { Event, EventDispatcher, IOErrorEvent, ProgressEvent, unregisterEnterFrameReceiver } from './events.js';
import { Point, Rectangle } from './geom.js';
import { Sprite } from './graphics.js';
import { global } from './host.js';
import { simpleButtonState } from './input.js';
import { cursorFlag } from './cursor-flag.js';
import { stageSingleton } from './stage.js';
import { ApplicationDomain, Security } from './system.js';

class LoaderInfo extends EventDispatcher {
  constructor() {
    super();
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

  _configureRootLoad(metadata) {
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
  }

  _completeRootLoad(content) {
    if (this._rootLoadComplete) return;
    this._rootLoadComplete = true;
    this.content = content || null;
    this.bytesLoaded = this.bytesTotal;
    this.dispatchEvent(new ProgressEvent(ProgressEvent.PROGRESS, false, false, this.bytesLoaded, this.bytesTotal));
    this.dispatchEvent(new Event(Event.INIT));
    this.dispatchEvent(new Event(Event.COMPLETE));
  }
}
const LoaderInfoExport = new Proxy(LoaderInfo, {
  apply(_target, _this, args) {
    var value = args[0];
    if (value == null || value instanceof LoaderInfo) return value == null ? null : value;
    throw new TypeError('Cannot coerce value to LoaderInfo');
  },
});
export { LoaderInfoExport as LoaderInfo };

export var embeddedSwfs = new Map();
export var companionSwfs = new Map();

export function isSwfBytes(bytes) {
  return bytes && bytes.length >= 8 &&
    (bytes[0] === 0x46 || bytes[0] === 0x43 || bytes[0] === 0x5a) &&
    bytes[1] === 0x57 && bytes[2] === 0x53;
}

export function embeddedSwfEntry(bytes) {
  var candidates = embeddedSwfs.get(bytes.length) || [];
  return candidates.find(function (entry) {
    return entry.getBytes().every(function (value, index) { return bytes[index] === value; });
  });
}

export function addEmbeddedSwfEntry(entry) {
  var candidates = embeddedSwfs.get(entry.length);
  if (!candidates) embeddedSwfs.set(entry.length, candidates = []);
  candidates.push(entry);
  return entry;
}

export function registerCompiledSwf(base64, length, version, factory) {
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

export function registerEmbeddedSwf(bytes, factory) {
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

export function companionBaseUrl() {
  return (global.location && global.location.href) || (global.document && global.document.baseURI) || 'http://localhost/swoof.swf';
}

export function companionUrlKey(url) {
  var key = new URL(url.href);
  key.hash = key.search = '';
  // Canonicalize percent escapes without turning encoded path separators into slashes.
  key.pathname = key.pathname.split('/').map(function (part) {
    return encodeURIComponent(decodeURIComponent(part));
  }).join('/');
  return key.href;
}

export function registerCompanionSwf(path, entry) {
  var url = new URL(path, companionBaseUrl());
  companionSwfs.set(companionUrlKey(url), entry);
}

export function paintUnavailableCompanion(ctx, canvas, progress) {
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

export var unavailableCompanionSwf = {
  length: 0,
  version: 8,
  factory: function (environment) {
    var canvas = global.document.createElement('canvas');
    canvas.width = 28;
    canvas.height = 20;
    var ctx = movieNetworkActive() ? null : canvas.getContext('2d');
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

export function stopLoadedMovie(content) {
  if (!content) return;
  if (content instanceof Loader) content.close();
  if (content._listeners) delete content._listeners[Event.ENTER_FRAME];
  unregisterEnterFrameReceiver(content);
  if (typeof content._swoofStopMovieTimers === 'function') content._swoofStopMovieTimers();
  if (typeof content._swoofStopTimelineAudio === 'function') content._swoofStopTimelineAudio();
  var children = content._children ? content._children.slice() : [];
  for (var i = 0; i < children.length; i++) stopLoadedMovie(children[i]);
}

export class Loader extends DisplayObjectContainer {
  constructor() {
    super();
    this.content = null;
    this.contentLoaderInfo = new LoaderInfo();
    this.contentLoaderInfo.loader = this;
    this._loadGeneration = 0;
  }

  load(request, context) {
  var self = this;
  var info = this.contentLoaderInfo;
  this.close();
  var generation = this._loadGeneration;
  var requestedUrl = String(request && request.url || '');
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
    if (!entry) allowMovieRequest(resolvedUrl.href, 'unmapped SWF');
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
  if (info.url && !allowMovieRequest(info.url, 'image')) {
    Promise.resolve().then(function () {
      if (self._loadGeneration !== generation) return;
      self._clearContent();
      if (self._loadGeneration !== generation) return;
      info.contentType = 'image/png';
      info.bytesLoaded = info.bytesTotal = 0;
      info.width = info.height = 1;
      info.applicationDomain = null;
      self._attachLoadedContent(new Bitmap(new BitmapData(1, 1, true, 0)), generation);
    });
    return;
  }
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
  }

  loadBytes(bytes, context) {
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
  }

  _loadError(message, generation) {
  if (this._loadGeneration !== generation) return;
  try { this.contentLoaderInfo.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, message)); } catch (_) {}
  }

  _loadEmbeddedSwf(entry, length, version, context, generation, url, missingMessage) {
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
  }

  _loadImage(url, objectURL, errorMessage, generation) {
  var image = new Image(), self = this;
  if (needsMovieAssetCors(url)) image.crossOrigin = 'anonymous';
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
  }

  _finishImageLoad(image, generation) {
    var bitmapData = bitmapDataFromImage(image);
    this._clearContent();
    if (this._loadGeneration !== generation) return;
    this.contentLoaderInfo.applicationDomain = null;
    this._attachLoadedContent(new Bitmap(bitmapData), generation);
  }

  _attachLoadedContent(content, generation) {
    content.loaderInfo = this.contentLoaderInfo;
    this.content = this.contentLoaderInfo.content = content;
    this.addChild(content);
    if (this._loadGeneration !== generation) return;
    try { this.contentLoaderInfo.dispatchEvent(new Event(Event.INIT)); } catch (_) {}
    if (this._loadGeneration !== generation) return;
    try { this.contentLoaderInfo.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
    if (this._loadGeneration !== generation) return;
    try { this.dispatchEvent(new Event(Event.COMPLETE)); } catch (_) {}
  }

  _clearContent() {
    this.content = null;
    this.contentLoaderInfo.content = null;
    var children = this._children.slice();
    for (var i = children.length - 1; i >= 0; i--) this.removeChild(children[i]);
  }

  unload() {
    this.close();
    this._clearContent();
  }

  unloadAndStop(gc) {
    var content = this.content;
    var generation = this._loadGeneration;
    stopLoadedMovie(content);
    if (content && content.stop) { try { content.stop(); } catch (_) {} }
    if (this._loadGeneration === generation) this.unload();
  }

  _clearPendingImage() {
    if (this._pendingImage) { this._pendingImage.onload = this._pendingImage.onerror = null; this._pendingImage = null; }
    if (this._pendingImageURL) {
      URL.revokeObjectURL(this._pendingImageURL);
      this._pendingImageURL = null;
    }
  }

  close() {
    this._loadGeneration++;
    this._clearPendingImage();
    this._stopPendingEmbeddedMovie();
  }

  _stopPendingEmbeddedMovie() {
    var stop = this._pendingEmbeddedStop;
    this._pendingEmbeddedStop = null;
    if (stop) stop();
  }
}
export var movieLoaderOwners = new WeakMap();
export function createMovieLoader(info, applicationDomain) {
  // A LoaderInfo belongs to the loading Loader and can describe a different
  // movie later. Keep the original origin and domain for the authored class.
  var owner = { url: info.url || info.loaderURL, applicationDomain: applicationDomain };
  class MovieLoader extends Loader {
    constructor() {
      super();
      movieLoaderOwners.set(this, owner);
    }
  }
  Object.defineProperty(MovieLoader, Symbol.hasInstance, { value: function (value) {
    return Function.prototype[Symbol.hasInstance].call(this === MovieLoader ? Loader : this, value);
  } });
  MovieLoader.__swoofQualifiedName = 'flash.display.Loader';
  return MovieLoader;
}
export function loaderOwnerInfo(loader) {
  var scoped = movieLoaderOwners.get(loader);
  if (scoped) return scoped;
  var root = loader.root;
  return root && root.loaderInfo;
}
export function bitmapDataFromImage(image) {
  var bitmapData = Object.create(BitmapData.prototype);
  bitmapData.width = image.naturalWidth || image.width || 0;
  bitmapData.height = image.naturalHeight || image.height || 0;
  bitmapData.transparent = true;
  bitmapData.rect = new Rectangle(0, 0, bitmapData.width, bitmapData.height);
  bitmapData._canvas = null; bitmapData._ctx = null; bitmapData._img = image;
  return bitmapData;
}

export class FrameLabel extends EventDispatcher {
  constructor(name, frame) {
    super();
    Object.defineProperties(this, {
      name: { value: name == null ? null : String(name), enumerable: true },
      frame: { value: frame | 0, enumerable: true },
    });
  }
}

export class Scene extends EventDispatcher {
  constructor(name, labels, numFrames, offset) {
    super();
    Object.defineProperties(this, {
      name: { value: name == null ? null : String(name), enumerable: true },
      labels: { value: labels || [], enumerable: true },
      numFrames: { value: numFrames | 0, enumerable: true },
      offset: { value: offset | 0 },
    });
  }
}

function readOnlyTimelineProperty(name, read) {
  Object.defineProperty(MovieClip.prototype, name, {
    get: function () { return read(this); },
    set: function () {
      throw new ReferenceError('Error #1074: Illegal write to read-only property ' + name + ' on ' + this);
    },
    enumerable: true,
    configurable: true,
  });
}

class MovieClip extends Sprite {
  constructor() {
    super();
    this.currentFrame = 1;
    this.totalFrames = 1;
    this.framesLoaded = 1;
    this.currentLabel = null;
    this._swoofCurrentLabels = [];
    this._swoofScenes = [new Scene('Scene 1', [], 1, 0)];
    this._swoofCurrentScene = this._swoofScenes[0];
    this.enabled = true;
    this.trackAsMenu = false;
    this._playing = true;
  }

  play() {
    this._playing = true;
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline(this);
      if (tl && tl.play) tl.play();
    } else if (this._swoofLocalTimeline) this._swoofLocalTimeline.play();
  }

  stop() {
    this._playing = false;
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline(this);
      if (tl && tl.stop) tl.stop();
    } else if (this._swoofLocalTimeline) this._swoofLocalTimeline.stop();
  }

  gotoAndPlay(f, scene, sceneBias) {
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
  }

  gotoAndStop(f, scene, sceneBias) {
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
  }

  nextFrame() {
    var tl = this._swoofHostTimeline ? _hostTimeline(this) : this._swoofLocalTimeline;
    if (tl && tl.nextFrame) tl.nextFrame();
    else if (this.currentFrame < this.totalFrames) this.gotoAndStop(this.currentFrame + 1);
  }

  prevFrame() {
    var tl = this._swoofHostTimeline ? _hostTimeline(this) : this._swoofLocalTimeline;
    if (tl && tl.prevFrame) tl.prevFrame();
    else if (this.currentFrame > 1) this.gotoAndStop(this.currentFrame - 1);
  }

  nextScene() {
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline(this);
      if (tl && tl.nextScene) tl.nextScene();
      return;
    }
    // A sprite has one scene. Either direction lands on its first frame and stops.
    this.gotoAndStop(1);
  }

  prevScene() {
    if (this._swoofHostTimeline) {
      var tl = _hostTimeline(this);
      if (tl && tl.prevScene) tl.prevScene();
      return;
    }
    this.gotoAndStop(1);
  }

  getBytesLoaded() {
    var info = this.loaderInfo;
    return info ? info.bytesLoaded : 0;
  }

  getBytesTotal() {
    var info = this.loaderInfo;
    return info ? info.bytesTotal : 0;
  }

  /**
   * Flash Player API: addFrameScript(frameIndex0, fn, frameIndex0, fn, ...)
   * frame indices are 0-based (constructor of timeline scripts).
   */
  addFrameScript() {
    if (!this._frameScripts) this._frameScripts = Object.create(null);
    for (var i = 0; i + 1 < arguments.length; i += 2) {
      var fi = arguments[i] | 0;
      var fn = arguments[i + 1];
      if (typeof fn !== 'function') continue;
      if (!this._frameScripts[fi]) this._frameScripts[fi] = [];
      this._frameScripts[fi].push(fn);
    }
  }
}
const MovieClipExport = new Proxy(MovieClip, {
  apply(_t, _this, args) { return args.length ? args[0] : undefined; },
});
export { MovieClipExport as MovieClip };
readOnlyTimelineProperty('currentLabels', function (clip) { return clip._swoofCurrentLabels || []; });
readOnlyTimelineProperty('scenes', function (clip) { return clip._swoofScenes || []; });
readOnlyTimelineProperty('currentScene', function (clip) { return clip._swoofCurrentScene || null; });
export function _hostTimeline(clip) {
  if (clip && clip._swoofTimeline) return clip._swoofTimeline;
  try {
    return (typeof global !== 'undefined' && global.__swoof && global.__swoof.timeline) || null;
  } catch (_) { return null; }
}

export class SimpleButton extends InteractiveObject {
  constructor(upState = null, overState = null, downState = null, hitTestState = null) {
    super();
    this.enabled = true;
    this.tabEnabled = true;
    this.upState = upState;
    this.overState = overState;
    this.downState = downState;
    this.hitTestState = hitTestState;
  }

  [buttonArtworkBounds](includeStrokes) {
    const state = simpleButtonState(this);
    if (!state) return new Rectangle(0, 0, super.width, super.height);
    const bounds = displayBoundsInTarget(state, state, includeStrokes);
    const matrix = displayObjectMatrix(state);
    return mapBounds(bounds, point => matrix.transformPoint(point));
  }

  hitTestPoint(x, y, shapeFlag) {
    if (this.visible === false || !pointPassesScrollRects(this, x, y)) return false;
    const state = this.hitTestState || this.upState;
    if (!state) return super.hitTestPoint(x, y, shapeFlag);
    // A state draws in button-local space, including its own transform and children.
    // Translate into its actual parent's space without reparenting shared state objects.
    const local = this.globalToLocal(new Point(x, y));
    const point = state.parent ? state.parent.localToGlobal(local) : local;
    if (shapeFlag) return state.hitTestPoint(point.x, point.y, true);
    const bounds = displayBoundsInTarget(state, state, true);
    const statePoint = state.globalToLocal(point);
    return bounds.contains(statePoint.x, statePoint.y);
  }
}
for (const [name, axis, cross, scale] of [['width', 'a', 'c', 'scaleX'], ['height', 'b', 'd', 'scaleY']]) {
  const measured = authoredSpriteDimension(name, axis, cross, scale);
  const explicit = Object.getOwnPropertyDescriptor(DisplayObject.prototype, name);
  Object.defineProperty(SimpleButton.prototype, name, {
    enumerable: true, configurable: true,
    get() { return (simpleButtonState(this) ? measured : explicit).get.call(this); },
    set(value) { (simpleButtonState(this) ? measured : explicit).set.call(this, value); },
  });
}
Object.defineProperty(SimpleButton.prototype, 'useHandCursor', cursorFlag('_useHandCursor', true));

