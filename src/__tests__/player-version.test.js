import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

describe('Flash Player compatibility version', () => {
  it.each([
    [{ platform: 'MacIntel' }, 'MAC', 'Macintosh'],
    [{ userAgentData: { platform: 'Windows' } }, 'WIN', 'Windows'],
    [{ platform: 'Linux armv8l', userAgent: 'Mozilla/5.0 (Linux; Android 14)' }, 'AND', 'Android'],
    [{ platform: 'Linux x86_64' }, 'LNX', 'Linux'],
  ])('reports a Flash-format platform and manufacturer for %j', (navigator, platform, manufacturerOS) => {
    const runtime = runInNewContext(`${SWFLIB_SOURCE}\n__swoof_swflib;`, { navigator });
    const capabilities = runtime.packages.system.Capabilities;
    expect(capabilities.version).toBe(`${platform} 32,0,0,465`);
    expect(capabilities.manufacturer).toBe(`Adobe ${manufacturerOS}`);
    expect(runtime.builtins.System.capabilities).toBe(capabilities);
    expect(Object.getOwnPropertyDescriptor(capabilities, 'version').set).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(capabilities, 'manufacturer').set).toBeUndefined();
  });

  it('exposes the same version through AVM1 getVersion() and $version', () => {
    function pushString(value) {
      const bytes = [...new TextEncoder().encode(value), 0];
      return [0x96, bytes.length + 1, 0, 0, ...bytes];
    }
    const bytecode = Uint8Array.of(
      ...pushString('fromCall'),
      0x96, 5, 0, 7, 0, 0, 0, 0, // Push zero arguments
      ...pushString('getVersion'), 0x3d, 0x1d, // CallFunction, SetVariable
      ...pushString('fromVariable'), ...pushString('$version'), 0x1c, 0x1d, 0x00,
    );
    const js = transpileAvm1(bytecode, new DiagnosticsCollector());
    const result = runInNewContext(`${SWFLIB_SOURCE}
      (function () {
        ${AVM1_RUNTIME_STUB}
        const child = createMovieClip('child');
        child.parent = root;
        (function () { ${js} }).call(child);
        return [child.fromCall, child.fromVariable, root.$version];
      })();
    `, { navigator: { platform: 'MacIntel' } });
    expect(result).toEqual(Array(3).fill('MAC 32,0,0,465'));
  });
});
