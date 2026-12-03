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

function buildNamespaceSetAbc() {
  const b = [16, 0, 46, 0];
  u30(b, 0); u30(b, 0); u30(b, 0);
  u30(b, 7);
  for (const value of ['App', 'Object', 'foo', 'custom', 'read', 'bar']) str(b, value);
  u30(b, 3); b.push(0x16); u30(b, 1); b.push(0x08); u30(b, 4);
  u30(b, 2); u30(b, 2); u30(b, 2); u30(b, 1); // ns set: custom, then public
  u30(b, 6);
  b.push(0x07); u30(b, 1); u30(b, 1); // App
  b.push(0x07); u30(b, 1); u30(b, 2); // Object
  b.push(0x09); u30(b, 3); u30(b, 1); // foo in [custom, public]
  b.push(0x07); u30(b, 1); u30(b, 5); // read
  b.push(0x09); u30(b, 6); u30(b, 1); // bar shares foo's ns set
  u30(b, 3); // methods
  for (let i = 0; i < 3; i++) { u30(b, 0); u30(b, 0); u30(b, 0); b.push(0); }
  u30(b, 0); // metadata
  u30(b, 1); // classes
  u30(b, 1); u30(b, 2); b.push(0); u30(b, 0); u30(b, 0); u30(b, 1);
  u30(b, 4); b.push(1); u30(b, 1); u30(b, 1); // read method
  u30(b, 2); u30(b, 0); // cinit
  u30(b, 0); // scripts
  u30(b, 3);
  const body = (method, code) => {
    u30(b, method); u30(b, 2); u30(b, 1); u30(b, 0); u30(b, 1); u30(b, code.length);
    for (const byte of code) b.push(byte);
    u30(b, 0); u30(b, 0);
  };
  body(0, [0x47]);
  body(1, [0xd0, 0x66, 3, 0x29, 0xd0, 0x66, 5, 0x29, 0xd0, 0x66, 3, 0x48]);
  body(2, [0x47]);
  return new Uint8Array(b);
}

describe('AVM2 multiname namespace-set precedence', () => {
  it('shares namespace prefixes and lookup entries across compiled property accesses', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildNamespaceSetAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const prefix = js.match(/__avm2ns_8_uri_[0-9a-f]+_/)?.[0];
    expect(prefix).toBeTruthy();
    expect(js.split(prefix)).toHaveLength(2);
    const calls = js.match(/_avm2GetProperty\(this, "foo", _ns[0-9a-f]+_\d+\(\d+\)\)/g);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBe(calls[1]);
    const App = new Function(`${AVM2_RUNTIME_STUB}\n${js}\nreturn App;`)();
    const target = new App();
    const reads = [];
    Object.defineProperty(target, prefix + 'foo', { get() { reads.push('custom foo'); return 'custom'; } });
    Object.defineProperty(target, 'bar', { get() { reads.push('public bar'); return 'public'; } });
    target.foo = 'public';
    expect(target.read()).toBe('custom');
    expect(reads).toEqual(['custom foo', 'public bar', 'custom foo']);
  });

  it('uses the first matching inherited, own, or public candidate for property operations', () => {
    const helpers = new Function(`${AVM2_RUNTIME_STUB}
      return { get: _avm2GetProperty, set: _avm2SetProperty, del: _avm2DeleteProperty,
        method: _avm2GetMethod };
    `)();
    const inherited = '__avm2ns_8_uri_inherited_foo';
    const own = '__avm2ns_8_uri_own_foo';
    const parent = { [inherited]: 'inherited-value', [inherited + 'Method']() { return this.marker; } };
    const target = Object.create(parent);
    target[own] = 'own-value';
    target.foo = 'public-value';
    target.marker = 'receiver';
    const keys = [inherited, own, 'foo'];

    expect(helpers.get(target, 'foo', keys)).toBe('inherited-value');
    helpers.set(target, 'foo', 'changed', keys);
    expect(target[inherited]).toBe('changed');
    expect(parent[inherited]).toBe('inherited-value');
    expect(target[own]).toBe('own-value');
    expect(target.foo).toBe('public-value');
    expect(helpers.del(target, 'foo', keys)).toBe(true);
    expect(Object.hasOwn(target, inherited)).toBe(false);
    expect(inherited in target).toBe(true);
    expect(target.foo).toBe('public-value');

    const callableKeys = [inherited + 'Method', own + 'Method', 'foo'];
    parent[inherited + 'Method'] = function () { return this.marker; };
    target[own + 'Method'] = function () { return 'own'; };
    target.foo = function () { return 'public'; };
    expect(helpers.method(target, 'foo', callableKeys).call(target)).toBe('receiver');

    function First() { this.which = 'first'; }
    function Second() { this.which = 'second'; }
    target[inherited + 'Ctor'] = First;
    target[own + 'Ctor'] = Second;
    const ctor = helpers.get(target, 'Ctor', [inherited + 'Ctor', own + 'Ctor', 'Ctor']);
    expect(new ctor().which).toBe('first');
  });

  it('does not fall through to a public property omitted from the namespace set', () => {
    const helpers = new Function(`${AVM2_RUNTIME_STUB}
      return { get: _avm2GetProperty, del: _avm2DeleteProperty };
    `)();
    const target = { foo: 'public-only' };
    expect(helpers.get(target, 'foo', ['__avm2ns_8_uri_missing_foo'])).toBeUndefined();
    expect(helpers.del(target, 'foo', ['__avm2ns_8_uri_missing_foo'])).toBe(true);
    expect(target.foo).toBe('public-only');
  });

  it('creates public dynamic members that are readable from a different namespace set', () => {
    const helpers = new Function(`${AVM2_RUNTIME_STUB}
      return { get: _avm2GetLateProperty, set: _avm2SetLateProperty,
        setNamed: _avm2SetProperty, QName: _getlex('QName') };
    `)();
    const target = {};
    const writer = ['__avm2ns_5_writer_', ''];
    const reader = ['__avm2ns_5_reader_', ''];
    let coercions = 0;
    const key = { toString() { coercions++; return 'inspire'; } };
    const stat = { val: 1.1 };
    helpers.set(target, [null, key, writer], stat);
    expect(coercions).toBe(1);
    expect(target).toEqual({ inspire: stat });
    expect(helpers.get(target, [null, 'inspire', reader])).toBe(stat);

    helpers.setNamed(target, 'regen0', 1, [writer[0] + 'regen0', 'regen0']);
    target[writer[0] + 'regen0'] = 2;
    helpers.set(target, [null, 'regen0', writer], 3);
    expect(target.regen0).toBe(1);
    expect(target[writer[0] + 'regen0']).toBe(3);

    const qualified = new helpers.QName('explicit', 'inspire');
    helpers.set(target, [null, qualified, writer], 4);
    expect(target.inspire).toBe(stat);
    expect(helpers.get(target, [null, qualified, reader])).toBe(4);
  });
});
