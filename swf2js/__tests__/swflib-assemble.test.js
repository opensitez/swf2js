import { describe, expect, it } from 'vitest';
import { SWFLIB_BASE_SOURCE } from '../runtime/index.js';
import { assembleSwflibSource } from '../runtime/assemble-swooflib.js';

describe('swflib assembly', () => {
  it('bundles the player modules into one classic script', () => {
    const assembled = assembleSwflibSource();
    expect(assembled.trim()).toBe(SWFLIB_BASE_SOURCE);
    expect(assembled).toContain('__swoof_swflib');
    expect(assembled).not.toMatch(/^import /m);
  });

  it('installs the same player entry point', () => {
    const runtime = new Function(`${SWFLIB_BASE_SOURCE}\nreturn __swoof_swflib;`)();
    expect(runtime.version).toBe(2);
    expect(typeof runtime.builtins.MovieClip).toBe('function');
    expect(typeof runtime.builtins.ByteArray).toBe('function');
    expect(runtime.stage).toBeTruthy();
  });
});
