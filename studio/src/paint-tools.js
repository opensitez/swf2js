import { hasVectorFill, readAppearance } from './vector-style.js';
import { clippedGeometry } from './vector-geometry.js';
import { brushOutline, unionCuts, enclosedRegion, ringInPixels } from './vector-cut.js';
import { pointToLocal, pointToWorld, poseAt, visibleAt } from './model.js';

export const paintHints = {
  pencil: 'Drag to draw a freehand path.',
  brush: 'Drag to paint a filled brush stroke.',
  eraser: 'Drag to erase vector artwork on the active layer.',
  bucket: 'Click a closed shape or an area enclosed by strokes on the active layer.',
  ink: 'Click a vector shape to apply the stroke color and size.',
  eyedropper: 'Click to sample a fill. Shift-click to sample a stroke.',
  gradientTransform: 'Drag from the gradient center to its edge. Shift-drag to move the gradient.',
};
export const isVector = element => element && !['text', 'bitmap', 'symbol', 'control'].includes(element.type);

export function paintStroke(points, size) {
  const rings = brushOutline(points, size);
  return rings.map(ring => ring.map(anchor));
}
export function anchor({ x, y }) {
  return { x, y, handleIn: { x: 0, y: 0 }, handleOut: { x: 0, y: 0 } };
}

export function fillEnclosedArea(scene, layer, frame, point) {
  const strokes = [];
  for (const element of scene.elements) {
    if (element.layerId !== layer.id || !isVector(element) || !visibleAt(element, frame)) continue;
    const pose = poseAt(element, frame);
    if (!pose.strokeWidth) continue;
    for (const ring of clippedGeometry(element, pose, pose.erasures ?? []).stroke) {
      const world = ringInPixels(ring).map(p => pointToWorld(p, pose));
      if (pose.mirror) world.reverse();
      strokes.push(world);
    }
  }
  return enclosedRegion(strokes, point).map(ring => ring.map(anchor));
}

export function eraseArtwork(scene, layer, frame, points, diameter, set) {
  const outline = brushOutline(points, diameter);
  if (!outline.length) return;
  for (const element of scene.elements) {
    if (element.layerId !== layer.id || !isVector(element) || !visibleAt(element, frame)) continue;
    const pose = poseAt(element, frame);
    const cut = outline.map(ring => ring.map(point => pointToLocal(point, pose)));
    // Restore the winding order after transforming into mirrored artwork.
    if (pose.mirror) cut.forEach(ring => ring.reverse());
    const x = pose.width / 2 + pose.strokeWidth / 2, y = pose.height / 2 + pose.strokeWidth / 2;
    if (element.type !== 'path' && cut.every(ring => ring.every(p => p.x < -x) || ring.every(p => p.x > x)
      || ring.every(p => p.y < -y) || ring.every(p => p.y > y))) continue;
    if (clippedGeometry(element, pose, cut).overlaps) set(element, 'erasures', unionCuts(pose.erasures ?? [], cut));
  }
}

export function gradientDrag(element, pose, start, end, translate) {
  if (!pose.gradient || !hasVectorFill(element)) return null;
  const a = pointToLocal(start, pose), b = pointToLocal(end, pose);
  const dx = b.x - a.x, dy = b.y - a.y;
  const { width, height, gradient } = pose;
  let matrix;
  if (translate) {
    const angle = (gradient.angle ?? 0) * Math.PI / 180;
    const x = Math.cos(angle), y = Math.sin(angle);
    const span = width * Math.abs(x) + height * Math.abs(y);
    matrix = { ...(gradient.matrix ?? (gradient.type === 'radial'
      ? { a: .5, b: 0, c: 0, d: .5, tx: 0, ty: 0 }
      : { a: x*span/(2*width), b: y*span/(2*height), c: -y*span/(2*width), d: x*span/(2*height), tx: 0, ty: 0 })) };
    matrix.tx += dx / width;
    matrix.ty += dy / height;
  } else {
    if (Math.hypot(dx, dy) < .1) return null;
    matrix = { a: dx / width, b: dy / height, c: -dy / width, d: dx / height, tx: a.x / width, ty: a.y / height };
  }
  return readAppearance('gradient', { ...gradient, matrix });
}
