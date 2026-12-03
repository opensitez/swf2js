import { describe, expect, it } from 'vitest';
import { AVM2_RUNTIME_STUB, transpileAvm2 } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function exceptionAbc() {
  const namedCatch = [0x5a, 0, 0x2a, 0x30, 0x2b, 0x6d, 1, // bind thrown value to catch scope slot 1
    0x65, 0, 0x6c, 1, 0x60, 8, 0x56, 2, 0x48]; // read as a slot and lexical name
  const methods = [
    { params: 1, code: [0xd0, 0x30, 0x24, 90, 0xd1, 0x03, ...namedCatch,
      0x24, 99, 0x2b, 0x56, 2, 0x48], exceptions: [[4, 6, 6, 7, 8], [4, 6, 6 + namedCatch.length, 0, 0]] },
    { params: 1, code: [0xd1, 0x66, 9, 0x29, 0xd1, 0x66, 10, 0x48, 0x29, 0x24, 42, 0x48],
      exceptions: [[4, 8, 8, 0, 0]] },
    { params: 1, code: [0xd1, 0x03, 0x2a, 0xd6, 0x24, 19, 0xd7, 0x03, 0xd3, 0x2b, 0x56, 2, 0x48],
      exceptions: [[0, 2, 2, 0, 0], [0, 8, 8, 0, 0]] },
    { params: 0, code: [0x10, 0xfc, 0xff, 0xff, 0x29, 0x47], exceptions: [[0, 4, 4, 0, 0]] },
  ];
  const names = ['ExceptionFixture', 'Object', 'select', 'boundaries', 'rethrow', 'spin', 'TypeError', 'caught', 'before', 'inside',
    'ExceptionBase', 'handlerWritesReceiver'];
  const bytes = [16, 0, 46, 0, 0, 0, 0, names.length + 1];
  for (const name of names) bytes.push(name.length, ...new TextEncoder().encode(name));
  bytes.push(2, 0x16, 0, 0, names.length + 1);
  for (let i = 1; i <= names.length; i++) bytes.push(7, 1, i);
  const emptySignature = [0, 0, 0, 0];
  bytes.push(methods.length + 4, ...emptySignature, ...emptySignature);
  for (const { params } of methods) bytes.push(params, 0, ...Array(params).fill(0), 0, 0);
  bytes.push(...emptySignature, ...emptySignature);
  bytes.push(0, 2, 11, 2, 0, 0, methods.length + 2, 0); // base instance without traits
  bytes.push(1, 11, 0, 0, 0, methods.length);
  for (const [index] of methods.entries()) bytes.push(index + 3, 1, 0, index + 2);
  bytes.push(methods.length + 3, 0, 1, 0, 0, methods.length + 4);
  const empty = { code: [0x47], exceptions: [] };
  const ctor = { code: [0x10, 0, 0, 0, 0xd0, 0x49, 0, 0x24, 9, 0x03,
    0x29, 0xd0, 0x24, 27, 0x61, 12, 0x47], exceptions: [[7, 10, 10, 0, 0]] };
  const bodies = [ctor, empty, ...methods, empty, empty];
  for (const [index, { code, exceptions }] of bodies.entries()) {
    bytes.push(index, 3, 4, 0, 2, code.length, ...code, exceptions.length, ...exceptions.flat(), 0);
  }
  return Uint8Array.from(bytes);
}

function compile() {
  const diagnostics = new DiagnosticsCollector();
  const compiled = transpileAvm2(exceptionAbc(), diagnostics);
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  return new Function(`${AVM2_RUNTIME_STUB}\n${compiled}\nreturn new ExceptionFixture();`)();
}

describe('AVM2 exception dispatch', () => {
  it('selects typed handlers first and resets local scope before binding a named catch', () => {
    const instance = compile();
    const error = new TypeError('typed');
    expect(instance.select(error)).toEqual([error, error]);
    expect(instance.select('arbitrary thrown value')).toEqual([99, 'arbitrary thrown value']);
    expect(instance.select(null)).toEqual([99, null]);
  });

  it('protects only the declared bytecode interval and catches errors from property access', () => {
    const instance = compile();
    const error = new Error('outside');
    expect(() => instance.boundaries({ get before() { throw error; } })).toThrow(error);
    expect(instance.boundaries({ get inside() { throw new Error('inside'); } })).toBe(42);
    expect(instance.boundaries({ inside: 28 })).toBe(28);
  });

  it('preserves locals through a handler rethrow into the next matching range', () => {
    const instance = compile();
    const error = {};
    const [preservedLocal, thrown] = instance.rethrow(error);
    expect(preservedLocal).toBe(19);
    expect(thrown).toBe(error);
  });

  it('keeps the runtime execution guard outside the authored catch-all', () => {
    expect(() => compile().spin()).toThrow('AVM2 execution limit exceeded');
  });

  it('uses the initialized receiver in a derived constructor handler', () => {
    expect(compile().handlerWritesReceiver).toBe(27);
  });
});
