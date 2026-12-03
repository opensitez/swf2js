import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { AVM2_RUNTIME_BOOTSTRAP } from '../runtime/avm2-runtime.js';
import { createEmbeddedMovieRuntime } from '../runtime/embedded-movie-runtime.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildMinimalAbc(codeBytes, constructorParams = 0) {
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
  u30(3);
  for (let m = 0; m < 3; m++) {
    const count = m === 0 ? constructorParams : 0;
    u30(count); u30(0);
    for (let p = 0; p < count; p++) u30(0);
    u30(0); bytes.push(0);
  }
  u30(0);
  u30(1); u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(1); u30(3); bytes.push(0); u30(1); u30(0); u30(0);
  u30(1); u30(0);
  u30(1); u30(2); u30(0);
  u30(1); u30(0); u30(4); u30(2); u30(1); u30(3); u30(codeBytes.length);
  for (const b of codeBytes) bytes.push(b);
  u30(0); u30(0);
  return new Uint8Array(bytes);
}

function buildCallStaticAbc(ctorCode) {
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
  u30(5); str(''); str('TestClass'); str('Sprite'); str('foo');
  u30(2); bytes.push(0x16); u30(1);
  u30(0);
  u30(4); bytes.push(0x07); u30(1); u30(2); bytes.push(0x07); u30(1); u30(3); bytes.push(0x07); u30(1); u30(4);
  u30(4);
  for (let m = 0; m < 3; m++) { u30(0); u30(0); u30(0); bytes.push(0); }
  u30(1); u30(0); u30(0); u30(0); bytes.push(0);
  u30(0);
  u30(1); u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(1);
  u30(3); bytes.push(0x01); u30(1); u30(3);
  u30(1); u30(0);
  u30(1); u30(2); u30(0);
  u30(2);
  body(0, ctorCode, 2);
  body(3, [0xd1, 0x48], 2); // getlocal1; returnvalue
  u30(0); u30(0);
  return new Uint8Array(bytes);
}

function transpile(code) {
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(buildMinimalAbc(code), diagnostics);
  expect(diagnostics.errors()).toHaveLength(0);
  expect(diagnostics.warnings()).toHaveLength(0);
  return js;
}

function runtime() {
  return new Function('__swoof_swflib', `${AVM2_RUNTIME_STUB}\nreturn { setMemory: _setDomainMemory, read: _memRead, write: _memWrite, signExtend: _signExtend };`)();
}

function compiledConstructor(code) {
  const js = transpile(code);
  return new Function('__swoof_swflib', `class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn { TestClass, setMemory: _setDomainMemory };`)();
}

describe('AVM2 domain memory', () => {
  it('loads and stores integer values in little-endian byte order', () => {
    const { setMemory, read, write } = runtime();
    const bytes = new Uint8Array(16);
    setMemory(bytes);

    write(0x3a, 1, 0xab);
    write(0x3b, 2, 0x1234);
    write(0x3c, 4, 0x89abcdef);
    expect([...bytes.slice(0, 8)]).toEqual([0, 0xab, 0x34, 0x12, 0xef, 0xcd, 0xab, 0x89]);
    expect(read(0x35, 1)).toBe(0xab);
    expect(read(0x36, 2)).toBe(0x1234);
    expect(read(0x37, 4)).toBe(-1985229329);
  });

  it('loads and stores float32 and float64 values', () => {
    const { setMemory, read, write } = runtime();
    setMemory(new ArrayBuffer(16));
    write(0x3d, 0, 1.25);
    write(0x3e, 4, -Math.PI);
    expect(read(0x38, 0)).toBe(1.25);
    expect(read(0x39, 4)).toBe(-Math.PI);
  });

  it('accepts a ByteArray-like domain memory view', () => {
    const { setMemory, write, read } = runtime();
    const bytes = new Uint8Array(8);
    setMemory({ _getU8: () => bytes });
    write(0x3c, 0, 0x10203040);
    expect(read(0x37, 0)).toBe(0x10203040);
    expect([...bytes.slice(0, 4)]).toEqual([0x40, 0x30, 0x20, 0x10]);
  });

  it('connects ApplicationDomain.currentDomain.domainMemory to AVM2 operations', () => {
    const avm2Class = transpile([0x47]);
    const env = new Function(`class Sprite {}\n${SWFLIB_SOURCE}\n${AVM2_RUNTIME_STUB}\n${avm2Class}\nreturn {
      ApplicationDomain: __swoof_swflib.builtins.ApplicationDomain,
      ByteArray: __swoof_swflib.builtins.ByteArray,
      TestClass,
      read: _memRead,
    };`)();
    const memory = new env.ByteArray();
    memory.length = env.ApplicationDomain.MIN_DOMAIN_MEMORY_LENGTH;
    memory[1] = 0x7a;
    env.ApplicationDomain.currentDomain.domainMemory = memory;
    expect(env.ApplicationDomain.currentDomain.domainMemory).toBe(memory);
    expect(env.read(0x35, 1)).toBe(0x7a);
    expect(env.ApplicationDomain.currentDomain.getDefinition('TestClass')).toBe(env.TestClass);
    expect(env.ApplicationDomain.currentDomain.hasDefinition('TestClass')).toBe(true);
    expect(env.ApplicationDomain.currentDomain.hasDefinition('MissingClass')).toBe(false);
  });

  it('uses the defining application domain for compiled opcodes in a parent and two loaded siblings', async () => {
    const hostGlobal = Object.create(globalThis);
    hostGlobal.document = { createElement: () => ({ getContext: () => null }) };
    const hostRuntime = new Function('globalThis', `${SWFLIB_SOURCE}\nreturn globalThis.__swoof_swflib;`)(hostGlobal);
    const { ApplicationDomain, ByteArray, Event, Loader, LoaderContext, MovieClip, Sprite } = hostRuntime.builtins;
    const parentDomain = ApplicationDomain.currentDomain;
    const firstDomain = new ApplicationDomain(parentDomain);
    const secondDomain = new ApplicationDomain(parentDomain);
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildMinimalAbc([
      0xd0, 0x24, 2, 0x36, 0x61, 3, // this.foo = li16(2)
      0xd1, 0x24, 2, 0x3b, 0x47,    // si16(value, 2)
    ], 1), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const compileMovie = new Function('globalThis', '__swoof_swflib', 'Sprite',
      `${AVM2_RUNTIME_BOOTSTRAP}\n${js}\nreturn TestClass;`);
    const ParentProbe = compileMovie(hostGlobal, hostRuntime, Sprite);
    const movieBytes = Uint8Array.of(0x46, 0x57, 0x53, 10, 8, 0, 0, 0);
    hostRuntime.registerEmbeddedSwf(movieBytes, environment => createEmbeddedMovieRuntime(
      hostRuntime, hostGlobal, environment, { assets: [], stageW: 1, stageH: 1 }, () => Promise.resolve(), () => null,
      movie => {
        const content = new MovieClip();
        content.Probe = compileMovie(movie.global, movie.runtime, Sprite);
        return content;
      }
    ));
    async function load(domain) {
      const loader = new Loader();
      const info = loader.contentLoaderInfo;
      const loaded = new Promise((resolve, reject) => {
        info.addEventListener(Event.COMPLETE, resolve);
        info.addEventListener('ioError', event => reject(new Error(event.text)));
      });
      loader.loadBytes(movieBytes, new LoaderContext(false, domain));
      await loaded;
      expect(info.applicationDomain).toBe(domain);
      return loader.content.Probe;
    }
    const [FirstProbe, SecondProbe] = await Promise.all([load(firstDomain), load(secondDomain)]);
    expect(new ParentProbe(7).foo).toBe(0);
    expect(new FirstProbe(11).foo).toBe(0);
    expect(new SecondProbe(13).foo).toBe(0);
    expect(new ParentProbe(7).foo).toBe(7);

    const memories = [parentDomain, firstDomain, secondDomain].map(domain => {
      const memory = new ByteArray();
      memory.length = ApplicationDomain.MIN_DOMAIN_MEMORY_LENGTH;
      memory.position = 19;
      domain.domainMemory = memory;
      return memory;
    });
    expect(new ParentProbe(0x1234).foo).toBe(0);
    expect(new FirstProbe(0xabcd).foo).toBe(0);
    expect(new SecondProbe(0x4567).foo).toBe(0);
    expect(new ParentProbe(0x1234).foo).toBe(0x1234);
    expect(new FirstProbe(0xabcd).foo).toBe(0xabcd);
    expect(new SecondProbe(0x4567).foo).toBe(0x4567);
    expect(memories.map(memory => [memory[2], memory[3], memory.position])).toEqual([
      [0x34, 0x12, 19], [0xcd, 0xab, 19], [0x67, 0x45, 19],
    ]);
    firstDomain.domainMemory = null;
    expect(new FirstProbe(11).foo).toBe(11);
    expect(new ParentProbe(0x1234).foo).toBe(0x1234);
  });

  it('validates selected buffers and refreshes bounds when a shared provider grows or shrinks', () => {
    const env = new Function(`${SWFLIB_SOURCE}\n${AVM2_RUNTIME_STUB}\nreturn {
      ApplicationDomain, ByteArray, read: _memRead, write: _memWrite
    };`)();
    const { ApplicationDomain, ByteArray, read, write } = env;
    const domain = ApplicationDomain.currentDomain;
    const child = new ApplicationDomain(domain);
    const memory = new ByteArray();
    const min = ApplicationDomain.MIN_DOMAIN_MEMORY_LENGTH;
    expect(domain.domainMemory).toBeNull();
    memory.length = min;
    domain.domainMemory = child.domainMemory = memory;
    expect(() => { domain.domainMemory = new ByteArray(); }).toThrow(/at least 1024/);
    expect(() => { domain.domainMemory = new Uint8Array(min); }).toThrow(TypeError);
    expect(domain.domainMemory).toBe(memory);
    expect(() => write(0x3b, min - 1, 0xbeef)).toThrow(RangeError);
    expect(() => { memory.length = min - 1; }).toThrow(RangeError);
    memory.length = 2 * min; // Force a different backing buffer.
    write(0x3b, min - 1, 0xbeef);
    expect(read(0x36, min - 1)).toBe(0xbeef);
    expect(memory[min]).toBe(0xbe);
    memory.length = min; // The backing capacity remains larger than the logical length.
    expect(() => read(0x36, min - 1)).toThrow(RangeError);
    domain.domainMemory = null;
    expect(() => memory.clear()).toThrow(RangeError);
    child.domainMemory = null;
    memory.clear();
    expect(memory.length).toBe(0);
  });

  it('sign-extends 1, 8, and 16-bit values to signed 32-bit integers', () => {
    const { signExtend } = runtime();
    expect(signExtend(1, 1)).toBe(-1);
    expect(signExtend(0xfe, 8)).toBe(-2);
    expect(signExtend(0x80ff, 16)).toBe(-32513);
    expect(signExtend(0x7f, 8)).toBe(127);
  });

  it('throws RangeError for negative and out-of-range accesses', () => {
    const { setMemory, read, write } = runtime();
    setMemory(new ArrayBuffer(4));
    expect(() => read(0x35, -1)).toThrow(RangeError);
    expect(() => read(0x36, 3)).toThrow(RangeError);
    expect(() => write(0x3c, 1, 2)).toThrow(RangeError);
    write(0x3a, 0, 9);
    expect(read(0x35, NaN)).toBe(9);
    expect(read(0x35, 0x100000000)).toBe(9);
    setMemory(new ArrayBuffer(0));
    expect(() => read(0x35, 0)).toThrow(RangeError);
  });

  it('transpiles memory opcodes through shared helpers and applies sign extension', () => {
    // pushbyte 4; li16; sxi16; returnvalue
    const load = transpile([0x24, 4, 0x36, 0x52, 0x48]);
    expect(load).toContain('_memRead(54, 4)');
    expect(load).toContain('_signExtend(_memRead(54, 4), 16)');

    // pushbyte 0x7f; pushbyte 2; si8; returnvoid
    const store = transpile([0x24, 0x7f, 0x24, 2, 0x3a, 0x47]);
    expect(store).toContain('_memWrite(58, 2, 127)');
  });

  it('executes compiled store opcodes and enforces bounds in compiled loads', () => {
    // pushbyte 0x34; pushbyte 3; si8; returnvoid
    const store = compiledConstructor([0x24, 0x34, 0x24, 3, 0x3a, 0x47]);
    const bytes = new Uint8Array(8);
    store.setMemory(bytes);
    new store.TestClass();
    expect(bytes[3]).toBe(0x34);

    // pushbyte 7; li16; returnvalue
    const load = compiledConstructor([0x24, 7, 0x36, 0x48]);
    load.setMemory(new ArrayBuffer(8));
    expect(() => new load.TestClass()).toThrow(RangeError);
  });

  it('dispatches callstatic to the exact ABC method with the supplied receiver and arguments', () => {
    // getlocal0; pushbyte 42; callstatic method 3 with one argument; pop; returnvoid
    const code = [0xd0, 0x24, 42, 0x44, 3, 1, 0x29, 0x47];
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildCallStaticAbc(code), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const tableName = /var (_avm2MethodTable_[0-9a-f]+_[0-9]+) =/.exec(js)?.[1];
    expect(tableName).toBeTruthy();
    expect(js).toContain(`_callStatic(${tableName}, 3, this, [42])`);
    expect(js).toContain(`_registerAvm2Methods(TestClass, ${tableName}, [[3,"foo"]]);`);
    expect(js).not.toContain('function (_receiver, _args)');
    const env = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn {
      TestClass, table: ${tableName}, callStatic: _callStatic,
    };`)();
    const receiver = new env.TestClass();
    expect(env.callStatic(env.table, 3, receiver, [37])).toBe(37);
  });

  it('resolves inherited static methods and getter replacements at invocation time', () => {
    const { entry, callStatic } = new Function(`
      ${AVM2_RUNTIME_STUB}
      return { entry: _avm2MethodEntry, callStatic: _callStatic };
    `)();
    class Parent {
      static method(amount) { return this.value + amount; }
    }
    class Child extends Parent {}
    const receiver = { value: 4 };
    const table = { 2: entry(Child, 'method') };

    expect(callStatic(table, 2, receiver, [3])).toBe(7);
    let accessedBy;
    Object.defineProperty(Parent, 'method', {
      get() {
        accessedBy = this;
        return function (amount) { return this.value * amount; };
      },
    });
    expect(accessedBy).toBeUndefined();
    expect(callStatic(table, 2, receiver, [3])).toBe(12);
    expect(accessedBy).toBe(Child);
    Object.defineProperty(Parent, 'method', { value: null });
    expect(callStatic(table, 2, receiver, [3])).toBeUndefined();
    expect(callStatic({ 2: (bound, args) => [bound, args[0]] }, 2, receiver, [3])).toEqual([receiver, 3]);
  });

  it('uses an independent 100,000-block budget per method invocation', () => {
    const createBudget = new Function(`${AVM2_RUNTIME_STUB}\nreturn _createAvm2ExecutionBudget;`)();
    const check = createBudget();
    for (let i = 0; i < 100000; i++) check();
    expect(check).toThrow('AVM2 execution limit exceeded');
    expect(createBudget()).not.toThrow();
  });
});
