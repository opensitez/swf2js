import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SymbolTable } from '../decoder/symbol-table.js';
import { decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { embeddedSwfFactorySource } from '../emitter/embedded-swf.js';
import { parse } from '../parser/swf-parser.js';
import { createEmbeddedMovieRuntime } from '../runtime/embedded-movie-runtime.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine, timelineEngineFactorySource, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

describe('embedded timeline input', () => {
  it('routes native clicks to the imported Age of War 2 tutorial artwork on the host stage', async () => {
    const { doc } = await parse(readFileSync('archive/Swf/age-of-war-2.swf'));
    const hudPayload = doc.tags.find(tag => tag.code === TAG.DefineBinaryData && tag.data[0] === 81 && tag.data[1] === 0);
    const { doc: hud, diagnostics } = await parse(hudPayload.data.subarray(6));
    const symbolTable = new SymbolTable();
    for (const id of [332, 331, 291, 40]) {
      const tag = hud.tags.find(entry => [TAG.DefineSprite, TAG.DefineShape, TAG.DefineShape2, TAG.DefineShape3, TAG.DefineShape4].includes(entry.code) &&
        (entry.data[0] | (entry.data[1] << 8)) === id);
      symbolTable.set(id, decodeTag(tag, hud, diagnostics));
    }
    const { characters } = buildDisplayList([], symbolTable, diagnostics, { swfVersion: hud.header.version });
    const canvasListeners = {}, windowListeners = {};
    const canvas = {
      width: 800, height: 620, style: {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 620 }),
      addEventListener: (name, listener) => { (canvasListeners[name] ||= []).push(listener); },
    };
    const ctx = new Proxy({
      canvas, globalAlpha: 1,
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    }, { get: (obj, key) => obj[key] ?? (() => {}) });
    const sandbox = {
      ctx,
      PointerEvent: class {}, Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} },
      addEventListener: (name, listener) => { (windowListeners[name] ||= []).push(listener); },
      document: {
        readyState: 'complete', getElementById: id => id === 'stage' ? canvas : null,
        createElement: () => ({ getContext: () => null }),
      },
    };
    sandbox.window = sandbox;
    const { host, clip, blocker, events, onClick, runtime } = runInNewContext(`
      ${SWFLIB_SOURCE}
      const runtime = __swoof_swflib;
      runtime.timelineHelpers = ${timelineHelpersSource()};
      const factory = ${timelineEngineFactorySource()};
      function makeTimeline(main, characters, symbolClasses) {
        const namespace = { __swoof: { main } };
        const engine = factory({ characters, frames: [{}], frameCount: 1 },
          { symbolClasses, frameRate: 30, assets: [] },
          { global: namespace, window: namespace, runtime, loaded: {} }, {});
        main._swoofHostTimeline = true;
        main._swoofTimeline = engine.timeline;
        return namespace;
      }
      const host = runtime.stage.addChild(new MovieClip());
      makeTimeline(host, {}, []);
      host.x = 40;
      host.y = 25;
      host.scaleX = 0.5;
      const library = makeTimeline(new MovieClip(), ${JSON.stringify(characters)}, [{ id: 332, name: 'HudFixture' }]);
      class HudFixture extends MovieClip {
        constructor() {
          super();
          library.__swoof_bindAs3SymbolInstance(this);
        }
      }
      HudFixture.__swoofQualifiedName = 'HudFixture';
      const clip = host.addChild(new HudFixture());
      const blocker = clip.tutorial.clickBlocker;
      const events = [];
      const onClick = event => {
        events.push(event);
        clip.tutorial.mouseChildren = false;
      };
      blocker.addEventListener('click', onClick);
      runtime.renderDisplayTree(ctx, host);
      ({ host, clip, blocker, events, onClick, runtime });
    `, sandbox);
    expect(blocker._swoofCharacterId).toBe(291);
    expect(blocker.hitTestPoint(220, 265, true)).toBe(true);
    function click(x, y) {
      for (const type of ['pointerdown', 'pointerup']) {
        const handlers = type === 'pointerup' ? windowListeners : canvasListeners;
        for (const listener of handlers[type] || []) {
          listener({ clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', isPrimary: true,
            button: 0, buttons: type === 'pointerdown' ? 1 : 0, preventDefault() {} });
        }
      }
    }
    click(220, 265);
    expect(events.map(event => [event.type, event.stageX, event.stageY, event.localX, event.localY]))
      .toEqual([['click', 220, 265, 360, 240]]);
    expect(events[0].target).toBe(blocker);
    // A live change suppresses descendant hits before another render pulse.
    click(220, 265);
    expect(events).toHaveLength(1);
    expect(runtime.canvasProgrammaticPointerAt(220, 265)).not.toBe(blocker);

    clip.tutorial.mouseChildren = true;
    blocker.removeEventListener('click', onClick);
    blocker.addEventListener('mouseWheel', event => events.push(event));
    runtime.renderDisplayTree(ctx, host);
    expect(runtime.canvasProgrammaticPointerAt(220, 265)).toBe(blocker);
    for (const listener of canvasListeners.wheel || []) {
      listener({ clientX: 220, clientY: 265, deltaMode: 1, deltaY: -2, preventDefault() {} });
    }
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ type: 'mouseWheel', target: blocker, stageX: 220, stageY: 265, delta: 2 });
    expect(events[1].localX).toBeCloseTo(360);
    expect(events[1].localY).toBeCloseTo(240);
    host.removeChild(clip);
    expect(runtime.canvasProgrammaticPointerAt(220, 265)).toBeNull();
  });

  it('picks transformed authored mouse and touch targets and cancels capture on unload', async () => {
    const translate = (x, y) => ({ a: 1, b: 0, c: 0, d: 1, tx: 20 * x, ty: 20 * y });
    const timelineJs = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId: 2, name: 'outer', matrix: translate(10, 0) }] }],
      characters: {
        1: { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 },
          draws: [{ fill: { type: 'solid', color: '#fff' }, path: [['M', 0, 0], ['L', 10, 0], ['L', 10, 10], ['Z']] }] },
        2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 3, name: 'inner', matrix: translate(5, 10) }] }] },
        3: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1 }] }] },
      },
    }, { stageW: 60, stageH: 50, frameRate: 24, frameCount: 1, embedded: true, sharedFactory: true });
    const factory = embeddedSwfFactorySource({
      stageW: 60, stageH: 50, frameRate: 24, sourceBytes: 8,
      assetManifest: [], symbolClasses: [], linkedBinaryData: [], exportAssets: [], timelineJs, actionScriptJs: '',
    });
    const windowHandlers = {}, canvasHandlers = {}, releasedIds = [];
    const canvas = {
      width: 200, height: 150, style: {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 150 }),
      addEventListener: (name, listener) => { (canvasHandlers[name] ||= []).push(listener); },
      setPointerCapture() {},
      releasePointerCapture: id => releasedIds.push(id),
    };
    const context = new Proxy({}, { get: (value, key) => value[key] || (() => {}) });
    const sandbox = {
      atob, setTimeout, clearTimeout,
      PointerEvent: class {}, Path2D: class { moveTo() {} lineTo() {} closePath() {} },
      addEventListener: (name, listener) => { (windowHandlers[name] ||= []).push(listener); },
      document: {
        readyState: 'complete',
        getElementById: id => id === 'stage' ? canvas : null,
        createElement: () => ({ getContext: () => context }),
      },
    };
    sandbox.window = sandbox;
    const runtime = runInNewContext(`${SWFLIB_SOURCE}
      __swoof_swflib.createEmbeddedMovieRuntime = ${createEmbeddedMovieRuntime.toString()};
      __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
      __swoof_swflib.createTimelineEngine = ${timelineEngineFactorySource()};
      const factory = ${factory};
      __swoof_swflib.registerCompiledSwf('RldTCggAAAA=', 8, 10,
        environment => factory(environment, () => Promise.resolve(), () => null));
      __swoof_swflib;
    `, sandbox);
    const { stage, builtins: { ByteArray, DisplayObject, Loader, Multitouch, SimpleButton, Sprite } } = runtime;
    const wrapper = stage.addChild(new Sprite());
    wrapper.x = 70;
    wrapper.y = 60;
    wrapper.rotation = 90;
    const loader = wrapper.addChild(new Loader());
    loader.scaleX = 2;
    const completed = new Promise((resolve, reject) => {
      loader.contentLoaderInfo.addEventListener('complete', resolve);
      loader.contentLoaderInfo.addEventListener('ioError', event => reject(new Error(event.text)));
    });
    const bytes = new ByteArray();
    for (const byte of [0x46, 0x57, 0x53, 10, 8, 0, 0, 0]) bytes.writeByte(byte);
    loader.loadBytes(bytes);
    await completed;
    const main = loader.content, inner = main.outer.inner;
    const wheelEvents = [];
    const recordWheel = event => wheelEvents.push(event);
    inner.addEventListener('mouseWheel', recordWheel);
    main._swoofTimeline.render();
    expect(runtime.canvasProgrammaticPointerAt(58, 98)).toBeNull();
    for (const listener of canvasHandlers.wheel || []) {
      listener({ clientX: 58, clientY: 98, deltaMode: 1, deltaY: 2, preventDefault() {} });
    }
    expect(wheelEvents).toHaveLength(1);
    expect(wheelEvents[0]).toMatchObject({ target: inner, stageX: 58, stageY: 98, delta: -2 });
    expect(wheelEvents[0].localX).toBeCloseTo(4);
    expect(wheelEvents[0].localY).toBeCloseTo(2);
    inner.removeEventListener('mouseWheel', recordWheel);
    inner.buttonMode = true;
    stage.frameRate = 24;
    runtime.pulseFrameEvents();
    const attachedTick = main._swoofTimeline._ticks;
    expect(attachedTick).toBe(1);
    wrapper.removeChild(loader);
    runtime.pulseFrameEvents();
    expect(main._swoofTimeline._ticks).toBe(attachedTick);
    wrapper.addChild(loader);
    runtime.pulseFrameEvents();
    expect(main._swoofTimeline._ticks).toBe(attachedTick + 1);
    const events = [];
    for (const type of ['mouseDown', 'mouseUp', 'click', 'releaseOutside', 'touchBegin', 'touchMove', 'touchEnd']) {
      inner.addEventListener(type, event => events.push(event));
    }
    main._swoofTimeline.render();
    function pointer(type, x, y, pointerId, pointerType = 'mouse', timeStamp) {
      const event = { clientX: x, clientY: y, pointerId, pointerType,
        timeStamp, isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, preventDefault() {} };
      for (const listener of (type === 'pointerup' ? windowHandlers : canvasHandlers)[type] || []) listener(event);
    }
    // Child point (19,12), transformed once by the scaled Loader and rotated wrapper.
    pointer('pointerdown', 58, 98, 1);
    pointer('pointerup', 58, 98, 1);
    expect(events.map(event => event.type)).toEqual(['mouseDown', 'mouseUp', 'click']);
    expect(events[0].localX).toBeCloseTo(4);
    expect(events[0].localY).toBeCloseTo(2);
    expect(events[0].stageX).toBe(58);
    expect(stage.focus).toBe(inner);

    const scripted = new SimpleButton();
    scripted.x = inner.x;
    scripted.y = inner.y;
    scripted.width = scripted.height = 10;
    main.outer.addChildAt(scripted, 0);
    main._swoofTimeline.render();
    expect(runtime.canvasProgrammaticPointerAt(58, 98)).toBe(inner);
    main.outer.setChildIndex(scripted, 1);
    main._swoofTimeline.render();
    expect(runtime.canvasProgrammaticPointerAt(58, 98)).toBe(scripted);
    main.outer.removeChild(scripted);
    main._swoofTimeline.render();

    const mask = wrapper.addChild(new DisplayObject());
    mask.x = 36;
    mask.y = 10;
    mask.width = mask.height = 4;
    inner.mask = mask;
    events.length = 0;
    pointer('pointerdown', 57, 104, 1);
    pointer('pointerup', 57, 104, 1);
    expect(events).toEqual([]);
    pointer('pointerdown', 58, 98, 1);
    pointer('pointerup', 58, 98, 1);
    expect(events.map(event => event.type)).toEqual(['mouseDown', 'mouseUp', 'click']);
    inner.mask = null;

    events.length = 0;
    pointer('pointerdown', 58, 98, 2);
    pointer('pointerup', 180, 140, 2);
    expect(events.map(event => event.type)).toEqual(['mouseDown', 'releaseOutside']);

    const gestures = [];
    inner.addEventListener('gestureZoom', event => gestures.push(event));
    Multitouch.mapTouchToMouse = false;
    const swipes = [];
    inner.addEventListener('gestureSwipe', event => swipes.push(event));
    pointer('pointerdown', 58, 98, 18, 'touch', 1000);
    pointer('pointerup', 115, 98, 18, 'touch', 1100);
    expect(swipes).toHaveLength(1);
    expect(swipes[0]).toMatchObject({ phase: 'all', target: inner, offsetX: 1, offsetY: 0, stageX: 115 });
    const twoFingerTaps = [];
    inner.addEventListener('gestureTwoFingerTap', event => twoFingerTaps.push(event));
    pointer('pointerdown', 58, 98, 19, 'touch');
    pointer('pointerdown', 58, 100, 20, 'touch');
    pointer('pointerup', 58, 100, 20, 'touch');
    pointer('pointerup', 58, 98, 19, 'touch');
    expect(twoFingerTaps).toHaveLength(1);
    expect(twoFingerTaps[0]).toMatchObject({ phase: 'all', target: inner, stageY: 99 });
    expect(twoFingerTaps[0].localX).toBeCloseTo(4.5);
    pointer('pointerdown', 58, 98, 21, 'touch');
    pointer('pointerdown', 58, 100, 22, 'touch');
    pointer('pointermove', 58, 104, 22, 'touch');
    expect(gestures.map(event => [event.phase, event.scaleX])).toEqual([['begin', 3]]);
    expect(gestures[0].target).toBe(inner);
    expect(gestures[0].localX).toBeCloseTo(5.5);
    Multitouch.inputMode = 'touchPoint';
    expect(gestures.map(event => event.phase)).toEqual(['begin', 'end']);
    pointer('pointerup', 58, 98, 21, 'touch');
    pointer('pointerup', 58, 104, 22, 'touch');

    const taps = [];
    inner.addEventListener('touchTap', event => taps.push(event));
    pointer('pointerdown', 58, 98, 23, 'touch');
    pointer('pointerup', 58, 98, 23, 'touch');
    expect(taps).toHaveLength(1);
    expect(taps[0].target).toBe(inner);
    expect(taps[0].localX).toBeCloseTo(4);

    events.length = 0;
    stage.focus = null;
    pointer('pointerdown', 58, 98, 3, 'touch');
    pointer('pointermove', 57, 100, 3, 'touch');
    expect(events.map(event => event.type)).toEqual(['touchBegin', 'touchMove']);
    expect(events[1].localX).toBeCloseTo(5);
    expect(events[1].localY).toBeCloseTo(3);
    expect(stage.focus).toBeNull();

    const unrelatedEnds = [];
    stage.addEventListener('touchEnd', event => {
      if (event.touchPointID === 5) unrelatedEnds.push(event.isTouchPointCanceled);
    });
    pointer('pointerdown', 180, 140, 5, 'touch');
    inner.startTouchDrag(5);
    const dragX = inner.x;
    pointer('pointerdown', 58, 98, 4);
    loader.unload();
    expect(events.map(event => event.type)).toEqual(['touchBegin', 'touchMove', 'mouseDown', 'mouseUp', 'touchEnd']);
    expect(events[4]).toMatchObject({ touchPointID: 3, isTouchPointCanceled: true });
    expect(releasedIds).toEqual([4, 3]);
    expect(stage.focus).toBeNull();
    expect(unrelatedEnds).toEqual([]);
    pointer('pointerup', 58, 98, 3, 'touch');
    pointer('pointerup', 58, 98, 4);
    pointer('pointermove', 190, 140, 5, 'touch');
    pointer('pointerup', 180, 140, 5, 'touch');
    expect(inner.x).toBe(dragX);
    expect(events).toHaveLength(5);
    expect(taps).toHaveLength(1);
    expect(unrelatedEnds).toEqual([false]);
  });
});

function mountEmbeddedAvm1Host() {
  const canvasListeners = {};
  const windowListeners = {};
  const focuses = [];
  const stageCanvas = {
    width: 200, height: 100, style: {}, tabIndex: -1,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
    addEventListener: (type, listener) => { (canvasListeners[type] ||= []).push(listener); },
    setPointerCapture() {},
    focus(options) { focuses.push(options || true); },
  };
  const movieCanvas = { width: 80, height: 40, style: {} };
  const calls = [];
  movieCanvas._swoofAvm1Embed = {
    move: (x, y) => calls.push(['move', x, y]),
    down: (x, y) => calls.push(['down', x, y]),
    up: (x, y, _event, cancelled) => calls.push(['up', x, y, !!cancelled]),
    wheel: (x, y, delta) => calls.push(['wheel', x, y, delta]),
    keyDown: event => calls.push(['keyDown', event.key]),
    keyUp: event => calls.push(['keyUp', event.key]),
  };
  const sandbox = {
    PointerEvent: class {},
    KeyboardEvent: class {},
    document: {
      readyState: 'complete',
      activeElement: null,
      getElementById: id => id === 'stage' ? stageCanvas : null,
      createElement: () => ({ getContext: () => null }),
    },
    addEventListener: (type, listener) => { (windowListeners[type] ||= []).push(listener); },
  };
  sandbox.window = sandbox;
  const { stage, MovieClip } = runInNewContext(`
    ${SWFLIB_SOURCE}
    ({ stage: __swoof_swflib.stage, MovieClip });
  `, sandbox);
  const clip = stage.addChild(new MovieClip());
  clip.x = 30;
  clip.y = 10;
  clip._swoofTimelineCanvas = movieCanvas;
  const pointer = (type, x, y, extra) => {
    const handlers = type === 'pointerup' || type === 'pointercancel' ? windowListeners : canvasListeners;
    handlers[type][0]({
      clientX: x, clientY: y, button: 0, buttons: type === 'pointerdown' ? 1 : 0,
      pointerId: 1, pointerType: 'mouse', isPrimary: true, preventDefault() {}, ...extra,
    });
  };
  const key = (type, keyName) => windowListeners[type][0]({
    key: keyName, code: 'KeyA', keyCode: 65, location: 0, preventDefault() {},
  });
  return { stage, clip, movieCanvas, calls, focuses, stageCanvas, pointer, key, canvasListeners };
}

it('forwards a host pointer and later keys into an embedded AVM1 movie', () => {
  const { calls, focuses, pointer, key, canvasListeners } = mountEmbeddedAvm1Host();
  pointer('pointerdown', 40, 20);
  expect(focuses.length).toBeGreaterThan(0);
  pointer('pointermove', 45, 22);
  pointer('pointerup', 45, 22);
  canvasListeners.wheel[0]({ clientX: 40, clientY: 20, deltaMode: 1, deltaY: -2, preventDefault() {} });
  key('keydown', 'a');
  key('keyup', 'a');
  expect(calls).toEqual([
    ['down', 10, 10],
    ['move', 15, 12],
    ['up', 15, 12, false],
    ['wheel', 10, 10, 2],
    ['keyDown', 'a'],
    ['keyUp', 'a'],
  ]);
});

it('routes Space into the sole embedded AVM1 movie before any pointer hit', () => {
  const { calls, key } = mountEmbeddedAvm1Host();
  key('keydown', ' ');
  key('keyup', ' ');
  expect(calls).toEqual([
    ['keyDown', ' '],
    ['keyUp', ' '],
  ]);
});

it('keeps forwarding embedded AVM1 move and up after the pointer leaves the child canvas', () => {
  const { calls, pointer } = mountEmbeddedAvm1Host();
  pointer('pointerdown', 40, 20);
  // Stage point (5, 5) is outside the child canvas at (30,10)-(110,50).
  pointer('pointermove', 5, 5);
  pointer('pointerup', 5, 5);
  expect(calls).toEqual([
    ['down', 10, 10],
    ['move', -25, -5],
    ['up', -25, -5, false],
  ]);
});
