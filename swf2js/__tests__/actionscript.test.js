import { describe, it, expect } from 'vitest';
import * as acorn from 'acorn';
import { readFileSync } from 'fs';
import { parse } from '../parser/swf-parser.js';
import { decode, decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { transpileAvm1, AVM1_RUNTIME_STUB } from '../transpiler/avm1/avm1-transpiler.js';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { buildPreloadAliases, materializePreloadAliases, DF2 } from '../transpiler/avm1/avm1-ir.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { encodeSoundStream } from '../emitter/asset-encoder.js';

/** Build a minimal ABC buffer with 1 class, 1 method body, and 1 script. */
function buildMinimalAbc(codeBytes, { superName = 'Sprite', localCount = 2, paramCount = 0, traitKind = 0, instanceFlags = 0 } = {}) {
  const bytes = [];
  const u16 = (v) => bytes.push(v & 0xFF, (v >> 8) & 0xFF);
  const u30 = (v) => {
    let n = v >>> 0;
    while (n >= 0x80) {
      bytes.push((n & 0x7F) | 0x80);
      n >>>= 7;
    }
    bytes.push(n);
  };
  const str = (s) => {
    const enc = new TextEncoder().encode(s);
    u30(enc.length);
    for (const b of enc) bytes.push(b);
  };

  u16(16); u16(46); // minor 16, major 46
  u30(0); // ints
  u30(0); // uints
  u30(0); // doubles

  // strings: 1="", 2="TestClass", 3=superName, 4="foo"
  u30(5);
  str('');
  str('TestClass');
  str(superName);
  str('foo');

  // namespaces: 1=PackageNamespace("")
  u30(2);
  bytes.push(0x16); u30(1);

  // nsSets
  u30(0);

  // multinames: 1=TestClass, 2=superName, 3=foo
  u30(4);
  bytes.push(0x07); u30(1); u30(2);
  bytes.push(0x07); u30(1); u30(3);
  bytes.push(0x07); u30(1); u30(4);

  // methods: 0=iinit, 1=cinit, 2=scriptInit
  u30(3);
  for (let m = 0; m < 3; m++) {
    u30(paramCount); u30(0); u30(0); bytes.push(0);
    for (let p = 0; p < paramCount; p++) u30(0);
  }

  // metadata
  u30(0);

  // classes: 1
  u30(1);
  // instance 0
  u30(1); // nameIndex TestClass
  u30(2); // superNameIndex
  bytes.push(instanceFlags); // flags
  u30(0); // ifaceCount
  u30(0); // iinit
  u30(1); // 1 slot trait
  u30(3); bytes.push(traitKind & 0x0F); u30(1); u30(0); u30(0);
  // class 0
  u30(1); // cinit
  u30(0); // traits

  // scripts: 1
  u30(1);
  u30(2); u30(0);

  // method bodies: 1 (for method 0)
  u30(1);
  u30(0); // methodIndex
  u30(4); // maxStack
  u30(localCount);
  u30(1); u30(3); // scopeDepth
  u30(codeBytes.length);
  for (const b of codeBytes) bytes.push(b);
  u30(0); // exceptions
  u30(0); // traits

  return new Uint8Array(bytes);
}

describe('AVM2 transpiler', () => {
  it('enforces const slot writes and sealed layout IDs while retaining dynamic and inherited slots', () => {
    const constructor = [0xD0, 0x24, 7, 0x6D, 1, 0x47]; // this; pushbyte 7; setslot 1; returnvoid
    const abcData = buildMinimalAbc(constructor, { superName: 'Object', traitKind: 6, instanceFlags: 1 });
    const js = transpileAvm2(abcData, new DiagnosticsCollector());
    const runtime = new Function(`${SWFLIB_SOURCE}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn { TestClass, _getSlot, _setSlot };`)();
    const value = new runtime.TestClass();
    expect(runtime._getSlot(value, 1)).toBe(7); // constructor initializer may set a const once
    expect(() => runtime._setSlot(value, 1, 8, false)).toThrow(/constant AVM2 slot/);
    expect(() => runtime._setSlot(value, 1, 9, true)).toThrow(/more than once/);
    expect(() => runtime._getSlot(value, 2)).toThrow(/Unknown AVM2 slot ID 2 on sealed/);
    expect(() => runtime._setSlot(value, 2, 10, false)).toThrow(/Unknown AVM2 slot ID 2 on sealed/);
    expect(() => runtime._getSlot(value, 0)).toThrow(/Invalid AVM2 slot ID 0/);

    // Child class metadata inherits slot and const identity from its parent.
    function Parent() {}
    Parent.__swoofDynamic = false;
    Parent.__avm2InstanceSlots = { 1: 'inheritedValue' };
    Parent.__avm2InstanceConstSlots = { 1: true };
    function Child() {}
    Child.prototype = Object.create(Parent.prototype);
    Child.prototype.constructor = Child;
    Child.__swoofDynamic = false;
    Child.__avm2InstanceSlots = Object.create(Parent.__avm2InstanceSlots);
    Child.__avm2InstanceConstSlots = Object.create(Parent.__avm2InstanceConstSlots);
    const child = new Child();
    child.inheritedValue = 3;
    expect(runtime._getSlot(child, 1)).toBe(3);
    expect(() => runtime._setSlot(child, 1, 4, false)).toThrow(/constant AVM2 slot/);
    expect(() => runtime._getSlot(child, 2)).toThrow(/Unknown AVM2 slot ID 2 on sealed/);

    const dynamicJs = transpileAvm2(buildMinimalAbc([0x47], { superName: 'Object' }), new DiagnosticsCollector());
    const dynamicRuntime = new Function(`${SWFLIB_SOURCE}\n${AVM2_RUNTIME_STUB}\n${dynamicJs}\nreturn { TestClass, _getSlot, _setSlot };`)();
    const dynamic = new dynamicRuntime.TestClass();
    expect(dynamicRuntime._getSlot(dynamic, 20)).toBeUndefined();
    dynamicRuntime._setSlot(dynamic, 20, 'fallback');
    expect(dynamicRuntime._getSlot(dynamic, 20)).toBe('fallback');
  });

  it('skips dead obfuscated bytes behind unconditional jump and opaque predicates', () => {
    // getlocal0; jump +5 over [newarray 202670078]; pushtrue; iftrue +4 over [newobject 999999]; returnvoid
    const code = [
      0xD0,
      0x10, 0x05, 0x00, 0x00,
      0x56, 0xFE, 0xFF, 0xFF, 0x0F, // dead obfuscated newarray with huge u30
      0x26,                         // pushtrue
      0x11, 0x04, 0x00, 0x00,       // opaque iftrue +4
      0x55, 0xFF, 0xFF, 0x3F,       // dead obfuscated newobject
      0x47,                         // returnvoid
    ];
    const abcData = buildMinimalAbc(code);
    const diag = new DiagnosticsCollector();
    const js = transpileAvm2(abcData, diag);

    expect(diag.errors()).toHaveLength(0);
    expect(diag.warnings()).toHaveLength(0);
    expect(js).toContain('class TestClass extends Sprite');
    const instance = new Function(`class Sprite {}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn new TestClass();`)();
    expect(Object.hasOwn(instance, 'foo')).toBe(true);
    expect(instance.foo).toBeUndefined();
    expect(() => acorn.parse(SWFLIB_SOURCE + '\n' + AVM2_RUNTIME_STUB + '\n' + js, { ecmaVersion: 2020 })).not.toThrow();
  });

  it('decodes pushshort as u30 and produces valid ES2020', () => {
    // pushshort 300 (u30: 0xAC 0x02), returnvalue
    const code = [0x25, 0xAC, 0x02, 0x48];
    const abcData = buildMinimalAbc(code, { superName: 'Object' });
    const diag = new DiagnosticsCollector();
    const js = transpileAvm2(abcData, diag);

    expect(diag.warnings()).toHaveLength(0);
    expect(js).toContain('return 300;');
    expect(() => acorn.parse(SWFLIB_SOURCE + '\n' + AVM2_RUNTIME_STUB + '\n' + js, { ecmaVersion: 2020 })).not.toThrow();
  });

  it('runs the common tail for a lookupswitch whose arms precede the dispatch', () => {
    const code = [
      0x10, 27, 0, 0,                       // 0: jump to the selector
      0xd0, 0x24, 10, 0x61, 3, 0x10, 30, 0, 0, // 4: case 0, foo = 10
      0xd0, 0x24, 20, 0x61, 3, 0x10, 21, 0, 0, // 13: case 1, foo = 20
      0xd0, 0x24, 30, 0x61, 3, 0x10, 12, 0, 0, // 22: default, foo = 30
      0xd1,                                 // 31: getlocal1
      0x1b, 0xf6, 0xff, 0xff, 1,
      0xe4, 0xff, 0xff, 0xed, 0xff, 0xff,   // 32: lookupswitch -> 22, 4, 13
      0xd0, 0xd0, 0x66, 3, 0x24, 5, 0xc5, 0x61, 3, 0x47, // 43: foo += 5
    ];
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm2(buildMinimalAbc(code, { superName: 'Object', localCount: 2, paramCount: 1 }), diagnostics);
    expect(diagnostics.errors()).toHaveLength(0);
    expect(diagnostics.warnings()).toHaveLength(0);
    const TestClass = new Function(`${AVM2_RUNTIME_STUB}\n${js}\nreturn TestClass;`)();
    expect([0, 1, 4].map(value => new TestClass(value).foo)).toEqual([15, 25, 35]);
  });

  it('uses a runtime stack dispatcher for inconsistent joins and preserves bounded loops', () => {
    // The true arm reaches PC 11 with an empty stack; the false arm has one
    // extra value. Both arms then write foo and enter a three-iteration loop.
    const code = [
      0xD1,                         // 0 getlocal1
      0x12, 0x04, 0x00, 0x00,       // 1 iffalse -> 9
      0x10, 0x02, 0x00, 0x00,       // 5 jump -> 11
      0x24, 99,                     // 9 pushbyte 99
      0xD0,                         // 11 getlocal0
      0x24, 42,                     // 12 pushbyte 42
      0x61, 0x03,                   // 14 setproperty foo
      0x29,                         // 16 pop (only consumes the extra false-arm value)
      0x24, 0, 0x63, 0x02,          // 17 pushbyte 0; setlocal2
      0x62, 0x02, 0x24, 3,          // 21 loop: getlocal2; pushbyte 3
      0x18, 0x09, 0x00, 0x00,       // 25 ifge -> 38
      0x62, 0x02, 0x91, 0x63, 0x02, // 29 getlocal2; increment; setlocal2
      0x10, 0xEF, 0xFF, 0xFF,       // 34 jump -> 21
      0xD0, 0x62, 0x02, 0x61, 0x03, // 38 getlocal0; getlocal2; setproperty foo
      0x47,                         // 43 returnvoid
    ];
    const abcData = buildMinimalAbc(code, { superName: 'Object', localCount: 3, paramCount: 1 });
    const diag = new DiagnosticsCollector();
    const js = transpileAvm2(abcData, diag);
    expect(diag.errors()).toHaveLength(0);
    expect(js).toContain('var _avm2Stack = [];');
    expect(js).toContain('_avm2Dispatch: while');
    expect(js).toContain('var _avm2CheckBudget = _createAvm2ExecutionBudget();');
    expect(() => acorn.parse(SWFLIB_SOURCE + '\n' + AVM2_RUNTIME_STUB + '\n' + js, { ecmaVersion: 2020 })).not.toThrow();

    const priorSetDomainMemory = globalThis.__swoof_setDomainMemory;
    const priorGetDefinitionByName = globalThis.getDefinitionByName;
    try {
      const TestClass = new Function(`${SWFLIB_SOURCE}\n${AVM2_RUNTIME_STUB}\n${js}\nreturn TestClass;`)();
      expect(new TestClass(true).foo).toBe(3);
      expect(new TestClass(false).foo).toBe(3);
    } finally {
      if (priorSetDomainMemory === undefined) delete globalThis.__swoof_setDomainMemory;
      else globalThis.__swoof_setDomainMemory = priorSetDomainMemory;
      if (priorGetDefinitionByName === undefined) delete globalThis.getDefinitionByName;
      else globalThis.getDefinitionByName = priorGetDefinitionByName;
    }
  });

  it('transpiles raze-2.swf AVM2 without timeout and produces valid ES2020', async () => {
    const bytes = new Uint8Array(readFileSync('archive/Swf/raze-2.swf'));
    const diag = new DiagnosticsCollector();
    const { doc } = await parse(bytes, diag);
    const { tags } = decode(doc, diag);
    const result = transpileActionScript(tags, diag);

    expect(diag.errors()).toHaveLength(0);
    expect(result.avm2Blocks.length).toBe(2);
    expect(() => acorn.parse(result.fullJs, { ecmaVersion: 2020 })).not.toThrow();
  });
});

describe('AVM1 transpiler', () => {
  it('paints MovieClip drawing commands from createEmptyMovieClip', () => {
    const displayList = Object.create(null);
    const run = new Function('displayList', `${SWFLIB_SOURCE}\n${AVM1_RUNTIME_STUB}\n` +
      `var clip = root.createEmptyMovieClip('overlay', 10);\n` +
      `clip.beginFill(0xff0000, 50);\n` +
      `clip.lineStyle(2, 0x0000ff);\n` +
      `clip.moveTo(1, 2); clip.lineTo(10, 2); clip.curveTo(12, 8, 4, 10); clip.endFill();\n` +
      `return displayList[10];`);
    const entry = run(displayList);
    expect(entry.name).toBe('overlay');
    expect(entry._dynamicDraws).toHaveLength(1);
    expect(entry._dynamicDraws[0].fill).toBe('rgba(255,0,0,0.5)');
    expect(entry._dynamicDraws[0].stroke.color).toBe('rgba(0,0,255,1)');
    expect(entry._dynamicDraws[0].path).toEqual([
      ['M', 1, 2], ['L', 10, 2], ['Q', 12, 8, 4, 10], ['Z']
    ]);
  });

  it('supports StoreRegister, Increment, Decrement, Jump, and valid ES2020 output', () => {
    // Push 41; StoreRegister 1; Increment; Pop; Jump +0; End
    const bytecode = new Uint8Array([
      0x96, 0x05, 0x00, 0x07, 41, 0, 0, 0, // Push int 41
      0x87, 0x01, 0x00, 0x01,              // StoreRegister 1
      0x50,                                // Increment
      0x17,                                // Pop
      0x99, 0x02, 0x00, 0x00, 0x00,        // Jump +0
      0x00,                                // End
    ]);
    const diag = new DiagnosticsCollector();
    const js = transpileAvm1(bytecode, diag);

    expect(diag.warnings()).toHaveLength(0);
    expect(js).toContain('_registers[1] = 41;');
    expect(js).toContain('(41 + 1);');
    const wrapped = `${SWFLIB_SOURCE}\n${AVM1_RUNTIME_STUB}\nrunClipScript(root, function () {\n${js}\n});`;
    expect(() => acorn.parse(wrapped, { ecmaVersion: 2020 })).not.toThrow();
  });

  it('emits this.x for GetVariable/SetVariable string literals', () => {
    // Push "timer" + int 0; SetVariable; Push "timer"; GetVariable; Pop; End
    const bytecode = new Uint8Array([
      0x96, 0x0c, 0x00, // Push length 12
      0x00, 0x74, 0x69, 0x6d, 0x65, 0x72, 0x00, // string "timer"
      0x07, 0x00, 0x00, 0x00, 0x00,             // int 0
      0x1D,                                      // SetVariable
      0x96, 0x07, 0x00, // Push length 7
      0x00, 0x74, 0x69, 0x6d, 0x65, 0x72, 0x00, // string "timer"
      0x1C,                                      // GetVariable
      0x17,                                      // Pop
      0x00,
    ]);
    const js = transpileAvm1(bytecode, new DiagnosticsCollector());
    expect(js).toContain('this.timer = 0;');
    expect(js).toMatch(/this\.timer/);
    expect(js).not.toContain('_setScope');
    expect(js).not.toContain('_scope(');
  });

  it('maps DefineFunction2 flags with Adobe MSB bitfields (0x6a → root only)', () => {
    const aliases = buildPreloadAliases(0x6a);
    expect(aliases.get(1)).toBe('root');
    expect([...aliases.values()]).not.toContain('arguments');
    expect(buildPreloadAliases(DF2.PRELOAD_THIS | DF2.PRELOAD_ROOT).get(1)).toBe('this');
    expect(buildPreloadAliases(DF2.PRELOAD_THIS | DF2.PRELOAD_ROOT).get(2)).toBe('root');
  });

  it('materializes preload parent as assignable local (no invalid LHS)', () => {
    const { aliases, preamble } = materializePreloadAliases(DF2.PRELOAD_PARENT);
    expect(preamble[0]).toMatch(/^var _r1 = \(this\.parent \|\| root\);$/);
    expect(aliases.get(1)).toBe('_r1');
    // StoreRegister-style assign must be valid
    expect(() => acorn.parse(`function f(){ ${preamble.join('\n')} ${aliases.get(1)} = 0; }`, { ecmaVersion: 2020 })).not.toThrow();
  });

  it('preloads arguments with callee for mx.utils.Delegate-style bindings', () => {
    expect(buildPreloadAliases(DF2.PRELOAD_ARGUMENTS).get(1))
      .toBe('_avm1PreloadArguments(arguments, _avm1Function)');
    // PreloadThis then arguments → regs 1, 2
    expect(buildPreloadAliases(DF2.PRELOAD_THIS | DF2.PRELOAD_ARGUMENTS).get(2))
      .toBe('_avm1PreloadArguments(arguments, _avm1Function)');

    // DefineFunction2 anon, 0 params, regCount=2, flags=PreloadArguments (0x04)
    // body: Push register 1; GetMember "callee"; Return
    const body = [
      0x96, 0x02, 0x00, 0x04, 0x01, // Push register 1
      0x96, 0x08, 0x00, 0x00, 0x63, 0x61, 0x6c, 0x6c, 0x65, 0x65, 0x00, // Push "callee"
      0x4E, // GetMember
      0x3E, // Return
    ];
    const header = [
      0x00, 0x00, 0x00, 0x02, 0x04, 0x00,
      body.length & 0xff, (body.length >> 8) & 0xff,
    ];
    const bytecode = new Uint8Array([
      0x96, 0x03, 0x00, 0x00, 0x66, 0x00, // Push "f"
      0x8E, header.length & 0xff, (header.length >> 8) & 0xff,
      ...header,
      ...body,
      0x1D, // SetVariable
      0x00,
    ]);
    const js = transpileAvm1(bytecode, new DiagnosticsCollector());
    expect(js).toContain('_avm1PreloadArguments(arguments, _avm1Function)');
    expect(js).toContain('var _avm1Function =');
    expect(js).not.toContain('Array.prototype.slice.call(arguments)');
  });

  it('nests DefineFunction2 body inside the function (not in parent)', () => {
    // Push "f";
    // DefineFunction2 anon, 0 params, regCount=2, flags=PreloadThis (0x01),
    //   body: Push int 99; Return
    // SetVariable; End
    const body = [
      0x96, 0x05, 0x00, 0x07, 99, 0, 0, 0, // Push int 99
      0x3E,                                 // Return
    ];
    const header = [
      0x00,             // empty name
      0x00, 0x00,       // 0 params
      0x02,             // registerCount
      0x01, 0x00,       // flags: PreloadThis
      body.length & 0xff, (body.length >> 8) & 0xff,
    ];
    const bytecode = new Uint8Array([
      0x96, 0x03, 0x00, 0x00, 0x66, 0x00, // Push "f"
      0x8E, header.length & 0xff, (header.length >> 8) & 0xff,
      ...header,
      ...body,
      0x1D, // SetVariable
      0x00,
    ]);
    const js = transpileAvm1(bytecode, new DiagnosticsCollector());
    expect(js).toContain('this.f = ');
    expect(js).toContain('return 99;');
    const fnIdx = js.indexOf('function');
    const retIdx = js.indexOf('return 99;');
    expect(fnIdx).toBeGreaterThanOrEqual(0);
    expect(retIdx).toBeGreaterThan(fnIdx);
    expect(js).not.toMatch(/_registers\[1\]\s*=\s*arguments/);
    expect(js).not.toContain('_this.');
  });

  it('transpiles age-of-war.swf AVM1 scripts cleanly with idiomatic this', async () => {
    const bytes = new Uint8Array(readFileSync('archive/Swf/age-of-war.swf'));
    const diag = new DiagnosticsCollector();
    const { doc } = await parse(bytes, diag);
    const { tags } = decode(doc, diag);
    const result = transpileActionScript(tags, diag);

    expect(diag.errors()).toHaveLength(0);
    expect(result.avm1Scripts.length).toBeGreaterThan(0);
    expect(() => acorn.parse(result.fullJs, { ecmaVersion: 2020 })).not.toThrow();

    const sample = result.avm1Scripts.find(s => s.jsSource.includes('onEnterFrame'));
    expect(sample).toBeTruthy();
    expect(sample.jsSource).toContain('this.onEnterFrame');
    // Preload root is materialized as _r1 = root and display names reach the member helpers.
    expect(sample.jsSource).toMatch(/PAUSED/);
    expect(sample.jsSource).toMatch(/var _r\d+ = root/);
    expect(sample.jsSource).not.toContain('arguments.PAUSED');
    expect(sample.jsSource).not.toContain('(this.parent || root) =');
    expect(sample.jsSource).not.toContain('(this._parent || _root) =');
    expect(sample.jsSource).not.toContain('_setScope(');
    expect(sample.jsSource).not.toContain('_this.');
    expect(sample.jsSource).not.toContain('._x');
    expect(sample.jsSource).not.toContain('_root');
    expect(sample.jsSource).not.toMatch(/this\.KillMe\s*\(/);
    expect(sample.jsSource).toMatch(/\/\* sprite_\d+:/);
    expect(sample.jsSource).toContain('"_yscale"');
    expect(sample.jsSource).toContain('"_visible"');
    expect(sample.jsSource).toMatch(/_setMember(?:\.call\(this, |\()_avm1GetVariable\(_avm1Locals, "hb", this, this\), /);
    expect(sample.jsSource).toMatch(/_setMember(?:\.call\(this, |\()_avm1GetVariable\(_avm1Locals, "e\d+", this, this\), /);
  });
});

describe('swflib Vector3D math', () => {
  it('implements AS3 vector arithmetic, projection, comparison, and 3D measures', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Vector3D } = runtime.builtins;
    const a = new Vector3D(1, 2, 3, 7);
    const b = new Vector3D(4, 6, 3, 9);

    expect(a.add(b)).toMatchObject({ x: 5, y: 8, z: 6, w: 0 });
    expect(a.subtract(b)).toMatchObject({ x: -3, y: -4, z: 0, w: 0 });
    expect(a).toMatchObject({ x: 1, y: 2, z: 3, w: 7 });
    expect(a.dotProduct(b)).toBe(25);
    expect(a.crossProduct(b)).toMatchObject({ x: -12, y: 9, z: -2, w: 0 });
    expect(Vector3D.distance(new Vector3D(0, 0, 0), new Vector3D(2, 3, 6))).toBe(7);
    expect(Vector3D.angleBetween(Vector3D.X_AXIS, Vector3D.Y_AXIS)).toBeCloseTo(Math.PI / 2);
    expect(Vector3D.angleBetween(Vector3D.X_AXIS, Vector3D.X_AXIS)).toBeCloseTo(0);

    const normalized = new Vector3D(3, 4, 0, 5);
    expect(normalized.normalize()).toBe(5);
    expect(normalized).toMatchObject({ x: 0.6, y: 0.8, z: 0, w: 5 });
    normalized.scaleBy(2);
    expect(normalized).toMatchObject({ x: 1.2, y: 1.6, z: 0, w: 5 });
    normalized.project();
    expect(normalized).toMatchObject({ x: 0.24, y: 0.32, z: 0, w: 5 });

    const copy = new Vector3D();
    copy.copyFrom(a);
    expect(copy.equals(a, true)).toBe(true);
    copy.negate();
    expect(copy.nearEquals(new Vector3D(-1, -2, -3, 7), 1e-9, true)).toBe(true);
  });
});

describe('swflib display controls', () => {
  it('composes Matrix3D transforms in AS3 append/prepend order', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Matrix3D, Vector3D } = runtime.builtins;
    const appended = new Matrix3D();
    appended.appendScale(2, 3, 4).appendTranslation(10, 20, 30);
    const a = appended.transformVector(new Vector3D(1, 1, 1, 1));
    expect([a.x, a.y, a.z, a.w]).toEqual([12, 23, 34, 1]);
    const prepended = new Matrix3D();
    prepended.prependTranslation(10, 20, 30).appendScale(2, 3, 4);
    const b = prepended.transformVector(new Vector3D(0, 0, 0, 1));
    expect([b.x, b.y, b.z]).toEqual([20, 60, 120]);
    const rotated = new Matrix3D().appendRotation(90, Vector3D.Z_AXIS);
    const c = rotated.transformVector(new Vector3D(1, 0, 0, 1));
    expect(c.x).toBeCloseTo(0);
    expect(c.y).toBeCloseTo(1);
    const pivoted = new Matrix3D().appendRotation(90, Vector3D.Z_AXIS, new Vector3D(1, 0, 0));
    const pivotResult = pivoted.transformVector(new Vector3D(1, 0, 0, 1));
    expect(pivotResult.x).toBeCloseTo(1);
    expect(pivotResult.y).toBeCloseTo(0);
    expect(rotated.position).toMatchObject({ x: 0, y: 0, z: 0 });
    rotated.position = new Vector3D(5, 6, 7);
    expect(rotated.position).toMatchObject({ x: 5, y: 6, z: 7 });
  });

  it('computes Matrix3D determinants and inverts composed transforms safely', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Matrix3D, Vector3D } = runtime.builtins;
    const identity = new Matrix3D();
    expect(identity.determinant).toBe(1);
    expect(identity.invert()).toBe(true);

    const matrix = new Matrix3D().appendRotation(37, Vector3D.Y_AXIS).appendTranslation(12, -8, 21);
    expect(matrix.determinant).toBeCloseTo(1);
    const original = matrix.clone();
    const inverse = matrix.clone();
    expect(inverse.invert()).toBe(true);
    const product = original.clone().append(inverse);
    product.rawData.forEach((value, i) => expect(value).toBeCloseTo(identity.rawData[i], 9));
    const point = new Vector3D(3, -2, 9, 1);
    const roundTrip = inverse.transformVector(original.transformVector(point));
    expect(roundTrip.x).toBeCloseTo(point.x);
    expect(roundTrip.y).toBeCloseTo(point.y);
    expect(roundTrip.z).toBeCloseTo(point.z);

    const singular = new Matrix3D().appendScale(2, 0, 3).appendTranslation(1, 2, 3);
    const before = singular.rawData.slice();
    expect(singular.determinant).toBe(0);
    expect(singular.invert()).toBe(false);
    expect(singular.rawData).toEqual(before);
  });

  it('transposes column-major Matrix3D data and transforms batches of xyz vectors', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Matrix3D, Vector3D } = runtime.builtins;
    const matrix = new Matrix3D(Array.from({ length: 16 }, (_, i) => i + 1));
    matrix.transpose();
    expect(matrix.rawData).toEqual([1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15, 4, 8, 12, 16]);

    const transform = new Matrix3D([
      2, 0, 0, 0,
      0, 3, 0, 0,
      0, 0, 4, 0,
      10, -5, 7, 1,
    ]);
    const input = [1, 2, 3, -4, 0.5, 2];
    const output = [];
    expect(transform.transformVectors(input, output)).toBeUndefined();
    expect(output).toEqual([12, 1, 19, 2, -3.5, 15]);
    for (let i = 0; i < input.length; i += 3) {
      const single = transform.transformVector(new Vector3D(input[i], input[i + 1], input[i + 2]));
      expect(output[i]).toBeCloseTo(single.x);
      expect(output[i + 1]).toBeCloseTo(single.y);
      expect(output[i + 2]).toBeCloseTo(single.z);
    }
  });

  it('decomposes and recomposes affine Matrix3D translation, Euler rotation, and scale', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Matrix3D, Vector3D } = runtime.builtins;
    const source = new Matrix3D();
    expect(source.recompose([
      new Vector3D(11, -4, 20),
      new Vector3D(25, -35, 70),
      new Vector3D(2, 3, 4),
    ])).toBe(true);
    const components = source.decompose();
    expect(components).toHaveLength(3);
    const result = new Matrix3D();
    expect(result.recompose(components)).toBe(true);
    result.rawData.forEach((value, i) => expect(value).toBeCloseTo(source.rawData[i], 8));
    for (const style of ['quaternion', 'axisAngle']) {
      const oriented = source.decompose(style);
      expect(oriented).toHaveLength(3);
      const roundTrip = new Matrix3D();
      expect(roundTrip.recompose(oriented, style)).toBe(true);
      roundTrip.rawData.forEach((value, i) => expect(value).toBeCloseTo(source.rawData[i], 7));
    }
    const identity = new Matrix3D();
    const zeroAxis = identity.decompose('axisAngle');
    expect(zeroAxis[1].w).toBeCloseTo(0);
    expect(zeroAxis[1].z).toBeCloseTo(1);
    const zeroAxisMatrix = new Matrix3D();
    zeroAxisMatrix.recompose([zeroAxis[0], new Vector3D(0, 0, 0, Math.PI), zeroAxis[2]], 'axisAngle');
    zeroAxisMatrix.rawData.forEach((value, i) => expect(value).toBeCloseTo(identity.rawData[i], 8));
    const gimbal = new Matrix3D();
    gimbal.recompose([new Vector3D(), new Vector3D(35, 90, -70), new Vector3D(1, 1, 1)]);
    for (const style of ['quaternion', 'axisAngle']) {
      const parts = gimbal.decompose(style), roundTrip = new Matrix3D();
      expect(roundTrip.recompose(parts, style)).toBe(true);
      roundTrip.rawData.forEach((value, i) => expect(value).toBeCloseTo(gimbal.rawData[i], 7));
    }
    const sheared = source.clone();
    sheared.rawData[4] += 0.2;
    expect(sheared.decompose()).toBeNull();
  });

  it('interpolates Matrix3D translation and rotation and normalizes scale', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Matrix3D, Vector3D } = runtime.builtins;
    const make = (translation, rotation, scale) => {
      const matrix = new Matrix3D();
      matrix.recompose([new Vector3D(...translation), new Vector3D(...rotation), new Vector3D(...scale)]);
      return matrix;
    };
    const from = make([0, 2, 4], [0, 0, 0], [1, 2, 3]);
    const to = make([10, 6, 8], [0, 0, 0], [3, 4, 5]);
    const fromBefore = from.rawData.slice(), toBefore = to.rawData.slice();
    const middle = Matrix3D.interpolate(from, to, 0.5);
    expect(middle).not.toBe(from);
    expect(middle.position).toMatchObject({ x: 5, y: 4, z: 6 });
    const parts = middle.decompose();
    expect(parts[1].z).toBeCloseTo(0);
    expect(parts[2]).toMatchObject({ x: 1, y: 1, z: 1 });
    expect(from.rawData).toEqual(fromBefore);
    expect(to.rawData).toEqual(toBefore);

    const receiver = from.clone();
    expect(receiver.interpolateTo(to, 0.5)).toBeUndefined();
    receiver.rawData.forEach((value, i) => expect(value).toBeCloseTo(middle.rawData[i], 9));

    const halfTurn = Matrix3D.interpolate(
      make([0, 0, 0], [0, 0, 170], [1, 1, 1]),
      make([0, 0, 0], [0, 0, -170], [1, 1, 1]), 0.5);
    const turned = halfTurn.transformVector(new Vector3D(1, 0, 0));
    expect(turned.x).toBeCloseTo(-1);
    expect(turned.y).toBeCloseTo(0);

    const shortest = Matrix3D.interpolate(
      make([0, 0, 0], [100, 0, 0], [1, 1, 1]),
      make([0, 0, 0], [-100, 0, 0], [1, 1, 1]), 0.5);
    expect(shortest.transformVector(Vector3D.Y_AXIS).y).toBeCloseTo(-1);

    const mixedAxis = Matrix3D.interpolate(
      make([0, 0, 0], [90, 0, 0], [1, 1, 1]),
      make([0, 0, 0], [0, 90, 0], [1, 1, 1]), 0.5);
    const projected = mixedAxis.transformVector(Vector3D.Z_AXIS);
    expect(projected.x).toBeCloseTo(2 / 3);
    expect(projected.y).toBeCloseTo(-2 / 3);
    expect(projected.z).toBeCloseTo(1 / 3);

    const scaledRotation = Matrix3D.interpolate(
      new Matrix3D().appendScale(2, 2, 2),
      new Matrix3D().appendScale(4, 4, 4).appendRotation(90, Vector3D.Z_AXIS), 0.5);
    // Flash Player 32's trace rounds these values to six decimal places.
    const scaledPoint = scaledRotation.transformVector(Vector3D.X_AXIS);
    expect(scaledPoint.x).toBeCloseTo(0.529999, 6);
    expect(scaledPoint.y).toBeCloseTo(0.847998, 6);

    const sheared = from.clone();
    sheared.rawData[4] += 0.25;
    const unchanged = sheared.rawData.slice();
    expect(sheared.interpolateTo(to, 0.5)).toBeUndefined();
    expect(sheared.rawData).toEqual(unchanged);
    expect(Matrix3D.interpolate(sheared, to, 0.5).rawData).toEqual(unchanged);
    const singular = new Matrix3D().appendScale(1, 0, 1);
    expect(Matrix3D.interpolate(from, singular, 0.5).rawData).toEqual(fromBefore);
    expect(Matrix3D.interpolate(from, to, Infinity).rawData).toEqual(fromBefore);
    expect(() => Matrix3D.interpolate(null, to, 0.5)).toThrow(/2007.*fromMat/);
    expect(() => receiver.interpolateTo(null, 0.5)).toThrow(/2007.*toMat/);
  });

  it('round-trips attached Transform matrices and preserves their basis when moved', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const display = new runtime.builtins.DisplayObject();
    display.x = 12; display.y = -4; display.scaleX = 2; display.scaleY = 3; display.rotation = 90;
    const live = display.transform.matrix;
    expect(live.tx).toBe(12);
    expect(live.ty).toBe(-4);
    expect(live.a).toBeCloseTo(0);
    expect(live.b).toBeCloseTo(2);
    expect(live.c).toBeCloseTo(-3);
    expect(live.d).toBeCloseTo(0);
    display.x = 19;
    expect(display.transform.matrix.tx).toBe(19);

    const explicit = new runtime.builtins.Matrix(2, 0.5, 1.5, 3, 70, 80);
    display.transform.matrix = explicit;
    expect(display.x).toBe(70);
    expect(display.y).toBe(80);
    display.x = 4;
    const calls = [];
    const ctx = {
      canvas: { width: 100, height: 100 }, globalAlpha: 1,
      save() {}, restore() {}, transform(...args) { calls.push(args); },
    };
    runtime.renderDisplayTree(ctx, display);
    expect(calls).toEqual([[2, 0.5, 1.5, 3, 4, 80]]);
    expect(display.transform.matrix).toBe(explicit);
  });

  it('retains skew through scale, reflection, and rotation of an attached transform', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Matrix, Point, Sprite } = runtime.builtins;
    const parent = new Sprite();
    parent.x = 10;
    const display = parent.addChild(new Sprite());
    display.transform.matrix = new Matrix(2, 0, 3, 4, 5, 6);
    expect(display.scaleY).toBe(5);

    display.scaleX = -4;
    const matrix = display.transform.matrix;
    expect([matrix.a, matrix.c, matrix.d]).toEqual([-4, 3, 4]);
    display.scaleY = 0;
    expect(display.transform.matrix.d).toBe(0);
    display.scaleY = 10;
    expect(display.transform.matrix.c).toBeCloseTo(6);
    expect(matrix.d).toBeCloseTo(8);

    display.rotation = 90;
    expect(display.transform.matrix.b).toBeCloseTo(-4);
    expect(matrix.a).toBeCloseTo(0);
    expect(matrix.c).toBeCloseTo(-8);
    expect(matrix.d).toBeCloseTo(6);
    matrix.tx = 11;
    expect(display.x).toBe(11);
    expect(display.scaleX).toBe(-4);
    const world = display.localToGlobal(new Point(2, 1));
    expect(world.x).toBeCloseTo(13);
    expect(world.y).toBeCloseTo(4);
    const local = display.globalToLocal(world);
    expect(local.x).toBeCloseTo(2);
    expect(local.y).toBeCloseTo(1);
  });

  it('uses either a 2D matrix or an explicit Matrix3D on the same transform', () => {
    const { builtins } = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Matrix, Matrix3D, Point, Sprite } = builtins;
    const display = new Sprite();
    const affine = new Matrix(1, 0, 0.5, 1, 10, 20);
    display.transform.matrix = affine;
    expect(display.transform.matrix3D).toBeNull();

    const projected = new Matrix3D();
    display.transform.matrix3D = projected;
    expect(display.transform.matrix).toBeNull();
    expect(display.transform.matrix3D).toBe(projected);

    display.transform.matrix = affine;
    expect(display.transform.matrix3D).toBeNull();
    expect(display.localToGlobal(new Point(2, 4))).toEqual(new Point(14, 24));
  });

  it('combines a display matrix with its ancestors and the canvas viewport', () => {
    const canvas = {
      width: 100, height: 50,
      style: {}, addEventListener() {},
      getBoundingClientRect: () => ({ left: 3, top: 7, width: 50, height: 100 }),
    };
    const { builtins, stage } = new Function('document', `${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)({
      getElementById: id => id === 'stage' ? canvas : null,
    });
    const { Matrix, Point, Sprite, StageQuality } = builtins;
    stage.x = 100;
    const parent = stage.addChild(new Sprite());
    parent.scaleX = 2;
    parent.y = 10;
    const display = parent.addChild(new Sprite());
    display.transform.matrix = new Matrix(2, 0, 1, 3, 4, 5);
    const combined = display.transform.concatenatedMatrix;
    expect(combined.transformPoint(new Point(1, 2))).toEqual(new Point(11, 49));
    combined.tx = 999;
    expect(display.x).toBe(4);

    stage.removeChild(parent);
    stage.quality = StageQuality.MEDIUM;
    const detached = display.transform.concatenatedMatrix;
    expect([detached.a, detached.b, detached.c, detached.d, detached.tx, detached.ty]).toEqual([20, 0, 1, 30, 4, 5]);
  });

  it('reports Transform.pixelBounds in stage coordinates for a display subtree', () => {
    const { builtins, stage } = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Rectangle, Shape, Sprite } = builtins;
    const root = stage.addChild(new Sprite());
    root.x = 10;
    root.y = -3;
    root.scaleX = 2;
    const shape = root.addChild(new Shape());
    shape.x = 5;
    shape.y = 2;
    shape.graphics.beginFill(0);
    shape.graphics.drawRect(-2, 1, 3, 4);
    const other = root.addChild(new Shape());
    other.x = -4;
    other.y = 10;
    other.graphics.beginFill(0);
    other.graphics.drawRect(0, 0, 2, 2);

    expect(shape.transform.pixelBounds).toEqual(new Rectangle(16, 0, 6, 4));
    expect(root.transform.pixelBounds).toEqual(new Rectangle(2, 0, 20, 9));
    root.removeChild(other);
    expect(root.transform.pixelBounds).toEqual(shape.transform.pixelBounds);
  });

  it('changes RGB offsets through ColorTransform.color without changing alpha', () => {
    const { builtins } = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { ColorTransform, Sprite } = builtins;
    const display = new Sprite();
    display.transform.colorTransform = new ColorTransform(1, 1, 1, 0.4, 1, 2, 3, 25);
    const tint = display.transform.colorTransform;
    tint.color = 0xaa123456;
    display.transform.colorTransform = tint;
    expect(tint.color).toBe(0x123456);
    expect([tint.redOffset, tint.greenOffset, tint.blueOffset]).toEqual([0x12, 0x34, 0x56]);
    expect([tint.redMultiplier, tint.greenMultiplier, tint.blueMultiplier]).toEqual([0, 0, 0]);
    expect([tint.alphaMultiplier, tint.alphaOffset]).toEqual([0.4, 25]);
  });

  it('shares local alpha with colorTransform and composes color from child to parent', () => {
    const { builtins } = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { ColorTransform, Sprite } = builtins;
    const root = new Sprite();
    const parentColor = new ColorTransform(0.5, 1, 0.75, 0.75, 10, -5, 20, 8);
    root.transform.colorTransform = parentColor;
    const child = root.addChild(new Sprite());
    child.transform.colorTransform = new ColorTransform(0.25, 0.5, 1, 0.5, 40, 20, 4, 16);
    expect(child.alpha).toBe(0.5);
    root.alpha = 0.5;
    expect(root.transform.colorTransform.alphaMultiplier).toBe(0.5);
    expect(parentColor.alphaMultiplier).toBe(0.75);

    const combined = child.transform.concatenatedColorTransform;
    expect(combined).toEqual(new ColorTransform(0.125, 0.5, 0.75, 0.25, 30, 15, 23, 16));
    combined.alphaMultiplier = 0;
    expect(child.alpha).toBe(0.5);
    root.removeChild(child);
    expect(child.transform.concatenatedColorTransform).toEqual(child.transform.colorTransform);
  });

  it('updates the shared AVM1 clip tint through legacy Color objects', () => {
    const { builtins } = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const target = {};
    const writer = new builtins.As2Color(target);
    const reader = new builtins.As2Color(target);
    writer.setTransform({ ra: 50, rb: 11, aa: 75, ab: 9 });
    expect(reader.getTransform()).toEqual({ ra: 50, rb: 11, ga: 100, gb: 0, ba: 100, bb: 0, aa: 75, ab: 9 });
    writer.setRGB(0x0066ff);
    expect(reader.getRGB()).toBe(0x0066ff);
    expect(reader.getTransform()).toEqual({ ra: 0, rb: 0, ga: 0, gb: 102, ba: 0, bb: 255, aa: 75, ab: 9 });
    expect(target._swoofAvm1ColorTransform).toBe(target.colorTransform);
  });

  it('projects Matrix3D transforms through the active perspective projection', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { builtins, stage } = runtime;
    stage.stageWidth = 800;
    stage.stageHeight = 400;
    const projection = new builtins.PerspectiveProjection();
    projection.fieldOfView = 90;
    projection.projectionCenter = new builtins.Point(100, 100);
    const display = new builtins.DisplayObject();
    display.transform.matrix3D = new builtins.Matrix3D([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      20, 30, 100, 1,
    ]);
    display.transform.perspectiveProjection = projection;
    const calls = [];
    const ctx = {
      canvas: { width: 800, height: 400 }, globalAlpha: 1,
      save() {}, restore() {}, transform(...args) { calls.push(args); },
    };

    runtime.renderDisplayTree(ctx, display);
    expect(calls).toHaveLength(1);
    calls[0].forEach((value, index) => expect(value).toBeCloseTo([0.8, 0, 0, 0.8, 36, 44][index]));
    expect(runtime.packages.display.PerspectiveProjection).toBe(builtins.PerspectiveProjection);
  });

  it('warps perspective-varying Matrix3D objects across a padded canvas mesh', () => {
    const previousOffscreenCanvas = globalThis.OffscreenCanvas;
    const created = [];
    class FakeOffscreenCanvas {
      constructor(width, height) {
        this.width = width; this.height = height; this.calls = []; created.push(this);
        this.ctx = {
          canvas: this, globalAlpha: 1,
          save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
          transform: (...args) => this.calls.push(args),
          beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {}, drawImage() {},
        };
      }
      getContext() { return this.ctx; }
    }
    globalThis.OffscreenCanvas = FakeOffscreenCanvas;
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      runtime.stage.stageWidth = 800;
      runtime.stage.stageHeight = 400;
      const projection = new runtime.builtins.PerspectiveProjection();
      projection.fieldOfView = 90;
      projection.projectionCenter = new runtime.builtins.Point(400, 200);
      const display = new runtime.builtins.DisplayObject();
      display.transform.matrix3D = new runtime.builtins.Matrix3D([
        1, 0, 0, 0.0001,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
      ]);
      display.transform.perspectiveProjection = projection;
      const target = {
        canvas: { width: 800, height: 400 }, globalAlpha: 1, transforms: 0,
        save() {}, restore() {}, transform() { this.transforms++; }, drawImage() {},
        beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {},
      };

      runtime.renderDisplayTree(target, display);
      const mildPerspectiveTriangles = target.transforms;
      display.transform.matrix3D = new runtime.builtins.Matrix3D([
        1, 0, 0, 0.001,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
      ]);
      target.transforms = 0;
      runtime.renderDisplayTree(target, display);
      const firstPassTriangles = target.transforms;
      runtime.renderDisplayTree(target, display);

      expect(created).toHaveLength(1);
      expect(created[0].width).toBe(808);
      expect(created[0].height).toBe(408);
      expect(mildPerspectiveTriangles).toBeGreaterThan(2);
      expect(firstPassTriangles).toBeGreaterThan(mildPerspectiveTriangles);
      expect(firstPassTriangles).toBeLessThanOrEqual(4096);
      expect(target.transforms).toBe(firstPassTriangles * 2);
    } finally {
      if (previousOffscreenCanvas === undefined) delete globalThis.OffscreenCanvas;
      else globalThis.OffscreenCanvas = previousOffscreenCanvas;
    }
  });

  it('clips Matrix3D mesh triangles crossing the perspective near plane', () => {
    const previousOffscreenCanvas = globalThis.OffscreenCanvas;
    class FakeOffscreenCanvas {
      constructor(width, height) {
        this.width = width; this.height = height;
        this.ctx = {
          canvas: this, globalAlpha: 1,
          save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, transform() {},
          beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {}, drawImage() {},
        };
      }
      getContext() { return this.ctx; }
    }
    globalThis.OffscreenCanvas = FakeOffscreenCanvas;
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      runtime.stage.stageWidth = 800;
      runtime.stage.stageHeight = 400;
      const projection = new runtime.builtins.PerspectiveProjection();
      projection.fieldOfView = 90;
      projection.projectionCenter = new runtime.builtins.Point(0, 0);
      const display = new runtime.builtins.DisplayObject();
      display.transform.matrix3D = new runtime.builtins.Matrix3D([
        1, 0, -1, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
      ]);
      display.transform.perspectiveProjection = projection;
      const clippedTriangles = [];
      let path = [];
      const target = {
        canvas: { width: 800, height: 400 }, globalAlpha: 1,
        save() {}, restore() {}, transform() {}, drawImage() {},
        beginPath() { path = []; }, moveTo(x, y) { path.push([x, y]); },
        lineTo(x, y) { path.push([x, y]); }, closePath() {},
        clip() { clippedTriangles.push(path); },
      };

      runtime.renderDisplayTree(target, display);

      // Crossing triangles are clipped then refined by projected midpoint
      // error, rather than dropped as a whole at the camera boundary.
      expect(clippedTriangles.length).toBeGreaterThan(36);
      expect(clippedTriangles.length).toBeLessThanOrEqual(4096);
      expect(clippedTriangles.flat().every(point => point.every(Number.isFinite))).toBe(true);
      expect(clippedTriangles.flat().every(point => Math.abs(point[0]) < 1e6 && Math.abs(point[1]) < 1e6)).toBe(true);
    } finally {
      if (previousOffscreenCanvas === undefined) delete globalThis.OffscreenCanvas;
      else globalThis.OffscreenCanvas = previousOffscreenCanvas;
    }
  });

  it('uses clipped Matrix3D projection for display bounds and hit tests', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    runtime.stage.stageWidth = 800;
    runtime.stage.stageHeight = 400;
    const projection = new runtime.builtins.PerspectiveProjection();
    projection.fieldOfView = 90;
    projection.projectionCenter = new runtime.builtins.Point(0, 0);
    const display = new runtime.builtins.DisplayObject();
    display.width = 100;
    display.height = 40;
    display.transform.matrix3D = new runtime.builtins.Matrix3D([
      1, 0, 0, -0.001,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);
    display.transform.perspectiveProjection = projection;

    const bounds = display.getBounds();
    expect(bounds.x).toBeCloseTo(0);
    expect(bounds.y).toBeCloseTo(0);
    expect(bounds.width).toBeGreaterThan(100);
    expect(bounds.height).toBeGreaterThan(40);
    expect(display.hitTestPoint(50, 20)).toBe(true);
    expect(display.hitTestPoint(150, 20)).toBe(false);
    const globalPoint = display.localToGlobal(new runtime.builtins.Point(40, 20));
    const localPoint = display.globalToLocal(globalPoint);
    expect(localPoint.x).toBeCloseTo(40);
    expect(localPoint.y).toBeCloseTo(20);
    const overlap = new runtime.builtins.DisplayObject();
    overlap.x = 105;
    overlap.width = 10;
    overlap.height = 10;
    expect(display.hitTestObject(overlap)).toBe(true);

    display.transform.matrix3D = new runtime.builtins.Matrix3D([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, -500, 1,
    ]);
    const clipped = display.getBounds();
    expect(clipped.width).toBe(0);
    expect(clipped.height).toBe(0);
    expect(display.hitTestPoint(1, 1)).toBe(false);
    expect(display.hitTestObject(overlap)).toBe(false);
    expect(Number.isNaN(display.localToGlobal(new runtime.builtins.Point(1, 1)).x)).toBe(true);
    expect(Number.isNaN(display.globalToLocal(new runtime.builtins.Point(1, 1)).x)).toBe(true);
    display.visible = false;
    expect(display.hitTestPoint(10, 10)).toBe(false);
  });

  it('shares the nearest ancestor camera across Matrix3D rendering, hit testing, and coordinates', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { stage, builtins: { Sprite, Matrix3D, Point, PerspectiveProjection, Vector3D } } = runtime;
    stage.stageWidth = 800;
    stage.stageHeight = 400;
    const outer = new Sprite(), middle = new Sprite(), shape = new Sprite();
    stage.addChild(outer);
    outer.addChild(middle);
    middle.addChild(shape);
    middle.x = 30;
    middle.y = 10;
    shape.width = 100;
    shape.height = 100;
    shape.transform.matrix3D = new Matrix3D().appendTranslation(0, 0, 100);

    const defaults = stage.transform.perspectiveProjection;
    expect(defaults).toBeInstanceOf(PerspectiveProjection);
    expect(defaults.projectionCenter).toMatchObject({ x: 400, y: 200 });
    expect(shape.localToGlobal(new Point(0, 0)).x).toBeGreaterThan(30);
    stage.stageWidth = 1000;
    expect(stage.transform.perspectiveProjection).toBe(defaults);
    expect(defaults.projectionCenter.x).toBe(500);

    const camera = new PerspectiveProjection();
    camera.focalLength = 400;
    camera.projectionCenter = new Point(100, 50);
    outer.transform.perspectiveProjection = camera;
    const expected = shape.localToGlobal(new Point(10, 20));
    expect([expected.x, expected.y]).toEqual([52, 34]);
    const relative = shape.globalToLocal(expected);
    expect(relative.x).toBeCloseTo(10);
    expect(relative.y).toBeCloseTo(20);
    expect(shape.hitTestPoint(expected.x, expected.y)).toBe(true);
    expect(shape.hitTestPoint(25, 10)).toBe(false);
    expect(shape.getBounds()).toMatchObject({ x: 14, y: 8, width: 80, height: 80 });
    expect(shape.globalToLocal3D(expected)).toMatchObject({ x: 10, y: 20, z: 0 });
    expect(shape.local3DToGlobal(new Vector3D(10, 20, 0))).toEqual(expected);
    const deeper = shape.local3DToGlobal(new Vector3D(10, 20, 100));
    expect(deeper).toMatchObject({ x: 60 });
    expect(deeper.y).toBeCloseTo(110 / 3);
    const inheritedDepth = middle.local3DToGlobal(new Vector3D(10, 20, 200));
    expect(inheritedDepth.x).toBeCloseTo(deeper.x);
    expect(inheritedDepth.y).toBeCloseTo(deeper.y);

    const projectionMatrix = new Matrix3D();
    expect(camera.toMatrix3DToOutput(projectionMatrix)).toBe(projectionMatrix);
    expect(camera.toMatrix3D().rawData).toEqual(projectionMatrix.rawData);
    const point = projectionMatrix.transformVector(new Vector3D(10 + middle.x, 20 + middle.y, 100));
    expect([point.x / point.w, point.y / point.w]).toEqual([expected.x, expected.y]);

    const transforms = [], paints = [];
    shape.graphics._paint = () => paints.push('shape');
    const ctx = { globalAlpha: 1, canvas: { width: 800, height: 400 }, save() {}, restore() {},
      translate() {}, rotate() {}, scale() {}, transform(...args) { transforms.push(args); } };
    runtime.renderDisplayTree(ctx, outer);
    expect(transforms).toContainEqual([0.8, 0, 0, 0.8, 14, 8]);
    expect(paints).toEqual(['shape']);
    shape.transform.matrix3D = new Matrix3D().appendTranslation(0, 0, -500);
    runtime.renderDisplayTree(ctx, outer);
    expect(paints).toEqual(['shape']);
    expect(shape.hitTestPoint(expected.x, expected.y)).toBe(false);
    expect(shape.globalToLocal3D(expected).x).toBeNaN();
  });

  it('round-trips local/global points through explicit skew matrices and parents', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const parent = new runtime.builtins.DisplayObjectContainer();
    const child = new runtime.builtins.DisplayObject();
    parent.transform.matrix = new runtime.builtins.Matrix(1.5, 0.25, -0.4, 2, 30, -12);
    child.transform.matrix = new runtime.builtins.Matrix(2, 1, 0.5, 3, 10, -4);
    parent.addChild(child);

    const local = new runtime.builtins.Point(7, 9);
    const global = child.localToGlobal(local);
    const roundTrip = child.globalToLocal(global);

    expect(global.x).toBeCloseTo(60.75);
    expect(global.y).toBeCloseTo(55.125);
    expect(roundTrip.x).toBeCloseTo(local.x);
    expect(roundTrip.y).toBeCloseTo(local.y);
  });

  it('copies Transform.colorTransform values and paints changes after assignment', () => {
    const previousOffscreenCanvas = globalThis.OffscreenCanvas;
    let paintedPixels = null;
    function makeContext(canvas) {
      let pixels = new Uint8ClampedArray([10, 20, 30, 255]);
      return {
        canvas, globalAlpha: 1, filter: 'none', save() {}, restore() {},
        translate() {}, rotate() {}, scale() {}, transform() {}, clearRect() {}, drawImage() {},
        getImageData() { return { data: pixels }; },
        putImageData(image) { pixels = image.data; paintedPixels = Array.from(pixels); },
      };
    }
    globalThis.OffscreenCanvas = class {
      constructor(width, height) { this.width = width; this.height = height; this._ctx = makeContext(this); }
      getContext() { return this._ctx; }
    };
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const display = new runtime.builtins.DisplayObject();
      const color = new runtime.builtins.ColorTransform();
      display.transform.colorTransform = color;
      expect(display.colorTransform).toEqual(color);
      color.redOffset = 7;
      expect(display.colorTransform.redOffset).toBe(0);
      display.transform.colorTransform = color;
      expect(() => { display.transform.colorTransform = null; }).toThrow(/2007/);
      const ctx = makeContext({ width: 32, height: 32 });
      runtime.renderDisplayTree(ctx, display);
      expect(paintedPixels[0]).toBe(17);
    } finally {
      if (previousOffscreenCanvas === undefined) delete globalThis.OffscreenCanvas;
      else globalThis.OffscreenCanvas = previousOffscreenCanvas;
    }
  });

  it('applies ordered pixel blur, glow and drop shadow on display objects', () => {
    const previousOffscreenCanvas = globalThis.OffscreenCanvas;
    const applied = [];
    function makeContext(canvas) {
      let activeFilter = 'none';
      const stack = [];
      return {
        canvas, globalAlpha: 1, globalCompositeOperation: 'source-over',
        get filter() { return activeFilter; }, set filter(value) { activeFilter = value; },
        save() { stack.push(activeFilter); }, restore() { activeFilter = stack.pop() || 'none'; },
        translate() {}, rotate() {}, scale() {}, transform() {}, clearRect() {},
        drawImage() {},
        getImageData() {
          const data = new Uint8ClampedArray(canvas.width * canvas.height * 4);
          data[3] = 255;
          return { data };
        },
        putImageData({ data }) {
          const filtered = data.findIndex((value, index) => index >= 4 && index % 4 === 3 && value > 0);
          applied.push(filtered > 0 ? [...data.slice(filtered - 3, filtered + 1)] : null);
        },
      };
    }
    globalThis.OffscreenCanvas = class {
      constructor(width, height) { this.width = width; this.height = height; this._ctx = makeContext(this); }
      getContext() { return this._ctx; }
    };
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const { builtins, renderDisplayTree } = runtime;
      const display = new builtins.DisplayObject();
      display.filters = [
        new builtins.BlurFilter(8, 4, 2),
        new builtins.GlowFilter(0x33aaee, 0.5, 6, 8, 2),
        new builtins.DropShadowFilter(10, 90, 0x112233, 0.75, 4, 8, 1.5),
      ];
      const ctx = makeContext({ width: 64, height: 64 });
      renderDisplayTree(ctx, display);
      expect(applied).toHaveLength(3);
      expect(applied[0].slice(0, 3)).toEqual([0, 0, 0]);
      expect(applied[1].slice(0, 3)).toEqual([51, 170, 238]);
      expect(applied[2].slice(0, 3)).toEqual([17, 34, 51]);
      expect(display.filters[2].clone()).toMatchObject({ distance: 10, angle: 90, color: 0x112233, strength: 1.5 });
      expect(runtime.packages.filters.GlowFilter).toBe(builtins.GlowFilter);
    } finally {
      if (previousOffscreenCanvas === undefined) delete globalThis.OffscreenCanvas;
      else globalThis.OffscreenCanvas = previousOffscreenCanvas;
    }
  });

  it('renders SimpleButton up, over, and down states through browser input', () => {
    const previousPath2D = globalThis.Path2D;
    const previousDocument = globalThis.document;
    const listeners = Object.create(null);
    const stateSize = 20;
    const canvas = {
      width: 100, height: 100, style: {},
      addEventListener(type, listener) { listeners[type] = listener; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
    };
    globalThis.document = {
      readyState: 'complete',
      getElementById(id) { return id === 'stage' ? canvas : null; },
      // The fixture uses a single filled square for all four states.
      createElement() {
        return { getContext: () => ({ isPointInPath: (_path, x, y) => x >= 0 && y >= 0 && x < stateSize && y < stateSize }) };
      },
    };
    globalThis.Path2D = class {
      moveTo() {} lineTo() {} quadraticCurveTo() {} bezierCurveTo() {} arc() {} closePath() {}
    };
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const { builtins, stage, renderDisplayTree } = runtime;
      const button = new builtins.SimpleButton();
      const makeState = (color) => {
        const shape = new builtins.Shape();
        shape.graphics.beginFill(color);
        shape.graphics.drawRect(0, 0, stateSize, stateSize);
        shape.graphics.endFill();
        return shape;
      };
      button.upState = makeState(0xff0000);
      button.overState = makeState(0x00ff00);
      button.downState = makeState(0x0000ff);
      button.hitTestState = button.upState;
      stage.addChild(button);
      const painted = [];
      const ctx = {
        canvas, globalAlpha: 1,
        save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, transform() {},
        fill(path) { painted.push(this.fillStyle); }, stroke() {},
      };
      const paint = (type, x, y, buttons) => {
        painted.length = 0;
        listeners[type]({ clientX: x, clientY: y, button: 0, buttons });
        renderDisplayTree(ctx, stage);
        return painted[0];
      };
      expect(paint('mousemove', 50, 50, 0)).toBe('#ff0000');
      expect(paint('mousemove', 5, 5, 0)).toBe('#00ff00');
      expect(paint('mousedown', 5, 5, 1)).toBe('#0000ff');
      expect(paint('mousemove', 50, 50, 1)).toBe('#ff0000');
      expect(paint('mousemove', 5, 5, 1)).toBe('#0000ff');
      expect(paint('mouseup', 5, 5, 0)).toBe('#00ff00');
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
      if (previousDocument === undefined) delete globalThis.document;
      else globalThis.document = previousDocument;
    }
  });

  it('sends URLVariables and request headers through same-origin-capable URLLoader', () => {
    const previousXhr = globalThis.XMLHttpRequest;
    let sent = null;
    class FakeXHR {
      constructor() { this.headers = {}; this.status = 200; this.responseText = 'accepted'; }
      open(method, url) { this.method = method; this.url = url; }
      setRequestHeader(name, value) { this.headers[name] = value; }
      send(body) { sent = this; this.body = body; this.onload(); }
    }
    globalThis.XMLHttpRequest = FakeXHR;
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const { URLRequest, URLVariables, URLLoader } = runtime.builtins;
      const request = new URLRequest('/score');
      request.method = 'POST';
      request.data = new URLVariables();
      request.data.name = 'A Flash Game';
      request.requestHeaders = [{ name: 'X-Game', value: 'swoof' }];
      const loader = new URLLoader();
      loader.load(request);
      expect(sent.method).toBe('POST');
      expect(sent.url).toBe('/score');
      expect(sent.body).toBe('name=A%20Flash%20Game');
      expect(sent.headers['X-Game']).toBe('swoof');
      expect(sent.headers['Content-Type']).toBe('application/x-www-form-urlencoded; charset=UTF-8');
      expect(loader.data).toBe('accepted');
    } finally {
      if (previousXhr === undefined) delete globalThis.XMLHttpRequest;
      else globalThis.XMLHttpRequest = previousXhr;
    }
  });

  it('records allowDomain grants for runtime domain checks', () => {
    const previousLocation = globalThis.location;
    globalThis.location = { hostname: 'game.example.com', host: 'game.example.com' };
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const security = runtime.builtins.Security;
      security.allowDomain('*.partner.test');
      security.allowInsecureDomain('legacy.test');
      expect(security.domain).toBe('game.example.com');
      expect(security.isDomainAllowed('cdn.partner.test')).toBe(true);
      expect(security.isDomainAllowed('legacy.test')).toBe(false);
      expect(security.isDomainAllowed('legacy.test', true)).toBe(true);
      expect(security.isDomainAllowed('unlisted.test')).toBe(false);
    } finally {
      if (previousLocation === undefined) delete globalThis.location;
      else globalThis.location = previousLocation;
    }
  });

  it('defers scoped policy-file requests and caches both successful and failed results', async () => {
    const requests = [];
    const load = async (url) => {
      requests.push(url);
      if (url.endsWith('/blocked.xml')) throw new TypeError('Fetch rejected');
      if (url.endsWith('/missing.xml')) return { ok: false, status: 404 };
      return { ok: true, text: async () => '<allow-access-from domain="example.org" />' };
    };
    const runtime = new Function('fetch', `${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)(load);
    const security = runtime.builtins.Security;
    expect(security.loadPolicyFile('https://example.org/assets/missing.xml')).toBeUndefined();
    security.loadPolicyFile('https://example.org/assets/missing.xml#duplicate');
    security.loadPolicyFile('https://example.org/assets/blocked.xml');
    security.loadPolicyFile('https://example.org/assets/policy.xml');
    await Promise.resolve();
    expect(requests).toEqual([]);
    expect(security._checkPolicyFiles('https://example.org/data.xml')).toBeUndefined();
    expect(security._checkPolicyFiles('http://example.org/assets/data.xml')).toBeUndefined();
    const first = security._checkPolicyFiles('https://example.org/assets/data.xml');
    const second = security._checkPolicyFiles('https://example.org/assets/MoreData.xml');
    expect(await first).toEqual([false, false, true]);
    expect(await second).toEqual([false, false, true]);
    security.loadPolicyFile('https://example.org/assets/missing.xml');
    expect(await security._checkPolicyFiles('https://example.org/assets/data.xml')).toEqual([false, false, true]);
    expect(security._policyFiles['https://example.org/assets/policy.xml']).toEqual(['example.org']);
    expect(requests).toEqual(['https://example.org/assets/missing.xml', 'https://example.org/assets/blocked.xml', 'https://example.org/assets/policy.xml']);
  });

  it('supports ApplicationDomain definitions and selects domain memory without a global bridge', () => {
    const previousBridge = globalThis.__swoof_setDomainMemory;
    let assigned = null;
    globalThis.__swoof_setDomainMemory = (memory) => { assigned = memory; };
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const { ApplicationDomain, ByteArray } = runtime.builtins;
      const domain = ApplicationDomain.currentDomain;
      expect(domain.hasDefinition('flash.utils.ByteArray')).toBe(true);
      expect(domain.getDefinition('flash.utils::ByteArray')).toBe(ByteArray);
      expect(domain.hasDefinition('missing.Definition')).toBe(false);
      expect(() => domain.getDefinition('missing.Definition')).toThrow(/Definition not found/);
      const child = new ApplicationDomain(domain);
      expect(child.parentDomain).toBe(domain);
      expect(child.getDefinition('flash.utils.ByteArray')).toBe(ByteArray);
      expect(child._registerDefinition('app.ChildOnly', { name: 'child' })).toEqual({ name: 'child' });
      expect(child.getDefinition('app::ChildOnly')).toEqual({ name: 'child' });
      expect(domain.hasDefinition('app.ChildOnly')).toBe(false);
      const sibling = new ApplicationDomain(domain);
      expect(sibling.hasDefinition('app.ChildOnly')).toBe(false);
      expect(() => sibling.getDefinition('app.ChildOnly')).toThrow(/Definition not found/);
      const childShadow = child._registerDefinition('flash.utils.ByteArray', function ShadowByteArray() {});
      expect(childShadow).toBe(ByteArray);
      expect(child.getDefinition('flash.utils.ByteArray')).toBe(ByteArray);

      const memory = new ByteArray();
      memory.writeUnsignedByte(123);
      memory.length = ApplicationDomain.MIN_DOMAIN_MEMORY_LENGTH;
      domain.domainMemory = memory;
      expect(domain.domainMemory).toBe(memory);
      expect(assigned).toBeNull();
      expect(runtime.packages.system.ApplicationDomain).toBe(ApplicationDomain);
    } finally {
      if (previousBridge === undefined) delete globalThis.__swoof_setDomainMemory;
      else globalThis.__swoof_setDomainMemory = previousBridge;
    }
  });

  it('keeps ApplicationDomain packages and generated definitions with their runtime', () => {
    const previousLookup = Object.getOwnPropertyDescriptor(globalThis, '__swoof_getDefinition');
    const previousBridge = Object.getOwnPropertyDescriptor(globalThis, '__swoof_setDomainMemory');
    const previousGetDefinitionByName = Object.getOwnPropertyDescriptor(globalThis, 'getDefinitionByName');
    const loadRuntime = (bundle) => new Function(
      `${SWFLIB_SOURCE}\n${bundle}\nreturn __swoof_swflib;`
    )();
    try {
      const first = loadRuntime(`${AVM2_RUNTIME_STUB}
        _classes['fixture.First'] = class First {};
      `);
      Object.defineProperty(globalThis, '__swoof_getDefinition', {
        configurable: true, writable: true, value: () => first.builtins.ByteArray,
      });
      const second = loadRuntime('');
      const third = loadRuntime(`${AVM2_RUNTIME_STUB}
        _classes['fixture.Third'] = class Third {};
      `);

      const firstDomain = first.builtins.ApplicationDomain.currentDomain;
      const secondDomain = second.builtins.ApplicationDomain.currentDomain;
      const thirdDomain = third.builtins.ApplicationDomain.currentDomain;
      expect(first.builtins.ByteArray).not.toBe(second.builtins.ByteArray);
      for (const [runtime, domain] of [[first, firstDomain], [second, secondDomain], [third, thirdDomain]]) {
        expect(runtime.packages.utils.ByteArray).toBe(runtime.builtins.ByteArray);
        expect(domain.getDefinition('flash.utils::ByteArray')).toBe(runtime.builtins.ByteArray);
        expect(domain.getDefinition('ByteArray')).toBe(runtime.builtins.ByteArray);
        expect(domain.hasDefinition('missing.ByteArray')).toBe(false);
      }
      expect(firstDomain.getDefinition('fixture::First').name).toBe('First');
      expect(thirdDomain.getDefinition('fixture::Third').name).toBe('Third');
      expect(firstDomain.hasDefinition('fixture.Third')).toBe(false);
      expect(secondDomain.hasDefinition('fixture.First')).toBe(false);
      expect(thirdDomain.hasDefinition('fixture.First')).toBe(false);
    } finally {
      for (const [name, descriptor] of [
        ['__swoof_getDefinition', previousLookup],
        ['__swoof_setDomainMemory', previousBridge],
        ['getDefinitionByName', previousGetDefinitionByName],
      ]) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    }
  });

  it('finds nested hit objects in display order and respects masks', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { builtins } = runtime;
    const root = new builtins.DisplayObjectContainer();
    const parent = new builtins.Sprite();
    const child = new builtins.Shape();
    child.graphics.beginFill(0xffffff);
    child.graphics.drawRect(0, 0, 30, 30);
    child.graphics.endFill();
    parent.addChild(child);
    root.addChild(parent);
    expect(root.getObjectsUnderPoint(new builtins.Point(10, 10))).toEqual([child, parent]);
    expect(root.getObjectsUnderPoint(new builtins.Point(50, 50))).toEqual([]);

    const masked = new builtins.Shape();
    masked.graphics.beginFill(0xffffff);
    masked.graphics.drawRect(0, 0, 30, 30);
    masked.graphics.endFill();
    const mask = new builtins.Shape();
    mask.graphics.beginFill(0xffffff);
    mask.graphics.drawRect(0, 0, 5, 5);
    mask.graphics.endFill();
    masked.mask = mask;
    root.addChild(masked);
    expect(root.getObjectsUnderPoint(new builtins.Point(10, 10))).not.toContain(masked);
    expect(root.getObjectsUnderPoint(new builtins.Point(2, 2))).toContain(masked);
  });

  it('reports container identity and live display-list ancestry through contains', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Sprite, Shape } = runtime.builtins;
    const form = new Sprite();
    const section = new Sprite();
    const row = new Sprite();
    const indicator = new Shape();
    const otherForm = new Sprite();
    form.addChild(section);
    section.addChild(row);
    row.addChild(indicator);
    row.visible = false;

    expect(form.contains(form)).toBe(true);
    expect(form.contains(section)).toBe(true);
    expect(form.contains(indicator)).toBe(true);
    expect(section.contains(form)).toBe(false);
    expect(form.contains(otherForm)).toBe(false);
    expect(form.contains(null)).toBe(false);

    otherForm.addChild(section);
    expect(form.contains(indicator)).toBe(false);
    expect(otherForm.contains(indicator)).toBe(true);
    row.removeChild(indicator);
    expect(otherForm.contains(indicator)).toBe(false);
  });
});

describe('Graphics fill and line fidelity', () => {
  it('applies spread, linearRGB interpolation, caps, and joins in Canvas replay', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class {
      moveTo() {} lineTo() {} quadraticCurveTo() {} bezierCurveTo() {} arc() {} closePath() {}
    };
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const gradientStops = [];
      const gradient = { addColorStop(position, color) { gradientStops.push({ position, color }); } };
      const ctx = {
        globalAlpha: 1, lineCap: '', lineJoin: '', lineWidth: 0, miterLimit: 0,
        save() {}, restore() {}, transform() {},
        createLinearGradient() { return gradient; }, fill() {}, stroke() {},
      };
      const graphics = new runtime.builtins.Graphics();
      graphics.beginGradientFill('linear', [0x000000, 0xffffff], [1, 1], [0, 255], new runtime.builtins.Matrix(), 'reflect', 'linearRGB');
      graphics.lineStyle(3, 0xff0000, 1, false, 'normal', 'square', 'bevel', 4);
      graphics.drawRect(0, 0, 20, 20);
      graphics._paint(ctx);
      expect(gradientStops.length).toBeGreaterThan(2);
      expect(gradientStops[0].position).toBeLessThan(gradientStops[gradientStops.length - 1].position);
      expect(ctx.lineCap).toBe('square');
      expect(ctx.lineJoin).toBe('bevel');
      expect(ctx.miterLimit).toBe(4);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });
});

describe('Stage layout', () => {
  it('applies showAll, exactFit, noScale, and alignment to the canvas wrapper', () => {
    const oldDocument = globalThis.document;
    const oldWindow = globalThis.window;
    const canvas = { width: 640, height: 480, style: {}, addEventListener() {}, getBoundingClientRect() { return { left: 0, top: 0, width: 640, height: 480 }; } };
    const wrapper = { style: {} };
    const body = { style: {} };
    globalThis.document = {
      readyState: 'complete', body,
      getElementById(id) { return id === 'stage' ? canvas : id === 'stage-wrap' ? wrapper : null; },
    };
    globalThis.window = { innerWidth: 320, innerHeight: 200, addEventListener() {} };
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const stage = runtime.stage;
      stage.scaleMode = 'showAll';
      expect(parseFloat(wrapper.style.width)).toBeCloseTo(266.667, 2);
      expect(wrapper.style.height).toBe('200px');
      stage.scaleMode = 'exactFit';
      expect(canvas.style.width).toBe('320px');
      expect(canvas.style.height).toBe('200px');
      stage.scaleMode = 'noScale';
      stage.align = 'BR';
      expect(wrapper.style.width).toBe('320px');
      expect(wrapper.style.height).toBe('200px');
      expect(canvas.width).toBe(320);
      expect(canvas.height).toBe(200);
      expect(body.style.justifyContent).toBe('flex-end');
      expect(body.style.alignItems).toBe('flex-end');
    } finally {
      if (oldDocument === undefined) delete globalThis.document;
      else globalThis.document = oldDocument;
      if (oldWindow === undefined) delete globalThis.window;
      else globalThis.window = oldWindow;
    }
  });
});

describe('SoundStream MP3 support', () => {
  it('decodes stream headers and combines MP3 block payloads', () => {
    const head = decodeTag({ code: TAG.SoundStreamHead, data: Uint8Array.of(0x0f, 0x2f, 0x80, 0x04, 0, 0) });
    const block = decodeTag({ code: TAG.SoundStreamBlock, data: Uint8Array.of(0x80, 0x04, 0, 0, 0xff, 0xfb, 0x90, 0x64) });
    expect(head.streamCompression).toBe(2);
    expect(head.streamRate).toBe(3);
    expect(head.streamStereo).toBe(true);
    expect(head.sampleCount).toBe(1152);
    const encoded = encodeSoundStream([head, block]);
    expect(encoded.ext).toBe('mp3');
    expect([...encoded.data]).toEqual([0xff, 0xfb, 0x90, 0x64]);
  });

  it('decodes StartSound in/out points, loops, and envelope points', () => {
    const sound = decodeTag({
      code: TAG.StartSound,
      data: Uint8Array.of(7, 0, 0x0f, 10, 0, 0, 0, 20, 0, 0, 0, 2, 0, 1, 5, 0, 0, 0, 0, 0x40, 0, 0x20),
    });
    expect(sound.soundId).toBe(7);
    expect(sound.soundInfo.inPoint).toBe(10);
    expect(sound.soundInfo.outPoint).toBe(20);
    expect(sound.soundInfo.loopCount).toBe(2);
    expect(sound.soundInfo.envelope).toEqual([{ position: 5, leftLevel: 16384, rightLevel: 8192 }]);
  });
});

describe('SoundChannel behavior', () => {
  it('uses millisecond offsets and repeats the requested number of plays', () => {
    const previousAudio = globalThis.Audio;
    class FakeAudio {
      constructor(src) { this.src = src || ''; this.currentTime = 0; this.volume = 1; this.paused = true; this.listeners = {}; this.playCount = 0; }
      cloneNode() { return new FakeAudio(this.src); }
      play() { this.paused = false; this.playCount++; return Promise.resolve(); }
      pause() { this.paused = true; }
      addEventListener(type, callback) { this.listeners[type] = callback; }
    }
    globalThis.Audio = FakeAudio;
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const sound = new runtime.builtins.Sound();
      sound.url = 'audio.mp3';
      const transform = new runtime.builtins.SoundTransform(0.4, -0.25);
      const channel = sound.play(250, 2, transform);
      expect(channel._audio.currentTime).toBe(0.25);
      expect(channel._audio.volume).toBe(0.4);
      expect(channel.position).toBe(250);
      let completed = 0;
      channel.addEventListener('soundComplete', () => completed++);
      channel._audio.listeners.ended();
      expect(channel._audio.playCount).toBe(2);
      expect(completed).toBe(0);
      channel._audio.listeners.ended();
      expect(completed).toBe(1);

      const linked = new runtime.builtins.Sound();
      linked._swoofSoundHost = {
        exportAssets: [{ name: 'Theme', id: 9 }],
        assets: [{ id: 9, sampleRate: 22050, sampleCount: 66150 }],
        loaded: { 9: new Audio('theme.mp3') },
      };
      linked.attachSound('Theme');
      expect(linked.duration).toBe(3000);
      let linkedComplete = 0;
      linked.onSoundComplete = () => linkedComplete++;
      const linkedChannel = linked.start(1.5, 1);
      expect(linkedChannel._audio.src).toBe('theme.mp3');
      expect(linked.position).toBe(1500);
      linkedChannel._audio.listeners.ended();
      expect(linkedComplete).toBe(1);
    } finally {
      if (previousAudio === undefined) delete globalThis.Audio;
      else globalThis.Audio = previousAudio;
    }
  });
});
