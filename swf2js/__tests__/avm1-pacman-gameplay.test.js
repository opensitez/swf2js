import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { decode } from '../decoder/tag-decoder.js';
import { emit } from '../emitter/bundle-emitter.js';
import { parse } from '../parser/swf-parser.js';
import { transpileActionScript } from '../transpiler/actionscript.js';

function canvas(listeners = {}, colorSamples = new Set()) {
  const element = {
    width: 360, height: 420, style: {},
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 360, height: 420 }; },
  };
  const context = new Proxy({
    canvas: element,
    measureText: () => ({ width: 100 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    getImageData() { return { data: Uint8ClampedArray.of(255, 255, 255, 255) }; },
    putImageData(image) { colorSamples.add(image.data.join(',')); },
  }, { get(target, key) { return target[key] ?? (() => {}); } });
  element.getContext = () => context;
  return element;
}

it('keeps the authored Pacman gameplay loop running and uses the original maze coordinates', { timeout: 90000 }, async () => {
  const fixture = 'archive/flasharchive/Pacman.swf';
  const { doc, diagnostics } = await parse(new Uint8Array(readFileSync(fixture)));
  const { tags, symbolTable } = decode(doc, diagnostics);
  const actionScript = transpileActionScript(tags, diagnostics, {
    sharedAvm1Runtime: true,
    swfVersion: doc.header.version,
  });
  const output = mkdtempSync(join(tmpdir(), 'swoof-pacman-'));

  try {
    const bundle = emit({ header: doc.header, tags, symbolTable, actionScript }, fixture, output,
      diagnostics, { externalTimelineData: true });
    const pointer = {}, listeners = {}, warnings = [], colorSamples = new Set();
    const stage = canvas(pointer, colorSamples);
    const sandbox = {
      atob, TextDecoder, TextEncoder, setTimeout, clearTimeout,
      console: { log() {}, warn(...args) { warnings.push(args); } },
      requestAnimationFrame() { return 1; },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      document: {
        readyState: 'complete',
        getElementById(id) { return id === 'stage' ? stage : null; },
        createElement() { return canvas({}, colorSamples); },
      },
      Image: class {
        naturalWidth = 64;
        naturalHeight = 64;
        set src(value) { this.onload?.(); }
      },
      Path2D: class {
        moveTo() {} lineTo() {} quadraticCurveTo() {} bezierCurveTo() {} closePath() {}
      },
    };
    sandbox.window = sandbox;
    const realm = createContext(sandbox);
    runInContext('Math.random = () => 0.5;', realm);
    for (const path of [bundle.swflibPath, bundle.movieDataPath, bundle.jsPath]) {
      runInContext(readFileSync(path, 'utf8'), realm, { filename: path });
    }
    for (const onLoad of listeners.load || []) onLoad();
    await new Promise(resolve => setImmediate(resolve));

    const event = { clientX: 180, clientY: 276, pointerId: 1, button: 0, target: stage, preventDefault() {} };
    for (const fn of pointer.pointerdown || []) fn(event);
    for (const fn of pointer.pointerup || []) fn(event);
    const { root, timeline } = sandbox.__swoof;
    for (let i = 0; i < 140 && !root.playing; i++) timeline.tick();
    expect(root.playing).toBe(true);

    expect([root.Maze[0][1], root.Maze[1][1]]).toEqual(['#', '.']);
    expect(root.Maze[0].P1).toBeUndefined();
    expect([root.Maze[1].P1.x, root.Maze[1].P1.y]).toEqual([30, 30]);
    expect([...colorSamples]).toEqual(expect.arrayContaining([
      '221,0,0,255', '255,153,153,255', '102,255,255,255', '255,153,0,255',
    ]));
    const position = root.Pacman.x;
    const ghost = [root.Ghost[1].x, root.Ghost[1].y];
    function steer(key, keyCode) {
      const event = { key, code: key, keyCode, which: keyCode, preventDefault() {} };
      for (const fn of listeners.keydown || []) fn(event);
      for (let i = 0; i < 8; i++) timeline.tick();
      for (const fn of listeners.keyup || []) fn(event);
    }

    steer('ArrowRight', 39);
    const turnedRight = root.Pacman.x;
    expect(turnedRight).toBeGreaterThan(position);
    expect([root.Ghost[1].x, root.Ghost[1].y]).not.toEqual(ghost);
    steer('ArrowLeft', 37);
    expect(root.Pacman.x).toBeLessThan(turnedRight);
    expect(timeline.playing).toBe(true);

    // Start the next movement step on the authored lower-left power pellet.
    root.pacX = 1;
    root.pacY = 23;
    root.pacPos = 0;
    root.Pacman.x = 30;
    root.Pacman.y = 294;
    for (let i = 0; i < 3 && !root.ghBlue; i++) timeline.tick();
    expect(root.ghBlue).toBeGreaterThan(0);
    expect(colorSamples.has('0,51,255,255')).toBe(true);
    expect(warnings).toEqual([]);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});
