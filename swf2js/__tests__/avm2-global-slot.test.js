import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildScriptGlobalSlotsAbc() {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };

  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  u30(4); str(''); str('scriptValue'); str('readBack');
  u30(2); bytes.push(0x16); u30(1); // public package namespace
  u30(0); // namespace sets
  u30(3);
  bytes.push(0x07); u30(1); u30(2); // scriptValue
  bytes.push(0x07); u30(1); u30(3); // readBack
  u30(1); // method count
  u30(0); u30(0); u30(0); bytes.push(0); // method_info
  u30(0); // metadata
  u30(0); // classes
  u30(1); u30(0); u30(2); // one script, init method 0, two traits
  u30(1); bytes.push(0); u30(1); u30(0); u30(0); // scriptValue slot id 1
  u30(2); bytes.push(0); u30(2); u30(0); u30(0); // readBack slot id 2
  const code = [0x20, 0x6f, 1, 0x6e, 1, 0x6f, 2, 0x47]; // null -> slot 1 -> slot 2
  u30(1); // method bodies
  u30(0); u30(1); u30(1); u30(0); u30(1); u30(code.length);
  for (const byte of code) bytes.push(byte);
  u30(0); u30(0);
  return new Uint8Array(bytes);
}

describe('AVM2 global slots', () => {
  it('maps script global slot IDs to declared names for reads and writes', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildScriptGlobalSlotsAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js).toContain('_createAvm2ScriptScopes(');
    expect(js).not.toContain('_registerGlobalSlot(');
    expect(js).toContain('_setGlobalSlot(');
    expect(js).toContain('_getGlobalSlot(');

    const scopes = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\n_runAvm2Initializers();\nreturn _avm2ScriptScopeObjects;`)();
    const scope = Object.values(scopes)[0];
    expect(scope.scriptValue).toBeNull();
    expect(scope.readBack).toBeNull();
  });

  it('retains the numeric fallback for unmapped global slots', () => {
    const helpers = new Function(`${AVM2_RUNTIME_STUB}\nreturn { get: _getGlobalSlot, set: _setGlobalSlot };`)();
    const id = `unmapped_${Date.now()}`;
    helpers.set(id, 0, 7, 'fallback');
    expect(helpers.get(id, 0, 7)).toBe('fallback');
  });

  it('keeps same-numbered slots and declaration scopes separate across scripts', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildMultipleScriptScopesAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const scopes = new Function(`${AVM2_RUNTIME_STUB}\n${js}\n_runAvm2Initializers();\nreturn _avm2ScriptScopeObjects;`)();
    const [first, second] = Object.values(scopes);
    expect(first.firstName).toBe('first');
    expect(first.firstCopy).toBe('first');
    expect(second.secondName).toBe('second');
    expect(second.secondCopy).toBe('second');
    expect(first.secondName).toBeUndefined();
    expect(second.firstName).toBe('first'); // inherited declaration remains visible through the script scope chain
  });
});

function buildMultipleScriptScopesAbc() {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  u30(7); for (const s of ['firstName', 'firstCopy', 'secondName', 'secondCopy', 'first', 'second']) str(s);
  u30(2); bytes.push(0x16); u30(0);
  u30(0); // namespace sets
  u30(5);
  for (const nameIndex of [1, 2, 3, 4]) { bytes.push(0x07); u30(1); u30(nameIndex); }
  u30(2); // script init methods
  for (let i = 0; i < 2; i++) { u30(0); u30(0); u30(0); bytes.push(0); }
  u30(0); // metadata
  u30(0); // classes
  u30(2); // scripts
  u30(0); u30(2);
  u30(1); bytes.push(0); u30(1); u30(0); u30(0); // firstName slot 1
  u30(2); bytes.push(0); u30(2); u30(0); u30(0); // firstCopy slot 2
  u30(1); u30(2);
  u30(3); bytes.push(0); u30(1); u30(0); u30(0); // secondName slot 1
  u30(4); bytes.push(0); u30(2); u30(0); u30(0); // secondCopy slot 2
  u30(2); // method bodies
  const body = (method, stringIndex) => {
    const code = [0x2c, stringIndex, 0x6f, 1, 0x6e, 1, 0x6f, 2, 0x47];
    u30(method); u30(2); u30(1); u30(0); u30(1); u30(code.length);
    for (const byte of code) bytes.push(byte);
    u30(0); u30(0);
  };
  body(0, 5); body(1, 6);
  return new Uint8Array(bytes);
}
