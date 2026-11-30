import { describe, expect, it } from 'vitest';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildStaticGetlexAbc() {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u30 = (v) => { let n = v >>> 0; while (n >= 0x80) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; } bytes.push(n); };
  const str = (s) => { const enc = new TextEncoder().encode(s); u30(enc.length); for (const b of enc) bytes.push(b); };
  const body = (methodIndex, code) => {
    u30(methodIndex); u30(2); u30(1); u30(0); u30(1); u30(code.length);
    for (const b of code) bytes.push(b);
    u30(0); u30(0);
  };
  u16(16); u16(46);
  u30(0); u30(0); u30(0);
  u30(6); str(''); str('SpilGamesServices'); str('Object'); str('_instance'); str('getInstance');
  u30(2); bytes.push(0x16); u30(1);
  u30(0);
  u30(5);
  bytes.push(0x07); u30(1); u30(2); // class
  bytes.push(0x07); u30(1); u30(3); // Object
  bytes.push(0x07); u30(1); u30(4); // _instance
  bytes.push(0x07); u30(1); u30(5); // getInstance
  u30(4); for (let i = 0; i < 4; i++) { u30(0); u30(0); u30(0); bytes.push(0); }
  u30(0); // metadata
  u30(1); // one class
  u30(1); u30(2); bytes.push(0); u30(0); u30(0); u30(0); // instance has no traits
  u30(1); u30(2); // class initializer and trait count
  u30(3); bytes.push(0); u30(1); u30(0); u30(0); // _instance slot 1
  u30(4); bytes.push(1); u30(1); u30(3); // getInstance method 3
  u30(1); u30(2); u30(0); // script init method 2, no traits
  u30(4); // method bodies
  body(0, [0x47]); body(1, [0x47]); body(2, [0x47]);
  body(3, [0x60, 3, 0x48]); // getlex _instance; returnvalue
  return new Uint8Array(bytes);
}

describe('AVM2 getlex', () => {
  it('reads static members from the active class receiver before global fallback', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildStaticGetlexAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    expect(js).toContain('_getlexScoped("_instance", this, [])');

    const previous = globalThis._instance;
    const fallback = { source: 'global' };
    const field = { source: 'class static' };
    globalThis._instance = fallback;
    try {
      const Class = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn SpilGamesServices;`)();
      expect(Class.getInstance()).toBeUndefined();
      Class._instance = field;
      expect(Class.getInstance()).toBe(field);
    } finally {
      if (previous === undefined) delete globalThis._instance;
      else globalThis._instance = previous;
    }
  });

  it('keeps the owning class when a declared static method is fetched as a callback', () => {
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildStaticGetlexAbc(), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    const { type, getlex } = new Function(`${AVM2_RUNTIME_STUB}
      ${js}
      return { type: SpilGamesServices, getlex: _getlexScoped };
    `)();
    const field = {};
    type._instance = field;
    const callback = getlex('getInstance', type, []);
    expect(callback).toBe(getlex('getInstance', type, []));
    expect(callback.call({ _instance: 'wrong receiver' })).toBe(field);
  });

  it('falls through an undefined script placeholder to the emitted class while preserving null', () => {
    const helpers = new Function(`${AVM2_RUNTIME_STUB}\nreturn { getlex: _getlexScoped, classes: _classes };`)();
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'API');
    class API {}
    try {
      helpers.classes.API = API;
      Object.defineProperty(globalThis, 'API', { value: undefined, writable: true, configurable: true });
      expect(helpers.getlex('API', globalThis, [])).toBe(API);
      globalThis.API = null;
      expect(helpers.getlex('API', globalThis, [])).toBeNull();
    } finally {
      delete helpers.classes.API;
      if (previous) Object.defineProperty(globalThis, 'API', previous);
      else delete globalThis.API;
    }
  });

  it('redirects a leftover flash package name to the swoof class', () => {
    const helpers = new Function(`
      function GlowFilter() {}
      var __swoof_swflib = { builtins: { GlowFilter }, packages: { filters: { GlowFilter } } };
      ${AVM2_RUNTIME_STUB}
      return { classes: _classes, getlex: _getlex, read: _avm2GetProperty, findProp: _findProp, pkg: _swoofPackage, GlowFilter };
    `)();
    const GlowFilter = helpers.GlowFilter;
    const missed = {};
    expect(helpers.classes['flash.filters.GlowFilter']).toBe(GlowFilter);
    expect(helpers.classes['swoof.filters.GlowFilter']).toBe(GlowFilter);
    expect(helpers.classes['flash.filters::GlowFilter']).toBe(GlowFilter);
    expect(helpers.getlex('flash.filters.GlowFilter')).toBe(GlowFilter);
    expect(helpers.findProp('flash.filters.GlowFilter', null, [], true, false)['flash.filters.GlowFilter']).toBe(GlowFilter);
    expect(helpers.read(missed, 'flash.filters.GlowFilter')).toBe(GlowFilter);
    expect(helpers.pkg(function () { return undefined; }, function () { return helpers.getlex('flash.filters.GlowFilter'); })).toBe(GlowFilter);
    expect(helpers.pkg(function () { throw new TypeError('missing'); }, function () { return GlowFilter; })).toBe(GlowFilter);
    expect(helpers.pkg(function () { return GlowFilter; }, function () { throw new Error('unused'); })).toBe(GlowFilter);
  });

  it('resolves qualified Flash built-ins through strict findprop before package getlex', () => {
    const helpers = new Function(`
      var EventDispatcher = function EventDispatcher() {};
      var Timer = function Timer() {};
      var MovieClip = function MovieClip() {};
      var __swoof_swflib = { builtins: { EventDispatcher, Timer, MovieClip }, packages: {
        flash: { events: { EventDispatcher }, utils: { Timer }, display: { MovieClip } }
      }};
      ${AVM2_RUNTIME_STUB}
      return { findProp: _findProp, getlex: _getlexScoped, classes: _classes };
    `)();

    expect(helpers.findProp('flash.events.EventDispatcher', null, [], true, false)).toBe(helpers.classes);
    expect(helpers.getlex('flash.events.EventDispatcher', globalThis, [])).toBe(helpers.classes.EventDispatcher);
    expect(helpers.findProp('flash.utils.Timer', null, [], true, false)).toBe(helpers.classes);
    expect(helpers.getlex('flash.utils.Timer', globalThis, [])).toBe(helpers.classes.Timer);
    expect(helpers.findProp('flash.display.MovieClip', null, [], true, false)).toBe(helpers.classes);
    expect(helpers.getlex('flash.display.MovieClip', globalThis, [])).toBe(helpers.classes.MovieClip);
  });

  it('resolves AVM2 namespace-set members by the namespace key actually present on the receiver', () => {
    const helpers = new Function(`${AVM2_RUNTIME_STUB}
      return { get: _avm2GetProperty, set: _avm2SetProperty, del: _avm2DeleteProperty };
    `)();
    const key = '__avm2ns_23_358_frame1';
    const fn = function () { return this.marker; };
    const object = Object.create({ [key]: fn });
    object.marker = 'receiver';
    const keys = ['__avm2ns_5_458_frame1', key];

    expect(helpers.get(object, 'frame1', keys)).toBe(fn);
    helpers.set(object, 'frame1', 'updated', keys);
    expect(object[key]).toBe('updated');
    expect(helpers.del(object, 'frame1', keys)).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(object, key)).toBe(false);
    expect(key in object).toBe(true); // inherited trait remains on the prototype
  });

  it('resolves callable methods past uninitialized namespace-set slots', () => {
    const helpers = new Function(`${AVM2_RUNTIME_STUB}
      return { getMethod: _avm2GetMethod };
    `)();
    const object = Object.create({ overrideTargetTransform() { return 'method'; } });
    object.__avm2ns_5_458_overrideTargetTransform = undefined;
    const method = helpers.getMethod(object, 'overrideTargetTransform', [
      '__avm2ns_5_458_overrideTargetTransform',
      'overrideTargetTransform',
    ]);

    expect(method).toBe(object.overrideTargetTransform);
    expect(method.call(object)).toBe('method');
  });
});
