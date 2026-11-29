import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function makeRuntime() {
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

function makeByteArray() {
  const { ByteArray } = makeRuntime().builtins;
  return new ByteArray();
}

function typedVector(runtime, type, values, fixed = false) {
  const vector = runtime.builtins.Vector(values.length, fixed);
  Object.defineProperty(vector, '__swoofVectorType', { value: type, writable: true, configurable: true, enumerable: false });
  Object.defineProperty(vector, '__swoofVectorTypeName', { value: type, writable: true, configurable: true, enumerable: false });
  for (let i = 0; i < values.length; i++) vector[i] = values[i];
  return vector;
}

describe('ByteArray AMF3 object serialization', () => {
  it('round-trips primitives, arrays, and dynamic plain objects', () => {
    const bytes = makeByteArray();
    const value = {
      label: 'café',
      repeated: 'café',
      score: -42,
      ratio: 1.25,
      flags: [true, false, null, undefined, 'done'],
      nested: { lives: 3 },
    };

    bytes.writeObject(value);
    bytes.position = 0;
    expect(bytes.readObject()).toEqual(value);
    expect(bytes.position).toBe(bytes.length);
    expect(bytes.objectEncoding).toBe(3);
  });

  it('supports AMF3 references to repeated strings and signed 29-bit integers', () => {
    const bytes = makeByteArray();
    bytes.endian = 'littleEndian';
    bytes.writeObject(['same', 'same', -0x10000000, 0x0fffffff]);
    bytes.position = 0;
    expect(bytes.readObject()).toEqual(['same', 'same', -0x10000000, 0x0fffffff]);
    expect(bytes.endian).toBe('littleEndian');
  });

  it('preserves repeated object identity and reconstructs cycles', () => {
    const bytes = makeByteArray();
    const shared = { label: 'shared' };
    const values = [shared, shared];
    values.push(values);
    shared.owner = values;

    bytes.writeObject(values);
    bytes.position = 0;
    const decoded = bytes.readObject();
    expect(decoded[0]).toBe(decoded[1]);
    expect(decoded[2]).toBe(decoded);
    expect(decoded[0].owner).toBe(decoded);
  });

  it('round-trips associative array properties together with dense entries and references', () => {
    const bytes = makeByteArray();
    const shared = { label: 'entry' };
    const values = [shared, shared];
    values.title = 'associative';
    values.details = shared;
    values.self = values;

    bytes.writeObject(values);
    bytes.position = 0;
    const decoded = bytes.readObject();
    expect(Array.from(decoded)).toEqual([{ label: 'entry' }, { label: 'entry' }]);
    expect(decoded.title).toBe('associative');
    expect(decoded.details).toBe(decoded[0]);
    expect(decoded[0]).toBe(decoded[1]);
    expect(decoded.self).toBe(decoded);
  });

  it('round-trips Date values and preserves repeated Date object references', () => {
    const bytes = makeByteArray();
    const date = new Date('2024-02-03T04:05:06.789Z');
    bytes.writeObject([date, date]);
    bytes.position = 0;
    const decoded = bytes.readObject();
    expect(decoded[0]).toEqual(date);
    expect(decoded[0]).toBe(decoded[1]);
  });

  it('rejects truncated Date payloads and invalid Date object references', () => {
    const truncated = makeByteArray();
    truncated.writeUnsignedByte(8);
    truncated.writeUnsignedByte(1);
    truncated.writeBytes(Uint8Array.of(0, 0, 0));
    truncated.position = 0;
    expect(() => truncated.readObject()).toThrow(/Unexpected end of AMF3 date/);

    const invalidReference = makeByteArray();
    invalidReference.writeUnsignedByte(8);
    invalidReference.writeUnsignedByte(0);
    invalidReference.position = 0;
    expect(() => invalidReference.readObject()).toThrow(/Invalid AMF3 object reference/);
  });

  it('round-trips typed numeric and Object vectors with fixed metadata and references', () => {
    const runtime = makeRuntime();
    const bytes = new runtime.builtins.ByteArray();
    const shared = { value: 'shared' };
    const objects = typedVector(runtime, 'Object', [shared, shared, null], true);
    objects[2] = objects;
    const value = {
      ints: typedVector(runtime, 'int', [-1, 0, 0x12345678], true),
      uints: typedVector(runtime, 'uint', [0, 0xffffffff], false),
      numbers: typedVector(runtime, 'Number', [1.25, NaN], true),
      objects,
    };
    value.intsAgain = value.ints;

    bytes.writeObject(value);
    bytes.position = 0;
    const decoded = bytes.readObject();
    expect(Array.from(decoded.ints)).toEqual([-1, 0, 0x12345678]);
    expect(decoded.ints.fixed).toBe(true);
    expect(decoded.ints.__swoofVectorType).toBe('int');
    expect(decoded.intsAgain).toBe(decoded.ints);
    expect(Array.from(decoded.uints)).toEqual([0, 0xffffffff]);
    expect(decoded.uints.fixed).toBe(false);
    expect(decoded.uints.__swoofVectorType).toBe('uint');
    expect(decoded.numbers[0]).toBe(1.25);
    expect(Number.isNaN(decoded.numbers[1])).toBe(true);
    expect(decoded.numbers.fixed).toBe(true);
    expect(decoded.objects[0]).toBe(decoded.objects[1]);
    expect(decoded.objects[2]).toBe(decoded.objects);
    expect(decoded.objects.fixed).toBe(true);
    expect(decoded.objects.__swoofVectorType).toBe('Object');
  });

  it('resolves custom Vector.<Class> types and restores class prototypes with cycles', () => {
    class Entry { method() { return this.value; } }
    Entry.__swoofQualifiedName = 'fixture.Entry';
    const runtime = makeRuntime();
    runtime.builtins.ApplicationDomain.currentDomain._registerDefinition('fixture.Entry', Entry);
    const bytes = new runtime.builtins.ByteArray();
    const entry = Object.create(Entry.prototype);
    entry.value = 42;
    entry.self = entry;
    const vector = typedVector(runtime, 'Object', [entry, entry], true);
    Object.defineProperty(vector, '__swoofVectorTypeName', { value: Entry.__swoofQualifiedName, writable: true, configurable: true, enumerable: false });
    bytes.writeObject(vector);
    bytes.position = 0;

    const decoded = bytes.readObject();
    expect(decoded.__swoofVectorTypeName).toBe('fixture.Entry');
    expect(decoded.__swoofVectorElementClass).toBe(Entry);
    expect(decoded[0]).toBeInstanceOf(Entry);
    expect(decoded[0].method()).toBe(42);
    expect(decoded[0]).toBe(decoded[1]);
    expect(decoded[0].self).toBe(decoded[0]);
  });

  it('rejects an unresolved custom Vector.<Class> type name', () => {
    const runtime = makeRuntime();
    const bytes = new runtime.builtins.ByteArray();
    const vector = typedVector(runtime, 'Object', [], true);
    Object.defineProperty(vector, '__swoofVectorTypeName', { value: 'missing.Type', writable: true, configurable: true, enumerable: false });
    bytes.writeObject(vector);
    bytes.position = 0;
    expect(() => bytes.readObject()).toThrow(/AMF3 Vector type not found: missing\.Type/);
  });

  it('round-trips AMF3 Dictionary weakKeys, object keys, references, and cycles', () => {
    const runtime = makeRuntime();
    const bytes = new runtime.builtins.ByteArray();
    const dictionary = new runtime.builtins.Dictionary(true);
    const objectKey = { id: 'key' };
    dictionary.set(objectKey, { owner: dictionary });
    dictionary.set(dictionary, objectKey);
    const value = [dictionary, dictionary, objectKey];

    bytes.writeObject(value);
    bytes.position = 0;
    const decoded = bytes.readObject();
    expect(decoded[0]).toBe(decoded[1]);
    expect(decoded[0].weakKeys).toBe(true);
    expect(decoded[0].get(decoded[0])).toBe(decoded[2]);
    expect(decoded[0].get(decoded[2]).owner).toBe(decoded[0]);
    expect(decoded[0]._getEntries()).toHaveLength(2);
  });

  it('round-trips externalizable traits with shared references and cycles', () => {
    const runtime = makeRuntime();
    function ExternalValue() {}
    Object.defineProperty(ExternalValue, '__swoofQualifiedName', { value: 'fixture.ExternalValue' });
    ExternalValue.prototype.writeExternal = function (bytes) {
      bytes.writeObject({ value: this.value, self: this });
    };
    ExternalValue.prototype.readExternal = function (bytes) {
      const state = bytes.readObject();
      this.value = state.value;
      this.self = state.self;
    };
    runtime.builtins.ApplicationDomain.currentDomain._registerDefinition('fixture.ExternalValue', ExternalValue);

    const first = new ExternalValue(); first.value = 'first';
    const second = new ExternalValue(); second.value = 'second';
    const bytes = new runtime.builtins.ByteArray();
    bytes.writeObject([first, second, first]);
    bytes.position = 0;
    const decoded = bytes.readObject();
    expect(decoded[0]).toBeInstanceOf(ExternalValue);
    expect(decoded[0].value).toBe('first');
    expect(decoded[0].self).toBe(decoded[0]);
    expect(decoded[1].value).toBe('second');
    expect(decoded[0]).toBe(decoded[2]);
  });

  it('rejects invalid externalizable trait flags', () => {
    const bytes = makeByteArray();
    bytes.writeUnsignedByte(10);
    bytes.writeUnsignedByte(15); // inline object/traits, externalizable and invalid dynamic flag
    bytes.writeUnsignedByte(1); // inline empty class name
    bytes.position = 0;
    expect(() => bytes.readObject()).toThrow(/Invalid AMF3 externalizable trait flags/);
  });

  it('rejects truncated AMF3 Dictionary entries', () => {
    const bytes = makeByteArray();
    bytes.writeUnsignedByte(17);
    bytes.writeUnsignedByte(3); // inline dictionary with one entry
    bytes.writeUnsignedByte(1); // weakKeys
    bytes.writeUnsignedByte(6); // string value marker, no string header/data
    bytes.position = 0;
    expect(() => bytes.readObject()).toThrow(/Unexpected end of AMF3/);
  });

  it('round-trips XML and XMLDocument markers with object references', () => {
    const runtime = makeRuntime();
    const bytes = new runtime.builtins.ByteArray();
    const document = new runtime.builtins.XMLDocument('<root><item id="1"/></root>');
    const xml = new runtime.builtins.XML('<item id="1"/>');
    bytes.writeObject([document, document, xml, xml]);
    bytes.position = 0;

    const decoded = bytes.readObject();
    expect(decoded[0]).toBeInstanceOf(runtime.builtins.XMLDocument);
    expect(decoded[0].toXMLString()).toBe('<root><item id="1"/></root>');
    expect(decoded[0]).toBe(decoded[1]);
    expect(decoded[2]).toBeInstanceOf(runtime.builtins.XML);
    expect(decoded[2].toString()).toBe('<item id="1"/>');
    expect(decoded[2]).toBe(decoded[3]);
  });

  it('rejects truncated XML payloads, invalid references, and malformed UTF-8', () => {
    const truncated = makeByteArray();
    truncated.writeUnsignedByte(7);
    truncated.writeUnsignedByte(11); // inline XMLDocument string length 5
    truncated.writeBytes(Uint8Array.of(0x3c, 0x78));
    truncated.position = 0;
    expect(() => truncated.readObject()).toThrow(/Unexpected end of AMF3 XML value/);

    const invalidReference = makeByteArray();
    invalidReference.writeUnsignedByte(11);
    invalidReference.writeUnsignedByte(0);
    invalidReference.position = 0;
    expect(() => invalidReference.readObject()).toThrow(/Invalid AMF3 object reference/);

    const invalidUtf8 = makeByteArray();
    invalidUtf8.writeUnsignedByte(11);
    invalidUtf8.writeUnsignedByte(3); // inline payload length 1
    invalidUtf8.writeUnsignedByte(0xff);
    invalidUtf8.position = 0;
    expect(() => invalidUtf8.readObject()).toThrow(/Invalid UTF-8 in AMF3 XML value/);
  });

  it('round-trips sealed and dynamic class traits while reusing trait descriptors', () => {
    class SealedRecord {}
    SealedRecord.__swoofQualifiedName = 'fixture.SealedRecord';
    SealedRecord.__swoofDynamic = false;
    SealedRecord.__avm2InstanceSlots = { id: true, label: true, next: true };
    class DynamicRecord {}
    DynamicRecord.__swoofQualifiedName = 'fixture.DynamicRecord';
    DynamicRecord.__swoofDynamic = true;
    DynamicRecord.__avm2InstanceSlots = { id: true };
    const runtime = makeRuntime();
    const domain = runtime.builtins.ApplicationDomain.currentDomain;
    domain._registerDefinition('fixture.SealedRecord', SealedRecord);
    domain._registerDefinition('fixture.DynamicRecord', DynamicRecord);
    const bytes = new runtime.builtins.ByteArray();
    const sealedA = Object.assign(Object.create(SealedRecord.prototype), { id: 3, label: 'first' });
    sealedA.next = sealedA;
    const sealedB = Object.assign(Object.create(SealedRecord.prototype), { id: 4, label: 'second', next: null });
    const dynamicA = Object.assign(Object.create(DynamicRecord.prototype), { id: 5, extra: 'alpha' });
    const dynamicB = Object.assign(Object.create(DynamicRecord.prototype), { id: 6, extra: 'beta' });
    bytes.writeObject([sealedA, sealedB, dynamicA, dynamicB]);
    const raw = bytes._getU8();
    expect(Array.from(raw).some((value, index) => value === 10 && raw[index + 1] === 1)).toBe(true);
    bytes.position = 0;
    const decoded = bytes.readObject();
    expect(decoded[0]).toBeInstanceOf(SealedRecord);
    expect(decoded[0]).toMatchObject({ id: 3, label: 'first' });
    expect(decoded[0].next).toBe(decoded[0]);
    expect(decoded[1]).toMatchObject({ id: 4, label: 'second' });
    expect(decoded[2]).toBeInstanceOf(DynamicRecord);
    expect(decoded[2]).toMatchObject({ id: 5, extra: 'alpha' });
    expect(decoded[3]).toMatchObject({ id: 6, extra: 'beta' });
  });

  it('rejects invalid trait references, truncated sealed descriptors, and malformed externalizable classes', () => {
    const invalidTraitRef = makeByteArray();
    invalidTraitRef.writeBytes(Uint8Array.of(10, 1)); // inline object, trait reference zero
    invalidTraitRef.position = 0;
    expect(() => invalidTraitRef.readObject()).toThrow(/Invalid AMF3 trait reference/);

    const truncatedTrait = makeByteArray();
    truncatedTrait.writeBytes(Uint8Array.of(10, 19, 1)); // inline trait with one sealed name, empty class name
    truncatedTrait.position = 0;
    expect(() => truncatedTrait.readObject()).toThrow(/Unexpected end of AMF3/);

    const externalizable = makeByteArray();
    externalizable.writeBytes(Uint8Array.of(10, 7, 1)); // inline externalizable trait
    externalizable.position = 0;
    expect(() => externalizable.readObject()).toThrow(/externalizable class lacks readExternal/);
  });

  it('round-trips AMF0 primitives, objects, references, and dates', () => {
    const bytes = makeByteArray();
    bytes.objectEncoding = 0;
    const shared = { title: 'café', value: 3 };
    const value = [shared, shared, new Date(123456789)];
    bytes.writeObject(value);
    bytes.position = 0;
    const decoded = bytes.readObject();
    expect(decoded[0]).toEqual(shared);
    expect(decoded[0]).toBe(decoded[1]);
    expect(decoded[2].getTime()).toBe(123456789);
    expect(bytes.objectEncoding).toBe(0);
  });

  it('round-trips AMF0 associative arrays, sparse entries, and cycles', () => {
    const bytes = makeByteArray(); bytes.objectEncoding = 0;
    const value = { title: 'props' };
    value.self = value;
    const array = new Array(4);
    array[1] = value; array.label = 'sparse'; array.owner = value;
    bytes.writeObject([value, array]);
    bytes.position = 0;
    const decoded = bytes.readObject();
    expect(decoded[0].self).toBe(decoded[0]);
    expect(decoded[1].length).toBe(4);
    expect(decoded[1][1]).toBe(decoded[0]);
    expect(decoded[1].owner).toBe(decoded[0]);
    expect(decoded[1].label).toBe('sparse');
  });

  it('round-trips AMF0 XML and embedded AMF3 values', () => {
    const runtime = makeRuntime();
    const bytes = new runtime.builtins.ByteArray(); bytes.objectEncoding = 0;
    const xml = new runtime.builtins.XMLDocument('<root/>');
    bytes.writeObject([xml, { amf3: true }]);
    bytes.position = 0;
    const decoded = bytes.readObject();
    expect(decoded[0].toXMLString()).toBe('<root/>');
    expect(decoded[1]).toEqual({ amf3: true });
    expect(bytes.objectEncoding).toBe(0);
  });

  it('rejects invalid and truncated AMF0 references and invalid encodings', () => {
    const bytes = makeByteArray(); bytes.objectEncoding = 0;
    bytes.writeBytes(Uint8Array.of(7, 0, 0)); bytes.position = 0;
    expect(() => bytes.readObject()).toThrow(/Invalid AMF0 object reference/);

    const truncated = makeByteArray(); truncated.objectEncoding = 0;
    truncated.writeBytes(Uint8Array.of(10, 0, 0, 0, 2, 0)); truncated.position = 0;
    expect(() => truncated.readObject()).toThrow(/AMF0/);

    expect(() => { bytes.objectEncoding = 1; }).toThrow(/Unsupported.*objectEncoding/);
  });
});
