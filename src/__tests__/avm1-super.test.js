import { expect, it } from 'vitest';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function action(opcode, payload) {
  return [opcode, payload.length & 255, payload.length >>> 8, ...payload];
}

function string(value) {
  return [...Buffer.from(value), 0];
}

function superCall(name, resultOpcode) {
  const member = name ? [0, ...string(name)] : [3];
  // CallMethod pops name, receiver (preloaded super), and argument count.
  return [...action(0x96, [7, 0, 0, 0, 0, 4, 2, ...member]), 0x52, resultOpcode, 0];
}

function defineSuperFunction(name, body) {
  const flags = 0x11; // Preload this and super into registers 1 and 2.
  return [...action(0x8e, [...string(name), 0, 0, 2, flags, 0, body.length & 255, body.length >>> 8]), ...body];
}

it('calls a preloaded superclass constructor and overridden method on the original receiver', () => {
  const bytecode = Uint8Array.from([
    ...defineSuperFunction('Child', superCall('', 0x17)),
    ...action(0x96, [0, ...string('Child')]), 0x1c,
    ...action(0x96, [0, ...string('Base')]), 0x1c, 0x69,
    ...defineSuperFunction('override', superCall('readValue', 0x3e)),
    0,
  ]);
  const transpiled = transpileAvm1(bytecode, new DiagnosticsCollector());
  const result = new Function(`${AVM1_RUNTIME_STUB}
    let constructorsRun = 0;
    root.Base = function Base() { constructorsRun++; this.baseValue = 9; };
    root.Base.prototype.readValue = function () { return this.baseValue + this.offset; };
    (function () { ${transpiled} }).call(root);
    const callsAfterExtends = constructorsRun;
    root.Child.prototype.readValue = root.override;
    function Grandchild() { root.Child.call(this); }
    _avm1Extend(Grandchild, root.Child);
    const child = new Grandchild();
    child.offset = 4;
    return { callsAfterExtends, constructorsRun, baseValue: child.baseValue,
      result: child.readValue(), prototype: root.Child.prototype.__constructor__ === root.Base };
  `)();
  expect(result).toEqual({ callsAfterExtends: 0, constructorsRun: 1, baseValue: 9, result: 13, prototype: true });
});

it('finds the parent constructor when legacy bytecode replaces the subclass prototype with a new parent object', () => {
  const pushString = value => action(0x96, [0, ...string(value)]);
  const pushZero = action(0x96, [7, 0, 0, 0, 0]);
  const bytecode = Uint8Array.from([
    ...defineSuperFunction('Child', superCall('', 0x17)),
    ...pushString('Child'), 0x1c, ...pushString('prototype'),
    ...pushZero, ...pushString('Parent'), 0x1c, ...pushString(''), 0x53, 0x4f,
    ...pushString('child'), ...pushZero, ...pushString('Child'), 0x40, 0x1d,
    0,
  ]);
  const transpiled = transpileAvm1(bytecode, new DiagnosticsCollector(), { swfVersion: 8 });
  const result = new Function(`${AVM1_RUNTIME_STUB}
    const receivers = [];
    root.Parent = _avm1MarkBytecodeFunction(function Parent() { receivers.push(this); this.parentReady = true; });
    root.Parent.prototype = Object.create(null);
    (function () { ${transpiled} }).call(root);
    return [receivers.length, receivers[0] === root.Child.prototype, receivers[1] === root.child,
      Object.hasOwn(root.child, 'parentReady')];
  `)();
  expect(result).toEqual([2, true, true, true]);
});
