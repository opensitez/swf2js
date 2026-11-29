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

function body(bytes, methodIndex, code) {
  u30(bytes, methodIndex); u30(bytes, 2); u30(bytes, 1); u30(bytes, 0); u30(bytes, 1); u30(bytes, code.length);
  for (const byte of code) bytes.push(byte);
  u30(bytes, 0); u30(bytes, 0);
}

function commonHeader(bytes, strings, multinameRecords, methodCount) {
  bytes.push(16, 0, 46, 0);
  u30(bytes, 0); u30(bytes, 0); u30(bytes, 0);
  u30(bytes, strings.length + 1);
  for (const value of strings) str(bytes, value);
  u30(bytes, 3); bytes.push(0x16); u30(bytes, 1); bytes.push(0x17); u30(bytes, 2);
  u30(bytes, 0);
  u30(bytes, multinameRecords.length + 1);
  for (const [nsIndex, nameIndex] of multinameRecords) { bytes.push(0x07); u30(bytes, nsIndex); u30(bytes, nameIndex); }
  u30(bytes, methodCount);
  for (let i = 0; i < methodCount; i++) { u30(bytes, 0); u30(bytes, 0); u30(bytes, 0); bytes.push(0); }
  u30(bytes, 0); // metadata
}

function buildInternalClassAbc(className = 'APIEventDispatcher') {
  const bytes = [];
  commonHeader(bytes,
    ['', 'com.newgrounds', className, 'Object', 'initialized', 'ready', 'instanceReady'],
    [[2, 3], [1, 4], [2, 5], [1, 7]], 2);
  u30(bytes, 1); // classes
  u30(bytes, 1); u30(bytes, 2); bytes.push(0); u30(bytes, 0); u30(bytes, 0); u30(bytes, 0); // instance, no traits
  u30(bytes, 1); u30(bytes, 1); // cinit 1, one static trait
  u30(bytes, 3); bytes.push(0); u30(bytes, 1); u30(bytes, 0); u30(bytes, 0); // initialized slot
  u30(bytes, 0); // scripts
  u30(bytes, 2); // method bodies
  body(bytes, 0, [0xd0, 0x60, 1, 0x66, 3, 0x61, 4, 0x47]); // copy cinit value to new instance
  body(bytes, 1, [0xd0, 0x2c, 6, 0x61, 3, 0x47]); // class.initialized = "ready"
  return new Uint8Array(bytes);
}

function buildConsumerAbc() {
  const bytes = [];
  commonHeader(bytes,
    ['', 'com.newgrounds', 'APIEventDispatcher', 'Object', 'instance'],
    [[2, 3], [1, 5]], 1);
  u30(bytes, 0); // classes
  u30(bytes, 1); u30(bytes, 0); u30(bytes, 1); // script init 0, one trait
  u30(bytes, 2); bytes.push(0); u30(bytes, 1); u30(bytes, 0); u30(bytes, 0); // global instance slot
  u30(bytes, 1); // method bodies
  body(bytes, 0, [0xd0, 0x5d, 1, 0x4a, 1, 0, 0x61, 2, 0x47]);
  // getlocal0; findpropstrict internal class; constructprop; set global instance
  return new Uint8Array(bytes);
}

describe('AVM2 package-internal class lookup', () => {
  it('constructs a class from another ABC through its package-internal QName', () => {
    const diagnostics = new DiagnosticsCollector();
    const classJs = transpileAvm2(buildInternalClassAbc(), diagnostics);
    const consumerJs = transpileAvm2(buildConsumerAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);

    const previous = Object.getOwnPropertyDescriptor(globalThis, 'instance');
    try {
      const classes = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${classJs}\n${consumerJs}\n_runAvm2Initializers();\nreturn _classes;`)();
      const Type = Object.values(classes).find(type => type.__swoofQualifiedName === 'com.newgrounds.APIEventDispatcher');
      expect(globalThis.instance.constructor).toBe(Type);
      expect(Type.name).toBe('APIEventDispatcher');
      expect(classes['com.newgrounds.APIEventDispatcher']).toBeUndefined();
      expect(classes[0]).toBeUndefined();
      expect(globalThis.instance.instanceReady).toBe('ready');
      const initializedKey = Object.keys(globalThis.instance.constructor).find((key) => key.includes('initialized'));
      expect(globalThis.instance.constructor[initializedKey]).toBe('ready');
    } finally {
      if (previous) Object.defineProperty(globalThis, 'instance', previous);
      else delete globalThis.instance;
    }
  });

  it('keeps numeric class ids isolated between ABC blocks', () => {
    const diagnostics = new DiagnosticsCollector();
    const first = transpileAvm2(buildInternalClassAbc('FirstBlockClass'), diagnostics);
    const second = transpileAvm2(buildInternalClassAbc('SecondBlockClass'), diagnostics);
    const firstTable = first.match(/var (_avm2ClassTable_[a-f0-9]+_[0-9]+) = Object\.create\(null\);/)?.[1];
    const secondTable = second.match(/var (_avm2ClassTable_[a-f0-9]+_[0-9]+) = Object\.create\(null\);/)?.[1];
    expect(diagnostics.errors()).toHaveLength(0);
    expect(firstTable).toBeTruthy();
    expect(secondTable).toBeTruthy();
    expect(firstTable).not.toBe(secondTable);

    const classes = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${first}\n${second}\nreturn [${firstTable}[0], ${secondTable}[0]];`)();
    expect(classes.map((Class) => Class.name)).toEqual(['FirstBlockClass', 'SecondBlockClass']);
  });
});
