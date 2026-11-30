/**
 * Sprite mouse/touch drag state.
 * Kept out of graphics.js so Sprite methods can call here without importing input.
 */
import { isStageDescendant } from './display.js';
import { Point, Rectangle } from './geom.js';
import { stageRef } from './stage-ref.js';

/** Matches MultitouchInputMode.TOUCH_POINT without importing filters (cycle-safe). */
const TOUCH_POINT = 'touchPoint';

export let activeMouseDrag = null;
export let activeTouchDrag = null;
export const activeCanvasTouches = new Map();

export function setActiveMouseDrag(value) { activeMouseDrag = value; }
export function setActiveTouchDrag(value) { activeTouchDrag = value; }

/**
 * Topmost display object under the stage point, excluding `dragged` and its
 * descendants — Flash Sprite.dropTarget / getObjectsUnderPoint style.
 */
export function spriteDropTargetAt(stageX, stageY, dragged) {
  var stage = stageRef.current;
  if (!stage) return null;
  function walk(node) {
    if (!node || node.visible === false) return null;
    if (node === dragged) return null;
    var kids = node._children;
    if (kids) {
      for (var i = kids.length - 1; i >= 0; i--) {
        var found = walk(kids[i]);
        if (found) return found;
      }
    }
    if (node === stage) return null;
    try {
      if (typeof node.hitTestPoint === 'function' && node.hitTestPoint(stageX, stageY, true)) return node;
    } catch (_) {}
    return null;
  }
  return walk(stage);
}

function refreshDropTarget(drag, stageX, stageY) {
  if (!drag?.sprite) return;
  drag.sprite._dropTarget = spriteDropTargetAt(stageX, stageY, drag.sprite);
}

export function createSpriteDrag(sprite, x, y, lockCenter, bounds) {
  var parent = sprite.parent;
  var stage = stageRef.current;
  if (!parent || !stage || !isStageDescendant(stage, sprite)) return null;
  var point = parent.globalToLocal(new Point(x, y));
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  return {
    sprite: sprite, parent: parent,
    offsetX: lockCenter ? 0 : sprite.x - point.x,
    offsetY: lockCenter ? 0 : sprite.y - point.y,
    bounds: bounds ? new Rectangle(bounds.x, bounds.y, bounds.width, bounds.height) : null,
  };
}

export function advanceSpriteDrag(drag, stageX, stageY) {
  var stage = stageRef.current;
  if (drag.parent !== drag.sprite.parent || !stage || !isStageDescendant(stage, drag.sprite)) return false;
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
  refreshDropTarget(drag, stageX, stageY);
  return true;
}

export function advanceTouchDrag(contact) {
  var drag = activeTouchDrag;
  if (drag?.contact === contact && !advanceSpriteDrag(drag, contact.x, contact.y)) activeTouchDrag = null;
}

export function startSpriteMouseDrag(sprite, lockCenter, bounds) {
  var stage = stageRef.current;
  if (!stage) return;
  var drag = createSpriteDrag(sprite, stage.mouseX, stage.mouseY, lockCenter, bounds);
  if (!drag) return;
  activeMouseDrag = drag;
  if (lockCenter) advanceSpriteDrag(drag, stage.mouseX, stage.mouseY);
  else refreshDropTarget(drag, stage.mouseX, stage.mouseY);
}

export function stopSpriteMouseDrag(sprite) {
  if (activeMouseDrag?.sprite === sprite) activeMouseDrag = null;
}

export function startSpriteTouchDrag(sprite, id, lockCenter, bounds) {
  var contact = activeCanvasTouches.get(id | 0);
  if (!contact || contact.mode !== TOUCH_POINT) return;
  var drag = createSpriteDrag(sprite, contact.x, contact.y, lockCenter, bounds);
  if (!drag) return;
  drag.contact = contact;
  activeTouchDrag = drag;
  if (lockCenter) advanceTouchDrag(contact);
  else refreshDropTarget(drag, contact.x, contact.y);
}

export function stopSpriteTouchDrag(sprite, id) {
  if (activeTouchDrag?.sprite === sprite &&
      activeTouchDrag.contact === activeCanvasTouches.get(id | 0)) {
    activeTouchDrag = null;
  }
}
