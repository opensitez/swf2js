import { describe, it, expect } from 'vitest';
import * as acorn from 'acorn';
import { readFileSync } from 'fs';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { transpileAvm1, AVM1_RUNTIME_STUB } from '../transpiler/avm1/avm1-transpiler.js';
import { transpileAvm2, AVM2_RUNTIME_STUB } from '../transpiler/avm2/avm2-transpiler.js';
import { buildPreloadAliases, materializePreloadAliases, DF2 } from '../transpiler/avm1/avm1-ir.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

/** Build a minimal ABC buffer with 1 class, 1 method body, and 1 script. */
function buildMinimalAbc(codeBytes, { superName = 'Sprite', localCount = 2 } = {}) {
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
    u30(0); u30(0); u30(0); bytes.push(0);
  }

  // metadata
  u30(0);

  // classes: 1
  u30(1);
  // instance 0
  u30(1); // nameIndex TestClass
  u30(2); // superNameIndex
  bytes.push(0); // flags
  u30(0); // ifaceCount
  u30(0); // iinit
  u30(1); // 1 slot trait
  u30(3); bytes.push(0x00); u30(1); u30(0); u30(0);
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
    expect(js).toContain('this.foo = undefined;');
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

  it('transpiles raze-2.swf AVM2 without timeout and produces valid ES2020', async () => {
    const bytes = new Uint8Array(readFileSync('Swf/raze-2.swf'));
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
    const bytes = new Uint8Array(readFileSync('Swf/age-of-war.swf'));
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
    // Preload root is materialized as _r1 = root; browser JS names (x not _x)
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
    expect(sample.jsSource).toContain('this.hb.scaleY');
    expect(sample.jsSource).toMatch(/\.visible\s*=/);
  });
});

describe('swflib display controls', () => {
  it('renders SimpleButton up, over, and down states from pointer position', () => {
    const previousPath2D = globalThis.Path2D;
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
        shape.graphics.drawRect(0, 0, 20, 20);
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
        canvas: { width: 100, height: 100 }, globalAlpha: 1,
        save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, transform() {},
        fill(path) { painted.push(this.fillStyle); }, stroke() {},
      };
      const paint = (x, y, down) => {
        painted.length = 0;
        stage._mouseX = x; stage._mouseY = y;
        builtins.Mouse._isDown = down;
        renderDisplayTree(ctx, stage);
        return painted[0];
      };
      expect(paint(50, 50, false)).toBe('#ff0000');
      expect(paint(5, 5, false)).toBe('#00ff00');
      expect(paint(5, 5, true)).toBe('#0000ff');
      expect(paint(50, 50, true)).toBe('#ff0000');
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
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
});
