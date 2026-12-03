import { afterEach, describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const oldDocument = globalThis.document;
const oldPath2D = globalThis.Path2D;
afterEach(() => {
  if (oldDocument === undefined) delete globalThis.document;
  else globalThis.document = oldDocument;
  if (oldPath2D === undefined) delete globalThis.Path2D;
  else globalThis.Path2D = oldPath2D;
});

class MockPath2D {
  constructor() { this.points = []; this.controls = []; this.arcs = []; }
  moveTo(x, y) { this.points.push([x, y]); }
  lineTo(x, y) { this.points.push([x, y]); }
  quadraticCurveTo(cx, cy, x, y) { this.controls.push([cx, cy]); this.points.push([x, y]); }
  bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
    this.controls.push([c1x, c1y], [c2x, c2y]);
    this.points.push([x, y]);
  }
  arc(...arc) { this.arcs.push(arc); }
  closePath() {}
  addPath(path, matrix) { this.transformedPath = { path, matrix }; }
}

function makeRuntime() {
  globalThis.Path2D = MockPath2D;
  globalThis.document = {
    getElementById() { return null; },
    createElement() {
      return { width: 1, height: 1, getContext() {
        return {
          lineWidth: 1,
          isPointInPath() { return false; },
          isPointInStroke(path, x, y) {
            const a = path.points[0], b = path.points[path.points.length - 1];
            if (!a || !b) return false;
            const dx = b[0] - a[0], dy = b[1] - a[1];
            const length2 = dx * dx + dy * dy;
            const along = length2 ? ((x - a[0]) * dx + (y - a[1]) * dy) / length2 : 0;
            const radius = this.lineWidth / 2;
            if (this.lineCap === 'butt' && (along < 0 || along > 1)) return false;
            if (this.lineCap === 'square' && length2) {
              const extension = radius / Math.sqrt(length2);
              const across = Math.abs((x - a[0]) * dy - (y - a[1]) * dx) / Math.sqrt(length2);
              return along >= -extension && along <= 1 + extension && across <= radius;
            }
            const t = Math.max(0, Math.min(1, along));
            const px = a[0] + t * dx, py = a[1] + t * dy;
            return Math.hypot(x - px, y - py) <= this.lineWidth / 2;
          },
        };
      } };
    },
  };
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

describe('Graphics stroke shape hit testing', () => {
  it('includes line thickness in bounds and detects points on the stroke only', () => {
    const { builtins } = makeRuntime();
    const shape = new builtins.Shape();
    shape.graphics.lineStyle(4, 0x000000);
    shape.graphics.moveTo(0, 0);
    shape.graphics.lineTo(10, 0);

    const bounds = shape.graphics.getBounds();
    expect([bounds.x, bounds.y, bounds.width, bounds.height]).toEqual([-2, -2, 14, 4]);
    expect(shape.hitTestPoint(5, 1, true)).toBe(true);
    expect(shape.hitTestPoint(5, 3, true)).toBe(false);
    expect(shape.hitTestPoint(5, 1, false)).toBe(true);
  });

  it('keeps paint and hit-test caps aligned and resets the Canvas style between paths', () => {
    const { builtins } = makeRuntime();
    const graphics = new builtins.Graphics();
    graphics.lineStyle(4, 0, 1, false, 'normal', 'none');
    graphics.moveTo(0, 0); graphics.lineTo(10, 0);
    graphics.lineStyle(4, 0, 1, false, 'normal', 'square');
    graphics.moveTo(0, 10); graphics.lineTo(10, 10);
    graphics.lineStyle(4);
    graphics.moveTo(0, 20); graphics.lineTo(10, 20);

    expect(graphics.containsPoint(-1, 0)).toBe(false);
    expect(graphics.containsPoint(-1.8, 11.8)).toBe(true);
    expect(graphics.containsPoint(-1.8, 21.8)).toBe(false);
    const caps = [];
    graphics._paint({ stroke() { caps.push(this.lineCap); } });
    expect(caps).toEqual(['butt', 'square', 'round']);
  });

  it('preserves the two stroke styles and the current pen position inside a single fill', () => {
    const { builtins } = makeRuntime();
    const graphics = new builtins.Graphics();
    graphics.beginFill(0x123456);
    graphics.lineStyle(2, 0xff0000, 1, false, 'normal', 'round', 'miter', 8);
    graphics.moveTo(0, 0); graphics.lineTo(10, 0);
    graphics.lineStyle(6, 0x0000ff, 1, false, 'normal', 'square', 'bevel');
    graphics.lineTo(10, 10);
    graphics.endFill();

    const fills = [], strokes = [];
    graphics._paint({
      fill(path) { fills.push(path.points); },
      stroke(path) { strokes.push([path.points, this.lineWidth, this.lineCap, this.lineJoin, this.miterLimit, this.strokeStyle]); },
    });
    expect(fills).toEqual([[[0, 0], [10, 0], [10, 10]]]);
    expect(strokes).toEqual([
      [[[0, 0], [10, 0]], 2, 'round', 'miter', 8, '#ff0000'],
      [[[10, 0], [10, 10]], 6, 'square', 'bevel', 3, '#0000ff'],
    ]);
    expect(graphics.containsPoint(5, 2)).toBe(false);
    expect(graphics.containsPoint(12, 5)).toBe(true);
  });

  it('includes acute miters in the bounds gate and forwards their limit to the Canvas hit test', () => {
    const { builtins } = makeRuntime();
    const shape = new builtins.Shape();
    shape.graphics.lineStyle(4, 0, 1, false, 'normal', 'none', 'miter', 9);
    shape.graphics.moveTo(0, 0); shape.graphics.lineTo(10, 0); shape.graphics.lineTo(0, 2);
    builtins.Graphics._hitCtx = {
      isPointInStroke(path, x, y) {
        expect(path.points).toEqual([[0, 0], [10, 0], [0, 2]]);
        expect([this.lineCap, this.lineJoin, this.miterLimit]).toEqual(['butt', 'miter', 9]);
        return x === 20 && y === 0;
      },
    };
    expect(shape.hitTestPoint(20, 0, true)).toBe(true);
  });

  it('bounds and hit tests a stroked rounded rectangle through its recorded curves', () => {
    const { builtins } = makeRuntime();
    const graphics = new builtins.Graphics();
    graphics.lineStyle(4, 0);
    graphics.drawRoundRect(10, 20, 40, 20, 10, 10);
    expect(graphics.getBounds()).toMatchObject({ x: 8, y: 18, width: 44, height: 24 });
    builtins.Graphics._hitCtx = { isPointInStroke(path, x, y) { return path instanceof MockPath2D && x === 15 && y === 20; } };
    expect(graphics.containsPoint(15, 20)).toBe(true);
  });

  it.each([
    ['normal', [2, 0, 0, 3, 10, 20], [[0, 0], [10, 0]], true, true],
    ['horizontal', [1, 0, 0, 3, 10, 20], [[0, 0], [20, 0]], true, false],
    ['vertical', [2, 0, 0, 1, 10, 20], [[0, 0], [10, 0]], false, true],
    ['none', [1, 0, 0, 1, 0, 0], [[10, 20], [30, 20]], false, false],
  ])('uses the %s pen transform and matches its shape hits', (mode, pen, points, crossesY, crossesX) => {
    const { builtins } = makeRuntime();
    const shape = new builtins.Shape();
    Object.assign(shape, { x: 10, y: 20, scaleX: 2, scaleY: 3 });
    shape.graphics.lineStyle(2, 0, 1, false, mode, 'none');
    shape.graphics.moveTo(0, 0); shape.graphics.lineTo(10, 0);
    shape.graphics.moveTo(10, 0); shape.graphics.lineTo(10, 10);

    let transform = [2, 0, 0, 3, 10, 20];
    const calls = [];
    shape.graphics._paint({
      getTransform() { return { a: 2, b: 0, c: 0, d: 3, e: 10, f: 20 }; },
      save() {}, restore() {},
      setTransform(...value) { transform = value; },
      stroke(path) { calls.push({ points: path.points.slice(0, 2), transform, width: this.lineWidth }); },
    });
    expect(calls).toEqual([{ points, transform: pen, width: 2 }]);

    shape.graphics.clear();
    shape.graphics.lineStyle(2, 0, 1, false, mode, 'none');
    shape.graphics.moveTo(0, 0); shape.graphics.lineTo(10, 0);
    expect(shape.hitTestPoint(20, 22, true)).toBe(crossesY);
    shape.graphics.clear();
    shape.graphics.lineStyle(2, 0, 1, false, mode, 'none');
    shape.graphics.moveTo(10, 0); shape.graphics.lineTo(10, 10);
    expect(shape.hitTestPoint(31.5, 35, true)).toBe(crossesX);
  });

  it('snaps nested stroke anchors in stage pixels without snapping controls or fill anchors', () => {
    const { builtins } = makeRuntime();
    const parent = new builtins.Sprite();
    Object.assign(parent, { x: 10.4, y: 20.6, rotation: 90, scaleX: 2, scaleY: 3 });
    const shape = new builtins.Shape();
    parent.addChild(shape);
    shape.graphics.beginFill(0);
    shape.graphics.lineStyle(2, 0, 1, true, 'none', 'square');
    shape.graphics.moveTo(0, 0); shape.graphics.curveTo(5, 2, 10, 0);
    shape.graphics.endFill();

    const fills = [], strokes = [];
    shape.graphics._paint({
      getTransform() { return { a: 0, b: 2, c: -3, d: 0, e: 10.4, f: 20.6 }; },
      fill(path) { fills.push(path); },
      stroke(path) { strokes.push(path); },
      save() {}, restore() {}, setTransform() {},
    });
    expect(fills[0].points).toEqual([[0, 0], [10, 0]]);
    expect(strokes[0].points).toEqual([[10, 21], [10, 41]]);
    expect(strokes[0].controls).toEqual([[4.4, 30.6]]);
    expect(shape.hitTestPoint(9.1, 20.1, true)).toBe(true);
    expect(shape.hitTestPoint(11.1, 30, true)).toBe(false);
  });

  it('keeps a fixed-width pen under contraction when the painted stroke exceeds local bounds', () => {
    const { builtins } = makeRuntime();
    const shape = new builtins.Shape();
    shape.scaleY = 0.25;
    shape.graphics.lineStyle(2, 0, 1, false, 'none');
    shape.graphics.moveTo(0, 0); shape.graphics.lineTo(10, 0);
    expect(shape.hitTestPoint(5, 0.9, true)).toBe(true);
    expect(shape.hitTestPoint(5, 1.1, true)).toBe(false);
  });

  it('paints explicit zero-width hairlines at one output pixel while omitted width disables the stroke', () => {
    const { builtins } = makeRuntime();
    const shape = new builtins.Shape();
    Object.assign(shape, { x: 10, y: 20, scaleX: 3, scaleY: 4 });
    const graphics = shape.graphics;
    graphics.lineStyle(0, 0, 1, false, 'normal', 'none');
    graphics.moveTo(0, 0); graphics.lineTo(10, 0);
    graphics.lineStyle();
    graphics.moveTo(0, 1); graphics.lineTo(10, 1);

    const strokes = [];
    graphics._paint({
      getTransform() { return { a: 3, b: 0, c: 0, d: 4, e: 10, f: 20 }; },
      setTransform(...value) { this.pen = value; }, save() {}, restore() {},
      stroke(path) { strokes.push([this.pen, this.lineWidth, path.points]); },
    });
    expect(strokes).toEqual([[[1, 0, 0, 1, 0, 0], 1, [[10, 20], [40, 20]]]]);
    expect(graphics.getBounds()).toMatchObject({ x: -0.5, y: -0.5, width: 11, height: 2 });
    expect(shape.hitTestPoint(20, 20.49, true)).toBe(true);
    expect(shape.hitTestPoint(20, 20.51, true)).toBe(false);
    expect(shape.hitTestPoint(20, 24, true)).toBe(false);
  });

  it.each([[0.6, 0.5, 0.5], [1.1, 1, 0]])(
    'rounds a hinted %s px line to its output width and aligns straight stroke edges',
    (width, expectedWidth, stageY) => {
      const { builtins } = makeRuntime();
      const shape = new builtins.Shape();
      Object.assign(shape, { x: 0.2, y: 0.3, scaleX: 2, scaleY: 2 });
      shape.graphics.lineStyle(width, 0, 1, true, 'normal', 'none');
      shape.graphics.moveTo(0, 0); shape.graphics.lineTo(10, 0);
      const strokes = [];
      shape.graphics._paint({
        getTransform() { return { a: 2, b: 0, c: 0, d: 2, e: 0.2, f: 0.3 }; },
        stroke(path) { strokes.push([this.lineWidth, path.points]); },
      });
      expect(strokes[0][0]).toBe(expectedWidth);
      for (const [, y] of strokes[0][1]) expect(2 * y + 0.3).toBeCloseTo(stageY);
      expect(shape.hitTestPoint(5, stageY + expectedWidth - 0.01, true)).toBe(true);
      expect(shape.hitTestPoint(5, stageY + expectedWidth + 0.01, true)).toBe(false);
    });

  it('hints analytic circle extrema and uses the same arc and width for shape hits', () => {
    const { builtins } = makeRuntime();
    const shape = new builtins.Shape();
    Object.assign(shape, { x: 0.3, y: 0.4, scaleX: 2, scaleY: 3 });
    const graphics = shape.graphics;
    graphics.beginFill(0xffffff);
    graphics.lineStyle(0.8, 0, 1, true, 'none');
    graphics.drawCircle(3, 4, 2.2);
    const fills = [], strokes = [];
    graphics._paint({
      getTransform() { return { a: 2, b: 0, c: 0, d: 3, e: 0.3, f: 0.4 }; },
      save() {}, restore() {}, setTransform() {},
      fill(path) { fills.push(path); },
      stroke(path) { strokes.push([this.lineWidth, path.transformedPath]); },
    });
    expect(fills[0].arcs).toEqual([[3, 4, 2.2, 0, Math.PI * 2]]);
    expect(strokes[0][0]).toBe(1);
    const { matrix, path } = strokes[0][1];
    expect(path.arcs).toEqual(fills[0].arcs);
    expect(matrix.a * (3 - 2.2) + matrix.e).toBeCloseTo(1.5);
    expect(matrix.a * (3 + 2.2) + matrix.e).toBeCloseTo(10.5);
    expect(matrix.d * (4 - 2.2) + matrix.f).toBeCloseTo(5.5);
    expect(matrix.d * (4 + 2.2) + matrix.f).toBeCloseTo(19.5);
    builtins.Graphics._hitCtx = {
      isPointInPath() { return false; },
      isPointInStroke(candidate, x, y) {
        expect(candidate.transformedPath).toEqual(strokes[0][1]);
        expect(this.lineWidth).toBe(strokes[0][0]);
        return Math.abs(x - 10.5) <= this.lineWidth / 2 && Math.abs(y - 12.5) < 1e-8;
      },
    };
    expect(shape.hitTestPoint(10.95, 12.5, true)).toBe(true);
    expect(shape.hitTestPoint(11.05, 12.5, true)).toBe(false);
  });

  it('keeps a tiny analytic circle when snapping would collapse its bounds', () => {
    const { builtins } = makeRuntime();
    const graphics = new builtins.Graphics();
    graphics.lineStyle(1, 0, 1, true);
    graphics.drawCircle(0.5, 0.5, 0.1);
    const strokes = [];
    graphics._paint({ stroke(path) { strokes.push(path); } });
    expect(strokes[0].arcs).toEqual([[0.5, 0.5, 0.1, 0, Math.PI * 2]]);
    expect(strokes[0].transformedPath).toBeUndefined();
  });

  it('moves circle strokes into the same fixed-width pen coordinates without flattening the arc', () => {
    const { builtins } = makeRuntime();
    const graphics = new builtins.Graphics();
    graphics.lineStyle(2, 0, 1, false, 'none');
    graphics.drawCircle(10, 20, 5);
    const matrix = { a: 2, b: 0, c: 0, d: 3, tx: 7, ty: 9 };
    const { tx, ty, ...basis } = matrix;
    let painted;
    graphics._paint({
      getTransform() { return { ...basis, e: tx, f: ty }; },
      save() {}, restore() {}, setTransform() {},
      stroke(path) { painted = path.transformedPath; },
    });
    expect(painted.matrix).toEqual({ ...basis, e: tx, f: ty });
    expect(painted.path.arcs).toEqual([[10, 20, 5, 0, Math.PI * 2]]);
    builtins.Graphics._hitCtx = {
      isPointInStroke(path, x, y) {
        expect(path.transformedPath).toEqual(painted);
        expect([x, y]).toEqual([37, 69]);
        return true;
      },
    };
    expect(graphics.containsPoint(15, 20, matrix)).toBe(true);
  });

  it('replays Graphics.drawPath commands and applies the even-odd fill rule', () => {
    const { builtins } = makeRuntime();
    const commands = builtins.GraphicsPathCommand;
    const graphics = new builtins.Graphics();
    graphics.beginFill(0x123456);
    graphics.drawPath([
      commands.MOVE_TO, commands.LINE_TO, commands.CURVE_TO,
      commands.WIDE_MOVE_TO, commands.WIDE_LINE_TO, commands.CUBIC_CURVE_TO,
    ], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22], 'evenOdd');
    graphics.endFill();

    const pathCommands = graphics._cmds.filter(command => ['M', 'L', 'Q', 'C'].includes(command.op));
    expect(pathCommands.map(command => command.op)).toEqual(['M', 'L', 'Q', 'M', 'L', 'C']);
    expect(pathCommands[3]).toMatchObject({ x: 11, y: 12 });
    expect(pathCommands[4]).toMatchObject({ x: 15, y: 16 });

    const fillRules = [];
    graphics._paint({ fill() { fillRules.push(arguments[1]); }, stroke() {} });
    expect(fillRules).toEqual(['evenodd']);
  });

  it('draws indexed triangles and applies positive/negative culling', () => {
    const { builtins } = makeRuntime();
    const graphics = new builtins.Graphics();
    graphics.beginFill(0xffffff);
    graphics.drawTriangles([0, 0, 10, 0, 0, 10, 0, 0, 0, 10, 10, 0], null, null, 'positive');
    const geometry = graphics._cmds.filter(command => ['M', 'L', 'Z'].includes(command.op));
    expect(geometry.map(command => command.op)).toEqual(['M', 'L', 'L', 'Z']);
    expect(geometry[0]).toMatchObject({ x: 0, y: 0 });
    expect(geometry[2]).toMatchObject({ x: 10, y: 0 });
  });

  it('uses triangle geometry for Graphics bounds and hit checks', () => {
    const { builtins } = makeRuntime();
    const graphics = new builtins.Graphics();
    graphics.beginFill(0xffffff);
    graphics.drawTriangles([0, 0, 10, 0, 0, 10]);
    expect(graphics.getBounds()).toMatchObject({ x: 0, y: 0, width: 10, height: 10 });
    builtins.Graphics._hitCtx = {
      isPointInPath(path, x, y) {
        const [a, b, c] = path.points;
        if (!a || !b || !c) return false;
        const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        const u = ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / area;
        const v = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / area;
        return u >= 0 && v >= 0 && u + v <= 1;
      },
    };
    expect(graphics.containsPoint(2, 2)).toBe(true);
    expect(graphics.containsPoint(9, 9)).toBe(false);
  });

  it('maps bitmap fill UVs to textured triangles and bounds their geometry', () => {
    const { builtins } = makeRuntime();
    const graphics = new builtins.Graphics();
    const image = { width: 8, height: 8 };
    graphics.beginBitmapFill(image);
    graphics.drawTriangles([0, 0, 8, 0, 0, 8], null, [0, 0, 1, 0, 0, 1]);
    expect(graphics.getBounds()).toMatchObject({ x: 0, y: 0, width: 8, height: 8 });

    const calls = { transforms: [], draws: 0, clips: 0 };
    const ctx = {
      createPattern() { return {}; }, save() {}, restore() {},
      clip() { calls.clips++; },
      transform(...matrix) { calls.transforms.push(matrix); },
      drawImage(source, x, y) { expect(source).toBe(image); expect([x, y]).toEqual([0, 0]); calls.draws++; },
      fill() {}, stroke() {},
    };
    graphics._paint(ctx);
    expect(calls.draws).toBe(1);
    expect(calls.clips).toBe(1);
    expect(calls.transforms[0]).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('paints and hit tests the same hinted outline around bitmap triangles', () => {
    const { builtins } = makeRuntime();
    const graphics = new builtins.Graphics();
    graphics.beginBitmapFill({ width: 8, height: 8 });
    graphics.lineStyle(2, 0, 1, true, 'none');
    graphics.drawTriangles([0, 0, 8, 0, 0, 8], null, [0, 0, 1, 0, 0, 1]);
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0.6, ty: 0.4 };
    const paints = [];
    graphics._paint({
      getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0.6, f: 0.4 }; },
      createPattern() { return {}; },
      save() {}, restore() {}, clip() {}, transform() {}, setTransform() {},
      drawImage() { paints.push('bitmap'); },
      stroke(path) { paints.push(path.points); },
    });
    expect(paints).toEqual(['bitmap', [[1, 0], [9, 0], [1, 8]]]);
    builtins.Graphics._hitCtx = {
      isPointInPath() { return false; },
      isPointInStroke(path) { expect(path.points).toEqual(paints[1]); return true; },
    };
    expect(graphics.containsPoint(4, 0, matrix)).toBe(true);
  });

  it('subdivides perspective UVT triangles and falls back to vector fill without a bitmap', () => {
    const { builtins } = makeRuntime();
    const textured = new builtins.Graphics();
    const image = { width: 16, height: 16 };
    textured.beginBitmapFill(image);
    textured.drawTriangles([0, 0, 16, 0, 0, 16], null, [0, 0, 1, 1, 0, 1, 1, 1, 4]);
    let draws = 0;
    textured._paint({ createPattern() { return {}; }, save() {}, restore() {}, clip() {}, transform() {}, drawImage() { draws++; }, fill() {}, stroke() {} });
    expect(draws).toBeGreaterThan(1);

    const vector = new builtins.Graphics();
    vector.beginFill(0xffffff);
    vector.drawTriangles([0, 0, 10, 0, 0, 10], null, [0, 0, 1, 0, 0, 1]);
    let fills = 0;
    vector._paint({ fill() { fills++; }, stroke() {} });
    expect(fills).toBe(1);
  });

  it('draws ellipses as closed cubic paths with geometry bounds', () => {
    const { builtins } = makeRuntime();
    const graphics = new builtins.Graphics();
    graphics.drawEllipse(10, 20, 40, 20);
    expect(graphics._cmds.filter(command => command.op === 'C')).toHaveLength(4);
    expect(graphics._cmds.some(command => command.op === 'Z')).toBe(true);
    expect(graphics.getBounds()).toMatchObject({ x: 10, y: 20, width: 40, height: 20 });
  });

  it('draws independently rounded rectangle corners', () => {
    const { builtins } = makeRuntime();
    const graphics = new builtins.Graphics();
    graphics.drawRoundRectComplex(0, 0, 100, 60, 4, 5, 12, 13, 20, 21, 8, 9);
    const curves = graphics._cmds.filter(command => command.op === 'C');
    expect(curves).toHaveLength(4);
    expect(curves[0]).toMatchObject({ x: 100, y: 13 });
    expect(curves[2]).toMatchObject({ x: 0, y: 39 });
    expect(graphics.getBounds()).toMatchObject({ x: 0, y: 0, width: 100, height: 60 });
  });
});
