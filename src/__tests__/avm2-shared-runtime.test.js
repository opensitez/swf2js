import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { AVM2_RUNTIME_BOOTSTRAP } from '../runtime/avm2-runtime.js';

describe('shared AVM2 runtime', () => {
  it('gives each movie its own definitions, script slots, initialization queue, and memory', () => {
    const hostGlobal = Object.create(globalThis);
    const hostRuntime = new Function('globalThis', `${SWFLIB_SOURCE}\nreturn globalThis.__swoof_swflib;`)(hostGlobal);
    const attachMovie = new Function('globalThis', '__swoof_swflib', `${AVM2_RUNTIME_BOOTSTRAP}
      return {
        _classes, _getDefinition, _getlexScoped, _registerGlobalSlot, _getGlobalSlot, _setGlobalSlot,
        _queueAvm2ClassInitializer, _runAvm2Initializers, _memRead, _memWrite
      };
    `);
    const parent = attachMovie(hostGlobal, hostRuntime);
    const childGlobal = Object.create(hostGlobal);
    const childRuntime = Object.create(hostRuntime);
    const { ApplicationDomain, ByteArray } = hostRuntime.builtins;
    const childDomain = new ApplicationDomain(ApplicationDomain.currentDomain);
    childRuntime.builtins = { ...hostRuntime.builtins, ApplicationDomain: { currentDomain: childDomain } };
    childRuntime.setAvm2DefinitionLookup = () => {};
    const child = attachMovie(childGlobal, childRuntime);
    class ParentType {}
    class ChildType {}
    parent._classes['shared.Name'] = ParentType;
    child._classes['shared.Name'] = ChildType;

    expect(parent._getlexScoped('shared.Name', null, [])).toBe(ParentType);
    expect(child._getlexScoped('shared.Name', null, [])).toBe(ChildType);
    expect(hostRuntime.builtins.ApplicationDomain.currentDomain.getDefinition('shared.Name')).toBe(ParentType);

    parent._registerGlobalSlot('abc', 0, 1, 'owner', 0);
    child._registerGlobalSlot('abc', 0, 1, 'owner', 0);
    parent._setGlobalSlot('abc', 0, 1, 'parent');
    child._queueAvm2ClassInitializer(() => child._setGlobalSlot('abc', 0, 1, 'child'));
    parent._runAvm2Initializers();
    expect(childGlobal).not.toHaveProperty('owner', 'child');
    child._runAvm2Initializers();
    expect(parent._getGlobalSlot('abc', 0, 1)).toBe('parent');
    expect(child._getGlobalSlot('abc', 0, 1)).toBe('child');

    for (const domain of [ApplicationDomain.currentDomain, childDomain]) {
      const memory = new ByteArray();
      memory.length = ApplicationDomain.MIN_DOMAIN_MEMORY_LENGTH;
      domain.domainMemory = memory;
    }
    parent._memWrite(0x3a, 0, 12);
    child._memWrite(0x3a, 0, 24);
    expect(parent._memRead(0x35, 0)).toBe(12);
    expect(child._memRead(0x35, 0)).toBe(24);
  });
});
