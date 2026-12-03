// The decompiler is checked the way Studio uses it: ActionScript compiled to AVM1, decompiled,
// compiled again. The second decompile must give the same text (a fixpoint), and both bytecodes
// must trace the same values in the transpiler's test harness.
import { describe, expect, it } from 'vitest';
import { compileActionScript } from '../compiler/index.js';
import { decompileAvm1, DecompileError } from '../decompiler/avm1-decompiler.js';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { OP } from '../transpiler/avm1/avm1-opcodes.js';

function run(bytes) {
  const js = transpileAvm1(bytes, undefined, { timelineDeclarations: true });
  const output = [];
  new Function('console', `"use strict";\n${AVM1_RUNTIME_STUB}\n${js}`).call({}, { log: value => output.push(value) });
  return output;
}

function roundTrip(source, { swfVersion = 8, runs = true } = {}) {
  const bytes = compileActionScript(source, { swfVersion });
  const text = decompileAvm1(bytes, { swfVersion });
  const again = compileActionScript(text, { swfVersion });
  expect(decompileAvm1(again, { swfVersion })).toBe(text);
  if (runs) expect(run(again)).toEqual(run(bytes));
  return text;
}

describe('AVM1 decompiler', () => {
  it('gives back statements, expressions and global actions', () => {
    roundTrip(`
      var a = 2; trace("x" + (a * 3 + 0.5)); a += 4; a++; trace(-a % 3);
      var o = {a: 1, "b c": [1, 2]}; o.a = o["b c"][1]; delete o.a; trace(typeof o.a);
    `);
    // Timeline actions need a movie to run in; the text must still come back the same.
    const text = roundTrip('var a = 2; a += 4; a++; stop(); gotoAndPlay(5); _alpha = 50;', { runs: false });
    expect(text).toContain('a += 4;');
    expect(text).toContain('a++;');
    expect(text).toContain('stop();');
    expect(text).toContain('gotoAndPlay(5);');
    expect(text).toContain('_alpha = 50;');
  });

  it('folds && || and ?: including nested ones that share a join', () => {
    const text = roundTrip(`
      var x = 1, a = 2, b = 2, c = 3, d = 4;
      if (x && (a == b || c == d)) trace("one");
      if (a < b || (c > d && x)) trace("two"); else trace("three");
      trace(x ? (a ? "p" : "q") : "r");
      trace(0 || "" || "last");
    `);
    expect(text).toContain('if (x && (a == b || c == d)) {');
    expect(text).toContain('a < b || c > d && x');
  });

  it('gives back loops, labels, switch and for…in', () => {
    const text = roundTrip(`
      for (var i = 0; i < 5; i++) { if (i == 1) continue; if (i == 3) break; trace(i); }
      var n = 0; while (n < 3) n++; trace(n);
      do { n--; } while (n > 0);
      function name(v) { switch (v) { case 1: return "one"; case 3: case 4: return "few"; default: return "many"; } }
      trace(name(1)); trace(name(4)); trace(name(9));
      var m = 3; do { m--; } while (m > 0); trace(m);
      var keys = []; var obj = {p: 1, q: 2}; for (var key in obj) keys.push(key); keys.sort(); trace(keys.join());
    `);
    expect(text).toContain('switch (v) {');
    expect(text).toMatch(/case 3:\n\s*case 4:/);
    expect(text).toContain('for (var key in obj) {');
    expect(text).toContain('} while (m > 0);');
  });

  it('gives back functions, closures, try and with', () => {
    roundTrip(`
      function counter() { var c = 0; return function () { return ++c; }; }
      var next = counter(); next(); trace(next());
      function count() { return arguments.length; } trace(count(1, 2, 3));
      function risky(fail) { if (fail) throw "bad"; return "fine"; }
      try { trace(risky(true)); } catch (e) { trace("caught " + e); } finally { trace("done"); }
      var box = {w: 3}; with (box) { trace(w); }
    `);
  });

  it('gives back tellTarget, also around control flow', () => {
    const text = roundTrip('tellTarget("_root.clip") { if (a) { play(); } else { stop(); } }', { swfVersion: 6, runs: false });
    expect(text).toContain('tellTarget("_root.clip") {');
  });

  it('writes a function set under a name that is not an identifier with set()', () => {
    const name = 'my fn';
    const data = [...Buffer.from(name), 0, 0, 0, 0, 0];
    const bytes = Uint8Array.from([OP.DefineFunction, data.length, 0, ...data, OP.End]);
    expect(decompileAvm1(bytes, { swfVersion: 6 })).toContain('set("my fn", function () {\n});');
  });

  it('refuses bytecode that has no ActionScript form, with the reason', () => {
    // A value left on the stack across statements, as obfuscators write.
    const push = text => [OP.Push, text.length + 2, 0, 0, ...Buffer.from(text), 0];
    // `v` is read, then `v = "w"` runs, then the value read first is traced.
    const bytes = Uint8Array.from([...push('v'), OP.GetVariable, ...push('v'), ...push('w'), OP.SetVariable, OP.Trace, OP.End]);
    expect(() => decompileAvm1(bytes, { swfVersion: 6 })).toThrow(DecompileError);
    // A call to a function named like a global action would compile back to the action.
    const call = Uint8Array.from([OP.Push, 11, 0, 7, 0, 0, 0, 0, 0, ...Buffer.from('play'), 0, OP.CallFunction, OP.Pop, OP.End]);
    expect(() => decompileAvm1(call, { swfVersion: 6 })).toThrow(/play action/);
  });
});
