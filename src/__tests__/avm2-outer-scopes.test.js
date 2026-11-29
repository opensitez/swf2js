import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { AVM2_RUNTIME_STUB, transpileAvm2 } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildAbc() {
  const bytes = [16, 0, 46, 0];
  const u30 = value => {
    while (value >= 128) {
      bytes.push((value & 127) | 128);
      value >>>= 7;
    }
    bytes.push(value);
  };
  const names = ['Derived', 'Base', 'instanceScopes', 'classScopes', 'readInherited', 'makeClosure', 'scriptGlobal',
    'marker', 'shared', 'initializerOwner', 'earlyBase', 'name'];
  u30(0); u30(0); u30(0);
  u30(names.length + 1);
  for (const name of names) {
    const encoded = new TextEncoder().encode(name);
    u30(encoded.length);
    bytes.push(...encoded);
  }
  u30(2); bytes.push(0x16); u30(0); // public namespace
  u30(0);
  u30(names.length + 1);
  names.forEach((_, index) => { bytes.push(0x07); u30(1); u30(index + 1); });

  const methods = [
    [4, [0xd0, 0x67, 3, 0x61, 10, 0xd0, 0x49, 0, 0x47]], // iinit sees the class before constructsuper
    [3, [0xd0, 0x67, 2, 0x61, 11, 0x47]], // cinit sees the closest ancestor before script startup
    [0, [0x47]], // first script
    [0, [
      0xd0, 0x30, // this is the second script scope
      0xd0, // receiver for initproperty
      0x2c, 8, 0x24, 42, 0x2c, 12, 0x24, 24, 0x55, 2, 0x30, // marker scope
      0x60, 2, 0x30, // push Base as the innermost class scope
      0x60, 2, 0x58, 0, 0x1d, 0x1d, 0x68, 1, 0x47,
    ]],
    [4, [0x67, 0, 0x67, 1, 0x67, 2, 0x67, 3, 0x56, 4, 0x48]],
    [3, [0x67, 0, 0x67, 1, 0x67, 2, 0x56, 3, 0x48]],
    [4, [0x60, 9, 0x60, 12, 0x56, 2, 0x48]], // getlex shared and name
    [4, [0xd0, 0x30, 0x40, 8, 0x1d, 0x48]], // closure captures local scope too
    [5, [0x67, 1, 0x67, 4, 0x56, 2, 0x48]],
    [4, [0x64, 0x48]], // getglobalscope
  ];
  u30(methods.length);
  for (const _ of methods) {
    u30(0); u30(0); u30(0); bytes.push(0);
  }
  const method = (name, index) => { u30(name); bytes.push(1); u30(0); u30(index); };
  u30(0); // metadata
  u30(1); // one class
  u30(1); u30(2); bytes.push(0); u30(0); u30(0); // Derived extends Base, iinit 0
  u30(4); method(3, 4); method(5, 6); method(6, 7); method(7, 9);
  u30(1); u30(1); method(4, 5); // cinit, one static method
  u30(2); // scripts
  u30(2); u30(0); // first script
  u30(3); u30(1); u30(1); bytes.push(4); u30(1); u30(0); // second script declares Derived
  u30(methods.length);
  methods.forEach(([scopeDepth, code], index) => {
    u30(index); u30(5); u30(1); u30(scopeDepth); u30(scopeDepth + 4); u30(code.length);
    bytes.push(...code); u30(0); u30(0);
  });
  return Uint8Array.from(bytes);
}

describe('AVM2 outer class scopes', () => {
  it('uses the declaration scope for instance and static methods, even on a subclass receiver', () => {
    const diagnostics = new DiagnosticsCollector();
    const code = transpileAvm2(buildAbc(), diagnostics);
    expect(diagnostics.errors()).toEqual([]);
    expect(diagnostics.warnings()).toEqual([]);

    const { Base, Derived, scriptGlobal, run } = runInNewContext(`${AVM2_RUNTIME_STUB}
      class Base {}
      _registerAvm2Class(Base, [], 0, 'Base', { staticValues: [['shared', 77]], lexical: ['shared'] });
      ${code}
      ({
        Base, Derived, run: _runAvm2Initializers,
        scriptGlobal: Object.values(_avm2ScriptScopeObjects)[1],
      });
    `);

    run();

    class MoreDerived extends Derived {}
    const instance = new MoreDerived();
    const classScopes = Derived.classScopes();
    const instanceScopes = instance.instanceScopes();
    const marker = classScopes[1];
    expect(marker.marker).toBe(42);
    expect(classScopes).toEqual([scriptGlobal, marker, Base]);
    expect(instanceScopes).toEqual([scriptGlobal, marker, Base, Derived]);
    expect(instance.initializerOwner).toBe(Derived);
    expect(instance.scriptGlobal()).toBe(scriptGlobal);
    expect(instance.readInherited()).toEqual([77, 24]);
    expect(Derived.earlyBase).toBe(Base);
    expect(instance.makeClosure()()).toEqual([marker, instance]);
  });
});
