import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { AVM2_RUNTIME_STUB, transpileAvm2 } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function compileClass(className) {
  const bytes = [16, 0, 46, 0];
  const u30 = value => {
    while (value >= 128) {
      bytes.push((value & 127) | 128);
      value >>>= 7;
    }
    bytes.push(value);
  };
  const methods = [
    ['qualifiedRead', 0, [0xd0, 0x31, 2, 0x66, 5, 0x48]],
    ['lateRead', 2, [0xd0, 0xd1, 0xd2, 0x66, 6, 0x48]],
    ['setRead', 1, [0xd0, 0xd1, 0x66, 7, 0x48]],
    ['lateWrite', 3, [0xd0, 0xd1, 0xd2, 0xd3, 0x61, 6, 0x47]],
    ['lateDelete', 2, [0xd0, 0xd1, 0xd2, 0x6a, 6, 0x48]],
    ['lateCall', 3, [0xd0, 0xd1, 0xd2, 0xd3, 0x46, 6, 1, 0x48]],
    ['lateConstruct', 2, [0xd0, 0xd1, 0xd2, 0x4a, 6, 0, 0x48]],
    ['privateRead', 0, [0xd0, 0x31, 3, 0x66, 5, 0x48]],
    ['privateNamespace', 0, [0x31, 3, 0x48]],
    ['findLate', 2, [0xd0, 0x30, 0xd1, 0xd2, 0x5d, 6, 0x48]],
    ['constantNamespace', 0, [0xd0, 0x66, 8, 0x48]],
    ['looseEquals', 2, [0xd1, 0xd2, 0xab, 0x48]],
    ['strictEquals', 2, [0xd1, 0xd2, 0xac, 0x48]],
    ['packageNamespace', 0, [0x31, 5, 0x48]],
    ['internalNamespace', 0, [0x31, 6, 0x48]],
    ['equalBranch', 2, [0xd1, 0xd2, 0x13, 2, 0, 0, 0x27, 0x48, 0x26, 0x48]],
    ['unequalBranch', 2, [0xd1, 0xd2, 0x14, 2, 0, 0, 0x27, 0x48, 0x26, 0x48]],
  ];
  const scriptTrait = methods.length + 10;
  methods.push(['scriptNamespace', 0, [0x60, scriptTrait, 0x48]]);
  const strings = [className, 'Object', 'urn:runtime', 'value', 'ns', ...methods.map(([name]) => name), 'nsDefinitions', 'declared'];
  u30(0); u30(0); u30(0);
  u30(strings.length + 1);
  for (const string of strings) {
    const encoded = new TextEncoder().encode(string);
    u30(encoded.length); bytes.push(...encoded);
  }
  u30(7);
  bytes.push(0x16); u30(0); // public namespace
  bytes.push(0x08); u30(3); // custom URI
  bytes.push(0x05); u30(3); // private namespace with the same URI
  bytes.push(0x16); u30(6 + methods.length); // package for the script trait
  bytes.push(0x16); u30(3); // package namespace with the custom URI
  bytes.push(0x17); u30(3); // internal namespace with the custom URI
  u30(2); u30(2); u30(2); u30(1); // ordered custom and public set
  const qname = (ns, name) => { bytes.push(7); u30(ns); u30(name); };
  u30(10 + methods.length);
  qname(1, 1); qname(1, 2); qname(2, 4); qname(3, 4);
  bytes.push(0x0f); u30(4); // RTQName value
  bytes.push(0x11); // RTQNameL
  bytes.push(0x1b); u30(1); // MultinameL
  qname(1, 5); // ns
  methods.forEach((_, index) => qname(1, index + 6));
  qname(4, 7 + methods.length); // nsDefinitions.declared
  u30(methods.length + 2);
  for (const [, params] of [[null, 0], [null, 0], ...methods]) {
    u30(params); u30(0);
    for (let i = 0; i < params; i++) u30(0);
    u30(0); bytes.push(0);
  }
  u30(0); // metadata
  u30(1); u30(1); u30(2); bytes.push(0); u30(0); u30(0); // class, iinit
  u30(methods.length + 3);
  u30(3); bytes.push(0); u30(1); u30(0); u30(0); // custom value slot
  u30(4); bytes.push(0); u30(2); u30(0); u30(0); // private value slot
  u30(8); bytes.push(6); u30(3); u30(0); u30(2); bytes.push(0x08); // namespace const default
  methods.forEach((_, index) => { u30(index + 9); bytes.push(1); u30(0); u30(index + 2); });
  u30(1); u30(0); // cinit, static traits
  const declaresNamespace = className === 'First';
  u30(Number(declaresNamespace)); // scripts
  if (declaresNamespace) {
    u30(1); u30(1); // init and trait count
    u30(scriptTrait); bytes.push(6); u30(0); u30(0); u30(2); bytes.push(0x08); // const with an automatic slot ID
  }
  u30(methods.length + 1);
  const body = (index, params, code) => {
    u30(index); u30(6); u30(1 + params); u30(0); u30(1); u30(code.length);
    bytes.push(...code); u30(0); u30(0);
  };
  body(0, 0, [0xd0, 0x24, 21, 0x61, 4, 0x47]);
  methods.forEach(([, params, code], index) => body(index + 2, params, code));
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(Uint8Array.from(bytes), diagnostics);
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  return js;
}

it('uses computed namespaces and ordered late names across emitted property operations', () => {
  const { First, Second, Namespace, QName } = runInNewContext(`${AVM2_RUNTIME_STUB}
    ${compileClass('First')}
    ${compileClass('Second')}
    ({ First, Second, Namespace: _getlex('Namespace'), QName: _getlex('QName') });
  `);
  const first = new First();
  const second = new Second();
  const ns = new Namespace('display', 'urn:runtime');
  const publicNs = Namespace();
  expect(ns.uri).toBe('urn:runtime');
  expect(ns.prefix).toBe('display');
  expect(String(ns)).toBe('urn:runtime');
  expect(first.constantNamespace()).toBeInstanceOf(Namespace);
  expect(first.constantNamespace().uri).toBe('urn:runtime');
  expect(first.scriptNamespace()).toBe(first.constantNamespace());
  expect(second.scriptNamespace()).toBe(first.constantNamespace());

  first.value = 'public';
  first.lateWrite(ns, 'value', 42);
  expect(first.qualifiedRead()).toBe(42);
  expect(first.lateRead(ns, 'value')).toBe(42);
  expect(first.setRead('value')).toBe(42);
  expect(first.setRead(new QName(publicNs, 'value'))).toBe('public');
  expect(first.lateRead(ns, new QName(publicNs, 'value'))).toBe('public');
  expect(first.lateRead(publicNs, 'value')).toBe('public');
  expect(first.findLate(ns, 'value')).toBe(first);
  expect(first.lateDelete(ns, 'value')).toBe(true);
  expect(first.setRead('value')).toBe('public');

  first.lateWrite(ns, 'run', function (arg) { return this.value + arg; });
  first.lateWrite(ns, 'Ctor', class Example {});
  expect(first.lateCall(ns, 'run', 7)).toBe('public7');
  expect(first.lateConstruct(ns, 'Ctor').constructor.name).toBe('Example');
  expect(first.privateRead()).toBe(21);
  expect(second.privateRead()).toBe(21);
  expect(second.lateRead(first.privateNamespace(), 'value')).toBeUndefined();
  expect(() => first.lateRead('urn:runtime', 'value')).toThrow(/must be a Namespace/);
});

it('compares Namespace values by URI for loose equality while preserving private identity', () => {
  const { First, Second, Namespace } = runInNewContext(`${AVM2_RUNTIME_STUB}
    ${compileClass('First')}
    ${compileClass('Second')}
    ({ First, Second, Namespace: _getlex('Namespace') });
  `);
  const first = new First();
  const second = new Second();
  const a = new Namespace('first', 'urn:runtime');
  const b = new Namespace('second', 'urn:runtime');
  expect(first.looseEquals(a, b)).toBe(true);
  expect(first.strictEquals(a, b)).toBe(false);
  expect(first.equalBranch(a, b)).toBe(true);
  expect(first.unequalBranch(a, b)).toBe(false);
  expect(first.looseEquals(a, first.constantNamespace())).toBe(true);
  expect(first.looseEquals(a, first.packageNamespace())).toBe(true);
  expect(first.looseEquals(a, first.internalNamespace())).toBe(false);
  expect(first.looseEquals(a, 'urn:runtime')).toBe(false);
  expect(first.equalBranch('urn:runtime', b)).toBe(false);
  expect(first.looseEquals(a, new Namespace('urn:different'))).toBe(false);
  expect(first.unequalBranch(a, first.privateNamespace())).toBe(true);
  expect(first.looseEquals(first.privateNamespace(), first.privateNamespace())).toBe(true);
  expect(first.looseEquals(first.privateNamespace(), second.privateNamespace())).toBe(false);
  expect(first.strictEquals(first.privateNamespace(), first.privateNamespace())).toBe(true);
  expect(first.looseEquals(7, '7')).toBe(true);
});
