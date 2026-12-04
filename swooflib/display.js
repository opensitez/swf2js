import { Event, EventDispatcher } from './events.js';
import { Matrix, Point, Rectangle, Vector3D } from './geom.js';
import { displayMatrix3DInfo, maskAncestorMatrix, matrix3DNearPlane, matrix3DProjectPoint, matrix3DProjectedBounds, matrix3DProjectionDenominator, matrix3DUnprojectInParent, matrix3DUnprojectPoint } from './matrix3d.js';
import { displayObjectMark, isSprite, isTextLine } from './marks.js';
import { pointerBridge } from './pointer-bridge.js';
import { Transform } from './transform.js';

// ---- display ----
export var displayMasks = new WeakMap();
export var displayMaskOwners = new WeakMap();
export var detachedAuthoredMaskBases = new WeakMap();
export var authoredMaskSources = new WeakMap();
export var authoredSpriteSizing = new WeakSet();
export const buttonArtworkBounds = Symbol('buttonArtworkBounds');

export function isStageDescendant(stage, target) {
  var node = target;
  while (node) {
    if (node === stage) return true;
    node = node.parent || null;
  }
  return false;
}

export class DisplayObject extends EventDispatcher {
  constructor() {
    super();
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

  getBounds(target) {
    if (this._scrollRect || target) return displayBoundsInTarget(this, target, true);
    var projected = matrix3DProjectedBounds(this);
    if (projected) return projected;
    return new Rectangle(this.x, this.y, this.width || 0, this.height || 0);
  }

  getRect(target) {
    if (this._scrollRect || target) return displayBoundsInTarget(this, target, false);
    return this.getBounds();
  }

  hitTestObject(obj) {
    if (!obj || this.visible === false || obj.visible === false) return false;
    var a = displayTreePixelBounds(this, 'shape'), b = displayTreePixelBounds(obj, 'shape');
    return !!(a && b && a.intersects(b));
  }

  hitTestPoint(x, y, shapeFlag) {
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
    if (shapeFlag && this.graphics && this.graphics.containsPoint && typeof document !== 'undefined' &&
        typeof Path2D !== 'undefined' && typeof Path2D.prototype?.moveTo === 'function') {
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
    var bounds = authoredSpriteSizing.has(this) ? displayBoundsInTarget(this, this, true, 'live') : localDisplayBounds(this);
    if (!(p.x >= bounds.x && p.y >= bounds.y && p.x < bounds.right && p.y < bounds.bottom)) {
      if (shapeFlag || !isSprite(this)) return false;
      // Unnamed timeline artwork may have no native child or Graphics commands.
      var authoredBounds = authored?.bounds?.(this);
      return !!authoredBounds && p.x >= authoredBounds.x && p.y >= authoredBounds.y &&
        p.x < authoredBounds.x + authoredBounds.w && p.y < authoredBounds.y + authoredBounds.h;
    }
    if (shapeFlag && this.graphics && this.graphics.containsPoint && typeof document !== 'undefined' &&
        typeof Path2D !== 'undefined' && typeof Path2D.prototype?.moveTo === 'function') {
      return this.graphics.containsPoint(p.x, p.y);
    }
    if (shapeFlag && this.bitmapData && this.bitmapData.getPixel32 && this.bitmapData._ctx) {
      return (this.bitmapData.getPixel32(Math.floor(p.x), Math.floor(p.y)) >>> 24) !== 0;
    }
    return true;
  }

  localToGlobal(p) {
    return localPointToStage(this, p ? new Point(p.x, p.y) : new Point(), 0);
  }

  local3DToGlobal(point) {
    if (point == null) throw new TypeError('Error #2007: Parameter point3d must be non-null.');
    return localPointToStage(this, new Point(point.x, point.y), Number(point.z) || 0);
  }

  globalToLocal(p) {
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
  }

  globalToLocal3D(point) {
    if (point == null) throw new TypeError('Error #2007: Parameter point must be non-null.');
    var local = this.globalToLocal(point), result = new Vector3D();
    result.x = local.x;
    result.y = local.y;
    return result;
  }
}
DisplayObject.prototype[displayObjectMark] = true;
export var displayGeometryDefaults = { x: 0, y: 0, scaleX: 1, scaleY: 1, width: 0, height: 0, visible: true };
export var displayGeometrySlots = Object.create(null);
export var displayGeometryDescriptors = new WeakMap();
export function displayScaleProperty(object, name) {
  var slot = displayGeometrySlots[name];
  return Object.hasOwn(object, slot) ? slot : name;
}
export function readDisplayScale(object, name) {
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
export function initializeDisplayGeometry(object) {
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
export function displayObjectMatrix(node) {
  var matrix = node.transform?.matrix;
  if (matrix) return matrix;
  var rot = ((+node.rotation || 0) * Math.PI) / 180;
  var sx = readDisplayScale(node, 'scaleX');
  var sy = readDisplayScale(node, 'scaleY');
  return new Matrix(Math.cos(rot) * sx, Math.sin(rot) * sx,
    -Math.sin(rot) * sy, Math.cos(rot) * sy, +node.x || 0, +node.y || 0);
}
export function pointPassesScrollRect(node, x, y) {
  var rect = node._scrollRect;
  if (!rect) return true;
  var point = node.globalToLocal(new Point(x, y));
  var dx = point.x - Math.trunc(rect.x), dy = point.y - Math.trunc(rect.y);
  return dx >= 0 && dy >= 0 && dx < rect.width && dy < rect.height;
}
export function pointPassesScrollRects(node, x, y) {
  for (; node; node = node.parent) {
    if (!pointPassesScrollRect(node, x, y)) return false;
  }
  return true;
}
export function localPointToStage(node, p, z) {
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
export function invalidPoint() { var p = new Point(); p.x = NaN; p.y = NaN; return p; }

/** Sprite → InteractiveObject that designated it as hitArea (Flash: that Sprite receives no mouse). */
export const hitAreaOwners = new WeakMap();

export class InteractiveObject extends DisplayObject {
  constructor() {
    super();
    this.mouseEnabled = true;
    this.contextMenu = null;
    this.doubleClickEnabled = false;
    this._hitArea = null;
    /** Flash default null → obey Stage.stageFocusRect. */
    this._focusRect = null;
  }
}
Object.defineProperties(InteractiveObject.prototype, {
  tabEnabled: {
    get: function () { return this._tabEnabled ?? (isSprite(this) && this.buttonMode); },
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
  hitArea: {
    get: function () { return this._hitArea; },
    set: function (value) {
      var previous = this._hitArea;
      if (previous && hitAreaOwners.get(previous) === this) hitAreaOwners.delete(previous);
      var next = value && isSprite(value) ? value : null;
      this._hitArea = next;
      if (next) hitAreaOwners.set(next, this);
    },
    configurable: true,
  },
  focusRect: {
    get: function () { return this._focusRect; },
    set: function (value) {
      if (value === null || value === undefined) this._focusRect = null;
      else this._focusRect = !!value;
    },
    configurable: true,
  },
});

export class DisplayObjectContainer extends InteractiveObject {
  constructor() {
    super();
    this._children = [];
    this.mouseChildren = true;
  }

  addChild(c) {
    return this.addChildAt(c, this._children.length, true);
  }

  addChildAt(c, i, appending) {
    if (!c) return c;
    // addChild appends to the live list and leaves unnamed authored sprites
    // lazy. An explicit index counts those sprites, so the added listener
    // sees the place the caller asked for.
    if (!appending) materializeIndexedAuthoredChildren(this);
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
    if (c._swoofReleasedFromTimeline && c._swoofCharacterId != null && !c._swoofStandaloneArtworkId) {
      c._swoofStandaloneArtworkId = 'released';
    }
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
  }

  removeChild(c) {
    var i = this._children.indexOf(c);
    if (i < 0 || childrenBeingRemoved.has(c)) return c;
    childrenBeingRemoved.add(c);
    var stage = c.stage;
    try {
      pointerBridge.childRemoved(c);
      dispatchChildEvent(c, Event.REMOVED, true);
      if (stage) {
        // Flash clears focus (focusOut) after removed, before removedFromStage.
        if (isStageDescendant(c, stage.focus)) stage.focus = null;
        dispatchStageLifecycle(stageLifecycleTree(c), Event.REMOVED_FROM_STAGE, stage, this);
      }
    } finally {
      childrenBeingRemoved.delete(c);
    }
    i = this._children.indexOf(c);
    if (i >= 0) this._children.splice(i, 1);
      if (c.parent === this) {
        if (c._swoofAs3TimelineAttached) {
          c._swoofReleasedFromTimeline = true;
          c._swoofAs3Placement = null;
        }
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
  }

  removeChildAt(i) {
    materializeIndexedAuthoredChildren(this);
    return this.removeChild(this._children[i | 0]);
  }

  removeChildren(beginIndex, endIndex) {
    var begin = beginIndex | 0;
    var end = endIndex === undefined ? 0x7fffffff : endIndex | 0;
    materializeIndexedAuthoredChildren(this);
    var length = this._children.length;
    if (begin > end || end !== 0x7fffffff && (begin < 0 || end >= length)) {
      throw new RangeError('Error #2006: The supplied index is out of bounds.');
    }
    if (begin < 0 || begin >= length) return;
    for (var child of this._children.slice(begin, end + 1)) child.parent?.removeChild(child);
  }

  getChildAt(i) {
    materializeIndexedAuthoredChildren(this);
    return this._children[i | 0];
  }

  getChildIndex(c) {
    materializeIndexedAuthoredChildren(this);
    return this._children.indexOf(c);
  }

  getChildByName(n) {
    for (var i = 0; i < this._children.length; i++) {
      if (this._children[i].name === n) return this._children[i];
    }
    return null;
  }

  contains(c) {
    return c instanceof DisplayObject && isStageDescendant(this, c);
  }

  setChildIndex(c, i) {
    materializeIndexedAuthoredChildren(this);
    var old = this._children.indexOf(c);
    i = i | 0;
    if (old < 0) throw new Error('The supplied DisplayObject must be a child of the caller.');
    if (i < 0 || i >= this._children.length) throw new RangeError('The supplied index is out of bounds.');
    moveDisplayChildToIndex(this, c, old, i);
  }

  swapChildren(a, b) {
    materializeIndexedAuthoredChildren(this);
    var ai = this._children.indexOf(a), bi = this._children.indexOf(b);
    if (ai < 0 || bi < 0) throw new Error('Both DisplayObjects must be children of the caller.');
    this.swapChildrenAt(ai, bi);
  }

  swapChildrenAt(a, b) {
    materializeIndexedAuthoredChildren(this);
    a = a | 0; b = b | 0;
    if (a < 0 || b < 0 || a >= this._children.length || b >= this._children.length) {
      throw new RangeError('The supplied index is out of bounds.');
    }
    var tmp = this._children[a];
    this._children[a] = this._children[b];
    this._children[b] = tmp;
  }

  getObjectsUnderPoint(point) {
    materializeIndexedAuthoredChildren(this);
    var out = [];
    if (!point) return out;
    var x = +point.x || 0, y = +point.y || 0;
    var self = this;
    function visit(container) {
      var children = container && container._children;
      if (!children) return;
      for (var i = children.length - 1; i >= 0; i--) {
        var child = children[i];
        if (!child || child.visible === false || displayMaskOwners.has(child)) continue;
        if (child.mask && !pointerBridge.maskContains(child.mask, x, y)) continue;
        if (child instanceof DisplayObjectContainer) visit(child);
        if (typeof child.hitTestPoint === 'function' && child.hitTestPoint(x, y, true)) out.push(child);
      }
    }
    visit(self);
    return out;
  }

  hitTestPoint(x, y, shapeFlag) {
    materializeIndexedAuthoredChildren(this);
    for (var i = this._children.length - 1; i >= 0; i--) {
      var child = this._children[i];
      if (child && child.visible !== false && !displayMaskOwners.has(child) && child.hitTestPoint(x, y, shapeFlag)) return true;
    }
    return super.hitTestPoint(x, y, shapeFlag);
  }
}
export var indexedAuthoredChildren = new WeakMap();
export function materializeIndexedAuthoredChildren(container) {
  var materialize = indexedAuthoredChildren.get(container);
  if (!materialize) return;
  indexedAuthoredChildren.delete(container);
  materialize();
}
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
export var childrenBeingRemoved = new WeakSet();
export function dispatchChildEvent(child, type, bubbles) {
  if (typeof child.dispatchEvent === 'function') child.dispatchEvent(new Event(type, bubbles, false));
}
export function stageLifecycleTree(child) {
  return { child: child, children: child._children ? child._children.map(stageLifecycleTree) : [] };
}
export function dispatchStageLifecycle(tree, type, stage, parent) {
  var child = tree.child;
  if (child.parent !== parent || child.stage !== stage) return;
  dispatchChildEvent(child, type, false);
  if (child.parent !== parent || child.stage !== stage) return;
  for (var i = 0; i < tree.children.length; i++) {
    dispatchStageLifecycle(tree.children[i], type, stage, child);
  }
}
export function moveDisplayChildToIndex(container, child, old, i) {
  if (old === i) return;
  container._children.splice(old, 1);
  container._children.splice(i, 0, child);
}

export function globalBounds(object, localBounds) {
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

export function scrollViewportBounds(object) {
  var rect = object._scrollRect;
  return new Rectangle(0, 0, Math.max(0, rect.width), Math.max(0, rect.height));
}

export function mapBounds(bounds, mapPoint) {
  var x = bounds.x, y = bounds.y, right = x + bounds.width, bottom = y + bounds.height;
  return rectangleFromPoints([mapPoint(new Point(x, y)), mapPoint(new Point(right, y)),
    mapPoint(new Point(x, bottom)), mapPoint(new Point(right, bottom))]);
}

export function displayBoundsInTarget(object, target, includeStrokes, mode = includeStrokes === false ? 'edges' : 'shape') {
  materializeIndexedAuthoredChildren(object);
  function subtreeBounds(node) {
    if (node._scrollRect) return scrollViewportBounds(node);
    var bounds = localDisplayBounds(node, includeStrokes, mode);
    if (!(bounds.width || bounds.height)) bounds = null;
    var authored = !node._swoofAuthoredText && authoredMaskSources.get(node)?.bounds?.(node, mode);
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

export function displayTreePixelBounds(object, mode = 'live') {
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
  var bounds = globalBounds(object, object._swoofMorphLeaf ? localDisplayBounds(object, true, mode) : undefined);
  var authored = !object._swoofAuthoredText && authoredMaskSources.get(object)?.bounds?.(object, mode);
  if (authored) {
    var placed = globalBounds(object, new Rectangle(authored.x, authored.y, authored.w, authored.h));
    if (placed) bounds = bounds ? bounds.union(placed) : placed;
  }
  for (var child of object._children || []) {
    var childBounds = displayTreePixelBounds(child, mode);
    if (childBounds) bounds = bounds ? bounds.union(childBounds) : childBounds;
  }
  return bounds;
}

export function rectangleFromPoints(pts) {
  if (!pts || !pts.length) return new Rectangle(0, 0, 0, 0);
  var xs = pts.map(function (p) { return p.x; }), ys = pts.map(function (p) { return p.y; });
  var left = Math.min.apply(Math, xs), top = Math.min.apply(Math, ys);
  return new Rectangle(left, top, Math.max.apply(Math, xs) - left, Math.max.apply(Math, ys) - top);
}

export function authoredTextLocalBounds(field) {
  return field._swoofAuthoredText && authoredMaskSources.get(field)?.bounds?.(field);
}

export function localDisplayBounds(object, includeStrokes, mode = 'live') {
  if (object._swoofMorphLeaf) {
    var morphBounds = authoredMaskSources.get(object)?.bounds?.(object, mode);
    if (morphBounds) return new Rectangle(morphBounds.x, morphBounds.y, morphBounds.w, morphBounds.h);
  }
  if (object[buttonArtworkBounds]) return object[buttonArtworkBounds](includeStrokes);
  if (isTextLine(object)) return new Rectangle(0, -object.ascent, object.width, object.height);
  var textBounds = authoredTextLocalBounds(object);
  if (textBounds) return new Rectangle(textBounds.x, textBounds.y, textBounds.w, textBounds.h);
  var bounds = object.graphics && object.graphics.getBounds ? object.graphics.getBounds(includeStrokes) : null;
  if (authoredSpriteSizing.has(object)) return bounds || new Rectangle();
  var w = object.width || (bounds && bounds.width) || 0, h = object.height || (bounds && bounds.height) || 0;
  return new Rectangle(bounds ? bounds.x : 0, bounds ? bounds.y : 0, w, h);
}

export function authoredSpriteDimension(size, matrixAxis, crossAxis, scale) {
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

export function registerIndexedAuthoredChildren(container, materialize) {
  if (container instanceof DisplayObjectContainer) indexedAuthoredChildren.set(container, materialize);
}
export function isDisplayMask(node) { return displayMaskOwners.has(node); }
export function registerAuthoredMaskSource(node, source) { authoredMaskSources.set(node, source); }
export function assignedDisplayMask(node) { return displayMasks.get(node); }

export function registerAuthoredSpriteSizing(node, bounds) {
  if (!isSprite(node) || authoredSpriteSizing.has(node)) return;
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

export function cssColor(color, alpha) {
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

export function gradientStops(fill) {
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

