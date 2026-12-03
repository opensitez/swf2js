import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildScriptFunctionTraitAbc(privateInitializer = false, declaredMethod = false) {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  const body = (methodIndex, code) => {
    u30(methodIndex); u30(2); u30(1); u30(0); u30(1); u30(code.length);
    for (const b of code) bytes.push(b);
    u30(0); u30(0);
  };

  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  u30(privateInitializer ? 6 : 5); str(''); str('ScriptClass'); str('Object'); str('initDecodeJson');
  if (privateInitializer) str('captured');
  u30(privateInitializer ? 3 : 2); bytes.push(0x16); u30(1);
  if (privateInitializer) { bytes.push(declaredMethod ? 0x17 : 0x05); u30(1); }
  u30(privateInitializer ? 2 : 0);
  if (privateInitializer) { u30(2); u30(2); u30(1); }
  u30(privateInitializer ? 6 : 4);
  bytes.push(0x07); u30(1); u30(2); // ScriptClass
  bytes.push(0x07); u30(1); u30(3); // Object
  bytes.push(0x07); u30(privateInitializer ? 2 : 1); u30(4); // initDecodeJson QName
  if (privateInitializer) {
    bytes.push(0x09); u30(4); u30(1); // initDecodeJson namespace set
    bytes.push(0x07); u30(1); u30(5); // captured public property
  }
  u30(4); for (let i = 0; i < 4; i++) { u30(0); u30(0); u30(0); bytes.push(0); }
  u30(0); // metadata
  u30(1); // one class
  u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(0); // instance, no traits
  u30(1); u30(0); // class info
  u30(privateInitializer ? 2 : 1);
  if (declaredMethod) { u30(1); u30(1); u30(1); bytes.push(0x04); u30(2); u30(0); }
  else if (privateInitializer) { u30(1); u30(0); } // preceding independent script
  u30(2); u30(declaredMethod ? 1 : privateInitializer ? 2 : 1);
  u30(3); bytes.push(declaredMethod ? 0x01 : 0x05); u30(declaredMethod ? 0 : 1); u30(3);
  if (privateInitializer && !declaredMethod) {
    u30(1); bytes.push(0x04); u30(2); u30(0); // class trait, assigns owning script
  }
  const initCode = declaredMethod ? [0x47] : privateInitializer
    ? [0x5d, 4, 0x40, 3, 0x61, 3, 0x47]
    : [0x5d, 3, 0x21, 0x61, 3, 0x47];
  u30(4); // method bodies
  const ctorCode = declaredMethod ? [0xd0, 0x5d, 3, 0x46, 3, 0, 0x61, 5, 0x47]
    : privateInitializer ? [0xd0, 0x60, 4, 0x61, 5, 0x47] : [0x47];
  body(0, ctorCode);
  body(1, [0x47]);
  body(2, initCode);
  body(3, privateInitializer ? [0x24, 42, 0x48] : [0x47]);
  return new Uint8Array(bytes);
}

describe('AVM2 script trait declarations', () => {
  it('resolves a private script function through a namespace set from its initializer and owning class', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildScriptFunctionTraitAbc(true), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const ScriptClass = new Function(`${AVM2_RUNTIME_STUB}\n${js}\n_runAvm2Initializers();\nreturn ScriptClass;`)();
    expect(new ScriptClass().captured()).toBe(42);
  });

  it('links a package-internal method trait from a later script without an assignment initializer', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildScriptFunctionTraitAbc(true, true), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const ScriptClass = new Function(`${AVM2_RUNTIME_STUB}\n${js}\n_runAvm2Initializers();\nreturn ScriptClass;`)();
    expect(new ScriptClass().captured).toBe(42);
  });

  it('predeclares function traits before strict lookup in script initialization', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildScriptFunctionTraitAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js).toMatch(/_createAvm2ScriptScopes\([^,]+, [^\n]*"initDecodeJson"/);

    const scopes = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn _avm2ScriptScopeObjects;`)();
    const scope = Object.values(scopes)[0];
    expect(Object.prototype.hasOwnProperty.call(scope, 'initDecodeJson')).toBe(true);
    expect(scope.initDecodeJson).toBeUndefined();
  });
});
