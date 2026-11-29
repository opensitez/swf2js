import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildClassAbc({ name, parent = 'Object', contract, isInterface = false, value }) {
  const bytes = [];
  const u16 = v => bytes.push(v & 255, (v >> 8) & 255);
  const u30 = v => {
    while (v >= 128) { bytes.push((v & 127) | 128); v >>>= 7; }
    bytes.push(v);
  };
  const str = s => { const value = new TextEncoder().encode(s); u30(value.length); bytes.push(...value); };
  const qname = (namespace, index) => { bytes.push(0x07); u30(namespace); u30(index); };
  const method = () => { u30(0); u30(0); u30(0); bytes.push(0); };
  const body = (methodIndex, code) => {
    u30(methodIndex); u30(2); u30(1); u30(0); u30(1); u30(code.length);
    bytes.push(...code); u30(0); u30(0);
  };

  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  const strings = ['', 'api', `api:${name}`, name, parent, contract || '', 'ping', 'status'];
  u30(strings.length + 1);
  for (const s of strings) str(s);
  u30(4);
  bytes.push(0x16); u30(1); // default public
  bytes.push(0x16); u30(2); // api package
  bytes.push(0x08); u30(3); // qualified interface member
  u30(0);
  u30(6);
  qname(isInterface ? 2 : 1, 4); // class/interface name
  qname(1, 5); // superclass
  qname(2, 6); // implemented/extended interface
  qname(isInterface ? 3 : 1, 7); // ping
  qname(isInterface ? 3 : 1, 8); // status
  u30(isInterface ? 5 : 3);
  for (let i = 0; i < (isInterface ? 5 : 3); i++) method();
  u30(0);
  u30(1); // one instance and class
  u30(1); u30(2); bytes.push(isInterface ? 4 : 0);
  u30(contract ? 1 : 0); if (contract) u30(3);
  u30(0); // iinit
  u30(isInterface ? 3 : 1);
  u30(4); bytes.push(1); u30(0); u30(2); // method ping
  if (isInterface) {
    u30(5); bytes.push(2); u30(0); u30(3); // get status
    u30(5); bytes.push(3); u30(0); u30(4); // set status
  }
  u30(1); u30(0); // cinit, no static traits
  u30(0); // scripts
  u30(isInterface ? 0 : 2);
  if (!isInterface) {
    body(0, [0xd0, 0x49, 0, 0x47]); // super(); returnvoid
    body(2, [0x24, value, 0x48]); // pushbyte value; returnvalue
  }
  return Uint8Array.from(bytes);
}

describe('AVM2 interface traits', () => {
  it('links interface methods and accessors across ABCs and follows subclass overrides', () => {
    const diagnostics = new DiagnosticsCollector();
    const base = transpileAvm2(buildClassAbc({ name: 'Base', contract: 'IChild', value: 10 }), diagnostics);
    const derived = transpileAvm2(buildClassAbc({ name: 'Derived', parent: 'Base', value: 42 }), diagnostics);
    const child = transpileAvm2(buildClassAbc({ name: 'IChild', contract: 'IParent', isInterface: true }), diagnostics);
    const parent = transpileAvm2(buildClassAbc({ name: 'IParent', isInterface: true }), diagnostics);
    const unrelated = transpileAvm2(buildClassAbc({ name: 'IUnrelated', isInterface: true }), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);

    const runtime = new Function(`${AVM2_RUNTIME_STUB}\n${base}\n${derived}\n${child}\n${parent}\n${unrelated}
      _runAvm2Initializers();
      return { Base, Derived, IChild, IParent, IUnrelated, asType: _asType, call: _avm2Call, read: _avm2GetProperty };
    `)();
    const { Base, Derived, IParent, IChild, IUnrelated, asType, call, read } = runtime;
    const key = Object.getOwnPropertyNames(IParent.prototype).find(name => name.endsWith('_ping'));
    const statusKey = Object.getOwnPropertyNames(IParent.prototype).find(name => name.endsWith('_status'));
    const baseValue = new Base();
    const derivedValue = new Derived();
    expect(baseValue[key]()).toBe(10);
    expect(derivedValue[key]()).toBe(42);
    expect(read(derivedValue, key)()).toBe(42);
    derivedValue[statusKey] = 'ready';
    expect(derivedValue.status).toBe('ready');
    expect(derivedValue[statusKey]).toBe('ready');
    expect(asType(derivedValue, IParent)).toBe(derivedValue);
    expect(asType(derivedValue, IChild)).toBe(derivedValue);
    expect(asType(derivedValue, IUnrelated)).toBeNull();
    const unrelatedKey = Object.getOwnPropertyNames(IUnrelated.prototype).find(name => name.endsWith('_ping'));
    expect(derivedValue[unrelatedKey]).toBeUndefined();
    expect(asType({ ping() {} }, IParent)).toBeNull();
    expect(typeof ({ ping() {} })[key]).toBe('undefined');
    expect(call(IParent, null, [derivedValue])).toBe(derivedValue);
    expect(() => call(IParent, null, [{}])).toThrow(TypeError);
  });
});
