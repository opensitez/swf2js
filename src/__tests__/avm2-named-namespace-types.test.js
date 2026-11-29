import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { AVM2_RUNTIME_STUB, transpileAvm2 } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function compile(probeName, customUri) {
  const bytes = [16, 0, 46, 0];
  const u30 = value => bytes.push(value);
  const methods = [
    ['privateClass', 0, [0x60, 3, 0x48]],
    ['customClass', 0, [0x60, 4, 0x48]],
    ['protectedClass', 0, [0x60, 5, 0x48]],
    ['isPrivate', 1, [0xd1, 0xb2, 3, 0x48]],
    ['asCustom', 1, [0xd1, 0x86, 4, 0x48]],
    ['coerceProtected', 1, [0xd1, 0x80, 5, 0x48]],
    ['isMissing', 1, [0xd1, 0xb2, 6, 0x48]],
    ['asPrivateFirst', 1, [0xd1, 0x86, 7, 0x48]],
    ['asCustomFirst', 1, [0xd1, 0x86, 8, 0x48]],
  ];
  const names = [probeName, 'Object', 'Twin', customUri, 'shared private description', `${probeName}:protected`,
    ...methods.map(([name]) => name)];
  u30(0); u30(0); u30(0);
  u30(names.length + 1);
  for (const name of names) {
    const encoded = new TextEncoder().encode(name);
    u30(encoded.length); bytes.push(...encoded);
  }
  u30(6);
  bytes.push(0x16); u30(0); // public
  bytes.push(0x05); u30(5); // private namespace ID 2
  bytes.push(0x08); u30(4); // custom
  bytes.push(0x18); u30(6); // protected
  bytes.push(0x05); u30(5); // distinct private namespace ID 5, same description
  u30(3);
  u30(2); u30(2); u30(3); // private then custom
  u30(2); u30(3); u30(2); // custom then private
  u30(9 + methods.length);
  const qname = (ns, name) => { bytes.push(0x07); u30(ns); u30(name); };
  qname(1, 1); qname(1, 2); qname(2, 3); qname(3, 3); qname(4, 3); qname(5, 3);
  bytes.push(0x09); u30(3); u30(1);
  bytes.push(0x09); u30(3); u30(2);
  methods.forEach((_, index) => qname(1, index + 7));

  u30(methods.length + 2);
  for (const params of [0, 0, ...methods.map(method => method[1])]) {
    u30(params); u30(0); if (params) u30(0);
    u30(0); bytes.push(0);
  }
  u30(0); // metadata
  u30(4); // three distinct Twin classes and the public probe
  for (const index of [3, 4, 5, 1]) {
    u30(index); u30(2); bytes.push(0); u30(0); u30(0);
    u30(index === 1 ? methods.length : 0);
    if (index === 1) methods.forEach((_, member) => {
      u30(member + 9); bytes.push(1); u30(0); u30(member + 2);
    });
  }
  for (let i = 0; i < 4; i++) { u30(1); u30(0); } // cinit and static traits
  u30(0); // scripts
  u30(methods.length + 1);
  const body = (index, params, code) => {
    u30(index); u30(1); u30(1 + params); u30(0); u30(0); u30(code.length);
    bytes.push(...code); u30(0); u30(0);
  };
  body(0, 0, [0x47]);
  methods.forEach(([, params, code], index) => body(index + 2, params, code));
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(Uint8Array.from(bytes), diagnostics);
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  return js;
}

it('keeps named private, protected and custom type identities separate across ABC blocks', () => {
  const { first, second, publicTwin, hasShortAlias } = runInNewContext(`${AVM2_RUNTIME_STUB}
    class Twin {}
    // These URIs share the legacy 32-bit property-key hash.
    ${compile('FirstProbe', 'urn:collision:1b8gur1')}
    ${compile('SecondProbe', 'urn:collision:1b6osdk')}
    ({
      first: new FirstProbe(), second: new SecondProbe(), publicTwin: new Twin(),
      hasShortAlias: Object.hasOwn(_classes, 'Twin'),
    });
  `);
  const privateA = new (first.privateClass())();
  const privateB = new (second.privateClass())();
  const customA = new (first.customClass())();
  const customB = new (second.customClass())();
  const protectedA = new (first.protectedClass())();
  const protectedB = new (second.protectedClass())();

  expect(hasShortAlias).toBe(false);
  expect(first.isPrivate(privateA)).toBe(true);
  expect(first.isPrivate(privateB)).toBe(false);
  expect(first.isPrivate(publicTwin)).toBe(false);
  expect(first.isMissing(privateA)).toBe(false);
  expect(first.isMissing(publicTwin)).toBe(false);
  expect(first.asCustom(customA)).toBe(customA);
  expect(first.asCustom(customB)).toBeNull();
  expect(first.coerceProtected(protectedA)).toBe(protectedA);
  expect(() => first.coerceProtected(protectedB)).toThrow(/Cannot coerce/);
  expect(first.asPrivateFirst(privateA)).toBe(privateA);
  expect(first.asPrivateFirst(customA)).toBeNull();
  expect(first.asCustomFirst(customA)).toBe(customA);
  expect(first.asCustomFirst(privateA)).toBeNull();
});
