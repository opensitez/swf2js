import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function buildMinimalAbc(codeBytes, packageNamespace = '', className = 'TestClass') {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  u30(packageNamespace ? 6 : 5); str(''); str(className); str('Sprite'); str('foo');
  if (packageNamespace) str(packageNamespace);
  u30(2); bytes.push(0x16); u30(packageNamespace ? 5 : 1);
  u30(0);
  u30(4); bytes.push(0x07); u30(1); u30(2); bytes.push(0x07); u30(1); u30(3); bytes.push(0x07); u30(1); u30(4);
  u30(3); for (let m = 0; m < 3; m++) { u30(0); u30(0); u30(0); bytes.push(0); }
  u30(0);
  u30(1); u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(1); u30(3); bytes.push(0); u30(1); u30(0); u30(0);
  u30(1); u30(0);
  u30(1); u30(2); u30(0);
  u30(1); u30(0); u30(4); u30(2); u30(0); u30(3); u30(codeBytes.length);
  for (const b of codeBytes) bytes.push(b);
  u30(0); u30(0);
  return new Uint8Array(bytes);
}

function returnExpression(code) {
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(buildMinimalAbc(code), diagnostics);
  expect(diagnostics.errors()).toHaveLength(0);
  expect(diagnostics.warnings()).toHaveLength(0);
  const match = /\breturn\s+([^;]+);/.exec(js);
  expect(match, js).toBeTruthy();
  return { js, expression: match[1] };
}

function evaluate(code, value, type) {
  const { expression } = returnExpression(code);
  return new Function('_l1', '_l2', `${AVM2_RUNTIME_STUB}\nreturn (${expression});`)(value, type);
}

describe('AVM2 type operations', () => {
  it('transpiles astype and istype through runtime type helpers', () => {
    // pushnull; astype TestClass; pop; pushnull; istype TestClass; returnvalue
    const code = [0x20, 0x86, 0x01, 0x29, 0x20, 0xb2, 0x01, 0x48];
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildMinimalAbc(code), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js).toContain('_asType(null, _getlexScoped("TestClass", this, []))');
    expect(js).toContain('_isType(null, _getlexScoped("TestClass", this, []))');
  });

  it('distinguishes AVM2 Class objects, Functions and XML values with emitted typeof', () => {
    const { expression } = returnExpression([0xd1, 0x95, 0x48]); // getlocal1; typeof; returnvalue
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildMinimalAbc([0x47]), diagnostics);
    const { readType, TestClass, Sprite, XML, XMLList, XMLDocument, Namespace, IntVector, getTimer } = new Function(`
      ${SWFLIB_SOURCE}
      var Sprite = __swoof_swflib.builtins.Sprite;
      ${AVM2_RUNTIME_STUB}
      ${js}
      return { TestClass, Sprite, readType: function (_l1) { return ${expression}; },
        XML: _getlex('XML'), XMLList: _getlex('XMLList'), XMLDocument: _getlex('XMLDocument'),
        Namespace: _getlex('Namespace'), IntVector: _applyType(_getlex('Vector'), [_getlex('int')]),
        getTimer: _getlex('getTimer') };
    `)();
    expect(diagnostics.errors()).toEqual([]);
    expect(readType(TestClass)).toBe('object');
    expect(readType(Sprite)).toBe('object');
    expect(readType(Function)).toBe('object');
    expect(readType(XML)).toBe('object');
    expect(readType(Namespace)).toBe('object');
    expect(readType(IntVector)).toBe('object');
    expect(readType(readType)).toBe('function');
    expect(readType(getTimer)).toBe('function');
    expect(readType(new XML())).toBe('xml');
    expect(readType(new XMLList())).toBe('xml');
    expect(readType(new (class extends XML {})())).toBe('object');
    expect(readType(new XMLDocument())).toBe('object');
    expect(readType(new Namespace())).toBe('object');
    expect(readType(Object.create(null))).toBe('object');
    expect(readType(null)).toBe('object');
    expect(readType(undefined)).toBe('undefined');
    expect(readType(5)).toBe('number');
  });

  it('implements AS3 as/is behavior for nulls, primitive types, and classes', () => {
    class SpriteLike {}
    const helpers = new Function(`${AVM2_RUNTIME_STUB}\nreturn { asType: _asType, isType: _isType };`)();
    const value = new SpriteLike();
    expect(helpers.asType(value, SpriteLike)).toBe(value);
    expect(helpers.asType({}, SpriteLike)).toBeNull();
    expect(helpers.asType(null, SpriteLike)).toBeNull();
    expect(helpers.asType('hello', String)).toBe('hello');
    expect(helpers.asType(10, String)).toBeNull();
    expect(helpers.isType(value, SpriteLike)).toBe(true);
    expect(helpers.isType(null, SpriteLike)).toBe(false);
  });

  it('uses the computed class operand for astypelate and istypelate', () => {
    class Target {}
    class Other {}
    const value = new Target();
    const cast = [0xd1, 0xd2, 0x87, 0x48]; // getlocal1; getlocal2; astypelate; returnvalue
    const check = [0xd1, 0xd2, 0xb3, 0x48]; // getlocal1; getlocal2; istypelate; returnvalue
    expect(evaluate(cast, value, Target)).toBe(value);
    expect(evaluate(cast, value, Other)).toBeNull();
    expect(evaluate(check, value, Target)).toBe(true);
    expect(evaluate(check, value, Other)).toBe(false);
    expect(evaluate(check, null, Target)).toBe(false);
    for (const invalid of [null, undefined, 'Target', {}, () => {}]) {
      expect(() => evaluate(cast, null, invalid)).toThrow(TypeError);
      expect(() => evaluate(check, value, invalid)).toThrow(TypeError);
    }
  });

  it('matches signed and unsigned integer types by value range without converting the operand', () => {
    const helpers = new Function(`${AVM2_RUNTIME_STUB}
      return { int: _getlex('int'), uint: _getlex('uint'), as: _asType, is: _isType };
    `)();
    expect(helpers.is(-0x80000000, helpers.int)).toBe(true);
    expect(helpers.is(-0x80000001, helpers.int)).toBe(false);
    expect(helpers.is(0x7fffffff, helpers.int)).toBe(true);
    expect(helpers.is(0x80000000, helpers.int)).toBe(false);
    expect(helpers.is(-1, helpers.uint)).toBe(false);
    expect(helpers.is(0xffffffff, helpers.uint)).toBe(true);
    expect(helpers.is(0x100000000, helpers.uint)).toBe(false);
    expect(helpers.is(Infinity, helpers.uint)).toBe(false);
    expect(helpers.is(1.5, helpers.int)).toBe(false);
    expect(helpers.as('1', helpers.uint)).toBeNull();
    expect(evaluate([0xd1, 0xd2, 0x87, 0x48], 42, Number)).toBe(42);
  });

  it('transpiles all common coercion opcodes with their AVM2 conversions', () => {
    const coerceType = returnExpression([0x20, 0x80, 0x01, 0x48]).js;
    expect(coerceType).toContain('_coerceType(null, _getlexScoped("TestClass", this, []), "TestClass")');
    const castType = returnExpression([0x20, 0x86, 0x01, 0x48]).js;
    expect(castType).toContain('_asType(null, _getlexScoped("TestClass", this, []))');
    expect(evaluate([0x24, 0xfe, 0x83, 0x48])).toBe(-2); // coerce_i / ToInt32
    expect(evaluate([0x24, 0xff, 0x88, 0x48])).toBe(0xffffffff); // coerce_u / ToUint32
    expect(evaluate([0x24, 0xfe, 0x84, 0x48])).toBe(-2); // coerce_d / Number
    expect(evaluate([0x27, 0x81, 0x48])).toBe(false); // coerce_b
    expect(evaluate([0x20, 0x85, 0x48])).toBeNull(); // coerce_s preserves null
    expect(evaluate([0x20, 0x82, 0x48])).toBeNull(); // coerce_a is identity
    expect(evaluate([0x21, 0x89, 0x48])).toBeNull(); // coerce_o maps undefined to null
  });

  it('coerce accepts null references, converts primitive targets, and rejects incompatible classes', () => {
    const helpers = new Function(`${AVM2_RUNTIME_STUB}\nreturn _coerceType;`)();
    class Target {}
    const value = new Target();
    expect(helpers(null, Target, 'Target')).toBeNull();
    expect(helpers(value, Target, 'Target')).toBe(value);
    expect(helpers('42', Number, 'Number')).toBe(42);
    expect(helpers(null, Number, 'Number')).toBe(0);
    expect(helpers(undefined, Number, 'Number')).toBeNaN();
    expect(helpers(null, Boolean, 'Boolean')).toBe(false);
    expect(helpers(42, String, 'String')).toBe('42');
    expect(helpers(undefined, String, 'String')).toBeNull();
    expect(() => helpers({}, Target, 'Target')).toThrow(TypeError);
  });

  it('evaluates object and string coercion operands once and checks null for convert_o', () => {
    // getlocal1; getproperty foo; <coercion>; returnvalue
    for (const [opcode, expected] of [[0x77, 42], [0x85, '42'], [0x89, 42]]) {
      let reads = 0;
      const value = { get foo() { reads++; return 42; } };
      expect(evaluate([0xd1, 0x66, 0x03, opcode, 0x48], value)).toBe(expected);
      expect(reads).toBe(1);
    }
    expect(() => evaluate([0x20, 0x77, 0x48])).toThrow(TypeError);
    expect(() => evaluate([0x21, 0x77, 0x48])).toThrow(TypeError);
  });

  it('resolves coerce target classes through the active AVM2 scope', () => {
    const code = [0x20, 0x80, 0x01, 0x48]; // pushnull; coerce TestClass; returnvalue
    const { js } = returnExpression(code);
    expect(js).toContain('_coerceType(null, _getlexScoped("TestClass", this, []), "TestClass")');

    class ScopedType {}
    const helpers = new Function(`${AVM2_RUNTIME_STUB}\nreturn { getlex: _getlexScoped, asType: _asType, isType: _isType };`)();
    const receiver = { TestClass: ScopedType };
    const value = new ScopedType();
    const resolvedType = helpers.getlex('TestClass', receiver, []);
    expect(resolvedType).toBe(ScopedType);
    expect(helpers.asType(value, resolvedType)).toBe(value);
    expect(helpers.isType(value, resolvedType)).toBe(true);
  });

  it('uses package-qualified names for named type operations', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildMinimalAbc([0x20, 0x86, 0x01, 0x48], 'sample.pkg'), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js).toContain('_asType(null, _getlexScoped("sample.pkg.TestClass", this, []))');
    const helpers = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn { type: _getlexScoped("sample.pkg.TestClass", {}, []), classes: _classes };`)();
    const PackageType = helpers.classes['sample.pkg.TestClass'];
    expect(helpers.type).toBe(PackageType);
    expect(helpers.type).toBeTypeOf('function');
    expect(PackageType.__swoofQualifiedName).toBe('sample.pkg.TestClass');
  });

  it('coerces a package class with a primitive short name as a reference type', () => {
    // getlocal1; coerce sample.pkg.Number; returnvalue
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildMinimalAbc([0xd1, 0x80, 0x01, 0x48], 'sample.pkg', 'Number'), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const expression = /\breturn\s+(_coerceType\([^;]+);/.exec(js)?.[1];
    expect(expression, js).toBeTruthy();
    const { type, coerce } = new Function(`class Sprite {}
      ${AVM2_RUNTIME_STUB}
      ${js}
      const type = _classes['sample.pkg.Number'];
      return { type, coerce: function (_l1) { return ${expression}; } };
    `)();
    const value = Object.create(type.prototype);
    expect(coerce.call(value, value)).toBe(value);
    expect(() => coerce.call(value, 42)).toThrow(TypeError);
  });
});
