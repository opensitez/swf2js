import { describe, expect, it } from 'vitest';
import { generateTimelineEngine, hitTestButtonRecords, prepareStrokeOutput } from '../transpiler/timeline/timeline-codegen.js';
import { hitTestAvm1ClipGeometry } from '../transpiler/avm1/avm1-transpiler.js';

describe('DefineShape2/4 non-scaling strokes', () => {
  it('keeps both-axis no-scale stroke width fixed under rotated anisotropic transforms', () => {
    const matrix = { a: 0, b: 3, c: -0.5, d: 0, tx: 400, ty: 200 };
    const commands = [['M', 0, 0], ['L', 10, 0]];
    const plan = prepareStrokeOutput({ width: 2.5, noHScale: true, noVScale: true }, commands, matrix);

    expect(plan.outputSpace).toBe(true);
    expect(plan.width).toBe(2.5);
    expect(plan.commands).toEqual([['M', 20, 10], ['L', 20, 40]]);
  });

  it('transforms fill-based strokes into output space with their geometry', () => {
    const matrix = { a: 2, b: 0, c: 0, d: 3, tx: 200, ty: 400 };
    const fill = { type: 'linear', matrix: { a: 0.5, b: 0, c: 0, d: 0.5, tx: 4, ty: 5 }, stops: [] };
    const plan = prepareStrokeOutput({ width: 1, noHScale: true, noVScale: true, fill }, [], matrix);

    expect(plan.fill.matrix).toEqual({ a: 1, b: 0, c: 0, d: 1.5, tx: 18, ty: 35 });
  });

  it.each([
    ['noHScale', { noHScale: true, width: 2 }, 2, [0, 1, -0.5, 0, 20, 10], [[0, 0], [30, 0]], [1.5, 0, 0, 0.5, 12, 5]],
    ['noVScale', { noVScale: true, width: 2 }, 2, [0, 3, -1, 0, 20, 10], [[0, 0], [10, 0]], [0.5, 0, 0, 0.25, 4, 2.5]],
    ['hairline', { width: 0 }, 1, [1, 0, 0, 1, 0, 0], [[20, 10], [20, 40]], [0, 1.5, -0.25, 0, 17.5, 22]],
    ['hinted hairline', { width: 0, pixelHinting: true }, 1, [1, 0, 0, 1, 0, 0], [[20.5, 10], [20.5, 40]], [0, 1.5, -0.25, 0, 17.5, 22]],
  ])('paints authored %s strokes in pen space with a matching fill matrix', (_mode, style, width, pen, points, fillMatrix) => {
    const matrix = { a: 0, b: 3, c: -0.5, d: 0, tx: 400, ty: 200 };
    const fill = { type: 'bitmap', bitmapId: 4, repeat: true, smoothed: false,
      matrix: { a: 0.5, b: 0, c: 0, d: 0.5, tx: 4, ty: 5 } };
    const engine = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId: 1, matrix }] }],
      characters: { 1: { type: 'shape', draws: [{
        stroke: { ...style, startCap: 1, endCap: 1, fill },
        path: [['M', 0, 0], ['L', 10, 0]],
      }] } },
    }, { frameCount: 1 });
    const strokes = [];
    const context = {
      save() {}, restore() {}, fillRect() {}, fillText() {},
      setTransform(...value) { this.transform = value; },
      createPattern() {
        return { setTransform(value) { this.matrix = value.values; } };
      },
      stroke(path) {
        strokes.push({
          pen: this.transform, width: this.lineWidth, points: path.points, fillMatrix: this.strokeStyle.matrix,
        });
      },
    };
    const Path2D = class {
      points = [];
      moveTo(x, y) { this.points.push([x, y]); }
      lineTo(x, y) { this.points.push([x, y]); }
    };
    const DOMMatrix = class { constructor(values) { this.values = values; } };
    new Function('ctx', 'window', 'Path2D', 'DOMMatrix', 'document', `
      var BACKGROUND = '#000', STAGE_WIDTH = 100, STAGE_HEIGHT = 100, FRAME_RATE = 24;
      var loaded = { 4: {} };
      ${engine}
      timeline.render();
    `)(context, { __swoof: {} }, Path2D, DOMMatrix, undefined);

    expect(strokes).toEqual([{ pen, width, points, fillMatrix }]);
  });

  it.each([
    ['noHScale', [['M', 0, 0], ['L', 0, 10]], [17.5, 10.8], [17.5, 11.5], true],
    ['noVScale', [['M', 0, 0], ['L', 10, 0]], [20.8, 25], [21.2, 25], false],
  ])('uses authored %s pen geometry in nested button records and AVM1 shape hits',
    (flag, path, inside, outside, normalReachesOutside) => {
      const matrix = { a: 0, b: 3, c: -0.5, d: 0, tx: 400, ty: 200 };
      const placement = { characterId: 1, matrix, depth: 1 };
      const line = { width: 2, startCap: 1, endCap: 1 };
      const characters = {
        1: { type: 'shape', draws: [{ stroke: line, path }] },
        2: { type: 'sprite', frames: [{ places: [placement] }] },
      };
      const buttonRecords = [{ characterId: 2, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 100, ty: 0 } }];
      const clip = { x: 5, _swoofCharacterId: 2 };
      function hits(point) {
        return [
          hitTestButtonRecords(characters, buttonRecords, null, point[0] + 5, point[1]),
          hitTestAvm1ClipGeometry(characters, clip, point[0] + 5, point[1]),
        ];
      }
      expect(hits(normalReachesOutside ? outside : inside)).toEqual([normalReachesOutside, normalReachesOutside]);
      line[flag] = true;
      expect(hits(inside)).toEqual([true, true]);
      expect(hits(outside)).toEqual([false, false]);
    });

  it('hit tests one device pixel for authored hairlines under nested nonuniform scale', () => {
    const matrix = { a: 0, b: 4, c: -3, d: 0, tx: 400, ty: 200 };
    const characters = {
      1: { type: 'shape', draws: [{
        stroke: { width: 0, startCap: 1, endCap: 1 },
        path: [['M', 0, 0], ['L', 10, 0]],
      }] },
      2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1, matrix }] }] },
    };
    const clip = { _swoofCharacterId: 2 };
    const records = [{ characterId: 2 }];
    expect(hitTestButtonRecords(characters, records, null, 20.4, 30)).toBe(true);
    expect(hitTestButtonRecords(characters, records, null, 20.6, 30)).toBe(false);
    expect(hitTestAvm1ClipGeometry(characters, clip, 20.4, 30)).toBe(true);
    expect(hitTestAvm1ClipGeometry(characters, clip, 20.6, 30)).toBe(false);
  });

  it('hit tests only the shifted centerline of a hinted authored stroke', () => {
    const characters = { 1: { type: 'shape', draws: [{
      stroke: { width: 0.2, noVScale: true, pixelHinting: true, startCap: 1, endCap: 1 },
      path: [['M', 0, 0], ['L', 10, 0]],
    }] } };
    const matrix = { a: 2, b: 0, c: 0, d: 3, tx: 0, ty: 12 };
    const records = [{ characterId: 1, matrix }];
    expect(hitTestButtonRecords(characters, records, null, 5, 1)).toBe(true);
    expect(hitTestButtonRecords(characters, records, null, 5, 0.6)).toBe(false);
  });

  it('emits identity-space stroke painting while ordinary strokes keep the object transform', () => {
    const engine = generateTimelineEngine({ frames: [], characters: {} }, {
      frameRate: 24, frameCount: 1, stageW: 320, stageH: 240, backgroundColor: '#000',
    });
    expect(engine).toContain('var strokePlan = prepareStrokeOutput(d.stroke, d.path, m, true);');
    expect(engine).toContain('if (strokePlan.outputSpace) ctx.setTransform(1, 0, 0, 1, 0, 0);');
    expect(engine).toContain('ctx.lineWidth = strokePlan.width;');
  });
});
