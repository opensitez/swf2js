import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildSlotAbc(codeBytes) {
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
  u30(1); u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(1);
  u30(3); bytes.push(0); u30(1); u30(0); u30(0); // foo instance slot ID 1
  u30(1); u30(0);
  u30(1); u30(2); u30(0);
  u30(1); u30(0); u30(4); u30(2); u30(1); u30(3); u30(codeBytes.length);
  for (const b of codeBytes) bytes.push(b);
  u30(0); u30(0);
  return new Uint8Array(bytes);
}

function buildInheritedSlotAbc() {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  u16(16); u16(46);
  u30(2); bytes.push(7); // int pool: index 1 is 7
  u30(0); u30(0); // empty uints, doubles
  u30(10);
  ['BaseSlot', 'ChildSlot', 'OtherSlot', 'Object', 'baseValue', 'childValue', 'otherValue', 'Number', 'int'].forEach(str);
  u30(2); bytes.push(0x16); u30(1); // package namespace
  u30(0); // ns sets
  const names = [0, 1, 4, 2, 3, 5, 6, 7, 8, 9];
  u30(names.length);
  for (let i = 1; i < names.length; i++) { bytes.push(0x07); u30(1); u30(names[i]); }
  u30(7); // methods
  for (let i = 0; i < 7; i++) { u30(0); u30(0); u30(0); bytes.push(0); }
  u30(0); // metadata
  u30(3); // instances
  const instance = (name, superName, init, traitName, slotId, typeName, valueIndex = 0, valueKind = 0) => {
    u30(name); u30(superName); bytes.push(0); u30(0); u30(init); u30(1);
    u30(traitName); bytes.push(0); u30(slotId); u30(typeName); u30(valueIndex);
    if (valueIndex) bytes.push(valueKind);
  };
  instance(1, 2, 0, 5, 1, 8); // BaseSlot.baseValue:Number, id 1
  instance(3, 1, 1, 6, 2, 9); // ChildSlot.childValue:int, id 2
  instance(4, 2, 2, 7, 1, 9, 1, 0x03); // OtherSlot.otherValue:int=7, id 1
  for (let i = 3; i < 6; i++) { u30(i); u30(0); }
  u30(1); u30(6); u30(0); // script
  const bodies = [
    [0x47], // base leaves Number's default NaN intact
    [0x49, 0, 0xd0, 0x24, 33, 0x6d, 1, 0x47],
    [0x47],
  ];
  u30(bodies.length);
  for (let i = 0; i < bodies.length; i++) {
    const code = bodies[i];
    u30(i); u30(2); u30(1); u30(1); u30(1); u30(code.length); bytes.push(...code); u30(0); u30(0);
  }
  return new Uint8Array(bytes);
}

describe('AVM2 slot operations', () => {
  it('maps instance slot IDs to declared trait properties', () => {
    // getlocal0; pushbyte 35; setslot 1; getlocal0; dup; getslot 1; setslot 1; returnvoid
    const code = [0xd0, 0x24, 35, 0x6d, 1, 0xd0, 0x2a, 0x6c, 1, 0x6d, 1, 0x47];
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildSlotAbc(code), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js).toContain('_setSlot(this, 1, 35, true)');
    expect(js).toContain('_getSlot(this, 1)');
    const TestClass = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn TestClass;`)();
    expect(new TestClass().foo).toBe(35);
  });

  it('throws when a slot operation targets null or undefined', () => {
    const helpers = new Function(`${AVM2_RUNTIME_STUB}\nreturn { get: _getSlot, set: _setSlot };`)();
    expect(() => helpers.get(null, 1)).toThrow(TypeError);
    expect(() => helpers.set(undefined, 1, 3)).toThrow(TypeError);
  });

  it('preserves inherited slots, dynamic slot storage, typed defaults, and per-class slot IDs', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildInheritedSlotAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    const runtime = new Function(`class ObjectBase {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn { BaseSlot, ChildSlot, OtherSlot, get: _getSlot, set: _setSlot };`)();
    const base = new runtime.BaseSlot();
    expect(Number.isNaN(base.baseValue)).toBe(true);
    const child = new runtime.ChildSlot();
    expect(child.baseValue).toBe(33);
    expect(child.childValue).toBe(0);
    expect(runtime.get(child, 1)).toBe(33); // inherited slot maps through the child class
    expect(runtime.get(child, 2)).toBe(0);
    runtime.set(child, 2, 22);
    expect(child.childValue).toBe(22);
    expect(runtime.get(child, 2)).toBe(22);
    const other = new runtime.OtherSlot();
    expect(runtime.get(other, 1)).toBe(7); // colliding slot ID is local to this class
    runtime.set(other, 1, 44);
    expect(other.otherValue).toBe(44);
    runtime.set(other, 77, 66); // dynamic instance unknown slots use hidden per-instance storage
    expect(runtime.get(other, 77)).toBe(66);

    child.dynamicField = 'dynamic';
    expect(child.dynamicField).toBe('dynamic');
    expect(Object.keys(other)).not.toContain('__slots');
    expect(child.constructor.__swoofDynamic).toBe(true);
  });
});
