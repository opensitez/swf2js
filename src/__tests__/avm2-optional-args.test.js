import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildValidatorAbc(parameterType) {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  const body = (methodIndex, code, localCount) => {
    u30(methodIndex); u30(2); u30(localCount); u30(0); u30(1); u30(code.length);
    for (const b of code) bytes.push(b);
    u30(0); u30(0);
  };

  u16(16); u16(46);
  u30(2); u30(1); // integer default
  u30(2); u30(1); // unsigned integer default
  u30(0); // doubles
  u30(parameterType ? 9 : 8);
  str(''); str('Validator'); str('Object'); str('minimumVersion'); str('0'); str('extraArguments'); str('collect');
  if (parameterType) str(parameterType);
  u30(2); bytes.push(0x16); u30(1); // package namespace
  u30(0); // namespace sets
  u30(parameterType ? 7 : 6);
  bytes.push(0x07); u30(1); u30(2); // Validator
  bytes.push(0x07); u30(1); u30(3); // Object
  bytes.push(0x07); u30(1); u30(4); // minimumVersion
  bytes.push(0x07); u30(1); u30(6); // extraArguments
  bytes.push(0x07); u30(1); u30(7); // collect
  if (parameterType) { bytes.push(0x07); u30(1); u30(8); }
  u30(4); // methods
  u30(3); u30(0); u30(0); u30(0); u30(parameterType ? 6 : 0); u30(0);
  bytes.push(0x0c); u30(1);
  u30(parameterType ? 1 : 5);
  bytes.push(parameterType === 'int' ? 0x03 : parameterType === 'uint' ? 0x04 : 0x01);
  for (let i = 1; i < 3; i++) { u30(0); u30(0); u30(0); bytes.push(0); }
  u30(0); u30(0); u30(0); bytes.push(0x04); // collect has only rest arguments
  u30(0); // metadata
  u30(1); // classes
  u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(1); // instance: iinit method 0
  u30(5); bytes.push(1); u30(0); u30(3); // collect, method 3
  u30(1); u30(0); // class initializer, no traits
  u30(1); u30(2); u30(0); // script initializer, no traits
  u30(4); // method bodies
  body(0, [
    0xd0, 0xd3, 0x61, 0x03, // this.minimumVersion = arg3
    0xd0, 0x62, 0x04, 0x61, 0x04, // this.extraArguments = rest
    0x47,
  ], 5);
  body(1, [0x47], 1);
  body(2, [0x47], 1);
  body(3, [0xd1, 0x48], 2); // return rest
  return new Uint8Array(bytes);
}

describe('AVM2 optional arguments', () => {
  it('uses an omitted optional constructor argument and preserves explicitly passed undefined', () => {
    const diagnostics = new DiagnosticsCollector();
    const abcBytes = buildValidatorAbc();
    const js = transpileAvm2(abcBytes, diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js).toContain('if (arguments.length < 3) _l3 = "0";');

    const Validator = new Function(`${AVM2_RUNTIME_STUB}\n${js}\nreturn Validator;`)();
    expect(new Validator('name', null).minimumVersion).toBe('0');
    expect(new Validator('name', null, undefined).minimumVersion).toBeUndefined();
  });

  it('initializes a fresh array of rest arguments for constructors and methods', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildValidatorAbc(), diagnostics);
    const Validator = new Function(`${AVM2_RUNTIME_STUB}\n${js}\nreturn Validator;`)();

    const omitted = new Validator('name', null);
    const supplied = new Validator('name', null, undefined, 1, null, 'tail');
    expect(omitted.minimumVersion).toBe('0');
    expect(omitted.extraArguments).toEqual([]);
    expect(supplied.minimumVersion).toBeUndefined();
    expect(supplied.extraArguments).toEqual([1, null, 'tail']);
    expect(omitted.collect('one', 2)).toEqual(['one', 2]);
    const empty = omitted.collect();
    expect(empty).toEqual([]);
    expect(omitted.collect()).not.toBe(empty);
  });

  it.each([['int', -2], ['uint', 4294967294]])('coerces provided %s arguments after optional defaults', (type, negative) => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildValidatorAbc(type), diagnostics);
    const Validator = new Function(`${AVM2_RUNTIME_STUB}\n${js}\nreturn Validator;`)();

    const frame = new Validator('name', null, 2.3273627562448382, 'idle');
    expect(frame.minimumVersion).toBe(2);
    expect(frame.extraArguments).toEqual(['idle']);
    expect(new Validator('name', null, -2.75).minimumVersion).toBe(negative);
    expect(new Validator('name', null).minimumVersion).toBe(1);
    expect(new Validator('name', null, undefined).minimumVersion).toBe(0);
  });
});
