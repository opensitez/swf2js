import { expect, it } from 'vitest';
import { structureCfg } from '../transpiler/cfg-structurer.js';
import { OP } from '../transpiler/avm1/avm1-opcodes.js';
import { transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

it('uses the original grid index when SetVariable implements a postfix increment', () => {
  function push(...values) {
    const data = values.flatMap(name => [0, ...Buffer.from(name), 0]);
    return [OP.Push, data.length, 0, ...data];
  }
  const bytes = Uint8Array.from([
    ...push('visitedIndex', 'pos'), OP.GetVariable,
    ...push('pos', 'pos'), OP.GetVariable, OP.Increment, OP.SetVariable,
    OP.SetVariable, OP.End,
  ]);
  const execute = new Function(transpileAvm1(bytes, new DiagnosticsCollector()));
  const clip = { pos: 28 };
  execute.call(clip);
  expect(clip).toEqual({ pos: 29, visitedIndex: 28 });
});

it('runs the authored Pacman ghost loop latch after either path through the update branch', () => {
  // Sprite 47, frame 1 branches over 0x113 to 0x13f when the ghost should
  // stay still. Both paths then increment i and jump to the header at 0xdc.
  const source = structureCfg([
    { id: 0xdc, stmts: [], term: 'branch', cond: 'this.i < 4', trueTarget: 0xf1, falseTarget: 0x14e },
    { id: 0xf1, stmts: [], term: 'branch', cond: '!(this.count > 6 * this.i + 10)', trueTarget: 0x13f, falseTarget: 0x113 },
    { id: 0x113, stmts: ['this.ghosts[this.i].x += 4;'], term: 'fallthrough', next: 0x13f },
    { id: 0x13f, stmts: ['this.i++;'], term: 'jump', next: 0xdc },
    { id: 0x14e, stmts: [], term: 'return' },
  ]).join('\n');
  const execute = new Function(source);
  const clip = { i: 0, count: 16, ghosts: Array.from({ length: 4 }, () => ({ x: 0 })) };

  // Bound the execution if the update arm accidentally loses its increment.
  let x = 0;
  Object.defineProperty(clip.ghosts[0], 'x', {
    get: () => x,
    set: value => {
      if (value > 4) throw new Error('Ghost loop did not advance');
      x = value;
    },
  });
  execute.call(clip);

  expect(clip.i).toBe(4);
  expect(clip.ghosts.map(ghost => ghost.x)).toEqual([4, 0, 0, 0]);
});
