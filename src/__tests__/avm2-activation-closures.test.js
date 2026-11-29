import { describe, expect, it } from 'vitest';
import { AVM2_RUNTIME_STUB, transpileAvm2 } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildClosureAbc() {
  const bytes = [16, 0, 46, 0];
  const u30 = (value) => {
    while (value >= 0x80) {
      bytes.push((value & 0x7f) | 0x80);
      value >>>= 7;
    }
    bytes.push(value);
  };
  const values = (...fields) => fields.forEach(u30);
  const body = (method, locals, outer, code, traits = []) => {
    values(method, 4, locals, outer, outer + 1, code.length);
    bytes.push(...code);
    values(0, traits.length);
    for (const trait of traits) values(...trait);
  };
  values(0, 0, 0);
  const strings = ['ClosureOwner', 'Object', 'capture', 'cell'];
  values(strings.length + 1);
  for (const name of strings) {
    values(name.length);
    bytes.push(...Buffer.from(name));
  }
  values(3, 0x16, 0, 0x17, 0, 0, 5); // public, package-internal, namespace sets, multinames
  values(0x07, 1, 1, 0x07, 1, 2, 0x07, 1, 3, 0x07, 2, 4);
  values(4, 0, 0, 0, 0, 0, 0, 0, 0); // iinit and cinit
  values(1, 0, 0, 0, 2); // capture(value), NEED_ACTIVATION
  values(1, 0, 0, 0, 0); // closure(replacement)
  values(0, 1); // metadata, instance count
  values(1, 2, 0, 0, 0, 1, 3, 1, 1, 2); // ClosureOwner instance and capture method
  values(1, 0, 0, 3); // static initializer, no static traits or scripts, three bodies
  body(0, 1, 0, [0x47]);
  body(2, 3, 1, [
    0x57, 0x2a, 0xd6, 0x30, // activate; local2 = activation; pushscope
    0xd2, 0xd1, 0x6d, 5,    // activation slot 5 = value
    0x40, 3, 0x1d, 0x48,    // newfunction; popscope; returnvalue
  ], [[4, 0, 5, 0, 0]]);
  body(3, 3, 2, [
    0x5d, 4, 0x66, 4, 0xd6, // save original value by package-internal qualified name
    0x67, 1, 0xd1, 0x61, 4, // write the captured outer scope's named property
    0xd2, 0x67, 1, 0x6c, 5, // pair original value with the updated numeric slot 5
    0x56, 2, 0x48,
  ]);
  return new Uint8Array(bytes);
}

describe('AVM2 activation closures', () => {
  it('captures activation scopes at function creation and shares named and numbered slots', () => {
    const diagnostics = new DiagnosticsCollector();
    const code = transpileAvm2(buildClosureAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const ClosureOwner = new Function(`${AVM2_RUNTIME_STUB}\n${code}\nreturn ClosureOwner;`)();
    const owner = new ClosureOwner();
    const first = owner.capture(41);
    const second = owner.capture(82);
    expect(first.call({ cell: 999 }, 42)).toEqual([41, 42]);
    expect(second(83)).toEqual([82, 83]);
    expect(first(43)).toEqual([42, 43]);
  });
});
