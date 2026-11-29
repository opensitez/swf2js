import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { createAvm2Runtime } from '../runtime/avm2-runtime.js';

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
  u30(1); u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(0);
  u30(1); u30(0);
  u30(1); u30(2); u30(0);
  u30(1); u30(0); u30(4); u30(2); u30(1); u30(3); u30(codeBytes.length);
  for (const b of codeBytes) bytes.push(b);
  u30(0); u30(0);
  return new Uint8Array(bytes);
}

function buildCallMethodAbc(ctorCode, methodCode = [0xd1, 0x48], extraNames = []) {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  const body = (methodIndex, code, localCount) => {
    u30(methodIndex); u30(4); u30(localCount); u30(1); u30(3); u30(code.length);
    for (const b of code) bytes.push(b);
    u30(0); u30(0);
  };
  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  const strings = ['', 'TestClass', 'Sprite', 'foo', 'callback', 'lexicalCallback', 'observed',
    ...extraNames.map(([name]) => name)];
  if (extraNames.length) strings.push('http://adobe.com/AS3/2006/builtin');
  u30(strings.length + 1); strings.forEach(str);
  u30(extraNames.length ? 3 : 2); bytes.push(0x16); u30(1);
  if (extraNames.length) { bytes.push(0x08); u30(strings.length); }
  u30(0);
  u30(7 + extraNames.length);
  for (let i = 2; i <= 7; i++) { bytes.push(0x07); u30(1); u30(i); }
  extraNames.forEach(([, namespace], i) => { bytes.push(0x07); u30(namespace); u30(i + 8); });
  u30(4);
  for (let m = 0; m < 3; m++) { u30(0); u30(0); u30(0); bytes.push(0); }
  u30(1); u30(0); u30(0); u30(0); bytes.push(0);
  u30(0);
  u30(1); u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(1);
  u30(3); bytes.push(0x01); u30(7); u30(3); // foo dispatch ID 7, method 3
  u30(1); u30(0);
  u30(1); u30(2); u30(0);
  u30(2);
  body(0, ctorCode, 2);
  body(3, methodCode, 2);
  u30(0); u30(0);
  return new Uint8Array(bytes);
}

function compile(code) {
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(buildMinimalAbc(code), diagnostics);
  expect(diagnostics.errors()).toHaveLength(0);
  expect(diagnostics.warnings()).toHaveLength(0);
  return js;
}

function runWithCall(code, calls) {
  const js = compile(code);
  const env = new Function('calls', `class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn TestClass;`)(calls);
  env.prototype.foo = function () {
    'use strict';
    calls.push(this);
  };
  new env();
}

describe('AVM2 property call receiver semantics', () => {
  it('binds emitted method references with stable per-instance identity for event callbacks', () => {
    const ctor = [
      0xd0, 0x49, 0,                     // super()
      0xd0, 0xd0, 0x66, 3, 0x61, 4,      // this.callback = this.foo
      0xd0, 0x60, 3, 0x61, 5,            // this.lexicalCallback = foo
      0x47,
    ];
    const method = [0xd0, 0xd0, 0x61, 6, 0xd0, 0x48]; // this.observed = this; return this
    const diagnostics = new DiagnosticsCollector();
    const code = transpileAvm2(buildCallMethodAbc(ctor, method), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const { TestClass, Event, EventDispatcher, readProperty, otherReadProperty } = new Function(`
      ${SWFLIB_SOURCE}\n${AVM2_RUNTIME_STUB}\n${code}
      return { TestClass, Event, EventDispatcher, readProperty: _avm2GetProperty,
        otherReadProperty: __swoof_swflib.createAvm2Runtime(globalThis, __swoof_swflib)._avm2GetProperty };
    `)();
    const receiver = new TestClass();
    const otherReceiver = new TestClass();
    const dispatcher = new EventDispatcher();
    expect(receiver.callback).toBe(receiver.lexicalCallback);
    expect(receiver.callback).toBe(readProperty(receiver, 'foo', ['foo']));
    expect(receiver.callback).toBe(otherReadProperty(receiver, 'foo'));
    expect(receiver.callback).not.toBe(otherReceiver.callback);
    dispatcher.addEventListener(Event.COMPLETE, receiver.callback);
    dispatcher.dispatchEvent(new Event(Event.COMPLETE));
    expect(receiver.observed).toBe(receiver);
    expect(dispatcher.observed).toBeUndefined();
    dispatcher.removeEventListener(Event.COMPLETE, receiver.lexicalCallback);
    receiver.observed = null;
    dispatcher.dispatchEvent(new Event(Event.COMPLETE));
    expect(receiver.observed).toBeNull();

    const assigned = function () { 'use strict'; return this; };
    expect(readProperty({ assigned }, 'assigned')).toBe(assigned);
  });

  it('callproperty invokes the function with the target object as this', () => {
    const calls = [];
    // getlocal0; callproperty foo, 0; pop; returnvoid
    runWithCall([0xd0, 0x46, 3, 0, 0x29, 0x47], calls);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBeInstanceOf(Object);
    expect(calls[0].constructor.name).toBe('TestClass');
  });

  it('exposes release-player stack traces for AVM2 Error calls', () => {
    const runtime = createAvm2Runtime(globalThis);
    const error = new TypeError('test');
    error.stack = 'TypeError: test\n    at loadGame (file:///movie/bundle.js:4:3)\notherFrame@file:///movie/bundle.js:10:5';
    const trace = 'TypeError: test\n    at loadGame()\n    at otherFrame()';
    expect(runtime._avm2CallProperty(error, 'getStackTrace', [])).toBe(trace);
    const method = runtime._avm2GetProperty(error, 'getStackTrace');
    expect(method()).toBe(trace);
    expect(runtime._avm2GetProperty(error, 'getStackTrace')).toBe(method);
    expect(runtime._avm2GetProperty({}, 'getStackTrace')).toBeUndefined();
    expect(runtime._avm2CallProperty({ getStackTrace: () => 'override' }, 'getStackTrace', [])).toBe('override');
    error.stack = undefined;
    expect(method()).toBeNull();
  });

  it('calls AVM2 Array.sortOn in the builtin namespace with scoped sort flags', () => {
    const ctor = [0xd0, 0x49, 0, 0xd0, 0x60, 11, 0x66, 12, 0x60, 11, 0x66, 13, 0xa9, 0x61, 6, 0x47];
    const sortOn = [0xd1, 0x66, 8, 0xd1, 0x66, 9, 0xd1, 0x66, 10, 0x46, 7, 2, 0x48];
    const names = [['sortOn', 2], ['rows', 1], ['fields', 1], ['options', 1], ['Array', 1],
      ['NUMERIC', 1], ['DESCENDING', 1]];
    const diagnostics = new DiagnosticsCollector();
    const code = transpileAvm2(buildCallMethodAbc(ctor, sortOn, names), diagnostics);
    expect(diagnostics.all()).toEqual([]);
    const { sorter, read } = new Function(`class Sprite {}
      ${AVM2_RUNTIME_STUB}
      ${code}
      return { sorter: new TestClass(), read: _avm2GetProperty };
    `)();
    expect(sorter.observed).toBe(18);
    expect(Array.prototype.sortOn).toBeUndefined();
    expect(Array.NUMERIC).toBeUndefined();

    const rows = [{ rand: 9 }, { rand: 105 }, { rand: 20 }];
    sorter.foo({ rows, fields: 'rand', options: sorter.observed });
    expect(rows.map(row => row.rand)).toEqual([105, 20, 9]);

    const caseInsensitive = read(Array, 'CASEINSENSITIVE');
    const numeric = read(Array, 'NUMERIC');
    const descending = read(Array, 'DESCENDING');
    const indexed = read(Array, 'RETURNINDEXEDARRAY');
    const unique = read(Array, 'UNIQUESORT');
    const records = [{ name: 'a', rank: 2 }, { name: 'B', rank: 1 }, { name: 'A', rank: 10 }];
    expect(sorter.foo({ rows: records, fields: ['name', 'rank'],
      options: [caseInsensitive | indexed, numeric | descending] })).toEqual([2, 0, 1]);
    expect(sorter.foo({ rows: records, fields: 'name', options: caseInsensitive | unique })).toBe(0);
    expect(records.map(record => record.name)).toEqual(['a', 'B', 'A']);

    sorter.foo({ rows: records, fields: ['name', 'rank'], options: [indexed | caseInsensitive] });
    expect(records.map(record => record.name)).toEqual(['A', 'B', 'a']);
  });

  it('call invokes an extracted function with the explicit receiver', () => {
    const calls = [];
    // getlocal0; getproperty foo; getlocal0; call 0; pop; returnvoid
    runWithCall([0xd0, 0x66, 3, 0xd0, 0x41, 0, 0x29, 0x47], calls);
    expect(calls).toHaveLength(1);
    expect(calls[0].constructor.name).toBe('TestClass');
  });

  it.each([
    ['call', [0x60, 1, 0x20, 0xd1, 0x41, 1, 0x48]],
    ['callproperty', [0x5d, 1, 0xd1, 0x46, 1, 1, 0x48]],
    ['callproplex', [0x5d, 1, 0xd1, 0x4c, 1, 1, 0x48]],
  ])('%s coerces to a generated class when called without new', (_, methodCode) => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildCallMethodAbc([0xd0, 0x49, 0, 0x47], methodCode), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const env = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn {
      TestClass, Class, call: _avm2Call,
    };`)();
    const value = new env.TestClass();
    expect(value.foo(value)).toBe(value);
    expect(value.foo(undefined)).toBeNull();
    expect(() => value.foo({})).toThrow(TypeError);
    expect(() => env.call(env.TestClass, null, [])).toThrow(TypeError);
    expect(env.Class(env.TestClass)).toBe(env.TestClass);
  });

  it('callproplex invokes the resolved function with null as this', () => {
    const calls = [];
    // getlocal0; callproplex foo, 0; pop; returnvoid
    runWithCall([0xd0, 0x4c, 3, 0, 0x29, 0x47], calls);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBeNull();
  });

  it('callmethod dispatches by ABC method dispatch ID', () => {
    // getlocal0; pushbyte 42; callmethod dispatch ID 7 with one argument; pop; returnvoid
    const code = [0xd0, 0x24, 42, 0x43, 7, 1, 0x29, 0x47];
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildCallMethodAbc(code), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js).toContain('_callMethodById(this, 7, [42])');
    const env = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn {
      TestClass, callMethod: _callMethodById,
    };`)();
    const receiver = new env.TestClass();
    expect(env.callMethod(receiver, 7, [37])).toBe(37);
  });
});
