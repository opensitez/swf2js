import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { decode } from '../decoder/tag-decoder.js';
import { emit } from '../emitter/bundle-emitter.js';
import { parse } from '../parser/swf-parser.js';
import { transpileActionScript } from '../transpiler/actionscript.js';

function createCanvas(fills) {
  const listeners = {};
  const canvas = {
    width: 320, height: 320, style: {}, listeners,
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 320 }; },
  };
  const stack = [];
  const context = new Proxy({
    canvas, globalAlpha: 1, globalCompositeOperation: 'source-over',
    matrix: [1, 0, 0, 1, 0, 0],
    setTransform(...matrix) { this.matrix = matrix; },
    fill() { fills.push({ matrix: this.matrix, color: this.fillStyle, alpha: this.globalAlpha }); },
    save() { stack.push([this.matrix, this.globalAlpha, this.fillStyle]); },
    restore() { [this.matrix, this.globalAlpha, this.fillStyle] = stack.pop(); },
    measureText: value => ({ width: value.length * 8 }),
  }, { get: (target, key) => target[key] ?? (() => {}) });
  canvas.getContext = () => context;
  return canvas;
}

it('paints and steers the original Snake using visible clones with numeric targets', async () => {
  const fixture = 'archive/flasharchive/Snake.swf';
  const { doc, diagnostics } = await parse(new Uint8Array(readFileSync(fixture)));
  const { tags, symbolTable } = decode(doc, diagnostics);
  const actionScript = transpileActionScript(tags, diagnostics, {
    sharedAvm1Runtime: true, swfVersion: doc.header.version,
  });
  const output = mkdtempSync(join(tmpdir(), 'swoof-snake-'));
  try {
    const bundle = emit({ header: doc.header, tags, symbolTable, actionScript }, fixture, output,
      diagnostics, { externalTimelineData: true });
    const fills = [], warnings = [], windowListeners = {};
    const stage = createCanvas(fills);
    const sandbox = {
      atob, TextDecoder, TextEncoder, setTimeout, clearTimeout,
      console: { log() {}, warn(...args) { warnings.push(args); } },
      requestAnimationFrame: () => 1, PointerEvent: function () {},
      addEventListener(type, fn) { (windowListeners[type] ??= []).push(fn); },
      document: {
        readyState: 'complete',
        getElementById: id => id === 'stage' ? stage : null,
        createElement: () => createCanvas(fills),
      },
      Path2D: class {
        moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {}
      },
    };
    sandbox.window = sandbox;
    const realm = createContext(sandbox);
    runInContext('Math.random = () => 0.5;', realm);
    for (const path of [bundle.swflibPath, bundle.timelineDataPath, bundle.jsPath]) {
      runInContext(readFileSync(path, 'utf8'), realm, { filename: path });
    }
    await new Promise(resolve => setImmediate(resolve));

    const { root, timeline } = sandbox.__swoof;
    const tickUntil = predicate => {
      for (let i = 0; i < 90 && !predicate(); i++) timeline.tick();
      expect(predicate()).toBe(true);
    };
    const pointer = (type, x, y, buttons) => {
      const event = { clientX: x, clientY: y, button: 0, buttons, pointerId: 1,
        pointerType: 'mouse', isPrimary: true, target: stage, preventDefault() {} };
      for (const fn of stage.listeners[type] ?? []) fn(event);
    };
    const key = (name, code) => {
      const event = { key: name, code: name, keyCode: code, target: stage, preventDefault() {} };
      for (const fn of windowListeners.keydown ?? []) fn(event);
      for (const fn of windowListeners.keyup ?? []) fn(event);
    };
    const paintedSegment = (x, y) => fills.some(({ matrix, color, alpha }) =>
      color === '#000000' && alpha === 1 && matrix[0] === 1 && matrix[4] === x && matrix[5] === y);

    tickUntil(() => root._currentframe === 4);
    const difficultyGlyphs = fills.filter(({ matrix }) => matrix[0] === 32 / 1024 && matrix[5] === 247.65);
    expect([...new Set(difficultyGlyphs.map(({ matrix }) => matrix[4]))]).toHaveLength(14);
    for (const [x, artworkX] of [[52, 45], [139, 131], [240, 231]]) {
      fills.length = 0;
      pointer('pointermove', x, 216, 0);
      expect(stage.style.cursor).toBe('pointer');
      tickUntil(() => paintedSegment(artworkX, 208));
    }
    pointer('pointermove', 0, 0, 0);
    expect(stage.style.cursor).toBe('auto');
    pointer('pointerdown', 139, 216, 1);
    pointer('pointerup', 139, 216, 0);
    expect([root.level, root.levName]).toEqual([2, 'WORM']);

    tickUntil(() => root.head === 4);
    expect(root.Snake.visible).toBe(false);
    expect([root[4]._x, root[4]._y, root[4].visible]).toEqual([160, 110, true]);
    expect(paintedSegment(160, 110)).toBe(true);
    tickUntil(() => root.score === 1);
    expect([root[8]._x, root[8]._y]).toEqual([160, 150]);
    expect(root[4]).toBeUndefined();

    const head = root.head;
    const x = root[head]._x;
    const y = root[head]._y;
    key('ArrowRight', 39);
    expect([root.xv, root.yv]).toEqual([1, 0]);
    tickUntil(() => root.head === head + 1);
    expect([root[head + 1]._x, root[head + 1]._y]).toEqual([x + 10, y]);
    expect(paintedSegment(x + 10, y)).toBe(true);

    key(' ', 32);
    expect(root._currentframe).toBe(56);
    expect(root[head + 1]._alpha).toBe(33);
    key(' ', 32);
    expect(root[head + 1]._alpha).toBe(100);

    tickUntil(() => root._currentframe === 57);
    expect(root[root.head]._alpha).toBe(33);
    pointer('pointermove', 160, 160, 0);
    expect(stage.style.cursor).toBe('pointer');
    pointer('pointerdown', 160, 160, 1);
    pointer('pointerup', 160, 160, 0);
    tickUntil(() => root._currentframe === 4);
    expect(Object.keys(root).filter(name => /^\d+$/.test(name))).toEqual([]);
    pointer('pointerdown', 139, 216, 1);
    pointer('pointerup', 139, 216, 0);
    tickUntil(() => root.head === 4);
    expect([root.score, root[4]._x, root[4]._y]).toEqual([0, 160, 110]);
    expect(warnings).toEqual([]);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});
