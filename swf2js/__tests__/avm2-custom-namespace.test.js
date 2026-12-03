import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildCustomNamespaceAbc(builtin = false) {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  const body = (methodIndex, code) => {
    u30(methodIndex); u30(2); u30(builtin && methodIndex === 1 ? 2 : 1); u30(0); u30(1); u30(code.length);
    for (const b of code) bytes.push(b);
    u30(0); u30(0);
  };

  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  u30(9); str(''); str('App'); str('Object'); str(builtin ? 'test' : 'value'); str('readCustom');
  str(builtin ? 'http://adobe.com/AS3/2006/builtin' : 'privateNS'); str('public'); str('secret');
  u30(3); bytes.push(0x16); u30(1); bytes.push(0x08); u30(6);
  u30(0);
  u30(6);
  bytes.push(0x07); u30(1); u30(2); // App
  bytes.push(0x07); u30(1); u30(3); // Object
  bytes.push(0x07); u30(1); u30(4); // public value
  bytes.push(0x07); u30(2); u30(4); // privateNS::value
  bytes.push(0x07); u30(1); u30(5); // readCustom
  u30(3);
  for (let i = 0; i < 3; i++) {
    const hasArg = builtin && i === 1;
    u30(hasArg ? 1 : 0); u30(0); if (hasArg) u30(0); u30(0); bytes.push(0);
  }
  u30(0); // metadata
  u30(1); // classes
  u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(3); // instance header, 3 traits
  u30(3); bytes.push(0); u30(1); u30(0); u30(0); // public slot value id 1
  u30(4); bytes.push(0); u30(2); u30(0); u30(0); // custom slot value id 2
  u30(5); bytes.push(1); u30(1); u30(1); // readCustom method 1
  u30(2); u30(0); // cinit 2, no class traits
  u30(0); // scripts
  u30(3); // method bodies
  body(0, [0xd0, 0x2c, 7, 0x61, 3, 0xd0, 0x2c, 8, 0x61, 4, 0x47]); // value="public"; custom value="secret"
  body(1, builtin
    ? [0xd1, 0x2c, 7, 0x46, 4, 1, 0x48] // return arg.AS3::test("public")
    : [0x60, 4, 0x48]); // return privateNS::value through getlex
  body(2, [0x47]);
  return new Uint8Array(bytes);
}

describe('AVM2 custom namespace properties', () => {
  it('keeps custom namespace traits distinct from public same-named traits', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildCustomNamespaceAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js).toMatch(/__avm2ns_8_uri_[0-9a-f]+_value/);

    const App = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn App;`)();
    const value = new App();
    expect(value.value).toBe('public');
    expect(value.readCustom()).toBe('secret');
  });

  it('calls native JavaScript methods for names in the AS3 builtin namespace', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildCustomNamespaceAbc(true), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const key = /__avm2ns_8_uri_[0-9a-f]+_test/.exec(js)?.[0];
    expect(key).toBeTruthy();

    const App = new Function(`${AVM2_RUNTIME_STUB}\n${js}\nreturn App;`)();
    const instance = new App();
    expect(instance.readCustom(/^public$/)).toBe(true);
    expect(instance.readCustom(/^private$/)).toBe(false);
    expect(instance.readCustom({ [key]: () => 'explicit', test: () => 'fallback' })).toBe('explicit');
  });

  it('keeps private namespace identities distinct across ABC blocks', () => {
    const diagnostics = new DiagnosticsCollector();
    const abcOne = transpileAvm2(buildPrivateNamespaceAbc('PrivateOwner', false), diagnostics);
    const abcTwo = transpileAvm2(buildPrivateNamespaceAbc('PrivateReader', true), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const firstKey = /(__avm2ns_5_abc_[0-9a-f]+_[0-9]+_ns_2_secret)/.exec(abcOne)?.[1];
    const secondKey = /(__avm2ns_5_abc_[0-9a-f]+_[0-9]+_ns_2_secret)/.exec(abcTwo)?.[1];
    expect(firstKey).toBeTruthy();
    expect(secondKey).toBeTruthy();
    expect(firstKey).not.toBe(secondKey);

    const classes = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${abcOne}\n${abcTwo}\n_runAvm2Initializers();\nreturn { PrivateOwner, PrivateReader };`)();
    const owner = new classes.PrivateOwner();
    const reader = new classes.PrivateReader();
    expect(owner.readPrivate()).toBe('owned');
    expect(reader.readPrivate(owner)).toBeUndefined();
  });
});

function buildPrivateNamespaceAbc(className, reader) {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  const body = (methodIndex, code, localCount = 1) => {
    u30(methodIndex); u30(2); u30(localCount); u30(0); u30(1); u30(code.length);
    for (const b of code) bytes.push(b);
    u30(0); u30(0);
  };

  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  u30(8); str(''); str(className); str('Object'); str('secret'); str('privateNS'); str('readPrivate'); str('owned');
  u30(3); bytes.push(0x16); u30(1); bytes.push(0x05); u30(5);
  u30(0);
  u30(5);
  bytes.push(0x07); u30(1); u30(2); // class
  bytes.push(0x07); u30(1); u30(3); // Object
  bytes.push(0x07); u30(2); u30(4); // privateNS::secret
  bytes.push(0x07); u30(1); u30(6); // public method
  u30(3);
  for (let m = 0; m < 3; m++) {
    const hasArg = reader && m === 1;
    u30(hasArg ? 1 : 0); u30(0);
    if (hasArg) u30(0);
    u30(0); bytes.push(0);
  }
  u30(0); // metadata
  u30(1); // one class
  u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(reader ? 1 : 2); // instance traits
  if (!reader) { u30(3); bytes.push(0); u30(1); u30(0); u30(0); } // private slot
  u30(4); bytes.push(1); u30(1); u30(1); // read method
  u30(2); u30(0); // cinit, no static traits
  u30(0); // scripts
  u30(3); // method bodies
  body(0, reader ? [0x47] : [0xd0, 0x2c, 7, 0x61, 3, 0x47]);
  body(1, reader ? [0xd1, 0x66, 3, 0x48] : [0xd0, 0x66, 3, 0x48], reader ? 2 : 1);
  body(2, [0x47]);
  return new Uint8Array(bytes);
}
