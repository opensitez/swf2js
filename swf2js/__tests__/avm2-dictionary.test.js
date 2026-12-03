import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function makeDictionaryFixture() {
  const methods = [
    ['storeAndRead', 2, [0xd1, 0xd2, 0x24, 42, 0x61, 1, 0xd1, 0xd2, 0x66, 1, 0x48]],
    ['contains', 2, [0xd2, 0xd1, 0xb4, 0x48]],
    ['remove', 2, [0xd1, 0xd2, 0x6a, 1, 0x48]],
    ['firstName', 1, [0x24, 0, 0xd6, 0x32, 1, 2, 0x29, 0xd1, 0xd2, 0x1e, 0x48]],
    ['firstValue', 1, [0xd1, 0xd1, 0x24, 0, 0x1f, 0x23, 0x48]],
  ];
  const names = ['DictionaryOps', 'Object', ...methods.map(([name]) => name)];
  const bytes = [16, 0, 46, 0, 0, 0, 0, names.length + 1];
  for (const name of names) bytes.push(name.length, ...new TextEncoder().encode(name));
  bytes.push(2, 0x16, 0, 2, 1, 1); // public namespace and namespace set
  bytes.push(names.length + 2, 0x1b, 1); // MultinameL #1
  for (let i = 1; i <= names.length; i++) bytes.push(0x07, 1, i);
  bytes.push(methods.length + 2, 0, 0, 0, 0, 0, 0, 0, 0);
  for (const [, count] of methods) bytes.push(count, 0, ...Array(count).fill(0), 0, 0);
  bytes.push(0, 1, 2, 3, 0, 0, 0, methods.length); // one instance extending Object
  for (const [index] of methods.entries()) bytes.push(index + 4, 1, 0, index + 2);
  bytes.push(1, 0, 0, methods.length + 2); // class init, no traits, no scripts
  const bodies = [[0x47], [0x47], ...methods.map(([, , code]) => code)];
  for (const [index, code] of bodies.entries()) bytes.push(index, 3, 3, 0, 0, code.length, ...code, 0, 0);
  return Uint8Array.from(bytes);
}

it.each([false, true])('preserves Dictionary key identity and visits live entries with AVM2 opcodes (weakKeys=%s)', (weakKeys) => {
  const diagnostics = new DiagnosticsCollector();
  const compiled = transpileAvm2(makeDictionaryFixture(), diagnostics);
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  const { Dictionary, DictionaryOps } = new Function(`${SWFLIB_SOURCE}
    ${AVM2_RUNTIME_STUB}
    ${compiled}
    return { Dictionary: __swoof_swflib.builtins.Dictionary, DictionaryOps };
  `)();
  const ops = new DictionaryOps();
  const dictionary = new Dictionary(weakKeys);
  const removed = {};
  const kept = {};
  expect(ops.storeAndRead(dictionary, removed)).toBe(42);
  expect(ops.storeAndRead(dictionary, kept)).toBe(42);
  expect(ops.contains(dictionary, kept)).toBe(true);
  expect(ops.contains(dictionary, {})).toBe(false);
  expect(ops.remove(dictionary, removed)).toBe(true);
  expect(ops.remove(dictionary, removed)).toBe(true);
  expect(ops.contains(dictionary, removed)).toBe(false);
  expect(ops.firstName(dictionary)).toBe(kept);
  expect(ops.firstValue(dictionary)).toBe(42);
  dictionary.set(1, 'number');
  dictionary.set('1', 'string');
  dictionary.set(null, 'null');
  dictionary.set(undefined, 'undefined');
  expect(dictionary._getEntries()).toEqual([[kept, 42], [1, 'number'], ['1', 'string'], [null, 'null'], [undefined, 'undefined']]);
  dictionary.clear();
  expect(dictionary._getEntries()).toEqual([]);
});

it('allows collection of an enumerated weak key even when its value references it', () => {
  const runtimeUrl = new URL('../runtime/index.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { setImmediate } from 'node:timers/promises';
    import { SWFLIB_SOURCE } from ${JSON.stringify(runtimeUrl)};
    const { Dictionary, ByteArray } = new Function(SWFLIB_SOURCE + '\\nreturn __swoof_swflib.builtins;')();
    const weak = new Dictionary(true);
    const strong = new Dictionary();
    function addKey(dictionary, key) {
      dictionary.set(key, { key });
      assert.equal(dictionary._swoofNextIndex(0), 1);
      assert.equal(dictionary._swoofNextName(1), key);
      return new WeakRef(key);
    }
    const weakKey = addKey(weak, {});
    const strongKey = addKey(strong, {});
    weak.set(2, 'primitive');
    for (let attempt = 0; attempt < 30; attempt++) {
      await setImmediate();
      global.gc();
      if (weakKey.deref() === undefined) break;
    }
    assert.equal(weakKey.deref(), undefined);
    assert.ok(strongKey.deref());
    assert.deepEqual(weak._getEntries(), [[2, 'primitive']]);
    const bytes = new ByteArray();
    bytes.writeObject(weak);
    bytes.position = 0;
    assert.deepEqual(bytes.readObject()._getEntries(), [[2, 'primitive']]);
  `;
  const result = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10000 });
  expect(result.status, result.error?.message || result.stderr).toBe(0);
});
