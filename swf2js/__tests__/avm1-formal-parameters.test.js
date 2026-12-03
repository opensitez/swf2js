import { describe, it, expect } from 'vitest';
import { transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function action(op, data = []) {
  return [op, data.length & 0xff, (data.length >> 8) & 0xff, ...data];
}

function pushString(value) {
  const text = [...new TextEncoder().encode(value), 0];
  const payload = [0, ...text];
  return [0x96, payload.length & 0xff, (payload.length >> 8) & 0xff, ...payload];
}

function defineFunction(op, name, parameter, body, { registerCount = 2, register = 1 } = {}) {
  const nameBytes = [...new TextEncoder().encode(name), 0];
  const parameterBytes = [...new TextEncoder().encode(parameter), 0];
  const isFunction2 = op === 0x8e;
  const header = [
    ...nameBytes,
    1, 0,
    ...(isFunction2 ? [registerCount, 0, 0, register] : []),
    ...parameterBytes,
    body.length & 0xff,
    (body.length >> 8) & 0xff,
  ];
  return [...action(op, header), ...body];
}

function compile(bytes) {
  return transpileAvm1(new Uint8Array([...bytes, 0]), new DiagnosticsCollector());
}

describe('AVM1 function parameters and named function lookup', () => {
  it.each([
    ['DefineFunction', 0x9b, {}],
    ['DefineFunction2', 0x8e, { registerCount: 2, register: 1 }],
  ])('binds formal parameters as locals in %s bodies', (_label, opcode, options) => {
    const body = [...pushString('linkage'), 0x1c, 0x3e]; // GetVariable("linkage"); Return
    const js = compile(defineFunction(opcode, 'CreateSprite', 'linkage', body, options));

    expect(js).toContain('function CreateSprite(linkage)');
    expect(js).toContain('return linkage;');
    expect(js).not.toContain('return this.linkage;');
  });

  it('resolves an unambiguous case variant of a declared AVM1 function name', () => {
    const body = [...pushString('NinjaGui'), 0x1c, 0x17]; // GetVariable("NinjaGui"); Pop
    const js = compile(defineFunction(0x9b, 'NinjaGUI', 'unused', [...pushString('unused'), 0x17], {}).concat(body));

    expect(js).toContain('this["NinjaGUI"]');
    expect(js).not.toContain('this.NinjaGui');
  });

  it.each([6, 7])('applies SWF %s casing to declared functions and formal parameters', (swfVersion) => {
    const body = [...pushString('liNkage'), 0x1c, 0x3e];
    const bytecode = Uint8Array.from([
      ...defineFunction(0x9b, 'NinjaGUI', 'Linkage', body),
      ...pushString('NinjaGui'), 0x1c, 0x17, 0,
    ]);
    const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode }], new DiagnosticsCollector(), { swfVersion });
    expect(fullJs).toContain(swfVersion === 6 ? 'return Linkage;' : '_avm1GetVariable(_avm1Locals, "liNkage"');
    expect(fullJs).toContain(swfVersion === 6 ? 'this.NinjaGUI;' : 'this.NinjaGui;');
  });

  it('does not apply case folding to ordinary clip properties', () => {
    const js = compile([...pushString('ninjaGui'), 0x1c, 0x17]);
    expect(js).toContain('this.ninjaGui');
  });
});
