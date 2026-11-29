import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { embeddedSwfFactorySource } from '../emitter/embedded-swf.js';
import { createEmbeddedMovieRuntime } from '../runtime/embedded-movie-runtime.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { generateTimelineEngine, timelineEngineFactorySource, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

describe('embedded timeline input', () => {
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
    inner.buttonMode = true;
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
    expect(runtime.canvasPointerTargetAt(58, 98)).toBe(inner);
    main.outer.setChildIndex(scripted, 1);
    main._swoofTimeline.render();
    expect(runtime.canvasPointerTargetAt(58, 98)).toBe(scripted);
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
