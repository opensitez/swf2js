import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { decode } from '../decoder/tag-decoder.js';
import { emit } from '../emitter/bundle-emitter.js';
import { parse } from '../parser/swf-parser.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const fixture = 'flasharchive/Mario Kart Flash.swf';

it('runs Mario Kart Flash’s authored preloader using the adjacent action data', async () => {
  const bytes = new Uint8Array(readFileSync(fixture));
  const { doc, diagnostics } = await parse(bytes);
  const { tags } = decode(doc, diagnostics);
  const loaderIndex = tags.findIndex(tag => tag.type === 'DoAction' &&
    Buffer.from(tag.bytecode).includes('nPercentLoaded'));
  expect(loaderIndex).toBeGreaterThan(0);
  const { fullJs } = transpileActionScript(tags.slice(loaderIndex - 1, loaderIndex + 1), diagnostics, {
    swfVersion: doc.header.version,
  });
  const result = runInNewContext(`
    var FRAME_SCRIPTS = [];
    ${SWFLIB_SOURCE}
    ${fullJs}
    root._swoofSourceBytes = ${doc.header.fileLength};
    root.movLoader = { gotoAndStop(frame) { this.currentFrame = frame; } };
    var navigation = [];
    root.gotoAndStop = label => navigation.push(label);
    root.play = () => navigation.push('play');
    for (const action of FRAME_SCRIPTS[0]) action.call(root);
    ({ loaded: root.nBytesLoaded, total: root.nBytesTotal, progress: root.nPercentLoaded,
      meter: root.movLoader.currentFrame, navigation });
  `);
  expect(result).toEqual({ loaded: doc.header.fileLength, total: doc.header.fileLength,
    progress: 100, meter: 100, navigation: ['LOADED', 'play'] });
});

function movieCanvas(listeners = {}) {
  const noop = () => {};
  const element = {
    width: 550, height: 400, style: {},
    addEventListener(type, callback) { (listeners[type] ||= []).push(callback); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 550, height: 400 }; },
  };
  const ctx = new Proxy({
    canvas: element,
    measureText: text => ({ width: text.length * 6 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    getImageData: () => ({ data: Uint8ClampedArray.of(255, 255, 255, 255) }),
  }, { get(target, key) { return target[key] ?? noop; } });
  element.getContext = () => ctx;
  return element;
}

it('drives out of the Mario Kart Flash Championship menus and steers with held keys', async () => {
  const { doc, diagnostics } = await parse(new Uint8Array(readFileSync(fixture)));
  const { tags, symbolTable } = decode(doc, diagnostics);
  const actionScript = transpileActionScript(tags, diagnostics, { sharedAvm1Runtime: true, swfVersion: doc.header.version });
  const output = mkdtempSync(join(tmpdir(), 'swoof-mario-kart-'));
  try {
    const bundle = emit({ header: doc.header, tags, symbolTable, actionScript }, fixture, output, diagnostics,
      { externalTimelineData: true, timelineDataMode: 'plain' });
    expect(diagnostics.errors()).toEqual([]);
    const pointer = {}, windowListeners = {}, warnings = [];
    const stage = movieCanvas(pointer);
    let elapsed = 0;
    const sandbox = {
      atob, TextDecoder, TextEncoder, URL, setTimeout, clearTimeout, setInterval, clearInterval,
      location: pathToFileURL(bundle.htmlPath),
      console: { log() {}, warn(...args) { warnings.push(args); }, error(...args) { warnings.push(args); } },
      requestAnimationFrame() { return 1; }, PointerEvent: function () {},
      addEventListener(type, callback) { (windowListeners[type] ||= []).push(callback); },
      removeEventListener() {},
      fetch: async url => { throw new Error(`Unexpected network request to ${url}`); },
      performance: { now: () => elapsed },
      now: () => 1700000000000 + Math.floor(elapsed),
      document: {
        readyState: 'complete',
        getElementById(id) { return id === 'stage' ? stage : null; },
        createElement() { return movieCanvas(); },
      },
      Image: class { naturalWidth = 64; naturalHeight = 64; set src(value) { this.onload?.(); } },
      Audio: class { addEventListener() {} play() { return Promise.resolve(); } pause() {} },
      Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} bezierCurveTo() {} closePath() {} },
    };
    sandbox.window = sandbox;
    const realm = createContext(sandbox);
    runInContext(`
      Date.now = now;
      Math.random = (() => {
        let seed = 1;
        return () => ((seed = Math.imul(1664525, seed) + 1013904223) >>> 0) / 0x100000000;
      })();
    `, realm);
    for (const path of [bundle.swflibPath, bundle.timelineDataPath, bundle.binaryDataPath, bundle.jsPath]) {
      if (path) runInContext(readFileSync(path, 'utf8'), realm, { filename: path });
    }
    for (const onLoad of windowListeners.load || []) onLoad();
    await new Promise(resolve => setImmediate(resolve));

    const { root, timeline, frames } = sandbox.__swoof;
    const currentFrame = () => timeline.frame + 1;
    function tick() {
      elapsed += 1000 / doc.header.frameRate;
      timeline.tick();
    }
    async function waitUntil(condition, label, limit) {
      for (let i = 0; i < limit && !condition(); i++) {
        tick();
        await Promise.resolve();
      }
      expect(condition(), `Expected ${label}, found frame ${currentFrame()} (${frames[timeline.frame]?.label || 'unlabeled'})`)
        .toBe(true);
    }
    function click(x, y) {
      for (const [type, buttons] of [['pointermove', 0], ['pointerdown', 1], ['pointerup', 0]]) {
        const event = { target: stage, pointerType: 'mouse', pointerId: 1, button: 0, buttons,
          clientX: x, clientY: y, preventDefault() {} };
        for (const fn of pointer[type] || []) fn(event);
      }
    }
    function arrow(type, key, keyCode) {
      const event = { key, code: key, keyCode, which: keyCode, preventDefault() {} };
      for (const fn of windowListeners[type] || []) fn(event);
    }

    expect(currentFrame()).toBe(1);
    expect(timeline.playing).toBe(false);
    click(275, 245); // Authored sponsor intro.
    await waitUntil(() => currentFrame() === 13, 'title screen', 275);
    click(450, 368); // Title Play.
    await waitUntil(() => [15, 16].includes(currentFrame()), 'Championship options', 10);
    if (currentFrame() === 15) click(269, 212); // Select Championship if the mode chooser is shown.
    await waitUntil(() => currentFrame() === 16, 'Championship screen', 10);
    click(446, 356); // Championship Play.
    await waitUntil(() => currentFrame() === 17, 'difficulty options', 10);
    click(268, 167); // Easy.
    await waitUntil(() => currentFrame() === 18, 'character options', 10);
    click(358, 297); // Bowser.
    await waitUntil(() => currentFrame() === 26, 'Turbo Park preview', 20);
    expect([root.nChampionship, root.nHardness, root.nP1Char, root.nLevel]).toEqual([1, 1, 5, 1]);
    expect(root.arrLevelTitles[root.nLevel - 1]).toBe('Turbo Park');
    click(276, 221); // Turbo Park Play.
    await waitUntil(() => root.MODE === 2, 'race after countdown', 130);

    const controller = root.movCTRL;
    expect(root.movTimes.txtNewLaps).toBe('Lap 0/3');
    const trackObjects = controller.ZMap.mObjList;
    expect(trackObjects).toHaveLength(76);
    const opponents = trackObjects.filter(clip => /^Oppo\d+$/.test(clip.name));
    expect(opponents).toHaveLength(5);
    expect(opponents.every(clip => Number.isFinite(clip.x) && Number.isFinite(clip.y) &&
      (clip.x !== 0 || clip.y !== 0) && clip.currentFrame > 1)).toBe(true);
    expect(new Set(opponents.map(clip => `${clip.x},${clip.y}`)).size).toBe(opponents.length);

    const opponentDots = [2, 3, 4, 5, 6].map(i => root.mov2D[`dot${i}`]);
    const startingOpponentPositions = opponentDots.map(dot => [dot.x, dot.y]);
    for (let i = 0; i < 8; i++) tick();
    for (const [index, dot] of opponentDots.entries()) {
      expect([dot.x, dot.y].every(Number.isFinite)).toBe(true);
      expect([dot.x, dot.y]).not.toEqual(startingOpponentPositions[index]);
    }

    const initial = { speed: controller.Speed, angle: controller.Angle, position: [controller.XPos, controller.YPos] };
    arrow('keydown', 'ArrowUp', 38);
    arrow('keydown', 'ArrowRight', 39);
    expect([sandbox.Key.isDown(38), sandbox.Key.isDown(39)]).toEqual([true, true]);
    for (let i = 0; i < 16; i++) tick();
    arrow('keyup', 'ArrowUp', 38);
    arrow('keyup', 'ArrowRight', 39);
    expect([sandbox.Key.isDown(38), sandbox.Key.isDown(39)]).toEqual([false, false]);
    expect(controller.Speed).toBeGreaterThan(initial.speed);
    expect(controller.Angle).toBeLessThan(initial.angle);
    expect([controller.XPos, controller.YPos]).not.toEqual(initial.position);
    expect(parseInt(root.movTimes.txtSpd, 10)).toBeGreaterThan(0);
    expect(warnings).toEqual([]);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}, 120000);
