import { describe, expect, it } from 'vitest';
import { transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function pushString(value) {
  const bytes = [...new TextEncoder().encode(value), 0];
  return [0x96, (bytes.length + 1) & 0xff, (bytes.length + 1) >> 8, 0, ...bytes];
}

function pushInteger(value) {
  return [0x96, 5, 0, 7, value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function pushUndefined() { return [0x96, 1, 0, 3]; }

function runTrace(bytecode, version) {
  const values = [];
  const js = transpileAvm1(new Uint8Array([...bytecode, 0x26, 0]), new DiagnosticsCollector());
  new Function('console', 'SWF_VERSION', js)({ log(value) { values.push(value); } }, version);
  return values;
}

describe('AVM1 multibyte string actions', () => {
  it('counts and extracts Unicode characters using one-based indices', () => {
    expect(runTrace([...pushString('A🦊B'), 0x31])).toEqual([3]);
    expect(runTrace([...pushUndefined(), 0x14])).toEqual(['undefined'.length]);
    expect(runTrace([...pushString('A🦊B'), ...pushInteger(2), ...pushInteger(1), 0x35], 5)).toEqual(['🦊']);
    expect(runTrace([...pushString('abc'), ...pushInteger(2), ...pushInteger(1), 0x15])).toEqual(['b']);
  });

  it.each([6, 7])('counts and extracts UTF-16 code units in SWF %i', version => {
    const text = pushString('A🦊B');
    expect(runTrace([...text, 0x31], version)).toEqual([4]);
    expect(runTrace([...text, ...pushInteger(2), ...pushInteger(1), 0x35], version)).toEqual(['\ud83e']);
    expect(runTrace([...text, ...pushInteger(3), ...pushInteger(1), 0x35], version)).toEqual(['\udd8a']);
    expect(runTrace([...text, ...pushInteger(2), ...pushInteger(2), 0x35], version)).toEqual(['🦊']);
  });

  it.each([5, 6, 7])('clips integer substring ranges in SWF %i', version => {
    const text = pushString('abc');
    for (const opcode of [0x15, 0x35]) {
      const extract = (index, count) =>
        runTrace([...text, ...pushInteger(index), ...pushInteger(count), opcode], version);
      expect(extract(0, 2)).toEqual(['ab']);
      expect(extract(-2, 1)).toEqual(['a']);
      expect(extract(2, -1)).toEqual(['bc']);
      expect(extract(2, 50)).toEqual(['bc']);
      expect(extract(2, 0)).toEqual(['']);
      expect(extract(4, -1)).toEqual(['']);
      expect(extract(50, 2)).toEqual(['']);
    }
  });

  it('returns an empty substring when index or count is not an integer', () => {
    const pushFloat = value => [0x96, 5, 0, 1, ...new Uint8Array(new Float32Array([value]).buffer)];
    expect(runTrace([...pushString('abc'), ...pushFloat(1.5), ...pushInteger(1), 0x35])).toEqual(['']);
  });

  it('converts multibyte characters to and from Unicode code points', () => {
    expect(runTrace([...pushString('🦊'), 0x36])).toEqual([0x1f98a]);
    expect(runTrace([...pushInteger(0x1f98a), 0x37])).toEqual(['🦊']);
  });
});
