import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { decode } from '../decoder/tag-decoder.js';
import { emit } from '../emitter/bundle-emitter.js';
import { parse } from '../parser/swf-parser.js';
import { transpileActionScript } from '../transpiler/actionscript.js';

function movieCanvas() {
  const listeners = {};
  const canvas = {
    width: 695, height: 320, style: {}, listeners,
    focus() {}, setPointerCapture() {},
    addEventListener(type, fn, capture) { (listeners[type] ??= []).push({ fn, capture: Boolean(capture) }); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 695, height: 320 }; },
  };
  const noop = () => {};
  const context = new Proxy({
    canvas,
    measureText: value => ({ width: String(value).length * 6 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  }, { get: (target, key) => target[key] ?? noop });
  canvas.getContext = () => context;
  return canvas;
}

it.each([
  { mode: 'two players', versusComputer: false },
  { mode: 'computer', versusComputer: true },
])('mounts the authored Checkers board and moves a piece with $mode', async ({ versusComputer }) => {
  const fixture = 'archive/flasharchive/Checkers.swf';
  const { doc, diagnostics } = await parse(readFileSync(fixture));
  const { tags, symbolTable } = decode(doc, diagnostics);
  const actionScript = transpileActionScript(tags, diagnostics, {
    sharedAvm1Runtime: true, swfVersion: doc.header.version,
  });
  const output = mkdtempSync(join(tmpdir(), 'swoof-checkers-'));
  try {
    const bundle = emit({ header: doc.header, tags, symbolTable, actionScript }, fixture, output,
      diagnostics, { externalTimelineData: true, timelineDataMode: 'plain' });
    const stage = movieCanvas();
    const warnings = [], windowListeners = {};
    const sandbox = {
      atob, TextEncoder, TextDecoder, setTimeout, clearTimeout,
      console: { log() {}, warn(...args) { warnings.push(args); } },
      requestAnimationFrame: () => 1, PointerEvent: function () {},
      addEventListener(type, fn) { (windowListeners[type] ??= []).push(fn); },
      document: {
        readyState: 'complete', getElementById: id => id === 'stage' ? stage : null,
        createElement: movieCanvas,
      },
      Image: class { naturalWidth = 64; naturalHeight = 64; set src(value) { this.onload?.(); } },
      Audio: class { addEventListener() {} play() { return Promise.resolve(); } pause() {} },
      Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} bezierCurveTo() {} closePath() {} },
    };
    sandbox.window = sandbox;
    const realm = createContext(sandbox);
    for (const path of [bundle.swflibPath, bundle.timelineDataPath, bundle.jsPath]) {
      runInContext(readFileSync(path, 'utf8'), realm, { filename: path });
    }
    for (const fn of windowListeners.load ?? []) fn();
    await new Promise(resolve => setImmediate(resolve));

    const { root, timeline } = sandbox.__swoof;
    const send = (type, x, y, buttons = 0) => {
      const event = { clientX: x, clientY: y, button: 0, buttons, pointerId: 1, pointerType: 'mouse',
        isPrimary: true, target: stage, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; } };
      const handlers = stage.listeners[type] ?? [];
      for (const { fn } of handlers.slice().sort((a, b) => Number(b.capture) - Number(a.capture))) fn(event);
      for (const fn of windowListeners[type] ?? []) fn(event);
      return event.defaultPrevented;
    };
    const click = (x, y) => {
      send('pointermove', x, y);
      const suppressMouse = send('pointerdown', x, y, 1);
      if (!suppressMouse) send('mousedown', x, y, 1);
      send('pointerup', x, y);
      if (!suppressMouse) send('mouseup', x, y);
    };

    for (let i = 0; i < 22; i++) timeline.tick();
    expect(root._currentframe).toBe(21);
    click(252, 146); // Overhead view
    if (!versusComputer) click(254, 226); // Two players
    click(104, 214); // Start
    for (let i = 0; i < 75; i++) timeline.tick();
    expect(root._currentframe).toBe(86);

    expect(root.board_mc?.parent === root).toBe(true);
    expect(root.player_mc?.parent === root).toBe(true);
    expect(Object.keys(root.board_mc._swoofChildren)).toHaveLength(64);
    expect(Object.keys(root.player_mc._swoofChildren)).toHaveLength(24);

    const [from, to] = versusComputer ? ['52', '41'] : ['21', '30'];
    const piece = root.player_mc['p' + from];
    const square = root.board_mc['s' + to];
    expect(root.board_mc['s' + from].hitTest(piece.x + 4, piece.y + 4, true)).toBe(true);
    expect(root.player_mc.p10.hitTest(piece.x + 4, piece.y + 4, true)).toBe(false);
    click(piece.x + 4, piece.y + 4);
    expect(piece.dropTarget).toBe('/board_mc/s' + from);
    send('pointermove', square.x + 4, square.y + 4);
    expect(piece.dropTarget).toBe('/board_mc/s' + to);
    click(square.x + 4, square.y + 4);
    expect([piece.x, piece.y]).toEqual([square.x, square.y]);
    const board = root.user_board;
    if (versusComputer) {
      expect([board.board_ar[5][2], board.board_ar[4][1], board.turn]).toEqual([0, -1, 1]);
      timeline.tick();
      expect([board.board_ar[5][2], board.board_ar[4][1], board.turn]).toEqual([1, 0, -1]);
      expect([board.dark_moves, board.light_moves, root.think_time]).toEqual([2, 1, false]);
    } else {
      expect([board.board_ar[2][1], board.board_ar[3][0], board.turn]).toEqual([0, 1, -1]);
    }
    expect(warnings).toEqual([]);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});
