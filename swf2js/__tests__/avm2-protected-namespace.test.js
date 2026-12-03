import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function u30(bytes, value) {
  let n = value >>> 0;
  while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; }
  bytes.push(n);
}

function str(bytes, value) {
  const encoded = new TextEncoder().encode(value);
  u30(bytes, encoded.length);
  for (const byte of encoded) bytes.push(byte);
}

function methodInfo(bytes, count = 3) {
  u30(bytes, count);
  for (let i = 0; i < count; i++) { u30(bytes, 0); u30(bytes, 0); u30(bytes, 0); bytes.push(0); }
}

function body(bytes, method, code) {
  u30(bytes, method); u30(bytes, 2); u30(bytes, 1); u30(bytes, 0); u30(bytes, 1); u30(bytes, code.length);
  for (const byte of code) bytes.push(byte);
  u30(bytes, 0); u30(bytes, 0);
}

function buildBaseAbc() {
  const b = [];
  b.push(16, 0, 46, 0);
  u30(b, 0); u30(b, 0); u30(b, 0);
  u30(b, 8); for (const s of ['Base', 'Object', 'health', 'readHealth', 'getLabel', '88', 'fromBase']) str(b, s);
  u30(b, 3); b.push(0x16); u30(b, 1); b.push(0x18); u30(b, 1);
  u30(b, 0);
  u30(b, 6);
  b.push(0x07); u30(b, 1); u30(b, 1); // Base class
  b.push(0x07); u30(b, 1); u30(b, 2); // Object
  b.push(0x07); u30(b, 2); u30(b, 3); // protected health
  b.push(0x07); u30(b, 1); u30(b, 4); // readHealth
  b.push(0x07); u30(b, 2); u30(b, 5); // protected getLabel
  methodInfo(b, 4);
  u30(b, 0); // metadata
  u30(b, 1); // class count
  u30(b, 1); u30(b, 2); b.push(0x08); u30(b, 2); u30(b, 0); u30(b, 0); u30(b, 3);
  u30(b, 3); b.push(0); u30(b, 1); u30(b, 0); u30(b, 0); // protected slot health
  u30(b, 4); b.push(1); u30(b, 1); u30(b, 1); // public method readHealth
  u30(b, 5); b.push(1); u30(b, 2); u30(b, 2); // protected getLabel
  u30(b, 3); u30(b, 0); // cinit 3
  u30(b, 0); // scripts
  u30(b, 4); // bodies
  body(b, 0, [0xd0, 0x2c, 6, 0x61, 3, 0x47]); // this.health = "88"
  body(b, 1, [0xd0, 0x66, 3, 0x48]);
  body(b, 2, [0x2c, 7, 0x48]); // return "fromBase"
  body(b, 3, [0x47]);
  return new Uint8Array(b);
}

function buildDerivedAbc() {
  const b = [];
  b.push(16, 0, 46, 0);
  u30(b, 0); u30(b, 0); u30(b, 0);
  u30(b, 9); for (const s of ['Derived', 'Base', 'Object', 'health', 'readHealth', 'getLabel', 'callBase', 'protected:Derived']) str(b, s);
  u30(b, 4); b.push(0x16); u30(b, 1); b.push(0x18); u30(b, 2); b.push(0x18); u30(b, 8);
  u30(b, 0);
  u30(b, 8);
  b.push(0x07); u30(b, 1); u30(b, 1); // Derived class
  b.push(0x07); u30(b, 1); u30(b, 2); // Base superclass
  b.push(0x07); u30(b, 1); u30(b, 3); // Object
  b.push(0x07); u30(b, 2); u30(b, 4); // Base protected health namespace
  b.push(0x07); u30(b, 1); u30(b, 5); // readHealth
  b.push(0x07); u30(b, 2); u30(b, 6); // Base protected getLabel
  b.push(0x07); u30(b, 1); u30(b, 7); // public callBase
  methodInfo(b, 4);
  u30(b, 0); // metadata
  u30(b, 1); // class count
  u30(b, 1); u30(b, 2); b.push(0x08); u30(b, 3); u30(b, 0); u30(b, 0); u30(b, 2);
  u30(b, 5); b.push(1); u30(b, 1); u30(b, 1); // readHealth method
  u30(b, 7); b.push(1); u30(b, 2); u30(b, 2); // callBase method
  u30(b, 3); u30(b, 0); // cinit 3
  u30(b, 0); // scripts
  u30(b, 4); // bodies
  body(b, 0, [0xd0, 0x49, 0x00, 0x47]); // constructsuper 0
  body(b, 1, [0xd0, 0x66, 4, 0x48]); // read Base protected slot
  body(b, 2, [0xd0, 0x45, 6, 0, 0x48]); // callsuper Base protected getLabel
  body(b, 3, [0x47]);
  return new Uint8Array(b);
}

describe('AVM2 protected namespaces', () => {
  it('lets a derived ABC read a base protected trait by declaring namespace URI', () => {
    const diagnostics = new DiagnosticsCollector();
    const baseJs = transpileAvm2(buildBaseAbc(), diagnostics);
    const derivedJs = transpileAvm2(buildDerivedAbc(), diagnostics);
    const baseProtectedHealth = /__avm2ns_24_uri_[0-9a-f]+_health/.exec(baseJs)?.[0];
    expect(baseProtectedHealth).toBeTruthy();
    expect(derivedJs).toContain(JSON.stringify(baseProtectedHealth));
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);

    const classes = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${baseJs}\n${derivedJs}\n_runAvm2Initializers();\nreturn { Base, Derived };`)();
    expect(new classes.Base().readHealth()).toBe('88');
    expect(new classes.Derived().readHealth()).toBe('88');
    expect(new classes.Derived().callBase()).toBe('fromBase');
  });
});
