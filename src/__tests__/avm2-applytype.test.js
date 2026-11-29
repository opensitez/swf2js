import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildMinimalAbc(codeBytes, named = false) {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  const strings = ['Type', 'Object'];
  if (named) strings.push('__AS3__.vec', 'Vector', 'int', 'uint', 'records', 'Record');
  u30(strings.length + 1);
  for (const entry of strings) str(entry);
  u30(named ? 4 : 2); bytes.push(0x16); u30(0);
  if (named) { bytes.push(0x16); u30(3); bytes.push(0x16); u30(7); }
  u30(0);
  const qname = (ns, name) => { bytes.push(0x07); u30(ns); u30(name); };
  const vectorType = (element) => { bytes.push(0x1d); u30(3); u30(1); u30(element); };
  u30(named ? 12 : 3); qname(1, 1); qname(1, 2);
  if (named) {
    qname(2, 4); qname(1, 5); qname(1, 6); qname(3, 8);
    vectorType(4); vectorType(5); vectorType(6); vectorType(0); vectorType(7);
  }
  u30(1); u30(0); u30(0); u30(0); bytes.push(0);
  u30(0);
  u30(0); // classes
  u30(1); u30(0); u30(0); // one script, init method 0, no traits
  u30(1); u30(0); u30(2); u30(named ? 2 : 1); u30(0); u30(1); u30(codeBytes.length);
  for (const b of codeBytes) bytes.push(b);
  u30(0); u30(0);
  return new Uint8Array(bytes);
}

it.each([
  [[0x24, 42, 0xd5, 0xd1, 0x08, 1, 0x48], 42],
  [[0x24, 42, 0xd5, 0xd1, 0x91, 0x24, 3, 0x63, 1, 0x48], 43],
  [[0x24, 42, 0xd5, 0xd1, 0xc2, 1, 0x48], 42],
  [[0x24, 42, 0xd5, 0x08, 1, 0xd1, 0x48], undefined],
  [[0xd0, 0x24, 7, 0x6d, 1, 0xd0, 0x6c, 1, 0x2a, 0xd5, 0xd0, 0x24, 4, 0x6d, 1, 0x48], 7],
])('preserves stack operands across AVM2 local and slot writes (%j)', (bytes, expected) => {
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(buildMinimalAbc(bytes, true), diagnostics);
  const result = new Function(`${AVM2_RUNTIME_STUB}
    let result;
    _queueAvm2ScriptInitializer = initializer => { result = initializer(); };
    ${js}
    return result;
  `)();
  expect(diagnostics.errors()).toHaveLength(0);
  expect(diagnostics.warnings()).toHaveLength(0);
  expect(result).toBe(expected);
});

describe('AVM2 applytype', () => {
  it('emits generic type application with its type arguments', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildMinimalAbc([0x60, 1, 0x60, 1, 0x53, 1, 0x48]), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js).toContain('_applyType(_getlexScoped("Type", this, []), [_getlexScoped("Type", this, [])])');
  });

  it('specializes Vector defaults, element coercion, and fixed-length checks', () => {
    const applyType = new Function(`${AVM2_RUNTIME_STUB}\nreturn _applyType;`)();
    function Vector() {}
    function int() {}
    const IntVector = applyType(Vector, [int]);
    expect(applyType(Vector, [int])).toBe(IntVector);
    const values = new IntVector(2, false);
    expect(values).toBeInstanceOf(IntVector);
    expect(values).toBeInstanceOf(Vector);
    expect(Array.from(values)).toEqual([0, 0]);
    values[0] = '7';
    values[1] = -3.6;
    expect(Array.from(values)).toEqual([7, -3]);
    values[3] = 9;
    expect(Array.from(values)).toEqual([7, -3, 0, 9]);

    const fixed = new IntVector(1, true);
    expect(() => { fixed[1] = 4; }).toThrow(RangeError);
    expect(() => { fixed.length = 2; }).toThrow(RangeError);
  });

  it('appends publicly indexed Vector values with an inherited private namespace candidate', () => {
    const result = new Function(`${AVM2_RUNTIME_STUB}
      function Vector() {}
      function int() {}
      const IntVector = _applyType(Vector, [int]);
      const values = new IntVector();
      const prefixes = ['__private_', ''];
      _avm2SetLateProperty(values, [null, values.length, prefixes], '17');
      return [values.length, _avm2GetLateProperty(values, [null, 0, prefixes]), values.indexOf(17)];
    `)();
    expect(result).toEqual([1, 17, 0]);
  });

  it('accepts only instances of typed object vectors', () => {
    const applyType = new Function(`${AVM2_RUNTIME_STUB}\nreturn _applyType;`)();
    function Vector() {}
    class Record {}
    const Records = applyType(Vector, [Record]);
    const values = new Records(1, false);
    const record = new Record();
    values[0] = record;
    expect(values[0]).toBe(record);
    expect(() => { values[0] = {}; }).toThrow(TypeError);
  });

  it('accepts inherited interface implementations in typed vectors', () => {
    const { values, record, Edge } = new Function(`${AVM2_RUNTIME_STUB}
      function Vector() {}
      class Edge {}
      class SpecializedEdge {}
      class ConcreteEdge {}
      class InheritedEdge extends ConcreteEdge {}
      _classes['tiles.Edge'] = Edge;
      _classes['tiles.SpecializedEdge'] = SpecializedEdge;
      _registerAvm2Interfaces(Edge, [], []);
      _registerAvm2Interfaces(SpecializedEdge, ['tiles.Edge'], []);
      _registerAvm2Interfaces(ConcreteEdge, ['tiles.SpecializedEdge'], null);
      _runAvm2Initializers();
      return { values: new (_applyType(Vector, [Edge]))(2), record: new InheritedEdge(), Edge };
    `)();
    expect(record).not.toBeInstanceOf(Edge);
    values[0] = record;
    values.push(record);
    expect(Array.from(values)).toEqual([record, null, record]);
    expect(() => { values[1] = {}; }).toThrow(TypeError);
    expect(values[1]).toBeNull();
  });
});

it('resolves named Vector types with invariant element identities, including nested types', () => {
  const diagnostics = new DiagnosticsCollector();
  const namedMethod = (opcode, name) => {
    const js = transpileAvm2(buildMinimalAbc([0xd1, opcode, name, 0x48], true), diagnostics);
    const expression = /\breturn\s+([^;]+);/.exec(js)?.[1];
    expect(expression, js).toBeTruthy();
    return `function (_l1) { return ${expression}; }`;
  };
  const { ints, uints, records, anyVector, objectVector, nested, otherRecords, cast, check, coerce, isRecord, isAnyVector, isNested, getClass } = new Function(
    `${AVM2_RUNTIME_STUB}
    class NativeVector {}
    class Record {}
    const OtherRecord = class Record {};
    class Vector {};
    _classes['__AS3__.vec.Vector'] = NativeVector;
    _classes.Vector = Vector;
    _classes['records.Record'] = Record;
    const ints = _applyType(NativeVector, [_getlex('int')]);
    return {
      ints, uints: _applyType(NativeVector, [_getlex('uint')]), records: _applyType(NativeVector, [Record]),
      anyVector: _applyType(NativeVector, [null]), objectVector: _applyType(NativeVector, [Object]),
      nested: _applyType(NativeVector, [ints]), otherRecords: _applyType(NativeVector, [OtherRecord]),
      getClass: ${namedMethod(0x60, 7)}, cast: ${namedMethod(0x86, 7)}, check: ${namedMethod(0xb2, 7)}, coerce: ${namedMethod(0x80, 7)},
      isRecord: ${namedMethod(0xb2, 9)}, isAnyVector: ${namedMethod(0xb2, 10)}, isNested: ${namedMethod(0xb2, 11)},
    };`
  )();
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  const values = new ints(2);
  expect(getClass()).toBe(ints);
  expect(cast(values)).toBe(values);
  expect(check(values)).toBe(true);
  expect(coerce(values)).toBe(values);
  expect(cast(new uints())).toBeNull();
  expect(check([])).toBe(false);
  expect(() => coerce(new uints())).toThrow(/Vector\.<int>/);
  expect(coerce(undefined)).toBeNull();
  expect(isRecord(new records())).toBe(true);
  expect(isRecord(new objectVector())).toBe(false);
  expect(isRecord(new otherRecords())).toBe(false);
  expect(isAnyVector(new anyVector())).toBe(true);
  expect(isAnyVector(new objectVector())).toBe(false);
  expect(isNested(new nested())).toBe(true);
  expect(isNested(values)).toBe(false);
  expect(values).not.toBeInstanceOf(uints);
});
