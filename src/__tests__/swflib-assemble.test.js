import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import { SWFLIB_BASE_SOURCE } from '../runtime/index.js';
import { SWFLIB_PARTS, assembleSwflibSource } from '../runtime/swflib/assemble.js';

const dir = dirname(fileURLToPath(import.meta.url));

describe('swflib assembly', () => {
  it('concatenates the slices in order into one player script', () => {
    const assembled = assembleSwflibSource();
    expect(assembled.trim()).toBe(SWFLIB_BASE_SOURCE);
    expect(assembled.startsWith('/**')).toBe(true);
    expect(assembled.trimEnd().endsWith('})(typeof globalThis !== \'undefined\' ? globalThis : (typeof window !== \'undefined\' ? window : this));')).toBe(true);

    let cursor = 0;
    for (const name of SWFLIB_PARTS) {
      const part = readFileSync(join(dir, '../runtime/swflib', name), 'utf8').replace(/\n$/, '');
      const at = assembled.indexOf(part, cursor);
      expect(at, name).toBeGreaterThanOrEqual(cursor);
      cursor = at + part.length;
    }
  });

  it('installs the same player entry point', () => {
    const runtime = new Function(`${SWFLIB_BASE_SOURCE}\nreturn __swoof_swflib;`)();
    expect(runtime.version).toBe(2);
    expect(typeof runtime.builtins.MovieClip).toBe('function');
    expect(typeof runtime.builtins.ByteArray).toBe('function');
    expect(runtime.stage).toBeTruthy();
  });
});
