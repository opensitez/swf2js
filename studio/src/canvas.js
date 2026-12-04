// Load Swoof's public entry first so its cyclic modules initialize correctly.
import '../swooflib/flash.js';
import { Shape, Sprite } from '../swooflib/graphics.js';
import { Control } from '../swooflib/controls.js';
import { paintVectorGeometry, regularPolygonPoints } from './vector-geometry.js';
import { bitmapLayout, decodedAsset } from './media-assets.js';
import { beginVectorFill, hasVectorFill } from './vector-style.js';
import { BlurFilter, DropShadowFilter, GlowFilter } from '../swooflib/filters.js';
import { ColorTransform, Matrix } from '../swooflib/geom.js';
import { scopedId } from './symbols.js';
import { buildDisplayFrame } from './display-frame.js';
import { editorFieldFont, fieldText } from './text-fields.js';
import { TextField } from '../swooflib/text-field.js';
import { SimpleButton } from '../swooflib/loader.js';
import { TextFormat } from '../swooflib/text.js';
import { createPreviewSurface } from './preview-surface.js';
import { matrixComponents, pointToWorld } from './model.js';

// The canvas's on-screen width, cached per canvas and refreshed by a ResizeObserver: reading
// it from layout on every render forces a synchronous layout, which stalls playback.
const cssWidths = new WeakMap();
export function stageUnitsPerCssPixel(canvas) {
  let width = cssWidths.get(canvas);
  if (width === undefined) {
    width = canvas.getBoundingClientRect().width;
    cssWidths.set(canvas, width);
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(entries => {
        for (const entry of entries) cssWidths.set(entry.target, entry.borderBoxSize?.[0]?.inlineSize ?? entry.target.getBoundingClientRect().width);
      }).observe(canvas);
    }
  }
  return width > 0 ? canvas.width / width : 1;
}

function parseHexColor(color) {
  return Number.parseInt(color.slice(1), 16);
}

function drawPendingPath(ctx, pendingPath, unit) {
  if (!pendingPath?.points.length) return;
  const points = pendingPath.points;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    ctx.bezierCurveTo(
      previous.x + previous.handleOut.x,
      previous.y + previous.handleOut.y,
      current.x + current.handleIn.x,
      current.y + current.handleIn.y,
      current.x,
      current.y,
    );
  }
  if (pendingPath.cursor) {
    const last = points[points.length - 1];
    ctx.lineTo(pendingPath.cursor.x, pendingPath.cursor.y);
  }
  if (pendingPath.kind === 'polygon' && points.length > 2) {
    ctx.closePath();
    ctx.fillStyle = '#7f9cff33';
    ctx.fill();
  }
  ctx.strokeStyle = '#60d4b0';
  ctx.lineWidth = 2 * unit;
  ctx.stroke();
  ctx.fillStyle = '#d7fff2';
  points.forEach(point => {
    ctx.beginPath();
    ctx.arc(point.x, point.y, 3 * unit, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.restore();
}

function drawPaintGesture(ctx, gesture, unit) {
  if (gesture?.mode !== 'paint') return;
  const { points, type, size, color } = gesture;
  const first = points[0];
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  if (type === 'gradientTransform') {
    ctx.lineTo(points.at(-1).x, points.at(-1).y);
    ctx.strokeStyle = '#60d4b0';
    ctx.lineWidth = 2 * unit;
    ctx.setLineDash([4 * unit, 3 * unit]);
  } else {
    for (const p of points.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.strokeStyle = type === 'eraser' ? '#aaa' : color;
    ctx.globalAlpha = type === 'eraser' ? .65 : 1;
    ctx.lineWidth = size;
    ctx.lineJoin = ctx.lineCap = 'round';
  }
  ctx.stroke();
  ctx.restore();
}

function drawPendingShape(ctx, dragState, unit) {
  if (dragState?.mode !== 'draw') return;
  const { type, start, current } = dragState;
  const left = Math.min(start.x, current.x);
  const top = Math.min(start.y, current.y);
  const width = Math.abs(current.x - start.x);
  const height = Math.abs(current.y - start.y);
  ctx.save();
  ctx.beginPath();
  if (type === 'ellipse' || type === 'circle') {
    ctx.ellipse((start.x + current.x) / 2, (start.y + current.y) / 2, Math.max(width / 2, unit), Math.max(height / 2, unit), 0, 0, Math.PI * 2);
  } else if (type === 'line') {
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(current.x, current.y);
  } else if (type === 'curve') {
    ctx.moveTo(left, top + height * 0.7);
    ctx.bezierCurveTo(
      left + width * 0.35,
      top - height * 0.2,
      left + width * 0.65,
      top + height * 1.2,
      left + width,
      top + height * 0.3,
    );
  } else if (['triangle', 'diamond', 'pentagon', 'hexagon', 'star'].includes(type)) {
    const polygon = regularPolygonPoints(type, Math.max(width, unit), Math.max(height, unit));
    ctx.moveTo(left + width / 2 + polygon[0].x, top + height / 2 + polygon[0].y);
    polygon.slice(1).forEach(point => ctx.lineTo(left + width / 2 + point.x, top + height / 2 + point.y));
    ctx.closePath();
  } else if (type === 'roundedRectangle' && typeof ctx.roundRect === 'function') {
    ctx.roundRect(left, top, Math.max(width, unit), Math.max(height, unit), Math.min(10, width * .075, height * .075));
  } else {
    ctx.rect(left, top, Math.max(width, unit), Math.max(height, unit));
  }
  ctx.fillStyle = '#60d4b033';
  ctx.strokeStyle = '#60d4b0';
  ctx.lineWidth = 2 * unit;
  ctx.setLineDash([6 * unit, 4 * unit]);
  if (!['line', 'curve'].includes(type)) ctx.fill();
  ctx.stroke();
  ctx.restore();
}

export function transformHandles(pose, unit) {
  const { a, b, c, d } = matrixComponents(pose);
  const width = Math.hypot(a, b) * pose.width / unit;
  const height = Math.hypot(c, d) * pose.height / unit;
  // Leave a movable center even when the artwork occupies only a few pixels.
  const halfWidth = pose.width * Math.max(1, 20 / width) / 2;
  const halfHeight = pose.height * Math.max(1, 20 / height) / 2;
  return [
    { x: -halfWidth, y: -halfHeight, axes: 'xy' },
    { x: 0, y: -halfHeight, axes: 'y' },
    { x: halfWidth, y: -halfHeight, axes: 'xy' },
    { x: halfWidth, y: 0, axes: 'x' },
    { x: halfWidth, y: halfHeight, axes: 'xy' },
    { x: 0, y: halfHeight, axes: 'y' },
    { x: -halfWidth, y: halfHeight, axes: 'xy' },
    { x: -halfWidth, y: 0, axes: 'x' },
  ].filter(handle => handle.axes === 'xy' || (handle.axes === 'x' ? height : width) >= 35);
}

export function rotationHandleWorld(pose, unit) {
  const { c, d } = matrixComponents(pose);
  const length = Math.hypot(c, d) || 1;
  const anchor = pointToWorld({ x: 0, y: -pose.height / 2 }, pose);
  const offset = 24 * unit;
  return { x: anchor.x - (c / length) * offset, y: anchor.y - (d / length) * offset };
}

function drawTransformHandles(ctx, pose, unit) {
  const handleSize = 5 * unit;
  const halfHeight = pose.height / 2;
  const corners = transformHandles(pose, unit);
  ctx.save();
  ctx.lineWidth = unit;
  ctx.strokeStyle = '#b8aaff';
  ctx.beginPath();
  for (const [i, corner] of corners.filter(handle => handle.axes === 'xy').entries()) {
    const world = pointToWorld(corner, pose);
    if (i === 0) ctx.moveTo(world.x, world.y);
    else ctx.lineTo(world.x, world.y);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.fillStyle = '#24202f';
  for (const handle of corners) {
    const world = pointToWorld(handle, pose);
    ctx.fillRect(world.x - handleSize / 2, world.y - handleSize / 2, handleSize, handleSize);
    ctx.strokeRect(world.x - handleSize / 2, world.y - handleSize / 2, handleSize, handleSize);
  }
  const anchor = pointToWorld({ x: 0, y: -halfHeight }, pose);
  const handle = rotationHandleWorld(pose, unit);
  ctx.beginPath();
  ctx.moveTo(anchor.x, anchor.y);
  ctx.lineTo(handle.x, handle.y);
  ctx.strokeStyle = '#b8aaff';
  ctx.lineWidth = unit;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(handle.x, handle.y, 3.5 * unit, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawPathEditHandles(ctx, pose, unit) {
  ctx.save();
  pose.points.forEach(point => {
    const anchor = pointToWorld(point, pose);
    const incoming = pointToWorld({ x: point.x + point.handleIn.x, y: point.y + point.handleIn.y }, pose);
    const outgoing = pointToWorld({ x: point.x + point.handleOut.x, y: point.y + point.handleOut.y }, pose);
    ctx.strokeStyle = '#f1ce7b';
    ctx.lineWidth = unit;
    for (const handle of [incoming, outgoing]) {
      if (Math.hypot(handle.x - anchor.x, handle.y - anchor.y) < unit) continue;
      ctx.beginPath();
      ctx.moveTo(anchor.x, anchor.y);
      ctx.lineTo(handle.x, handle.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(handle.x, handle.y, 4 * unit, 0, Math.PI * 2);
      ctx.fillStyle = '#f1ce7b';
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(anchor.x, anchor.y, 5 * unit, 0, Math.PI * 2);
    ctx.fillStyle = '#d7fff2';
    ctx.fill();
    ctx.strokeStyle = '#173c34';
    ctx.lineWidth = unit;
    ctx.stroke();
  });
  ctx.restore();
}

function drawButtonFeedback(ctx, pose, isPressed, unit) {
  ctx.save();
  const { a, b, c, d } = matrixComponents(pose);
  ctx.transform(a, b, c, d, pose.x, pose.y);
  ctx.lineWidth = 2 * unit;
  ctx.strokeStyle = isPressed ? '#f1ce7b' : '#60d4b0';
  ctx.strokeRect(-pose.width / 2 - 3 * unit, -pose.height / 2 - 3 * unit, pose.width + 6 * unit, pose.height + 6 * unit);
  ctx.restore();
}

function makeFilter(effect) {
  if (effect.type === 'blur') return new BlurFilter(effect.blurX, effect.blurY);
  const color = parseHexColor(effect.color);
  if (effect.type === 'glow') return new GlowFilter(color, effect.alpha, effect.blurX, effect.blurY);
  return new DropShadowFilter(effect.distance, effect.angle, color, effect.alpha, effect.blurX, effect.blurY);
}

function makeArtwork(element, pose, assets) {
  if (element.type === 'control') {
    const image = name => decodedAsset(assets.find(asset => asset.kind === 'image' && [asset.name, asset.id, asset.linkage].includes(name)));
    return new Control(element.control, element.parameters, pose.width, pose.height, image);
  }
  const isText = element.type === 'text';
  const artwork = isText || pose.text ? new Sprite() : new Shape();
  if (element.type === 'bitmap') {
    const image = decodedAsset(assets.find(item => item.id === element.assetId));
    if (image) {
      const box = bitmapLayout(pose.width, pose.height, image.naturalWidth, image.naturalHeight, element.fit, element.cropX, element.cropY, element.crop);
      const matrix = new Matrix(box.scaleX, 0, 0, box.scaleY, box.x, box.y);
      artwork.graphics.beginBitmapFill(image, matrix, false, element.smoothed ?? true);
      artwork.graphics.drawRect(-box.width / 2, -box.height / 2, box.width, box.height);
      artwork.graphics.endFill();
    }
  } else if (!isText) {
    const filled = hasVectorFill(element);
    if (element.bitmapFill) {
      const image = decodedAsset(assets.find(item => item.id === element.assetId));
      const { matrix: m, repeat, smoothed } = element.bitmapFill;
      if (image) artwork.graphics.beginBitmapFill(image, new Matrix(m.a, m.b, m.c, m.d, m.tx, m.ty), repeat, smoothed);
    } else if (filled) beginVectorFill(artwork.graphics, pose);
    const strokeBitmap = element.bitmapStroke && decodedAsset(assets.find(item => item.id === element.bitmapStroke.assetId));
    paintVectorGeometry(artwork.graphics, element, pose, filled, strokeBitmap);
    if (pose.effect) artwork.filters = [makeFilter(pose.effect)];
  }
  if (isText || pose.text) {
    const text = new TextField();
    text.name = `${element.name} text`;
    text.textColor = parseHexColor(pose.textColor);
    text.defaultTextFormat = new TextFormat(editorFieldFont(element, pose), pose.fontSize, text.textColor,
      pose.bold, false, false, null, null, pose.textAlign);
    text.selectable = false;
    const field = element.field ?? {};
    if (field.html) text.htmlText = fieldText(element, pose);
    else text.text = pose.text;
    text.wordWrap = field.wordWrap ?? true;
    text.multiline = field.multiline ?? true;
    text.displayAsPassword = !!field.password;
    text.border = !!field.border;
    text.width = pose.width;
    text.height = pose.height;
    text.x = -pose.width / 2;
    text.y = isText ? -pose.height / 2 : -Math.min(pose.height, text.textHeight + 4) / 2;
    artwork.addChild(text);
  }
  return artwork;
}

// Studio dispatches pointer events and supplies the active artwork each frame.
// The button's transform and hit area stay fixed while the Down artwork shrinks.
function makeButton(artwork, element, pose, pressed, hovered) {
  const button = new SimpleButton();
  button.upState = artwork;
  if (element.type === 'text') {
    const hit = new Shape();
    hit.graphics.beginFill(0);
    hit.graphics.drawRect(-pose.width / 2, -pose.height / 2, pose.width, pose.height);
    hit.graphics.endFill();
    button.hitTestState = hit;
  } else {
    button.hitTestState = artwork;
  }
  if (pressed) {
    artwork.scaleX = artwork.scaleY = 0.96;
    artwork.transform.colorTransform = new ColorTransform(0.86, 0.86, 0.86, 1);
  } else if (hovered) {
    artwork.transform.colorTransform = new ColorTransform(1.08, 1.08, 1.08, 1, 20, 20, 20);
  }
  return button;
}

export function createCanvasRenderer(canvas, surface) {
  const preview = createPreviewSurface(surface);
  const ctx = canvas.getContext('2d');
  let frame;
  function hitTestElement(id, point) {
    return frame?.entries.get(scopedId([], id))?.hit(point) ?? false;
  }
  function buttonAt(point) {
    const hit = frame?.controls.findLast(entry => entry.hit(point));
    return hit?.element.buttonAction ? hit : null;
  }
  function previewButton(id) {
    const entry = frame?.entries.get(id);
    return entry?.element.buttonAction ? entry : null;
  }
  function buttonForKey(key) {
    return frame?.controls.findLast(({ element }) => element.buttonAction?.key === key);
  }
  function submitFor(inputId) {
    return frame?.controls.find(({ element, scope }) => element.buttonAction?.trigger === 'click' && element.buttonAction.type === 'editInput' &&
      element.buttonAction.operation === 'evaluate' && scopedId(scope, element.buttonAction.target) === inputId);
  }

  function render({
    stage, scene, symbols, assets, clocks, playhead, selection, groupBounds, activeTool, editingTextElementId,
    inPreview, previewHiddenIds, pressedButtonId, hoveredButtonId, dragState, pendingPath,
  }) {
    if (!ctx) return;
    const { width, height, background } = stage;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);

    preview.begin(stage, assets);
    frame = buildDisplayFrame({ scene, symbols, playhead, ctx, preview, makeArtwork: (element, pose) => makeArtwork(element, pose, assets), makeButton, clocks,
      inPreview, previewHiddenIds, editingTextElementId, pressedButtonId, hoveredButtonId, selectedId: selection?.id });
    preview.finish(inPreview);
    const unit = stageUnitsPerCssPixel(canvas);
    drawPendingShape(ctx, dragState, unit);
    drawPaintGesture(ctx, dragState, unit);
    if (inPreview) {
      const activeButtonId = pressedButtonId || hoveredButtonId;
      const entry = activeButtonId && frame.entries.get(activeButtonId);
      if (entry) {
        frame.paint.save();
        for (const clip of entry.clips) frame.paint.clip(clip.stagePath);
        drawButtonFeedback(frame.paint, entry.pose, pressedButtonId === activeButtonId, unit);
        frame.paint.restore();
      }
    } else {
      if (groupBounds && ['select', 'scale', 'rotate'].includes(activeTool)) drawTransformHandles(ctx, groupBounds, unit);
      const entry = selection && frame.entries.get(scopedId([], selection.id));
      const pose = entry?.pose;
      if (entry?.maskPath) {
        ctx.save();
        ctx.strokeStyle = '#60d4b0';
        ctx.lineWidth = 1.5 * unit;
        ctx.setLineDash([4 * unit, 3 * unit]);
        ctx.stroke(entry.maskPath);
        ctx.restore();
      }
      if (selection && pose && !editingTextElementId && ['select', 'scale', 'rotate'].includes(activeTool)) {
        drawTransformHandles(ctx, pose, unit);
      }
      if (selection?.type === 'path' && pose && activeTool === 'pen') {
        drawPathEditHandles(ctx, pose, unit);
      }
      drawPendingPath(ctx, pendingPath, unit);
    }
  }

  function hitSelectedMask(id, point) {
    const entry = frame?.entries.get(scopedId([], id));
    return entry?.maskPath && entry.hit(point);
  }
  return { render, previewTimelines: () => frame?.timelines ?? [], hitTestElement, hitSelectedMask, buttonAt, previewButton, buttonForKey, submitFor, editInput: preview.editInput };
}
