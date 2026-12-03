import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { AVM2_RUNTIME_STUB } from '../runtime/avm2-runtime.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { AbcReader } from '../transpiler/avm2/abc-reader.js';
import { transpileAvm2 } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function reflectionFixture() {
  const bytes = [16, 0, 46, 0, 0, 0, 0];
  const strings = ['Fixture', 'Object', 'String', 'field', 'Inject', 'name', 'other', 'a&"b', 'second', 'hidden'];
  const push = (...values) => bytes.push(...values);
  push(strings.length + 1);
  for (const string of strings) push(string.length, ...new TextEncoder().encode(string));
  push(3, 0x16, 0, 0x05, 0, 0); // public and private namespaces, no namespace sets
  push(6);
  for (let i = 1; i <= 4; i++) push(0x07, 1, i);
  push(0x07, 2, 10);
  push(2); // two methods
  push(2, 0, 3, 3, 0, 0x08, 1, 0, 0x0c); // String, optional String = null
  push(0, 0, 0, 0); // static initializer
  push(1, 5, 2, 6, 7, 8, 9); // Inject with two keys, then two values
  push(1, 1, 2, 1, 0, 0, 2); // one sealed class
  push(4, 0x40, 1, 3, 0, 1, 0); // [Inject] public field:String
  push(5, 0, 2, 3, 0); // private hidden:String
  push(1, 0, 0, 2); // static initializer, no static traits or scripts, two bodies
  push(0, 1, 3, 0, 1, 1, 0x47, 0, 0);
  push(1, 1, 1, 0, 1, 1, 0x47, 0, 0);
  return Uint8Array.from(bytes);
}

it('reflects public ABC traits, parameter optionality, inheritance and ordered annotations', () => {
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(reflectionFixture(), diagnostics);
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  const result = runInNewContext(`${SWFLIB_SOURCE}
    ${AVM2_RUNTIME_STUB}
    ${js}
    class Marker {}
    _registerAvm2Class(Marker, [], 0, 'Marker', { namespace: 'test' });
    _registerAvm2Interfaces(Marker, [], []);
    _registerAvm2Interfaces(Fixture, ['test.Marker'], null);
    _runAvm2Initializers();
    const describe = swoof.utils.describeType;
    [describe(Fixture).toXMLString(), describe(Object.create(Fixture.prototype)).toXMLString()];
  `);
  expect(result[0]).toContain('<factory type="Fixture"><extendsClass type="Object"/><implementsInterface type="test::Marker"/>');
  expect(result[0]).toContain('<constructor><parameter index="1" type="String" optional="false"/><parameter index="2" type="String" optional="true"/></constructor>');
  expect(result[0]).toContain('<variable name="field" type="String"><metadata name="Inject"><arg key="name" value="a&amp;&quot;b"/><arg key="other" value="second"/></metadata></variable>');
  expect(result[0]).not.toContain('hidden');
  expect(result[1]).toContain('<type name="Fixture" base="Object" isDynamic="false" isFinal="false" isStatic="false">');
  expect(result[1]).not.toContain('<factory');
});

it('calls the native IEventDispatcher trait on a Sprite and recognizes its interface type', () => {
  const result = runInNewContext(`${SWFLIB_SOURCE}
    ${AVM2_RUNTIME_STUB}
    const sprite = new swoof.display.Sprite();
    const ns = new (_getlex('Namespace'))('flash.events:IEventDispatcher');
    let received = 0;
    _avm2CallLateProperty(sprite, [ns, 'addEventListener'], ['ready', () => received++]);
    _avm2CallLateProperty(sprite, [ns, 'dispatchEvent'], [new Event('ready')]);
    const dispatcher = swoof.events.IEventDispatcher;
    [received, _isType(sprite, dispatcher), _avm2Call(dispatcher, null, [sprite]) === sprite];
  `);
  expect(result).toEqual([1, true, true]);
});

it('decodes ABC signed and unsigned variable-length constant pools without early sign extension', () => {
  const reader = new AbcReader(Uint8Array.of(
    4, 0x78, 0x80, 0x01, 0xff, 0xff, 0xff, 0xff, 0x0f,
    3, 0x92, 0x01, 0xff, 0xff, 0xff, 0xff, 0x0f,
    0, 0, 0, 0, 0,
  ));
  const pool = reader.readConstantPool();
  expect(pool.ints).toEqual([0, 120, 128, -1]);
  expect(pool.uints).toEqual([0, 146, 4294967295]);
});

it('coerces native package classes when called as functions', () => {
  const result = runInNewContext(`${SWFLIB_SOURCE}
    ${AVM2_RUNTIME_STUB}
    const TextField = swoof.text.TextField;
    const field = new TextField();
    const storage = swoof.net.SharedObject.getLocal('example');
    [
      _avm2Call(TextField, null, [field]) === field,
      _avm2Call(TextField, null, [null]) === null,
      _avm2Call(_getlex('Class'), null, [swoof.net.SharedObject]) === storage.constructor,
      storage instanceof swoof.events.EventDispatcher,
      _getlex('flash.utils.Proxy') !== globalThis.Proxy,
    ];
  `);
  expect(result).toEqual([true, true, true, true, true]);
});
