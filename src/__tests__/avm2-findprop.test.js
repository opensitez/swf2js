import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { createAvm2Runtime } from '../runtime/avm2-runtime.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildMinimalAbc(codeBytes) {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  u30(5); str(''); str('TestClass'); str('Sprite'); str('foo');
  u30(2); bytes.push(0x16); u30(1);
  u30(0);
  u30(4); bytes.push(0x07); u30(1); u30(2); bytes.push(0x07); u30(1); u30(3); bytes.push(0x07); u30(1); u30(4);
  u30(3); for (let m = 0; m < 3; m++) { u30(0); u30(0); u30(0); bytes.push(0); }
  u30(0);
  u30(1); u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(1); u30(3); bytes.push(0); u30(1); u30(0); u30(0);
  u30(1); u30(0);
  u30(1); u30(2); u30(0);
  u30(1); u30(0); u30(4); u30(4); u30(1); u30(3); u30(codeBytes.length);
  for (const b of codeBytes) bytes.push(b);
  u30(0); u30(1); u30(3); bytes.push(0); u30(1); u30(0); u30(0); // activation foo slot
  return new Uint8Array(bytes);
}

function compile(code) {
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(buildMinimalAbc(code), diagnostics);
  expect(diagnostics.errors()).toHaveLength(0);
  expect(diagnostics.warnings()).toHaveLength(0);
  return js;
}

describe('AVM2 scope property lookup', () => {
  it('searches the active scope stack from innermost to outermost before this', () => {
    const findProp = new Function(`${AVM2_RUNTIME_STUB}\nreturn _findProp;`)();
    const instance = { value: 'this' };
    const outer = { value: 'outer' };
    const activation = { value: 'activation' };
    expect(findProp('value', instance, [outer, activation], true, false)).toBe(activation);
    expect(findProp('value', instance, [outer], true, false)).toBe(outer);
    expect(findProp('value', instance, [], true, false)).toBe(instance);
  });

  it('uses global-only lookup for findpropglobal and throws for strict missing names', () => {
    const findProp = new Function(`${AVM2_RUNTIME_STUB}\nreturn _findProp;`)();
    const local = { answer: 42 };
    expect(findProp('answer', local, [local], false, true)).toBe(globalThis);
    expect(findProp('Math', local, [], true, true)).toBe(globalThis);
    expect(findProp('missingName', local, [], false, false)).toBe(globalThis);
    expect(() => findProp('missingName', local, [], true, false)).toThrow(ReferenceError);
    expect(() => findProp('missingName', local, [], true, true)).toThrow(ReferenceError);
  });

  it('resolves activation properties in emitted findpropstrict code', () => {
    // Create an activation with the declared foo slot, push it as scope, then read foo into this.foo.
    const code = [
      0x57,                         // newactivation
      0x63, 1,                      // setlocal1
      0x62, 1, 0x30,                // pushscope(local1)
      0x5d, 3,                      // findpropstrict foo
      0x24, 17, 0x61, 3,            // found activation.foo = 17
      0x5d, 3,                      // findpropstrict foo again
      0x66, 3,                      // getproperty foo
      0xd0, 0x2b, 0x61, 3,          // this.foo = value
      0x47,                         // returnvoid
    ];
    const js = compile(code);
    expect(js).toMatch(/_findProp\("foo", this, _avm2OuterScopes\.concat\(\[_t\d+\]\), true, false\)/);
    expect(js).toMatch(/var _t\d+ = _l1;/);
    const TestClass = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn TestClass;`)();
    expect(new TestClass().foo).toBe(17);
  });

  it('emits global-only lookup for global strict and definition operations', () => {
    const globalStrict = compile([0x5b, 3, 0x29, 0x47]);
    expect(globalStrict).toContain('_findProp("foo", globalThis, [], true, true)');
    const findDef = compile([0x5f, 3, 0x29, 0x47]);
    expect(findDef).toContain('_findProp("foo", globalThis, [], true, true)');
  });

  it('resolves imported Flash timers before inherited browser methods while keeping authored shadows', () => {
    const host = Object.create(globalThis);
    const browserTimer = function () { throw new TypeError('Illegal invocation'); };
    const flashTimer = (callback, delay) => [callback(), delay];
    Object.defineProperty(host, 'setInterval', { value: browserTimer, configurable: true });
    const avm2 = createAvm2Runtime(host, { packages: { utils: { setInterval: flashTimer } } });
    const [first, script] = avm2._createAvm2ScriptScopes('timers', [[], []]);
    const scopeKeys = ['setInterval', 'flash.utils.setInterval'];
    const callKeys = ['setInterval']; // the call multiname omits package namespaces
    const receiver = avm2._findProp('setInterval', {}, [script], true, false, null, scopeKeys, script);
    expect(avm2._avm2CallProperty(receiver, 'setInterval', [() => 8, 500], callKeys)).toEqual([8, 500]);
    expect(avm2._getlexScoped('setInterval', {}, [script], null, scopeKeys, script)).toBe(flashTimer);
    expect(avm2._getlex('flash.utils.setInterval')).toBe(flashTimer);
    expect(avm2._getlex('flash.utils::setInterval')).toBe(flashTimer);
    expect(avm2._findProp('setInterval', {}, [script], true, false, null, callKeys, script)).toBe(script);

    Object.defineProperty(first, 'setInterval', { value() { return this; } });
    const authored = avm2._findProp('setInterval', {}, [script], true, false, null, scopeKeys, script);
    expect(avm2._avm2CallProperty(authored, 'setInterval', [], callKeys)).toBe(script);
    const instance = { setInterval() {} };
    expect(avm2._findProp('setInterval', instance, [script, instance], true, false, null, scopeKeys, script)).toBe(instance);

    const replacement = () => 'authored global';
    Object.defineProperty(host, 'setInterval', { value: replacement });
    expect(avm2._getlexScoped('setInterval', {}, [host], null, scopeKeys)).toBe(replacement);
  });
});
