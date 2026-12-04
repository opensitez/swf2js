// Boolean operations use 1/1024 px integer coordinates. The project stores ordinary
// local coordinates, so cuts follow the artwork through transforms and keyframes.
import Clipper from 'clipper-lib';
import { hasVectorFill } from './vector-style.js';

const units = 1024;
const integer = ({ x, y }) => ({ X: Math.round(x * units), Y: Math.round(y * units) });
const pixels = ({ X, Y }) => ({ x: X / units, y: Y / units });
const { ptSubject, ptClip } = Clipper.PolyType;
const { pftEvenOdd, pftNonZero } = Clipper.PolyFillType;

function combine(subject, clip, operation, subjectRule = pftEvenOdd) {
  const engine = new Clipper.Clipper();
  engine.AddPaths(subject, ptSubject, true);
  engine.AddPaths(clip, ptClip, true);
  const output = [];
  engine.Execute(operation, output, subjectRule, pftNonZero);
  return output;
}

function expand(lines, radius, closed) {
  const offset = new Clipper.ClipperOffset(2, units * .08);
  offset.AddPaths(lines, Clipper.JoinType.jtRound, closed ? Clipper.EndType.etClosedLine : Clipper.EndType.etOpenRound);
  const result = [];
  offset.Execute(result, radius * units);
  return result;
}

export function brushOutline(points, diameter) {
  return expand([points.map(integer)], diameter / 2, false).map(ring => ring.map(pixels));
}

export function unionCuts(previous, added) {
  return combine(previous.map(ring => ring.map(integer)), added.map(ring => ring.map(integer)), Clipper.ClipType.ctUnion, pftNonZero)
    .map(ring => ring.map(pixels));
}

function flattenContours(replay) {
  const lines = [];
  let line, cursor;
  function to(x, y) {
    cursor = { x, y };
    const point = integer(cursor);
    if (point.X !== line.at(-1)?.X || point.Y !== line.at(-1)?.Y) line.push(point);
  }
  function curve(x1, y1, x2, y2, x, y) {
    const { x: x0, y: y0 } = cursor;
    // Bound the chord error by the cubic's second differences.
    const curvature = Math.max(Math.hypot(x2 - 2*x1 + x0, y2 - 2*y1 + y0),
      Math.hypot(x - 2*x2 + x1, y - 2*y2 + y1));
    const steps = Math.max(1, Math.ceil(Math.sqrt(0.75 * curvature / .12)));
    for (let step = 1; step <= steps; step++) {
      const t = step / steps, u = 1 - t;
      to(u*u*u*x0 + 3*u*u*t*x1 + 3*u*t*t*x2 + t*t*t*x,
        u*u*u*y0 + 3*u*u*t*y1 + 3*u*t*t*y2 + t*t*t*y);
    }
  }
  replay((x, y) => { line = []; lines.push(line); to(x, y); }, to, curve, () => {});
  return lines;
}

export function subtractCuts(replay, element, pose, cuts) {
  const contours = flattenContours(replay);
  const closed = hasVectorFill(element);
  const clip = cuts.map(ring => ring.map(integer));
  const fill = closed ? contours : [];
  const stroke = pose.strokeWidth > 0 ? expand(contours, pose.strokeWidth / 2, closed) : [];
  const cut = region => combine(region, clip, Clipper.ClipType.ctDifference);
  const overlaps = region => region.length && combine(region, clip, Clipper.ClipType.ctIntersection).length > 0;
  return { fill: cut(fill), stroke: cut(stroke), get overlaps() { return !!(overlaps(fill) || overlaps(stroke)); } };
}

export function replayRings(graphics, rings) {
  if (rings.length > 1) graphics.drawPath?.([], [], 'evenOdd');
  for (const ring of rings) {
    const first = ring[0];
    graphics.moveTo(first.X / units, first.Y / units);
    for (let i = 1; i < ring.length; i++) graphics.lineTo(ring[i].X / units, ring[i].Y / units);
    graphics.lineTo(first.X / units, first.Y / units);
  }
}

// The empty regions inside joined strokes are holes of the union. Child contours
// are islands of ink inside the chosen region and stay unpainted.
export function enclosedRegion(strokes, point) {
  const engine = new Clipper.Clipper();
  engine.AddPaths(strokes.map(ring => ring.map(integer)), Clipper.PolyType.ptSubject, true);
  const tree = new Clipper.PolyTree();
  engine.Execute(Clipper.ClipType.ctUnion, tree, pftNonZero, pftNonZero);
  let node = tree;
  const at = integer(point);
  while (true) {
    const child = node.Childs().find(item => Clipper.Clipper.PointInPolygon(at, item.Contour()) === 1);
    if (!child) break;
    node = child;
  }
  if (node === tree || !node.IsHole()) return [];
  return [node, ...node.Childs()].map(item => item.Contour().map(pixels));
}

export function ringInPixels(ring) {
  return ring.map(pixels);
}
