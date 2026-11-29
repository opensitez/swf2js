import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';

describe('swflib ByteArray runtime class identity', () => {
  it('supports instanceof and AVM2 typed coercion through the Proxy', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\n${AVM2_RUNTIME_STUB}\nreturn {
      ByteArray: __swoof_swflib.builtins.ByteArray,
      coerce: _coerceType,
    };`)();
    const bytes = new runtime.ByteArray();
    bytes.writeUnsignedInt(0x12345678);

    expect(bytes instanceof runtime.ByteArray).toBe(true);
    expect(runtime.coerce(bytes, runtime.ByteArray, 'flash.utils.ByteArray')).toBe(bytes);
    expect(runtime.ByteArray(bytes)).toBe(bytes);
    expect(runtime.ByteArray(undefined)).toBeNull();
    expect(() => runtime.ByteArray({})).toThrow(TypeError);
    expect(bytes.length).toBe(4);
    bytes.position = 0;
    expect(bytes.readUnsignedInt()).toBe(0x12345678);
  });
});
