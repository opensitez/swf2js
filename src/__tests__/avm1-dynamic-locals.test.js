import { describe, expect, it } from 'vitest';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function pushString(value) {
  const bytes = [...new TextEncoder().encode(value), 0];
  return [0x96, bytes.length + 1, 0, 0, ...bytes];
}

function pushInt(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  return [0x96, 5, 0, 7, ...bytes];
}

function defineFunction(name, parameter, body) {
  const nameBytes = [...new TextEncoder().encode(name), 0];
  const parameterBytes = [...new TextEncoder().encode(parameter), 0];
  const header = [...nameBytes, 1, 0, ...parameterBytes, body.length & 255, body.length >> 8];
  return [0x9b, header.length & 255, header.length >> 8, ...header, ...body, 0];
}

function defineFunction2(name, parameter, body) {
  const nameBytes = [...new TextEncoder().encode(name), 0];
  const parameterBytes = [...new TextEncoder().encode(parameter), 0];
  const header = [...nameBytes, 1, 0, 1, 0, 0, 0, ...parameterBytes, body.length & 255, body.length >> 8];
  return [0x8e, header.length & 255, header.length >> 8, ...header, ...body, 0];
}

describe('AVM1 dynamic local names', () => {
  it.each([false, true])('uses late named locals with runtime stack %s', (runtimeStack) => {
    const extra = pushInt(99);
    const update = [
      ...(runtimeStack ? [...pushInt(0), ...pushInt(1), 0x9d, 2, 0, extra.length, 0, ...extra, 0x17] : []),
      ...pushString('Balance'), ...pushString('Balance'), 0x1c, 0x50, 0x1d,
      ...pushString('receiverOnly'), ...pushInt(5), 0x1d,
      ...pushString('Balance'), 0x1c, 0x3e,
    ];
    const outer = [
      ...pushString('callback'), ...defineFunction2('', 'unused', update).slice(0, -1), 0x3c,
      ...pushString('balance'), 0x41, // Named DefineLocal2 after closure creation.
      ...pushString('balance'), ...pushInt(15), 0x1d,
      ...pushString('callback'), 0x1c, 0x3e,
    ];
    const script = transpileAvm1(Uint8Array.from(defineFunction('make', 'unused', outer)));
    const factory = new Function('SWF_VERSION', `"use strict";\n${AVM1_RUNTIME_STUB}\n${script}\nreturn this.make;`);
    const make = factory.call({}, 6);
    const receiver = { Balance: 100, update: make() };
    expect(String(receiver.update).includes('var _avm1Stack')).toBe(runtimeStack);
    expect(receiver.update()).toBe(16);
    expect(receiver.update()).toBe(17);
    expect(receiver.Balance).toBe(100);
    expect(receiver.receiverOnly).toBe(5);
    expect(make().call({ Balance: 30 })).toBe(16);

    const legacy = { Balance: 100, update: factory.call({}, 5)() };
    expect(legacy.update()).toBe(101);
    expect(legacy.Balance).toBe(101);
    expect(legacy.receiverOnly).toBe(5);
    const strict = { Balance: 200, update: factory.call({}, 7)() };
    expect(strict.update()).toBe(201);
    expect(strict.Balance).toBe(201);
  });
  it('lets an early closure see later computed declarations without losing parameter shadowing', () => {
    const body = [
      ...pushString('lookupName'), 0x1c,
      ...pushString('lookupName'), 0x1c, 0x1c, 0x50, 0x1d,
      ...pushString('lookupName'), 0x1c, 0x1c, 0x3e,
    ];
    const outer = [
      ...pushString('reader'), ...defineFunction2('', 'lookupName', body).slice(0, -1), 0x3c,
      ...pushString('lookupName'), ...pushInt(99), 0x3c,
      ...pushString('bindingName'), 0x1c, 0x41, // Computed DefineLocal2.
      ...pushString('bindingName'), 0x1c, ...pushInt(15), 0x1d,
      ...pushString('reader'), 0x1c, 0x3e,
    ];
    const script = transpileAvm1(Uint8Array.from(defineFunction('make', 'bindingName', outer)));
    const factory = new Function('SWF_VERSION', `"use strict";\n${AVM1_RUNTIME_STUB}\n${script}\nreturn this.make;`);
    const make = factory.call({}, 6);
    const read = make('Later'), other = make('Later');
    const receiver = { Later: 100, read };
    expect(receiver.read('lAtEr')).toBe(16);
    expect(read('Later')).toBe(17);
    expect(other('Later')).toBe(16);
    expect(receiver.Later).toBe(100);
    const legacy = { Later: 200, read: factory.call({}, 5)('Later') };
    expect(legacy.read('Later')).toBe(201);
  });
  it.each([
    { label: 'DefineFunction', define: defineFunction, runtimeStack: false },
    { label: 'DefineFunction2', define: defineFunction2, runtimeStack: true },
  ])('$label reads and updates an enclosed local independently of the receiver', ({ define, runtimeStack }) => {
    const extra = pushInt(99);
    const body = [
      ...(runtimeStack ? [...pushInt(0), ...pushInt(1), 0x9d, 2, 0, extra.length, 0, ...extra, 0x17] : []),
      ...pushString('lookupName'), 0x1c, // Write target name.
      ...pushString('lookupName'), 0x1c, 0x1c, 0x50, 0x1d, // Read, increment, and write.
      ...pushString('lookupName'), 0x1c, 0x1c, 0x3e,
    ];
    const outerBody = [
      ...pushString('count'), ...pushString('initial'), 0x1c, 0x3c,
      ...define('', 'lookupName', body).slice(0, -1), 0x3e,
    ];
    const bytecode = new Uint8Array(define('makeCounter', 'initial', outerBody));
    const script = transpileAvm1(bytecode, new DiagnosticsCollector());
    const makeCounter = new Function(`"use strict";\n${AVM1_RUNTIME_STUB}\n${script}\nreturn this.makeCounter;`).call({});
    const first = makeCounter(9), second = makeCounter(20);
    const receiver = { count: 100, lookupName: 'different', method: first };

    expect(String(first).includes('var _avm1Stack')).toBe(runtimeStack);
    expect(receiver.method('count')).toBe(10);
    expect(first('count')).toBe(11);
    expect(second('count')).toBe(21);
    expect(first('initial')).toBe(10);
    expect(second('initial')).toBe(21);
    expect(receiver.count).toBe(100);
  });
  it('keeps a reserved local binding distinct from the receiver and the original AVM1 names', () => {
    const body = [
      ...pushString('this'), ...pushString('this'), 0x1c, 0x3c,
      ...pushString('_this'), ...pushInt(17), 0x3c,
      ...pushString('_parent'), ...pushInt(23), 0x3c,
      ...pushString('lookupName'), 0x1c, 0x1c, 0x3e,
    ];
    const bytecode = new Uint8Array(defineFunction('readLocal', 'lookupName', body));
    const script = transpileAvm1(bytecode, new DiagnosticsCollector());
    const clip = {};
    const readLocal = new Function(`"use strict";\n${AVM1_RUNTIME_STUB}\n${script}\nreturn this.readLocal;`).call(clip);

    expect(readLocal.call(clip, 'this')).toBe(clip);
    expect(readLocal.call(clip, '_this')).toBe(17);
    expect(readLocal.call(clip, '_parent')).toBe(23);
  });

  it('resolves obfuscated control-character locals through dynamic GetVariable/SetVariable', () => {
    const localName = '\u0001';
    const body = [
      ...pushString(localName), ...pushInt(328), 0x3c, // DefineLocal
      ...pushString('lookupName'), 0x1c, 0x1c, // GetVariable(parameter); GetVariable(dynamic name)
      0x3e, // return 328
    ];
    const script = transpileAvm1(new Uint8Array(defineFunction('readLocal', 'lookupName', body)), new DiagnosticsCollector());
    const clip = {};
    const factory = new Function(`${AVM1_RUNTIME_STUB}\n${script}\nreturn this.readLocal;`);
    const readLocal = factory.call(clip);
    expect(readLocal.call(clip, localName)).toBe(328);

    const writeBody = [
      ...pushString(localName), ...pushInt(328), 0x3c,
      ...pushString('lookupName'), 0x1c, ...pushInt(329), 0x1d, // SetVariable using runtime name
      ...pushString(localName), 0x1c, 0x3e,
    ];
    const writeScript = transpileAvm1(new Uint8Array(defineFunction('writeLocal', 'lookupName', writeBody)), new DiagnosticsCollector());
    const writeClip = {};
    const writeFactory = new Function(`${AVM1_RUNTIME_STUB}\n${writeScript}\nreturn this.writeLocal;`);
    const writeLocal = writeFactory.call(writeClip);
    expect(writeLocal.call(writeClip, localName)).toBe(329);
  });
});
