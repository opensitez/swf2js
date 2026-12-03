import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

it('keeps a brush active across closed Graphics primitives until the script ends or changes it', () => {
  const fills = [];
  const ctx = {
    fill(path) { fills.push({ color: this.fillStyle, moves: path.moves }); },
  };
  class Path2D {
    moves = [];
    moveTo(x, y) { this.moves.push([x, y]); }
    lineTo() {}
    bezierCurveTo() {}
    arc() {}
    closePath() {}
  }
  runInNewContext(`${SWFLIB_SOURCE}
    const graphics = new __swoof_swflib.builtins.Graphics();
    graphics.beginFill(0x112233);
    graphics.drawRect(0, 0, 10, 10);
    graphics.drawCircle(30, 10, 5);
    graphics.drawEllipse(45, 5, 10, 10);
    graphics.drawRoundRectComplex(60, 2, 12, 16, 1, 1, 1, 1, 1, 1, 1, 1);
    graphics.endFill();
    graphics.drawRect(80, 0, 10, 10);
    graphics.beginFill(0x4488cc);
    graphics.drawRect(100, 0, 10, 10);
    graphics._paint(ctx);
  `, { Path2D, ctx });

  expect(fills).toEqual([
    { color: '#112233', moves: [[0, 0], [35, 10], [55, 10], [61, 2]] },
    { color: '#4488cc', moves: [[100, 0]] },
  ]);
});
