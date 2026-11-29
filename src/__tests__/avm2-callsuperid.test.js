import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildInheritedDispatchAbc() {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  const trait = (nameIndex, dispatchId, methodIndex) => {
    u30(nameIndex); bytes.push(0x01); u30(dispatchId); u30(methodIndex);
  };
  const body = (methodIndex, code) => {
    u30(methodIndex); u30(2); u30(1); u30(0); u30(1); u30(code.length);
    for (const b of code) bytes.push(b);
    u30(0); u30(0);
  };

  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  u30(7); str(''); str('Base'); str('Sub'); str('foo'); str('superFoo'); str('Object');
  u30(2); bytes.push(0x16); u30(1);
  u30(0);
  u30(6);
  bytes.push(0x07); u30(1); u30(2); // QName Base
  bytes.push(0x07); u30(1); u30(3); // QName Sub
  bytes.push(0x07); u30(1); u30(4); // QName foo
  bytes.push(0x07); u30(1); u30(5); // QName superFoo
  bytes.push(0x07); u30(1); u30(6); // QName Object

  u30(8); // methods
  for (let i = 0; i < 8; i++) { u30(0); u30(0); u30(0); bytes.push(0); }
  u30(0); // metadata

  u30(2); // instances
  u30(1); u30(5); bytes.push(0); u30(0); u30(0); u30(1); trait(3, 7, 3); // Base.foo
  u30(2); u30(1); bytes.push(0); u30(0); u30(4); u30(2); trait(3, 7, 6); trait(4, 8, 7); // Sub overrides foo
  u30(1); u30(0); // Base class info
  u30(5); u30(0); // Sub class info

  u30(1); u30(2); u30(0); // script init method 2
  u30(5); // method bodies
  body(0, [0x47]); // Base ctor
  body(3, [0x24, 11, 0x48]); // Base.foo returns 11
  body(4, [0xd0, 0x49, 0, 0x47]); // Sub ctor calls Base ctor
  body(6, [0x24, 22, 0x48]); // Sub.foo override returns 22
  body(7, [0xd0, 0x4b, 7, 0, 0x48]); // Sub.superFoo calls base dispatch 7
  return new Uint8Array(bytes);
}

describe('AVM2 callsuperid', () => {
  it('calls the base implementation by dispatch ID despite a subclass override', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildInheritedDispatchAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js).toContain('_callSuperById(this, 7, [], Sub)');
    const env = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn { Base, Sub };`)();
    const instance = new env.Sub();
    expect(instance.foo()).toBe(22);
    expect(instance.superFoo()).toBe(11);
  });

  it('throws when the receiver is null or undefined', () => {
    const helper = new Function(`${AVM2_RUNTIME_STUB}\nreturn _callSuperById;`)();
    expect(() => helper(null, 7, [])).toThrow(TypeError);
    expect(() => helper(undefined, 7, [])).toThrow(TypeError);
  });
});

function buildDispatchBlock(classes) {
  const bytes = [16, 0, 46, 0];
  const u30 = (value) => {
    while (value >= 0x80) { bytes.push((value & 0x7f) | 0x80); value >>>= 7; }
    bytes.push(value);
  };
  const names = ['Object', 'DispatchBase', 'DispatchMiddle', 'DispatchLeaf', 'probe', 'marker',
    'virtualProbe', 'baseStaticProbe', 'middleSuperProbe', 'middleStaticProbe', 'nullStaticProbe', 'access', 'baseAutomatic', 'fresh', 'NativeBase'];
  const qname = (name) => u30(names.indexOf(name) + 1);
  bytes.push(0, 0, 0);
  u30(names.length + 1);
  for (const name of names) { u30(name.length); bytes.push(...new TextEncoder().encode(name)); }
  bytes.push(2, 0x16, 0, 0);
  u30(names.length + 1);
  for (const name of names) { bytes.push(0x07, 1); qname(name); }

  const methods = classes.flatMap(({ traits }) => [
    { code: [0x47] }, { code: [0xd0, 0x49, 0, 0x47] }, ...traits,
  ]);
  u30(methods.length);
  for (const { kind } of methods) {
    if (kind === 3) bytes.push(1, 0, 0, 0, 0); // One untyped setter parameter.
    else bytes.push(0, 0, 0, 0);
  }
  bytes.push(0); // metadata
  u30(classes.length);
  let methodOffset = 0;
  for (const { name, parent, traits } of classes) {
    qname(name); qname(parent);
    bytes.push(0, 0); // flags, interfaces
    u30(methodOffset + 1); u30(traits.length);
    for (const [index, trait] of traits.entries()) {
      qname(trait.name); bytes.push((trait.kind || 1) | (trait.override ? 0x20 : 0));
      u30(trait.id); u30(methodOffset + 2 + index);
    }
    methodOffset += 2 + traits.length;
  }
  methodOffset = 0;
  for (const { traits } of classes) { u30(methodOffset); bytes.push(0); methodOffset += 2 + traits.length; }
  bytes.push(0); // scripts
  u30(methods.length);
  for (const [index, { code, kind }] of methods.entries()) {
    u30(index); bytes.push(3, kind === 3 ? 2 : 1, 0, 0); u30(code.length); bytes.push(...code, 0, 0);
  }
  return Uint8Array.from(bytes);
}

it('uses per-ABC method tables, inherited dispatch IDs and the lexical superclass with a cross-ABC receiver', () => {
  const diagnostics = new DiagnosticsCollector();
  const getMarker = [0xd0, 0x66, 6, 0x48];
  const addToMarker = [0xd0, 0x66, 6, 0x24, 22, 0xa0, 0x48];
  const callProbe = (opcode, index) => [0xd0, opcode, index, 0, 0x48];
  const base = transpileAvm2(buildDispatchBlock([{ name: 'DispatchBase', parent: 'Object', traits: [
    { name: 'probe', id: 7, code: getMarker },
    { name: 'virtualProbe', id: 8, code: callProbe(0x43, 7) },
    { name: 'baseStaticProbe', id: 9, code: callProbe(0x44, 2) },
    { name: 'nullStaticProbe', id: 12, code: [0x20, 0x44, 2, 0, 0x48] },
  ] }]), diagnostics);
  const derived = transpileAvm2(buildDispatchBlock([
    { name: 'DispatchMiddle', parent: 'DispatchBase', traits: [
      { name: 'probe', id: 0, override: true, code: addToMarker },
      { name: 'middleSuperProbe', id: 10, code: callProbe(0x4b, 7) },
      { name: 'middleStaticProbe', id: 11, code: callProbe(0x44, 2) },
    ] },
    { name: 'DispatchLeaf', parent: 'DispatchMiddle', traits: [] },
  ]), diagnostics);
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  const Leaf = new Function(`${AVM2_RUNTIME_STUB}\n${base}\n${derived}\nreturn _classes.DispatchLeaf;`)();
  const leaf = new Leaf();
  leaf.marker = 33;
  expect(leaf.virtualProbe()).toBe(55);
  expect(leaf.middleSuperProbe()).toBe(33);
  expect(leaf.baseStaticProbe()).toBe(33);
  expect(leaf.middleStaticProbe()).toBe(55);
  expect(() => leaf.nullStaticProbe()).toThrow(TypeError);
});

it('allocates zero-ID methods after inherited methods and accessor pairs across ABCs', () => {
  const diagnostics = new DiagnosticsCollector();
  const constant = (value) => [0x24, value, 0x48];
  const call = (opcode, index) => [0xd0, opcode, index, 0, 0x48];
  const base = transpileAvm2(buildDispatchBlock([{ name: 'DispatchBase', parent: 'Object', traits: [
    { name: 'probe', id: 41, code: constant(11) },
    { name: 'access', id: 0, kind: 2, code: constant(12) },
    { name: 'baseAutomatic', id: 0, code: constant(13) },
    { name: 'virtualProbe', id: 0, code: call(0x43, 7) },
  ] }]), diagnostics);
  const derived = transpileAvm2(buildDispatchBlock([{ name: 'DispatchMiddle', parent: 'DispatchBase', traits: [
    { name: 'probe', id: 0, override: true, code: constant(21) },
    { name: 'fresh', id: 0, code: constant(22) },
    { name: 'middleSuperProbe', id: 0, code: call(0x4b, 4) },
    { name: 'middleStaticProbe', id: 0, code: call(0x43, 9) },
  ] }]), diagnostics);
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);

  const { Base, Middle, callById } = new Function(
    `${AVM2_RUNTIME_STUB}
${base}
${derived}
return { Base: DispatchBase, Middle: DispatchMiddle, callById: _callMethodById };`,
  )();
  expect(new Base().virtualProbe()).toBe(13);
  const instance = new Middle();
  expect(instance.virtualProbe()).toBe(13);
  expect(instance.middleSuperProbe()).toBe(11);
  expect(instance.middleStaticProbe()).toBe(22);
  expect(callById(instance, 4, [])).toBe(21);
  expect(callById(instance, 41, [])).toBe(21);
});

it('retains explicit IDs without guessing the method count of an unrecognized native superclass', () => {
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(buildDispatchBlock([{ name: 'DispatchLeaf', parent: 'NativeBase', traits: [
    { name: 'probe', id: 41, code: [0x24, 11, 0x48] },
    { name: 'fresh', id: 0, code: [0x24, 22, 0x48] },
  ] }]), diagnostics);
  const { Leaf, callById } = new Function(`${AVM2_RUNTIME_STUB}
    _classes.NativeBase = class NativeBase {};
    ${js}
    return { Leaf: DispatchLeaf, callById: _callMethodById };
  `)();
  const leaf = new Leaf();
  expect(callById(leaf, 41, [])).toBe(11);
  expect(callById(leaf, 4, [])).toBeUndefined();
  expect(callById(leaf, 5, [])).toBeUndefined();
});

it('inherits the complementary instance accessor when a subclass overrides one half across ABCs', () => {
  const diagnostics = new DiagnosticsCollector();
  const setMarker = [0xd0, 0xd1, 0x61, 6, 0x47];
  const base = transpileAvm2(buildDispatchBlock([{ name: 'DispatchBase', parent: 'NativeBase', traits: [
    { name: 'access', id: 0, kind: 2, override: true, code: [0xd0, 0x66, 6, 0x24, 10, 0xa0, 0x48] },
  ] }]), diagnostics);
  const derived = transpileAvm2(buildDispatchBlock([
    { name: 'DispatchMiddle', parent: 'DispatchBase', traits: [] },
    { name: 'DispatchLeaf', parent: 'DispatchMiddle', traits: [
      { name: 'access', id: 0, kind: 3, override: true, code: setMarker },
      { name: 'fresh', id: 0, kind: 2, code: [0x24, 42, 0x48] },
    ] },
  ]), diagnostics);
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  const { Base, Leaf, read, write } = new Function(`${AVM2_RUNTIME_STUB}
    _classes.NativeBase = class NativeBase {
      get access() { return this.marker; }
      set access(value) { this.marker = value * 2; }
    };
    ${base}
    ${derived}
    return { Base: DispatchBase, Leaf: DispatchLeaf, read: _avm2GetProperty, write: _avm2SetProperty };
  `)();
  const baseOnly = new Base(), leaf = new Leaf();
  write(baseOnly, 'access', 5, ['access']);
  expect(read(baseOnly, 'access')).toBe(20);
  write(leaf, 'access', 5, ['access']);
  expect(read(leaf, 'access')).toBe(15);
  expect(read(leaf, 'fresh')).toBe(42);
  expect(() => write(leaf, 'fresh', 5, ['fresh'])).toThrow(TypeError);
});
