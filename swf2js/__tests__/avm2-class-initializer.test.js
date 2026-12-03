import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildClassInitializerAbc(mode, numbered) {
  const singleton = mode === 'singleton';
  const preSuperBase = mode === 'presuper-base';
  const preSuperOverride = mode === 'presuper-override';
  const preSuper = mode === 'presuper' || preSuperOverride;
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  const body = (methodIndex, code) => {
    u30(methodIndex); u30(2); u30(methodIndex === 0 ? numbered?.localCount ?? 1 : 1); u30(0); u30(1); u30(code.length);
    for (const b of code) bytes.push(b);
    u30(0); u30(0);
  };

  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  u30(12); str(''); str(numbered?.name ?? (preSuperBase ? 'Base' : 'App')); str(numbered?.parent ?? (preSuper ? 'Base' : 'Object')); str('dispatcher');
  str('initialized'); str('observed'); str('copied'); str('updated'); str('beforeSuper'); str('middle'); str('baseObserved');
  u30(3); bytes.push(0x16); u30(1); bytes.push(0x05); u30(1); // public, private
  u30(0);
  u30(8);
  bytes.push(0x07); u30(1); u30(2); // App
  bytes.push(0x07); u30(1); u30(3); // Object
  bytes.push(0x07); u30(singleton ? 2 : 1); u30(4); // dispatcher
  bytes.push(0x07); u30(1); u30(6); // observed
  bytes.push(0x07); u30(1); u30(7); // copied
  bytes.push(0x07); u30(1); u30(9); // beforeSuper
  bytes.push(0x07); u30(1); u30(11); // baseObserved
  u30(3);
  for (let i = 0; i < 3; i++) { u30(0); u30(0); u30(0); bytes.push(0); }
  u30(0); // metadata
  u30(1); // classes
  u30(1); u30(2); bytes.push(numbered ? 0x01 : 0); u30(0); u30(0);
  const slots = numbered?.slots ?? (preSuper ? [[4, 0, 1, 5]] : []);
  u30(slots.length);
  for (const [name, kind, slot, value] of slots) {
    u30(name); bytes.push(kind); u30(slot); u30(0); u30(value);
    if (value) bytes.push(0x01);
  }
  u30(1); u30(1); u30(3); bytes.push(0); u30(1); u30(2); u30(0); // cinit 1, static Object slot dispatcher id 1
  u30(0); // scripts
  const cinit = singleton
    ? [0xd0, 0xd0, 0x42, 0, 0x61, 3, 0x47] // this.dispatcher = new this()
    : [0xd0, 0x2c, 5, 0x61, 3, 0x47]; // this.dispatcher = "initialized"
  let iinit = [0x47];
  if (singleton) {
    iinit = [0xd0, 0x30, 0xd0, 0x60, 3, 0x61, 4, 0x47]; // pushscope this; this.observed = getlex dispatcher
  } else if (preSuperBase) {
    iinit = [
      0xd0, 0xd0, 0x66, 4, 0x61, 3, // this.dispatcher = this.observed
      0xd0, 0x2c, 5, 0x61, 4, 0x47, // this.observed = "initialized"
    ];
  } else if (preSuper) {
    const writeObserved = [0xd0, 0x2c, 8, 0x61, 4]; // this.observed = "updated"
    iinit = [
      0xd0, 0x30, // pushscope this
      ...(preSuperOverride ? writeObserved : []),
      0xd0, 0xd0, 0x66, 4, 0x49, 1, // super(this.observed)
      ...(preSuperOverride ? [] : writeObserved),
      0xd0, 0x60, 4, 0x61, 5, 0x47, // this.copied = getlex observed
    ];
  }
  u30(3); // method bodies
  body(0, numbered?.code ?? iinit); body(1, cinit); body(2, [0x47]);
  return new Uint8Array(bytes);
}

function buildClassTraitDependencyAbc() {
  const bytes = [16, 0, 46, 0];
  const u30 = (...values) => { bytes.push(...values); }; // All fixture indices fit in one byte.
  const strings = ['Physics', 'Coordinate', 'Consumer', 'Object', 'created'];
  u30(0, 0, 0, strings.length + 1);
  for (const name of strings) u30(name.length, ...Buffer.from(name));
  u30(3, 0x16, 0, 0x16, 1); // The empty and Physics package namespaces.
  u30(2, 2, 1, 2); // A multiname with both namespaces.
  u30(6);
  u30(0x07, 2, 2, 0x07, 2, 3, 0x07, 1, 4, 0x07, 1, 5, 0x09, 2, 1);
  u30(6);
  for (let index = 0; index < 6; index++) u30(0, 0, 0, 0); // Methods without arguments.
  u30(0, 2); // Metadata and class count.
  u30(1, 3, 0, 0, 0, 0); // Coordinate extends Object, instance initializer 0.
  u30(2, 3, 0, 0, 2, 0); // Consumer extends Object, instance initializer 2.
  u30(1, 0, 3, 1, 4, 0, 1, 0, 0); // cinit 1 and cinit 3. Consumer owns the created slot.
  u30(2, 4, 1, 1, 4, 0, 0, 5, 1, 2, 4, 1, 1); // Two script Class traits.
  u30(6);
  for (let index = 0; index < 6; index++) {
    const code = index === 3
      ? [0xd0, 0x30, 0xd0, 0x5d, 5, 0x4a, 5, 0, 0x61, 4, 0x47]
      : [0x47]; // Consumer.cinit: this.created = new Coordinate().
    u30(index, 2, 1, 0, 1, code.length, ...code, 0, 0);
  }
  return new Uint8Array(bytes);
}

describe('AVM2 class initializer', () => {
  it('runs cinit after class declaration and initializes static traits', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildClassInitializerAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js.indexOf('class App')).toBeLessThan(js.indexOf('_queueAvm2ClassInitializer'));

    const result = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\n_runAvm2Initializers();\nreturn App.dispatcher;`)();
    expect(result).toBe('initialized');
  });

  it('resolves a Class trait owned by an earlier script during cinit multiname construction', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildClassTraitDependencyAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const { Coordinate, Consumer } = new Function(`${AVM2_RUNTIME_STUB}\n${js}\n_runAvm2Initializers();\nreturn { Coordinate, Consumer };`)();
    expect(Consumer.created).toBeInstanceOf(Coordinate);
  });

  it('resolves a private static slot from the declaring class during instance initialization', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildClassInitializerAbc('singleton'), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);

    const App = new Function(`${AVM2_RUNTIME_STUB}\n${js}\n_runAvm2Initializers();\nreturn App;`)();
    const key = App.__avm2StaticSlots[1];
    const instance = App[key];
    expect(instance).toBeInstanceOf(App);
    expect(instance.observed).toBeNull(); // The singleton assignment succeeds after the constructor returns.

    class Subclass extends App {}
    Subclass[key] = 'a different static value';
    expect(new Subclass().observed).toBe(instance);
  });

  it('makes own instance defaults visible before constructsuper and rebinds the receiver scope', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildClassInitializerAbc('presuper'), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);

    class Base {
      constructor(value) { this.superArgument = value; }
    }
    const App = new Function('Base', `${AVM2_RUNTIME_STUB}\n_classes.Base = Base;\n${js}\nreturn App;`)(Base);
    const instance = new App();
    expect(instance.superArgument).toBe('initialized');
    expect(instance.copied).toBe('updated');
  });

  it('exposes derived writes to a compiled base constructor and preserves the base writes', () => {
    const diagnostics = new DiagnosticsCollector();
    const base = transpileAvm2(buildClassInitializerAbc('presuper-base'), diagnostics);
    const derived = transpileAvm2(buildClassInitializerAbc('presuper-override'), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);

    const App = new Function(`${AVM2_RUNTIME_STUB}\n${base}\n${derived}\nreturn App;`)();
    const instance = new App();
    expect(instance.dispatcher).toBe('updated');
    expect(instance.observed).toBe('initialized');
    expect(instance.copied).toBe('initialized');
  });
});

it('shares derived numbered slot writes with the compiled base chain and live receiver', () => {
  const diagnostics = new DiagnosticsCollector();
  const base = transpileAvm2(buildClassInitializerAbc(null, {
    name: 'Base', parent: 'Object', slots: [[5, 0, 1, 5]],
    code: [
      0xd0, 0xd0, 0x6c, 1, 0x61, 3, // dispatcher = slot 1
      0xd0, 0xd0, 0x66, 4, 0x61, 7, // baseObserved = observed
      0xd0, 0x2c, 5, 0x6d, 1, 0x47, // slot 1 = "initialized"
    ],
  }), diagnostics);
  const middle = transpileAvm2(buildClassInitializerAbc(null, {
    name: 'Middle', parent: 'Base',
    code: [0xd0, 0x2c, 10, 0x6d, 1, 0xd0, 0x49, 0, 0x47],
  }), diagnostics);
  const derived = transpileAvm2(buildClassInitializerAbc(null, {
    name: 'App', parent: 'Middle', slots: [[4, 6, 2, 0]], localCount: 2,
    code: [
      0xd0, 0xd5, // local1 = pre-super receiver
      0xd0, 0xd1, 0x6c, 1, 0x61, 6, // beforeSuper = inherited default
      0xd0, 0x2c, 8, 0x6d, 1, // inherited slot 1 = "updated"
      0xd0, 0x2c, 8, 0x6d, 2, // const slot 2 = "updated"
      0xd0, 0x49, 0,
      0xd0, 0xd1, 0x6c, 1, 0x61, 5, 0x47, // observe the base's write through the staged alias
    ],
  }), diagnostics);
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);

  const { App, read, write } = new Function(`${AVM2_RUNTIME_STUB}\n${base}\n${middle}\n${derived}
    return { App, read: _getSlot, write: _setSlot };
  `)();
  const instance = new App();
  expect(instance.beforeSuper).toBe('initialized');
  expect(instance.dispatcher).toBe('middle');
  expect(instance.baseObserved).toBe('updated');
  expect(instance.copied).toBe('initialized');
  expect(read(instance, 2)).toBe('updated');
  expect(() => write(instance, 2, 'duplicate', true)).toThrow(/more than once/);
  expect(() => write(instance, 2, 'outside', false)).toThrow(/constant AVM2 slot/);
  expect(read(new App(), 2)).toBe('updated');
});

it('rejects a second compiled const initialization after constructsuper', () => {
  const diagnostics = new DiagnosticsCollector();
  const base = transpileAvm2(buildClassInitializerAbc('presuper-base'), diagnostics);
  const derived = transpileAvm2(buildClassInitializerAbc(null, {
    name: 'App', parent: 'Base', slots: [[4, 6, 1, 0]],
    code: [0xd0, 0x2c, 8, 0x6d, 1, 0xd0, 0x49, 0, 0xd0, 0x2c, 5, 0x6d, 1, 0x47],
  }), diagnostics);
  const App = new Function(`${AVM2_RUNTIME_STUB}\n${base}\n${derived}\nreturn App;`)();
  expect(() => new App()).toThrow(/more than once/);
});
