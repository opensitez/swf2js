import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { decode } from '../decoder/tag-decoder.js';
import { emit } from '../emitter/bundle-emitter.js';
import { parse } from '../parser/swf-parser.js';
import { transpileActionScript } from '../transpiler/actionscript.js';

function createCanvas() {
  const listeners = {};
  const canvas = {
    width: 640, height: 400, style: {}, listeners,
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 640, height: 400 }; },
  };
  const context = new Proxy({
    canvas,
    measureText: text => ({ width: text.length * 6 }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    getImageData: () => ({ data: Uint8ClampedArray.of(255, 255, 255, 255) }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  }, { get: (target, key) => target[key] ?? (() => {}) });
  canvas.getContext = () => context;
  return canvas;
}

it('starts QWOP from empty Stage space and advances physics with keyboard input', async () => {
  const fixture = 'archive/flasharchive/QWOP.swf';
  const { doc, diagnostics } = await parse(new Uint8Array(readFileSync(fixture)));
  const { tags, symbolTable } = decode(doc, diagnostics);
  const actionScript = transpileActionScript(tags, diagnostics, { swfVersion: doc.header.version });
  const output = mkdtempSync(join(tmpdir(), 'swoof-qwop-'));
  try {
    const bundle = emit({ header: doc.header, tags, symbolTable, actionScript }, fixture, output,
      diagnostics, { externalTimelineData: true });
    const warnings = [], windowListeners = {};
    const stage = createCanvas();
    const sandbox = {
      atob, TextDecoder, TextEncoder, setTimeout, clearTimeout,
      console: { log() {}, warn(...args) { warnings.push(args); } },
      requestAnimationFrame: () => 1, PointerEvent: function () {},
      addEventListener(type, fn) { (windowListeners[type] ??= []).push(fn); },
      document: {
        readyState: 'complete',
        getElementById: id => id === 'stage' ? stage : null,
        createElement: createCanvas,
      },
      Image: class {
        naturalWidth = 64;
        naturalHeight = 64;
        set src(value) { this.onload?.(); }
      },
      Audio: class { addEventListener() {} play() { return Promise.resolve(); } pause() {} },
      Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} },
    };
    sandbox.window = sandbox;
    const realm = createContext(sandbox);
    for (const path of [bundle.swflibPath, bundle.timelineDataPath, bundle.jsPath]) {
      runInContext(readFileSync(path, 'utf8'), realm, { filename: path });
    }
    await new Promise(resolve => setImmediate(resolve));

    const { main, timeline } = sandbox.__swoof;
    expect(main?.constructor.name).toBe('Athletics');
    expect(main.view).toBe(main.getChildByName('view1'));
    expect(main.Intro_mc.parent).toBe(main.stage);
    const world = main.view.world;
    expect(world.paused).toBe(true);
    expect(world.rtjoint.joint).toBeTruthy();
    const runner = world.cbody;
    expect(runner.b2body.m_mass).toBeGreaterThan(0);
    expect([runner.x, runner.y, runner.rotation].every(Number.isFinite)).toBe(true);

    timeline.tick();
    timeline.tick();
    const point = { x: 522, y: 2 };
    expect(timeline.pickAuthoredPointer(point.x, point.y, false)).toBeFalsy();
    expect(sandbox.__swoof_swflib.canvasProgrammaticPointerAt(point.x, point.y)).toBeFalsy();
    const clickTargets = [];
    main.stage.addEventListener('click', event => clickTargets.push(event.target));
    for (const [type, buttons] of [['pointerdown', 1], ['pointerup', 0]]) {
      const event = { clientX: point.x, clientY: point.y, button: 0, buttons, pointerId: 1,
        pointerType: 'mouse', isPrimary: true, target: stage, preventDefault() {} };
      for (const fn of stage.listeners[type] ?? []) fn(event);
      for (const fn of windowListeners[type] ?? []) fn(event);
    }
    expect(main.GotFocus).toBe(true);
    expect(clickTargets).toEqual([main.stage]);
    expect(main.Intro_mc.parent).toBeNull();
    expect(world.paused).toBe(false);

    const keys = [['q', 81], ['w', 87], ['o', 79], ['p', 80]];
    for (const [key, keyCode] of keys) {
      for (const fn of windowListeners.keydown ?? []) {
        fn({ key, keyCode, target: stage, preventDefault() {} });
      }
      expect(main[key.toUpperCase() + 'DOWN']).toBe(true);
      for (const fn of windowListeners.keyup ?? []) {
        fn({ key, keyCode, target: stage, preventDefault() {} });
      }
      expect(main[key.toUpperCase() + 'DOWN']).toBe(false);
    }
    for (const fn of windowListeners.keydown ?? []) fn({ key: 'q', keyCode: 81, target: stage, preventDefault() {} });
    const y = runner.y;
    for (let i = 0; i < 6; i++) timeline.tick();
    expect(Number.isFinite(runner.y)).toBe(true);
    expect(Math.abs(runner.y - y)).toBeGreaterThan(1);
    expect(main.scoreval.text).toMatch(/^-?\d+(?:\.\d+)? metres$/);
    expect(warnings).toEqual([]);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}, 15000);
