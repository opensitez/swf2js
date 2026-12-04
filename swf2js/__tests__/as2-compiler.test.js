// The ActionScript compiler is checked by running what it writes: compile, transpile with the
// AVM1 transpiler, run on the runtime stub, and compare what `trace` printed.
import { describe, expect, it } from 'vitest';
import { checkActionScript, compileActionScript } from '../compiler/index.js';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';

function run(source, { swfVersion = 8, scope = {} } = {}) {
  // Frame scripts: a top-level `var` is a timeline variable, as in Flash.
  const js = transpileAvm1(compileActionScript(source, { swfVersion }), undefined, { timelineDeclarations: true });
  const output = [];
  new Function('console', `"use strict";\n${AVM1_RUNTIME_STUB}\n${js}`).call(scope, { log: value => output.push(value) });
  return output;
}

describe('ActionScript compiler', () => {
  it('evaluates expressions with ActionScript rules', () => {
    expect(run(`
      var a:Number = 2;
      trace("x" + (a * 3 + 0.5));
      trace(7 % 3); trace(1 / 4); trace(-a); trace(+"12"); trace(~a);
      trace(5 & 3); trace(5 | 3); trace(5 ^ 3); trace(1 << 4); trace(-16 >> 2); trace(-1 >>> 28);
      trace(a == "2"); trace(a === "2"); trace(a != 3); trace(a !== 2);
      trace(a < 3); trace(a > 3); trace(a <= 2); trace(a >= 3);
      trace(typeof a); trace(typeof undefined); trace(void 0);
      trace(0.1 + 0.2); trace(1e21); trace(0x10); trace(NaN == NaN); trace(-Infinity);
    `)).toEqual(['x6.5', 1, 0.25, -2, 12, -3, 1, 7, 6, 16, -4, 15, true, false, true, false,
      true, false, true, false, 'number', 'undefined', undefined, 0.30000000000000004, 1e21, 16, false, -Infinity]);
  });

  it('keeps the deciding value of && and || and evaluates the other side only when needed', () => {
    expect(run(`
      var calls = 0;
      function touch(v) { calls++; return v; }
      trace(0 && touch(1)); trace(2 && touch(3)); trace("" || touch("b")); trace("a" || touch("c"));
      trace(calls);
      trace(calls > 1 ? "many" : "few");
    `)).toEqual([0, 3, 'b', 'a', 2, 'many']);
  });

  it('runs if, loops, labels, switch and for…in', () => {
    expect(run(`
      for (var i = 0; i < 5; i++) { if (i == 1) continue; if (i == 3) break; trace(i); }
      var n = 0; while (n < 3) n++; trace(n);
      do { n--; } while (n > 0); trace(n);
      outer: for (var x = 0; x < 3; x++) { for (var y = 0; y < 3; y++) { if (y == 1) continue outer; if (x == 2) break outer; trace(x + "," + y); } }
      found: { if (n == 0) break found; trace("not reached"); }
      function name(v) { switch (v) { case 1: return "one"; case "2": return "two"; case 3: case 4: return "few"; default: return "many"; } }
      trace(name(1)); trace(name(2)); trace(name("2")); trace(name(4)); trace(name(9));
      switch (5) { case 1: trace("no"); }
      var count = 0; for (var k in {a: 1, b: 2, c: 3}) { count++; if (k == "b") break; } trace(count > 0);
      var keys = []; var obj = {p: 1, q: 2}; for (var key in obj) keys.push(key); keys.sort(); trace(keys.join());
    `)).toEqual([0, 2, 3, 0, '0,0', '1,0', 'one', 'many', 'two', 'few', 'many', true, 'p,q']);
  });

  it('defines functions before the code that calls them, with closures and arguments', () => {
    expect(run(`
      trace(twice(4));
      function twice(n:Number):Number { return n * 2; }
      var add = function (a, b) { return a + b; };
      trace(add(2, 3));
      function counter() { var c = 0; return function () { return ++c; }; }
      var next = counter(); next(); trace(next());
      function count() { return arguments.length; }
      trace(count(1, 2, 3));
      var named = function inner() { return "ok"; }; trace(named());
    `)).toEqual([8, 5, 2, 3, 'ok']);
  });

  it('assigns variables, properties, arrays and objects', () => {
    expect(run(`
      var o = {a: 1, "b c": 2, 3: "three"};
      o.a += 4; o["b c"] *= 10; trace(o.a); trace(o["b c"]); trace(o[3]);
      var list = [1, [2, 3], "x"]; trace(list.length); trace(list[1][0]);
      var a, b; a = b = 7; trace(a + b);
      var i = 5; trace(i++); trace(i); trace(++i); trace(i--); trace(--i);
      o.count = 0; o.count++; ++o.count; trace(o.count);
      delete o.a; trace(o.a); trace(new Array(1, 2).length);
      var d = new Date(2000, 0, 1); trace(d.getFullYear());
    `)).toEqual([5, 20, 'three', 3, 2, 14, 5, 6, 7, 7, 5, 2, undefined, 2, 2000]);
  });

  it('throws, catches and runs finally (SWF 7)', () => {
    expect(run(`
      function risky(fail) { if (fail) throw "bad"; return "fine"; }
      try { trace(risky(false)); trace(risky(true)); } catch (e:String) { trace("caught " + e); } finally { trace("finally"); }
    `)).toEqual(['fine', 'caught bad', 'finally']);
  });

  it('reads and writes variables on the timeline it runs in', () => {
    const scope = { score: 10 };
    expect(run('score += 5; trace(score); level = "two";', { scope })).toEqual([15]);
    expect(scope.score).toBe(15);
  });

  it('writes global functions as their actions, as Flash does', () => {
    const ops = source => [...compileActionScript(source)];
    expect(ops('stop();')).toEqual([0x07, 0]);
    expect(ops('gotoAndPlay(5);')).toEqual([0x81, 2, 0, 4, 0, 0x06, 0]);
    expect(ops('gotoAndStop("end");')).toEqual([0x8c, 4, 0, 0x65, 0x6e, 0x64, 0, 0]);
    expect(ops('trace(1);')).toEqual([0x96, 5, 0, 7, 1, 0, 0, 0, 0x26, 0]);
    // Bare clip properties address the current clip.
    expect(ops('_alpha = 50;')).toEqual([0x96, 12, 0, 0, 0, 7, 6, 0, 0, 0, 7, 50, 0, 0, 0, 0x23, 0]);
    expect(ops('getURL("http://a", "_blank");').slice(0, 3)).toEqual([0x83, 16, 0]);
    expect(ops('loadMovie(u, "_root.slot", "POST");').slice(-5)).toEqual([0x9a, 1, 0, 0x42, 0]);
  });

  it('reports errors with their line and column', () => {
    expect(checkActionScript('var a = 1;\ntrace(a')).toEqual({ message: 'Expected "," or ")" but found end of script', line: 2, column: 8 });
    expect(checkActionScript('x = = 2;')).toMatchObject({ line: 1, column: 5 });
    expect(checkActionScript('break;')).toMatchObject({ message: 'break outside a loop' });
    expect(checkActionScript('return 1;')).toMatchObject({ message: 'return is only allowed in a function' });
    expect(checkActionScript('on (release) { play(); }')).toMatchObject({ line: 1, column: 1 });
    expect(checkActionScript('class A {}', { swfVersion: 6 }).message).toMatch(/SWF 7/);
    expect(checkActionScript('try { } catch (e) { }', { swfVersion: 6 }).message).toMatch(/SWF 7/);
    expect(checkActionScript('gotoAndPlay("Scene 2", 1);').message).toMatch(/no scene named/);
    expect(checkActionScript('#initclip\ntrace(1);\n#endinitclip')).toBe(null);
    expect(checkActionScript('a = 1\nb = 2')).toBe(null);
  });

  it('compiles constant and dynamic ifFrameLoaded bodies with Flash frame numbering', () => {
    const scope = { framesLoaded: 2, totalFrames: 20 };
    const source = 'ifFrameLoaded(2) trace("first"); ifFrameLoaded(8) trace("waiting"); var n = 3; ifFrameLoaded(n) trace("third");';
    expect(run(source, { scope })).toEqual(['first', 'third']);
    expect([...compileActionScript('ifFrameLoaded("Next", 2) stop();', { scenes: { Next: 4 } })].slice(0, 6)).toEqual([0x8a, 3, 0, 5, 0, 1]);
  });

  it('publishes packaged AS2 classes, constructs instances and dispatches inheritance and accessors', () => {
    expect(run(`
      import game.Counter;
      class game.Advanced extends Counter implements game.Named {
        function Advanced(n:Number) { super(n); }
        function report():Number { return super.report() + 1; }
      }
      interface game.Named { function report():Number; }
      class game.Counter {
        public static var count:Number = 0;
        private var n:Number = 1;
        function Counter(n:Number) { this.n = n; count++; }
        public function get value():Number { return n; }
        public function set value(next:Number):Void { n = next; }
        public function report():Number { return n; }
      }
      var a = new game.Advanced(6);
      var b = new Counter(2);
      trace(a.report()); a.value = 8; trace(a.value); trace(a.report());
      trace(b.report()); trace(Counter.count); trace(a instanceof Counter); trace(a instanceof game.Named);
    `)).toEqual([7, 8, 9, 2, 2, true, true]);
  });

  it('writes strings as UTF-8 from SWF 6', () => {
    expect(run('trace("café ☕");', { swfVersion: 6 })).toEqual(['café ☕']);
  });
});
