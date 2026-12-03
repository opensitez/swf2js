import { describe, expect, it } from 'vitest';
import { pixelHintPath, generateTimelineEngine, hitTestButtonRecords, prepareStrokeOutput } from '../transpiler/timeline/timeline-codegen.js';

const matrix = { a: 2, b: 0, c: 0, d: 3, tx: 13, ty: 7 };

function toStage(x, y) {
  return { x: matrix.a * x + matrix.c * y + matrix.tx / 20, y: matrix.b * x + matrix.d * y + matrix.ty / 20 };
}

describe('DefineShape4 pixel hinting', () => {
  it('snaps MoveTo/edge anchors after the object transform while preserving Bezier controls', () => {
    const source = [['M', 1.2, 2.3], ['Q', 2.4, 3.5, 4.2, 5.1], ['L', 7.4, 8.8], ['Z']];
    const hinted = pixelHintPath(source, matrix);
    for (const index of [0, 2, 3]) {
      const command = hinted[index];
      const point = command[0] === 'Q'
        ? toStage(command[3], command[4])
        : command[0] === 'M' || command[0] === 'L' ? toStage(command[1], command[2]) : null;
      if (point) {
        expect(point.x).toBeCloseTo(Math.round(point.x), 10);
        expect(point.y).toBeCloseTo(Math.round(point.y), 10);
      }
    }
    expect(hinted[1].slice(1, 3)).toEqual(source[1].slice(1, 3));
    expect(hinted[3]).toEqual(['Z']);
    expect(source[0]).toEqual(['M', 1.2, 2.3]); // caller's geometry stays immutable
  });

  it.each([
    [0.6, 0.5, [0.5, 20.5]],
    [1.1, 1, [0, 20]],
  ])('quantizes an authored width of %s px and aligns the closed outline to the expected pixel parity',
    (width, hintedWidth, [near, far]) => {
      const path = [['M', 0, 0], ['L', 10, 0], ['L', 10, 10], ['L', 0, 10], ['Z']];
      const placement = { a: 2, b: 0, c: 0, d: 2, tx: 4, ty: 6 };
      const plan = prepareStrokeOutput({ width, pixelHinting: true }, path, placement, true);
      expect(plan.width).toBe(hintedWidth);
      const points = plan.commands.slice(0, 4).map(([, x, y]) => [2 * x + 0.2, 2 * y + 0.3]);
      const expected = [[near, near], [far, near], [far, far], [near, far]];
      for (let i = 0; i < points.length; i++) {
        expect(points[i][0]).toBeCloseTo(expected[i][0]);
        expect(points[i][1]).toBeCloseTo(expected[i][1]);
      }
    });

  it('keeps a rounded device width when zoom makes the Canvas pen narrower than one twip', () => {
    const path = [['M', 0, 0], ['L', 10, 0]];
    const placement = { a: 26, b: 0, c: 0, d: 26, tx: 0, ty: 0 };
    const plan = prepareStrokeOutput({ width: 0.05, pixelHinting: true }, path, placement, true);
    expect(plan.width * 26).toBe(1);
  });

  it('uses the hinted one-pixel stroke edges when hit testing', () => {
    const characters = { 1: { type: 'shape', draws: [{
      stroke: { width: 0.6, pixelHinting: true, startCap: 1, endCap: 1 },
      path: [['M', 0, 0], ['L', 10, 0]],
    }] } };
    const placement = { a: 2, b: 0, c: 0, d: 2, tx: 4, ty: 6 };
    const records = [{ characterId: 1, matrix: placement }];
    expect(hitTestButtonRecords(characters, records, null, 5, 0.01)).toBe(true);
    expect(hitTestButtonRecords(characters, records, null, 5, 0.99)).toBe(true);
    expect(hitTestButtonRecords(characters, records, null, 5, 1.01)).toBe(false);
  });

  it('leaves paths unchanged when the stroke transform is singular', () => {
    const path = [['M', 1.25, 3.5], ['L', 8.25, 4.5]];
    expect(pixelHintPath(path, { a: 0, b: 0, c: 0, d: 0, tx: 0, ty: 0 })).toBe(path);
  });

  it('paints a pixel-hinted stroke separately from the original fill geometry', () => {
    const path = [['M', 1.2, 2.3], ['L', 6.7, 3.1], ['L', 6.4, 7.8], ['Z']];
    const stroke = { width: 1, pixelHinting: true };
    const engine = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId: 1, matrix }] }],
      characters: { 1: { type: 'shape', evenOdd: true, draws: [
        { fill: { type: 'solid', color: '#fff' }, stroke, path },
      ] } },
    }, { frameCount: 1 });
    const fills = [], strokes = [];
    const ctx = {
      save() {}, restore() {}, setTransform() {}, fillRect() {},
      fill(outline, rule) { fills.push({ commands: outline.commands, rule }); },
      stroke(outline) { strokes.push(outline.commands); },
    };
    class Path2D {
      commands = [];
      moveTo(x, y) { this.commands.push(['M', x, y]); }
      lineTo(x, y) { this.commands.push(['L', x, y]); }
      closePath() { this.commands.push(['Z']); }
    }
    new Function('ctx', 'Path2D', `
      var BACKGROUND = '#000', STAGE_WIDTH = 320, STAGE_HEIGHT = 240, loaded = {};
      ${engine}
      timeline.render();
    `)(ctx, Path2D);

    expect(fills).toEqual([{ commands: path, rule: 'evenodd' }]);
    expect(strokes).toEqual([prepareStrokeOutput(stroke, path, matrix, true).commands]);
    expect(strokes[0]).not.toEqual(path);
  });
});
