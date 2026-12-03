import { expect, it } from 'vitest';
import { structureCfg } from '../transpiler/cfg-structurer.js';

it('preserves a shared loop increment when the switch dispatch follows its arms', () => {
  // SFH2 MotionBase.initFilters jumps to the shared increment either directly
  // or after looking up and appending a filter in physically earlier blocks.
  const source = structureCfg([
    { id: 0, stmts: ['let frame = 0;'], term: 'jump', next: 10 },
    { id: 10, stmts: ['checkBudget();'], term: 'branch', cond: 'frame < 4', trueTarget: 20, falseTarget: 100 },
    { id: 20, stmts: [], term: 'branch', cond: 'frame === 0', trueTarget: 90, falseTarget: 60 },
    { id: 30, stmts: ['out.push(["gradient", frame]);'], term: 'jump', next: 80 },
    { id: 40, stmts: ['out.push(["standard", frame]);'], term: 'jump', next: 80 },
    { id: 60, stmts: [], term: 'switch', switchExpr: 'frame % 2', switchDefault: 40, switchCases: [{ values: [0], target: 30 }] },
    { id: 80, stmts: ['out.push(["append", frame]);'], term: 'jump', next: 90 },
    { id: 90, stmts: ['frame++;'], term: 'jump', next: 10 },
    { id: 100, stmts: ['return out;'], term: 'return' },
  ]).join('\n');
  const run = new Function('checkBudget', 'out', source);
  let remaining = 5;
  const checkBudget = () => {
    if (--remaining < 0) throw new Error('Filter loop did not advance');
  };
  expect(run(checkBudget, [])).toEqual([
    ['standard', 1], ['append', 1], ['gradient', 2], ['append', 2], ['standard', 3], ['append', 3],
  ]);
});

it('runs a case body both on direct dispatch and on fallthrough from another case', () => {
  // SFH2 Menu.MouseDown can enter the save loop either through the local
  // picker directly or through the sponsor picker’s login check.
  const source = structureCfg([
    { id: 0, stmts: [], term: 'jump', next: 60 },
    { id: 10, stmts: [], term: 'branch', cond: 'loginOpen', trueTarget: 20, falseTarget: 15 },
    { id: 15, stmts: ['out.push("login");'], term: 'fallthrough', next: 30 },
    { id: 20, stmts: ['return out;'], term: 'return' },
    { id: 30, stmts: ['const slot = "save";', 'out.push(slot);'], term: 'jump', next: 70 },
    { id: 40, stmts: ['out.push("default");'], term: 'jump', next: 70 },
    { id: 60, stmts: [], term: 'switch', switchExpr: 'page', switchDefault: 40,
      switchCases: [{ values: [1], target: 10 }, { values: [2], target: 30 }] },
    { id: 70, stmts: ['out.push("after");', 'return out;'], term: 'return' },
  ]).join('\n');
  const run = new Function('page', 'loginOpen', 'out', source);
  expect(run(1, false, [])).toEqual(['login', 'save', 'after']);
  expect(run(1, true, [])).toEqual([]);
  expect(run(2, true, [])).toEqual(['save', 'after']);
  expect(run(3, true, [])).toEqual(['default', 'after']);
});

it('runs the continuation after independent branches with backward switch dispatches', () => {
  // SFH3 Game.EnterFrame tests each tutorial flag independently, then steps
  // physics. Each switch is stored after its cases in the original ABC.
  const source = structureCfg([
    { id: 0, stmts: [], term: 'branch', cond: 'tutorial', trueTarget: 30, falseTarget: 40 },
    { id: 10, stmts: ['out.push("tutorial");'], term: 'jump', next: 40 },
    { id: 20, stmts: [], term: 'jump', next: 40 },
    { id: 30, stmts: [], term: 'switch', switchExpr: 'phase', switchDefault: 20,
      switchCases: [{ values: [0], target: 10 }] },
    { id: 40, stmts: [], term: 'branch', cond: 'bonus', trueTarget: 70, falseTarget: 80 },
    { id: 50, stmts: ['out.push("bonus");'], term: 'jump', next: 80 },
    { id: 60, stmts: [], term: 'jump', next: 80 },
    { id: 70, stmts: [], term: 'switch', switchExpr: 'phase', switchDefault: 60,
      switchCases: [{ values: [0], target: 50 }] },
    { id: 80, stmts: ['out.push("physics");', 'return out;'], term: 'return' },
  ]).join('\n');
  const run = new Function('tutorial', 'bonus', 'phase', 'out', source);
  expect(run(true, true, 0, [])).toEqual(['tutorial', 'bonus', 'physics']);
  expect(run(true, false, 0, [])).toEqual(['tutorial', 'physics']);
  expect(run(false, true, 0, [])).toEqual(['bonus', 'physics']);
  expect(run(true, true, 1, [])).toEqual(['physics']);
  expect(run(false, false, 0, [])).toEqual(['physics']);
});

it('takes the loop increment when a nested collision test skips its own join', () => {
  // SFH3 Bullet.hitTestAll converges standing and crouching hits at PC 795.
  // A miss in either stance, or skipping the shooter, goes to PC 997 instead.
  const source = structureCfg([
    { id: 0, stmts: ['var index = 0;'], term: 'jump', next: 100 },
    { id: 10, stmts: ['checkBudget();'], term: 'branch', cond: 'units[index] !== shooter', trueTarget: 30, falseTarget: 20 },
    { id: 20, stmts: [], term: 'jump', next: 90 },
    { id: 30, stmts: [], term: 'branch', cond: 'units[index].crouching', trueTarget: 50, falseTarget: 40 },
    { id: 40, stmts: [], term: 'branch', cond: 'units[index].standingHit', trueTarget: 60, falseTarget: 45 },
    { id: 45, stmts: [], term: 'jump', next: 90 },
    { id: 50, stmts: [], term: 'branch', cond: 'units[index].crouchingHit', trueTarget: 60, falseTarget: 55 },
    { id: 55, stmts: [], term: 'jump', next: 90 },
    { id: 60, stmts: ['hits.push(index);'], term: 'branch', cond: 'units[index].directHit', trueTarget: 70, falseTarget: 90 },
    { id: 70, stmts: ['return index;'], term: 'return' },
    { id: 90, stmts: ['index++;'], term: 'fallthrough', next: 100 },
    { id: 100, stmts: [], term: 'branch', cond: 'index < units.length', trueTarget: 10, falseTarget: 110 },
    { id: 110, stmts: ['return -1;'], term: 'return' },
  ]).join('\n');
  const run = new Function('units', 'shooter', 'hits', 'checkBudget', source);
  const shooter = { standingHit: true, directHit: true };
  const units = [shooter, {}, { crouching: true }, { standingHit: true }, { crouching: true, crouchingHit: true, directHit: true }];
  for (const [candidates, expected] of [[units, 4], [units.slice(0, 4), -1]]) {
    const hits = [];
    let remaining = candidates.length;
    const result = run(candidates, shooter, hits, () => {
      if (--remaining < 0) throw new Error('Collision loop did not advance');
    });
    expect(result).toBe(expected);
    expect(hits).toEqual(expected < 0 ? [3] : [3, 4]);
  }
});
