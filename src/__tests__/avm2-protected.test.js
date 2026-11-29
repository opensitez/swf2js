import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { AVM2_RUNTIME_STUB, transpileAvm2 } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function compileClass(diagnostics, { name, pkg = 'app', parent = 'Object', value, isOverride = false, useSuper = false, inheritOnly = false, dataTraits = false, numberedDispatch = false }) {
  const bytes = [16, 0, 46, 0];
  const u30 = value => {
    while (value >= 128) {
      bytes.push((value & 127) | 128);
      value >>>= 7;
    }
    bytes.push(value);
  };
  const qname = (namespace, index) => { bytes.push(0x07); u30(namespace); u30(index); };
  const members = [
    { name: 3, kind: 1, attrs: isOverride ? 2 : 0, dispatchId: numberedDispatch && !isOverride ? 7 : 0,
      code: [0x24, value, 0x48] },
    { name: 4, kind: 1, code: numberedDispatch ? [0xd0, 0x43, 7, 0, 0x48] : [0xd0, 0x46, 3, 0, 0x48] },
    { name: 5, kind: 2, attrs: isOverride ? 2 : 0, code: [0x24, value + 1, 0x48] },
  ];
  if (inheritOnly) {
    members.splice(2, 1);
    members.shift();
  } else if (!isOverride) {
    members.push({ name: 5, kind: 3, params: 1, code: [0xd0, 0xd1, 0x61, 10, 0x47] });
  }
  if (useSuper) {
    members.push(
      { name: 6, kind: 1, code: numberedDispatch ? [0xd0, 0x4b, 7, 0, 0x48] : [0xd0, 0x45, 3, 0, 0x48] },
      { name: 7, kind: 1, code: [0xd0, 0x04, 3, 0x48] }, // getsuper
      { name: 8, kind: 1, params: 1, code: [0xd0, 0xd1, 0x05, 5, 0x47] }, // setsuper
      { name: 9, kind: 1, code: [0xd0, 0x45, 11, 0, 0x48] }, // callsuper through a namespace set
    );
  }
  const declaresData = dataTraits && parent === 'Object';
  const staticMembers = [];
  if (dataTraits) {
    members.push(
      { name: 13, kind: 1, code: [0xd0, 0x66, 12, 0x48] }, // getproperty protected slot
      { name: 14, kind: 1, params: 1, code: [0xd0, 0xd1, 0x61, 12, 0x47] }, // setproperty
      { name: 23, kind: 1, code: [0xd0, 0x6c, 1, 0x48] }, // getslot
      { name: 18, kind: 1, code: [0x60, 17, 0x48] }, // getlex static protected
    );
    if (declaresData) {
      staticMembers.push({ name: 21, kind: 1, code: [0x60, 17, 0x48] });
    } else {
      members.push(
        { name: 15, kind: 1, code: [0xd0, 0x04, 12, 0x48] }, // getsuper
        { name: 16, kind: 1, params: 1, code: [0xd0, 0xd1, 0x05, 12, 0x47] }, // setsuper
      );
      staticMembers.push(
        { name: 18, kind: 1, code: [0x60, 17, 0x48] },
        { name: 19, kind: 1, params: 1, code: [0x5d, 17, 0xd1, 0x61, 17, 0x47] },
        { name: 20, kind: 1, code: [0x5d, 21, 0x46, 21, 0, 0x48] },
      );
    }
  }
  u30(0); u30(0); u30(0);
  const strings = ['', pkg, `${pkg}:${name}`, name, parent, 'ping', 'virtualCall', 'level',
    'superCall', 'superClosure', 'superSet', 'superMultiname', 'recorded',
    'balance', 'readBalance', 'writeBalance', 'readSuperBalance', 'writeSuperBalance',
    'shared', 'readShared', 'writeShared', 'callShared', 'sharedMethod', `${pkg}:${parent}`, 'int', 'readSlot'];
  u30(strings.length + 1);
  for (const str of strings) {
    const encoded = new TextEncoder().encode(str);
    u30(encoded.length);
    bytes.push(...encoded);
  }
  u30(6);
  bytes.push(0x16); u30(1); // public
  bytes.push(0x16); u30(2); // package
  bytes.push(0x18); u30(3); // instance's protected namespace
  bytes.push(0x1a); u30(3); // class's static protected namespace
  bytes.push(0x1a); u30(24); // parent's static protected namespace
  u30(2); u30(2); u30(3); u30(1); // protected and public namespace set
  u30(24);
  qname(2, 4); qname(parent === 'Object' ? 1 : 2, 5);
  qname(3, 6); qname(1, 7); qname(3, 8);
  qname(1, 9); qname(1, 10); qname(1, 11); qname(1, 12); qname(1, 13);
  bytes.push(0x09); u30(6); u30(1); // multiname ping
  qname(3, 14); qname(1, 15); qname(1, 16); qname(1, 17); qname(1, 18);
  qname(declaresData ? 4 : 5, 19); qname(1, 20); qname(1, 21); qname(1, 22);
  qname(declaresData ? 4 : 5, 23); qname(1, 25); qname(1, 26);
  u30(members.length + staticMembers.length + 2);
  for (const { params = 0 } of [{}, {}, ...members, ...staticMembers]) {
    u30(params); u30(0); if (params) u30(0);
    u30(0); bytes.push(0);
  }
  u30(0); // metadata
  u30(1); // class count
  u30(1); u30(2); bytes.push(0x08); u30(3); // name, base, HasProtectedNs, protected namespace
  u30(0); u30(0); // interface count, iinit
  u30(members.length + Number(declaresData));
  if (declaresData) { u30(12); bytes.push(0); u30(1); u30(22); u30(0); }
  members.forEach(({ name, kind, attrs = 0, dispatchId = 0 }, index) => {
    u30(name); bytes.push(kind | (attrs << 4)); u30(dispatchId); u30(index + 2);
  });
  u30(1); u30(staticMembers.length + Number(declaresData)); // cinit, static trait count
  if (declaresData) { u30(17); bytes.push(0); u30(1); u30(22); u30(0); }
  staticMembers.forEach(({ name, kind }, index) => {
    u30(name); bytes.push(kind); u30(0); u30(members.length + index + 2);
  });
  u30(0); // script count
  u30(members.length + staticMembers.length + 1);
  [{ code: [0xd0, 0x49, 0, 0x47] }, ...members, ...staticMembers].forEach(({ code, params = 0 }, index) => {
    u30(index === 0 ? 0 : index + 1);
    u30(2); u30(1 + params); u30(0); u30(0); u30(code.length);
    bytes.push(...code); u30(0); u30(0);
  });
  return transpileAvm2(Uint8Array.from(bytes), diagnostics);
}

it('links each protected override family to the actual superclass across ABCs', () => {
  const diagnostics = new DiagnosticsCollector();
  const decoy = compileClass(diagnostics, { name: 'Base', pkg: 'unrelated', value: 7 });
  const base = compileClass(diagnostics, { name: 'Base', value: 10 });
  const child = compileClass(diagnostics, { name: 'Child', parent: 'Base', value: 20, isOverride: true, useSuper: true });
  const grandchild = compileClass(diagnostics, { name: 'Grandchild', parent: 'Child', value: 30, isOverride: true });
  const passive = compileClass(diagnostics, { name: 'Passive', parent: 'Grandchild', inheritOnly: true });
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);

  const { Base, Decoy, Child, Grandchild, Passive, read } = runInNewContext(`${AVM2_RUNTIME_STUB}
    let Decoy;
    { ${decoy}\n Decoy = Base; }
    ${base}\n${child}\n${grandchild}\n${passive}
    ({ Base, Decoy, Child, Grandchild, Passive, read: _avm2GetProperty });
  `);
  const key = (type, name) => Object.getOwnPropertyNames(type.prototype).find(key => key.endsWith(`_${name}`));
  const baseMethod = key(Base, 'ping'), childMethod = key(Child, 'ping');
  const instance = new Passive();
  expect(instance).toBeInstanceOf(Grandchild);

  expect(instance).toBeInstanceOf(Base);
  expect(instance).toBeInstanceOf(Child);
  expect(instance).not.toBeInstanceOf(Decoy);
  expect(Base.prototype.virtualCall.call(instance)).toBe(30);
  expect(Child.prototype.virtualCall.call(instance)).toBe(30);
  expect(instance.virtualCall()).toBe(30);
  expect(read(instance, baseMethod)).toBe(read(instance, childMethod));
  expect(read(instance, baseMethod)()).toBe(30);
  expect(read(instance, key(Decoy, 'ping'))).toBeUndefined();
  expect(instance.superCall()).toBe(10);
  expect(instance.superMultiname()).toBe(10);
  expect(instance.superClosure()()).toBe(10);
  const level = key(Base, 'level');
  expect(instance[level]).toBe(31);
  instance[level] = 12;
  expect(instance.recorded).toBe(12);
  instance.superSet(14);
  expect(instance.recorded).toBe(14);
});

it('shares instance slots between protected namespaces and resolves statics on the declaring class', () => {
  const diagnostics = new DiagnosticsCollector();
  const base = compileClass(diagnostics, { name: 'Base', value: 10, dataTraits: true });
  const decoy = compileClass(diagnostics, { name: 'Base', pkg: 'unrelated', value: 7, dataTraits: true });
  const child = compileClass(diagnostics, { name: 'Child', parent: 'Base', inheritOnly: true, dataTraits: true });
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  const { Base, Decoy, Child, read, getSlot } = runInNewContext(`${AVM2_RUNTIME_STUB}
    let Decoy;
    { ${decoy}\n Decoy = Base; }
    ${base}\n${child}
    ({ Base, Decoy, Child, read: _avm2GetProperty, getSlot: _getSlot });
  `);

  const baseSlot = Object.getOwnPropertyNames(Base.prototype).find(key => key.endsWith('_balance'));
  const childSlot = Object.getOwnPropertyNames(Child.prototype).find(key => key.endsWith('_balance'));
  const first = new Child();
  const second = new Child();
  expect(first.readBalance()).toBe(0);
  first.writeBalance(7);
  expect(first.readSuperBalance()).toBe(7);
  expect(read(first, baseSlot)).toBe(7);
  expect(read(first, childSlot)).toBe(7);
  expect(first.readSlot()).toBe(7);
  first.writeSuperBalance(8);
  expect(getSlot(first, 1)).toBe(8);
  expect(second.readBalance()).toBe(0);
  const decoySlot = Object.getOwnPropertyNames(Decoy.prototype).find(key => key.endsWith('_balance'));
  expect(read(first, decoySlot)).toBeUndefined();

  const staticSlot = Object.getOwnPropertyNames(Base).find(key => key.endsWith('_shared'));
  expect(Child.readShared()).toBe(0);
  Child.writeShared(41);
  expect(first.readShared()).toBe(41);
  expect(Child.callShared()).toBe(41);
  expect(getSlot(Base, 1)).toBe(41);
  expect(getSlot(Decoy, 1)).toBe(0);
  expect(read(Child, staticSlot)).toBeUndefined();
  expect(Object.hasOwn(Child, staticSlot)).toBe(false);
});

it('rebinds a zero-ID protected override for cross-ABC virtual calls and keeps lexical super dispatch', () => {
  const diagnostics = new DiagnosticsCollector();
  const base = compileClass(diagnostics, { name: 'Base', value: 10, numberedDispatch: true });
  const derived = compileClass(diagnostics, {
    name: 'Child', parent: 'Base', value: 20, numberedDispatch: true, isOverride: true, useSuper: true,
  });
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  const { Base, Child } = runInNewContext(`${AVM2_RUNTIME_STUB}
    ${base}
    ${derived}
    ({ Base, Child });
  `);
  const child = new Child();
  expect(new Base().virtualCall()).toBe(10);
  expect(Base.prototype.virtualCall.call(child)).toBe(20);
  expect(child.virtualCall()).toBe(20);
  expect(child.superCall()).toBe(10);
});
