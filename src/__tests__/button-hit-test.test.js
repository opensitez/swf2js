import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as acorn from 'acorn';
import { hitTestButtonGeometry, hitTestButtonRecords, dispatchAs3ClickToClip, resolveButtonRelease, buttonStateKey, generateTimelineEngine, timelineEngineFactorySource, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function triangle() {
  return {
    type: 'shape',
    bounds: { x: 0, y: 0, w: 10, h: 10 },
    draws: [{
      fill: { type: 'solid', color: '#fff' },
      path: [['M', 0, 0], ['L', 10, 0], ['L', 0, 10], ['Z']],
    }],
  };
}

describe('DefineButton2 hit-state geometry', () => {
  it('rejects points inside the character bounds but outside the hit shape', () => {
    const characters = { 1: triangle() };
    expect(hitTestButtonGeometry(characters, 1, null, 2, 2)).toBe(true);
    expect(hitTestButtonGeometry(characters, 1, null, 8, 8)).toBe(false);
  });

  it('flattens sharply curved strokes adaptively instead of relying on a coarse fixed sample', () => {
    const characters = {
      1: {
        type: 'shape',
        bounds: { x: 0, y: 0, w: 10000, h: 5000 },
        draws: [{ stroke: { width: 0.2 }, path: [['M', 0, 0], ['Q', 5000, 10000, 10000, 0]] }],
      },
    };
    const t = 0.02, u = 1 - t;
    const x = 2 * u * t * 5000 + t * t * 10000;
    const y = 2 * u * t * 10000;
    const tangentLength = Math.hypot(10000, 19200);
    const outsideX = x - 19200 / tangentLength;
    const outsideY = y + 10000 / tangentLength;

    expect(hitTestButtonGeometry(characters, 1, null, x, y)).toBe(true);
    expect(hitTestButtonGeometry(characters, 1, null, outsideX, outsideY)).toBe(false);
  });

  it('matches round, butt, and square line caps at both stroke endpoints', () => {
    const line = (startCap, endCap) => ({
      type: 'shape', bounds: { x: 0, y: -2, w: 12, h: 4 },
      draws: [{ stroke: { width: 2, startCap, endCap }, path: [['M', 0, 0], ['L', 10, 0]] }],
    });
    expect(hitTestButtonGeometry({ 1: line(0, 0) }, 1, null, -0.5, 0)).toBe(true);
    expect(hitTestButtonGeometry({ 1: line(1, 1) }, 1, null, -0.5, 0)).toBe(false);
    expect(hitTestButtonGeometry({ 1: line(2, 2) }, 1, null, -0.9, 0)).toBe(true);
    expect(hitTestButtonGeometry({ 1: line(2, 2) }, 1, null, -1.1, 0)).toBe(false);
    expect(hitTestButtonGeometry({ 1: line(1, 1) }, 1, null, 10.5, 0)).toBe(false);
    expect(hitTestButtonGeometry({ 1: line(0, 0) }, 1, null, 10.5, 0)).toBe(true);
    expect(hitTestButtonGeometry({ 1: line(2, 2) }, 1, null, 10.9, 0)).toBe(true);
    expect(hitTestButtonGeometry({ 1: line(2, 2) }, 1, null, 11.1, 0)).toBe(false);
    expect(hitTestButtonGeometry({ 1: line(0, 1) }, 1, null, -0.5, 0)).toBe(true);
    expect(hitTestButtonGeometry({ 1: line(0, 1) }, 1, null, 10.5, 0)).toBe(false);
    expect(hitTestButtonGeometry({ 1: line(1, 2) }, 1, null, -0.5, 0)).toBe(false);
    expect(hitTestButtonGeometry({ 1: line(1, 2) }, 1, null, 10.5, 0.9)).toBe(true);
  });

  it('uses round, bevel, and miter geometry at joins and honors the miter limit', () => {
    const corner = (joinStyle, miterLimit = 10) => ({
      type: 'shape', bounds: { x: 0, y: -2, w: 13, h: 13 },
      draws: [{ stroke: { width: 2, startCap: 1, endCap: 1, joinStyle, miterLimit },
        path: [['M', 0, 0], ['L', 10, 0], ['L', 10, 10]] }],
    });
    expect(hitTestButtonGeometry({ 1: corner(0) }, 1, null, 10.7, -0.7)).toBe(true);
    expect(hitTestButtonGeometry({ 1: corner(1) }, 1, null, 10.8, -0.8)).toBe(false);
    expect(hitTestButtonGeometry({ 1: corner(2, 10) }, 1, null, 10.8, -0.8)).toBe(true);
    expect(hitTestButtonGeometry({ 1: corner(2, 1) }, 1, null, 10.8, -0.8)).toBe(false);
  });

  it('applies the full state transform before testing shape geometry', () => {
    const characters = { 1: triangle() };
    // 90° rotation and 10px/20px translation (matrix translations are twips).
    const matrix = { a: 0, b: 1, c: -1, d: 0, tx: 200, ty: 400 };
    expect(hitTestButtonGeometry(characters, 1, matrix, 8, 22)).toBe(true);
    expect(hitTestButtonGeometry(characters, 1, matrix, 1, 22)).toBe(false);
  });

  it('recurses into the current hit-state sprite frame', () => {
    const characters = {
      1: triangle(),
      2: {
        type: 'sprite',
        frames: [{ frameIndex: 0, places: [{ depth: 1, characterId: 1, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 100, ty: 0 } }], removes: [] }],
      },
    };
    expect(hitTestButtonGeometry(characters, 2, null, 7, 2)).toBe(true);
    expect(hitTestButtonGeometry(characters, 2, null, 18, 8)).toBe(false);
  });

  it('unions geometry from multiple hit-state records', () => {
    const characters = { 1: triangle(), 2: triangle() };
    const records = [
      { characterId: 1, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 } },
      { characterId: 2, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 200, ty: 0 } },
    ];
    expect(hitTestButtonRecords(characters, records, null, 2, 2)).toBe(true);
    expect(hitTestButtonRecords(characters, records, null, 12, 2)).toBe(true);
    expect(hitTestButtonRecords(characters, records, null, 18, 8)).toBe(false);
  });

  it('dispatches bubbling AS3 CLICK with local and stage coordinates', () => {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { Sprite, MouseEvent } = runtime.builtins;
    const clip = new Sprite();
    let received = null;
    clip.addEventListener(MouseEvent.CLICK, (event) => { received = event; });
    const matrix = { a: 0, b: 1, c: -1, d: 0, tx: 200, ty: 400 };

    expect(dispatchAs3ClickToClip(clip, MouseEvent, matrix, { x: 8, y: 22 })).toBe(true);
    expect(received).toMatchObject({
      type: MouseEvent.CLICK, target: clip, stageX: 8, stageY: 22, localX: 2, localY: 2,
    });
  });

  it.each([[false, 100], [true, 100], [true, 200]])(
    'routes nested authored MovieClip and DefineButton events with shared factory %s and backing size %i', (sharedFactory, backingSize) => {
    const canvasHandlers = {}, windowHandlers = {};
    const canvas = {
      width: backingSize, height: backingSize, style: {},
      addEventListener(type, listener) { (canvasHandlers[type] ||= []).push(listener); },
      getBoundingClientRect() { return { left: 10, top: 20, width: 200, height: 200 }; },
      setPointerCapture() {},
    };
    const ctx = {
      canvas, setTransform() {}, fillRect() {}, fillText() {}, clearRect() {}, drawImage() {},
      save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, transform() {}, fill() {},
    };
    const sandbox = {
      ctx, STAGE_WIDTH: 100, STAGE_HEIGHT: 100, FRAME_RATE: 30, BACKGROUND: '#000',
      ASSETS: [], SYMBOL_CLASSES: [], loaded: [],
      Path2D: class { moveTo() {} lineTo() {} closePath() {} },
      requestAnimationFrame: () => 1,
    };
    sandbox.window = sandbox;
    sandbox.PointerEvent = function () {};
    sandbox.document = {
      getElementById: (id) => id === 'stage' ? canvas : null,
      createElement: () => ({ getContext: () => null }),
    };
    sandbox.addEventListener = (type, listener) => { (windowHandlers[type] ||= []).push(listener); };
    runInNewContext(SWFLIB_SOURCE, sandbox);
    if (sharedFactory) {
      runInNewContext(`
        __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
        __swoof_swflib.createTimelineEngine = ${timelineEngineFactorySource()};
      `, sandbox);
    }
    const { stage, builtins: { MovieClip, MouseEvent, SimpleButton, Bitmap, BitmapData, Multitouch, TouchEvent } } = sandbox.__swoof_swflib;
    const main = stage.addChild(new MovieClip());
    main._swoofHostTimeline = true;
    let legacyReleases = 0;
    main.ClickPlay = () => { legacyReleases++; };
    sandbox.root = main;
    sandbox.__swoof = { main, root: main };
    const translate = (x, y) => ({ a: 1, b: 0, c: 0, d: 1, tx: x * 20, ty: y * 20 });
    const engine = generateTimelineEngine({
      frames: [
        { frameIndex: 0, places: [
          { depth: 1, characterId: 2, name: 'preloader', matrix: translate(20, 10) },
          { depth: 2, characterId: 3, name: 'playButton_mc', matrix: translate(5, 70) },
        ] },
        { frameIndex: 1, removes: [2], places: [
          { depth: 2, characterId: 3, name: 'playButton_mc', matrix: translate(5, 70) },
        ] },
        { frameIndex: 2, places: [{ depth: 2, move: true, matrix: translate(5, 70) }] },
      ],
      characters: {
        1: triangle(),
        2: { type: 'sprite', frames: [{ places: [
          { depth: 1, characterId: 3, name: 'startB', matrix: { a: 0, b: 1, c: -1, d: 0, tx: 200, ty: 200 } },
          { depth: 2, characterId: 3, name: 'logoB', matrix: translate(40, 10) },
          { depth: 3, characterId: 4, name: 'playGame', matrix: translate(40, 40) },
          { depth: 4, characterId: 3, name: 'hoverB', matrix: translate(15, 27) },
          { depth: 5, characterId: 4, matrix: translate(55, 75) },
        ] }] },
        3: { type: 'sprite', frames: [
          { label: '_up', places: [{ depth: 1, characterId: 1 }] },
          { label: '_over', places: [{ depth: 1, characterId: 1 }] },
          { label: '_down', places: [{ depth: 1, characterId: 1 }] },
          { label: '_hit', places: [{ depth: 1, characterId: 1, matrix: translate(70, 70) }] },
        ] },
        4: { type: 'button', buttonUp: { characterId: 1 }, buttonHitStates: [{ characterId: 1 }] },
      },
    }, { stageW: 100, stageH: 100, frameRate: 30, frameCount: 3, backgroundColor: '#000', sharedFactory });
    runInNewContext(`${engine}\ntimeline.enter();`, sandbox);
    const { startB, logoB, playGame, hoverB } = main.preloader;
    const received = [];
    startB.addEventListener(MouseEvent.MOUSE_UP, (event) => {
      received.push(['up', event.target, event.stageX, event.stageY, event.localX, event.localY]);
    });
    startB.addEventListener(MouseEvent.CLICK, () => received.push(['click']));
    startB.addEventListener(MouseEvent.RELEASE_OUTSIDE, () => received.push(['outside']));
    logoB.addEventListener(MouseEvent.MOUSE_DOWN, (event) => {
      received.push(['logo down', event.target, event.buttonDown, event.shiftKey]);
    });
    playGame.addEventListener(MouseEvent.CLICK, (event) => {
      received.push(['play', event.target, event.localX, event.localY]);
    });
    sandbox.timeline.render();
    const cssScale = 200 / backingSize;
    const pointer = (type, x, y, extra = {}) => {
      const event = { target: canvas, pointerId: 4, button: 0,
        clientX: 10 + x * cssScale, clientY: 20 + y * cssScale, preventDefault() {}, ...extra };
      for (const listener of windowHandlers[type] || []) listener(event);
      for (const listener of canvasHandlers[type] || []) listener(event);
    };
    const touches = [];
    const recordTouch = event => touches.push([
      event.type, event.target.name, event.touchPointID, event.localX, event.localY, event.isTouchPointCanceled,
    ]);
    const touchTypes = [TouchEvent.TOUCH_BEGIN, TouchEvent.TOUCH_MOVE, TouchEvent.TOUCH_END];
    for (const type of touchTypes) main.preloader.addEventListener(type, recordTouch);
    Multitouch.inputMode = 'touchPoint';
    Multitouch.mapTouchToMouse = false;
    sandbox.timeline.render();
    const touch = (type, x, y, id) => pointer(type, x, y, { pointerType: 'touch', pointerId: id, isPrimary: id === 4 });
    touch('pointerdown', 28, 22, 4);
    touch('pointerdown', 37, 39, 9);
    touch('pointermove', 62, 22, 4);
    touch('pointercancel', 0, 0, 9);
    touch('pointerup', 62, 22, 4);
    expect(touches).toEqual([
      ['touchBegin', 'startB', 4, 2, 2, false],
      ['touchBegin', 'hoverB', 9, 2, 2, false],
      ['touchMove', 'logoB', 4, 2, 2, false],
      ['touchEnd', 'hoverB', 9, 2, 2, true],
      ['touchEnd', 'logoB', 4, 2, 2, false],
    ]);
    expect(received).toEqual([]);
    expect(stage.focus).toBeNull();
    expect(canvas.style.cursor).toBe('auto');
    for (const type of touchTypes) main.preloader.removeEventListener(type, recordTouch);
    Multitouch.inputMode = 'gesture';
    Multitouch.mapTouchToMouse = true;
    hoverB.buttonMode = true;
    sandbox.timeline.render();
    const states = [];
    const recordState = event => states.push([event.type, hoverB.currentFrameLabel]);
    for (const type of ['mouseOver', 'mouseDown', 'mouseUp', 'click', 'releaseOutside']) {
      hoverB.addEventListener(type, recordState);
    }
    pointer('pointermove', 37, 39);
    expect(canvas.style.cursor).toBe('pointer');
    expect(hoverB.currentFrameLabel).toBe('_over');
    expect(logoB.currentFrameLabel).toBe('_up');
    pointer('pointerdown', 37, 39);
    expect(hoverB.currentFrameLabel).toBe('_down');
    pointer('pointermove', 99, 99, { buttons: 1 });
    expect(hoverB.currentFrameLabel).toBe('_over');
    pointer('pointermove', 37, 39, { buttons: 1 });
    expect(hoverB.currentFrameLabel).toBe('_down');
    pointer('pointerup', 37, 39);
    expect(states.splice(0)).toEqual([
      ['mouseOver', '_over'], ['mouseDown', '_down'], ['mouseOver', '_down'],
      ['mouseUp', '_over'], ['click', '_over'],
    ]);
    expect(stage.focus).toBe(hoverB);
    let keyClicks = 0;
    const countKeyClick = () => keyClicks++;
    hoverB.addEventListener(MouseEvent.CLICK, countKeyClick);
    windowHandlers.keydown[0]({ key: 'Enter' });
    expect(keyClicks).toBe(0);
    expect(hoverB.currentFrameLabel).toBe('_down');
    windowHandlers.keyup[0]({ key: 'Enter' });
    expect(keyClicks).toBe(1);
    expect(states.splice(0)).toEqual([['mouseDown', '_down'], ['mouseUp', '_over'], ['click', '_over']]);
    hoverB.removeEventListener(MouseEvent.CLICK, countKeyClick);
    pointer('pointerdown', 37, 39);
    pointer('pointerup', 99, 99);
    expect(states.splice(0)).toEqual([['mouseDown', '_down'], ['releaseOutside', '_up']]);
    windowHandlers.keydown[0]({ key: ' ' });
    expect(hoverB.currentFrameLabel).toBe('_down');
    stage.focus = null;
    windowHandlers.keyup[0]({ key: ' ' });
    expect(states.splice(0)).toEqual([['mouseDown', '_down'], ['mouseUp', '_up']]);
    hoverB.gotoAndStop('_hit');
    expect(hoverB.currentFrameLabel).toBe('_hit');
    sandbox.timeline.render();
    pointer('pointermove', 37, 39);
    expect(canvas.style.cursor).toBe('auto');
    hoverB.gotoAndStop('_up');
    sandbox.timeline.render();
    hoverB.buttonMode = false;
    expect(canvas.style.cursor).toBe('auto');
    for (const type of ['mouseOver', 'mouseDown', 'mouseUp', 'click', 'releaseOutside']) {
      hoverB.removeEventListener(type, recordState);
    }
    pointer('pointerleave', 101, 101);
    sandbox.timeline.render();
    hoverB.tabEnabled = true;
    stage.focus = hoverB;
    const mouseFocus = [];
    stage.addEventListener('mouseFocusChange', event => mouseFocus.push([event.target, event.relatedObject]));
    pointer('pointerdown', 22, 28); // Within bounds, outside the triangle
    pointer('pointerup', 22, 28);
    expect(received).toEqual([]);
    expect(stage.focus).toBeNull();
    expect(mouseFocus.splice(0)).toEqual([[hoverB, null]]);

    stage.focus = hoverB;
    pointer('pointerdown', 62, 22, { shiftKey: true });
    pointer('pointerup', 62, 22);
    expect(stage.focus).toBeNull();
    expect(mouseFocus.splice(0)).toEqual([[hoverB, logoB]]);
    pointer('pointerdown', 28, 22);
    pointer('pointerup', 28, 22, { pointerId: 9 });
    pointer('pointerup', 28, 22);
    pointer('pointerdown', 28, 22);
    pointer('pointerup', 90, 90);
    pointer('pointerdown', 28, 22);
    pointer('pointercancel', 28, 22);
    pointer('pointerdown', 62, 52);
    pointer('pointerup', 62, 52);
    pointer('pointerdown', 7, 72);
    pointer('pointerup', 7, 72);
    expect(legacyReleases).toBe(1);
    expect(received).toEqual([
      ['logo down', logoB, true, true],
      ['up', startB, 28, 22, 2, 2],
      ['click'],
      ['outside'],
      ['play', playGame, 2, 2],
    ]);
    pointer('pointerleave', 101, 101);
    const hover = [], moves = [];
    logoB.addEventListener(MouseEvent.MOUSE_MOVE, event => moves.push([event.stageX, event.localX]));
    for (const clip of [main.preloader, hoverB, logoB]) {
      for (const type of [MouseEvent.ROLL_OVER, MouseEvent.ROLL_OUT, MouseEvent.MOUSE_OVER, MouseEvent.MOUSE_OUT]) {
        clip.addEventListener(type, event => hover.push([
          event.type, event.currentTarget.name, event.target.name, event.relatedObject?.name ?? null,
          event.bubbles, event.buttonDown, event.shiftKey,
          event.localX, event.localY, event.stageX, event.stageY,
        ]));
      }
    }
    sandbox.timeline.render();
    pointer('pointermove', 37, 39, { shiftKey: true });
    expect(hover).toEqual([
      ['rollOver', 'preloader', 'preloader', null, false, false, true, 17, 29, 37, 39],
      ['rollOver', 'hoverB', 'hoverB', null, false, false, true, 2, 2, 37, 39],
      ['mouseOver', 'hoverB', 'hoverB', null, true, false, true, 2, 2, 37, 39],
      ['mouseOver', 'preloader', 'hoverB', null, true, false, true, 2, 2, 37, 39],
    ]);
    hover.length = 0;
    pointer('pointermove', 62, 22, { buttons: 1 });
    expect(hover.map(event => event[5])).toEqual([true, true, true, true, true, true]);
    expect(hover.map(event => event.slice(0, 5))).toEqual([
      ['mouseOut', 'hoverB', 'hoverB', 'logoB', true],
      ['mouseOut', 'preloader', 'hoverB', 'logoB', true],
      ['rollOut', 'hoverB', 'hoverB', 'logoB', false],
      ['rollOver', 'logoB', 'logoB', 'hoverB', false],
      ['mouseOver', 'logoB', 'logoB', 'hoverB', true],
      ['mouseOver', 'preloader', 'logoB', 'hoverB', true],
    ]);
    hover.length = 0;
    pointer('pointermove', 63, 22);
    expect(hover).toEqual([]);
    expect(moves).toEqual([[62, 2], [63, 3]]);
    const otherPrimary = { pointerId: 7, pointerType: 'pen', isPrimary: true };
    pointer('pointerleave', 101, 101, otherPrimary);
    pointer('pointercancel', 101, 101, otherPrimary);
    expect(hover).toEqual([]);
    pointer('pointerleave', 101, 101);
    expect(hover.map(event => event.slice(0, 5))).toEqual([
      ['mouseOut', 'logoB', 'logoB', null, true],
      ['mouseOut', 'preloader', 'logoB', null, true],
      ['rollOut', 'logoB', 'logoB', null, false],
      ['rollOut', 'preloader', 'preloader', null, false],
    ]);
    const nativeButton = new SimpleButton();
    nativeButton.name = 'programmatic';
    nativeButton.x = 80;
    nativeButton.y = 10;
    nativeButton.width = 12;
    nativeButton.height = 12;
    main.preloader.addChild(nativeButton);
    for (const type of [MouseEvent.ROLL_OVER, MouseEvent.ROLL_OUT, MouseEvent.MOUSE_OVER, MouseEvent.MOUSE_OUT]) {
      nativeButton.addEventListener(type, event => hover.push([
        event.type, event.currentTarget.name, event.target.name, event.relatedObject?.name ?? null, event.bubbles,
      ]));
    }
    let nativeClicks = 0, authoredClicks = 0;
    nativeButton.addEventListener(MouseEvent.CLICK, () => { nativeClicks++; });
    logoB.addEventListener(MouseEvent.CLICK, () => { authoredClicks++; });
    pointer('pointermove', 62, 22);
    hover.length = 0;
    moves.length = 0;

    nativeButton.x = 40;
    sandbox.timeline.render();
    expect(canvas.style.cursor).toBe('pointer');
    expect(hover.map(event => event.slice(0, 5))).toEqual([
      ['mouseOut', 'logoB', 'logoB', 'programmatic', true],
      ['mouseOut', 'preloader', 'logoB', 'programmatic', true],
      ['rollOut', 'logoB', 'logoB', 'programmatic', false],
      ['rollOver', 'programmatic', 'programmatic', 'logoB', false],
      ['mouseOver', 'programmatic', 'programmatic', 'logoB', true],
      ['mouseOver', 'preloader', 'programmatic', 'logoB', true],
    ]);
    pointer('pointerdown', 62, 22);
    pointer('pointerup', 62, 22);
    expect([nativeClicks, authoredClicks]).toEqual([1, 0]);

    hover.length = 0;
    nativeButton.x = 80;
    sandbox.timeline.render();
    expect(canvas.style.cursor).toBe('auto');
    expect(hover.map(event => event.slice(0, 5))).toEqual([
      ['mouseOut', 'programmatic', 'programmatic', 'logoB', true],
      ['mouseOut', 'preloader', 'programmatic', 'logoB', true],
      ['rollOut', 'programmatic', 'programmatic', 'logoB', false],
      ['rollOver', 'logoB', 'logoB', 'programmatic', false],
      ['mouseOver', 'logoB', 'logoB', 'programmatic', true],
      ['mouseOver', 'preloader', 'logoB', 'programmatic', true],
    ]);
    expect(moves).toEqual([]);

    hover.length = 0;
    main.preloader.x = 0;
    sandbox.timeline.render();
    expect(hover.map(event => event.slice(0, 5))).toEqual([
      ['mouseOut', 'logoB', 'logoB', null, true],
      ['mouseOut', 'preloader', 'logoB', null, true],
      ['rollOut', 'logoB', 'logoB', null, false],
      ['rollOut', 'preloader', 'preloader', null, false],
    ]);
    hover.length = 0;
    pointer('pointerleave', 101, 101);
    main.preloader.x = 20;
    sandbox.timeline.render();
    expect(hover).toEqual([]);
    const stencil = stage.addChild(new Bitmap(new BitmapData(3, 3, true, 0xffffffff)));
    stencil.x = 61; stencil.y = 21;
    logoB.mask = stencil;
    pointer('pointermove', 62, 22);
    expect(hover.some(event => event[0] === 'mouseOver' && event[2] === 'logoB')).toBe(true);
    hover.length = 0;
    pointer('pointermove', 66, 22);
    expect(hover.map(event => event.slice(0, 5))).toEqual([
      ['mouseOut', 'logoB', 'logoB', null, true],
      ['mouseOut', 'preloader', 'logoB', null, true],
      ['rollOut', 'logoB', 'logoB', null, false],
      ['rollOut', 'preloader', 'preloader', null, false],
    ]);
    pointer('pointerdown', 66, 22);
    pointer('pointerup', 66, 22);
    expect(authoredClicks).toBe(0);
    Multitouch.mapTouchToMouse = false;
    pointer('pointerdown', 62, 22, { pointerType: 'touch' });
    pointer('pointerup', 62, 22, { pointerType: 'touch' });
    expect(authoredClicks).toBe(0);
    Multitouch.mapTouchToMouse = true;
    pointer('pointerdown', 62, 22, { pointerType: 'touch' });
    pointer('pointerup', 62, 22, { pointerType: 'touch' });
    expect(authoredClicks).toBe(1);

    pointer('pointerdown', 62, 22);
    logoB.mouseEnabled = false;
    pointer('pointerup', 62, 22);
    expect(authoredClicks).toBe(1);
    logoB.mouseEnabled = true;
    sandbox.timeline.render();
    pointer('pointerdown', 62, 22);
    pointer('pointerup', 62, 22);
    expect(authoredClicks).toBe(2);

    let buttonPresses = 0, buttonClicks = 0;
    playGame.addEventListener(MouseEvent.MOUSE_DOWN, () => buttonPresses++);
    playGame.addEventListener(MouseEvent.CLICK, () => buttonClicks++);
    for (const property of ['mouseEnabled', 'enabled']) {
      playGame[property] = false;
      pointer('pointerdown', 62, 52);
      pointer('pointerup', 62, 52);
      expect([buttonPresses, buttonClicks]).toEqual([0, 0]);
      playGame[property] = true;
    }
    pointer('pointerdown', 62, 52);
    playGame.enabled = false;
    pointer('pointerup', 62, 52);
    expect([buttonPresses, buttonClicks]).toEqual([1, 0]);
    playGame.enabled = true;
    pointer('pointerdown', 62, 52);
    pointer('pointerup', 62, 52);
    expect([buttonPresses, buttonClicks]).toEqual([2, 1]);

    const oldPlay = main.playButton_mc;
    const transitions = [];
    const remember = event => transitions.push([event.type, event.target, event.relatedObject]);
    oldPlay.buttonMode = true;
    oldPlay.addEventListener(MouseEvent.MOUSE_OUT, remember);
    oldPlay.addEventListener(MouseEvent.ROLL_OUT, remember);
    main.addEventListener('added', event => {
      if (event.target.name !== 'playButton_mc') return;
      event.target.buttonMode = true;
      event.target.addEventListener(MouseEvent.MOUSE_OVER, remember);
      event.target.addEventListener(MouseEvent.ROLL_OVER, remember);
    });
    pointer('pointermove', 7, 72);
    sandbox.timeline.gotoAndStop(2);
    const newPlay = main.playButton_mc;
    expect(newPlay).not.toBe(oldPlay);
    expect(transitions).toEqual([
      ['mouseOut', oldPlay, newPlay],
      ['rollOut', oldPlay, newPlay],
      ['rollOver', newPlay, oldPlay],
      ['mouseOver', newPlay, oldPlay],
    ]);
    sandbox.timeline.render();
    sandbox.timeline.gotoAndStop(3);
    expect(main.playButton_mc).toBe(newPlay);
    expect(transitions).toHaveLength(4);

    const unnamedEvents = [];
    for (const type of ['mouseDown', 'mouseUp', 'click']) {
      stage.addEventListener(type, event => unnamedEvents.push([
        event.type, event.target, event.localX, event.localY, event.stageX, event.stageY,
      ]));
    }
    pointer('pointerdown', 77, 87);
    pointer('pointerup', 77, 87);
    expect(unnamedEvents).toEqual([
      ['mouseDown', main.preloader, 57, 77, 77, 87],
      ['mouseUp', main.preloader, 57, 77, 77, 87],
      ['click', main.preloader, 57, 77, 77, 87],
    ]);

    const primary = [];
    for (const type of ['mouseDown', 'mouseMove', 'mouseUp', 'click']) {
      stage.addEventListener(type, event => primary.push([
        event.type, event.target, event.stageX, event.stageY, event.buttonDown,
      ]));
    }
    pointer('pointermove', 95, 96, { buttons: 0 });
    pointer('pointerdown', 95, 96, { buttons: 1 });
    pointer('pointermove', 96, 97, { buttons: 1 });
    pointer('pointerup', 96, 97, { buttons: 0 });
    pointer('pointermove', 205, 205);
    expect(primary.splice(0)).toEqual([
      ['mouseMove', stage, 95, 96, false],
      ['mouseDown', stage, 95, 96, true],
      ['mouseMove', stage, 96, 97, true],
      ['mouseUp', stage, 96, 97, false],
      ['click', stage, 96, 97, false],
    ]);

    pointer('pointerdown', 95, 96);
    pointer('pointercancel', 95, 96);
    pointer('pointerup', 95, 96);
    pointer('pointerdown', 95, 96);
    pointer('pointerup', 205, 205);
    expect(primary.splice(0)).toEqual([
      ['mouseDown', stage, 95, 96, true], ['mouseUp', stage, 95, 96, false],
      ['mouseDown', stage, 95, 96, true],
    ]);

    // An earlier handler may reveal authored artwork during the same DOM event.
    logoB.visible = false;
    sandbox.timeline.render();
    const revealLogo = event => {
      if (event.target !== stage) return;
      logoB.visible = true;
      sandbox.timeline.render();
    };
    stage.addEventListener(MouseEvent.MOUSE_DOWN, revealLogo);
    pointer('pointerdown', 62, 22);
    expect(primary.splice(0)).toEqual([['mouseDown', stage, 62, 22, true]]);
    stage.removeEventListener(MouseEvent.MOUSE_DOWN, revealLogo);
    pointer('pointermove', 62, 22, { buttons: 1 });
    pointer('pointerup', 62, 22);
    expect(primary.splice(0)).toEqual([
      ['mouseMove', logoB, 62, 22, true], ['mouseUp', logoB, 62, 22, false],
    ]);

    // A release originally sent to Stage cannot complete an authored button click.
    const outside = [];
    logoB.addEventListener(MouseEvent.RELEASE_OUTSIDE, event => outside.push(event.target));
    pointer('pointerdown', 62, 22);
    logoB.visible = false;
    sandbox.timeline.render();
    stage.addEventListener(MouseEvent.MOUSE_UP, revealLogo);
    pointer('pointerup', 62, 22);
    stage.removeEventListener(MouseEvent.MOUSE_UP, revealLogo);
    expect(primary).toEqual([
      ['mouseDown', logoB, 62, 22, true], ['mouseUp', stage, 62, 22, false],
    ]);
    expect(outside).toEqual([logoB]);
  });

  it('does not treat a cancelled touch/pointer sequence as a click release', () => {
    expect(resolveButtonRelease('button-1', 'button-1')).toEqual({ capturedKey: 'button-1', releasedInside: true });
    expect(resolveButtonRelease('button-1', null)).toEqual({ capturedKey: 'button-1', releasedInside: false });
    expect(resolveButtonRelease('button-1', 'button-1', true)).toEqual({ capturedKey: 'button-1', releasedInside: false });
    const timeline = generateTimelineEngine({ frames: [], characters: {} }, {
      frameRate: 30, frameCount: 1, stageW: 100, stageH: 100, backgroundColor: '#000000',
    });
    expect(timeline).toContain("target.addEventListener('pointercancel', function (ev) { release(ev, true); });");
    expect(timeline).toContain("if (cancelled) {\n          _buttonInputStates[capturedKey] = 'idle';");
    expect(timeline).toContain("fireHudEvent(pressed, 'releaseOutside', null, point)");
  });

  it('keeps unnamed instances of the same button on independent state keys', () => {
    const first = buttonStateKey(42, '', '3:42');
    const second = buttonStateKey(42, '', '9:42');
    expect(first).not.toBe(second);
    expect(buttonStateKey(42, 'renamed', '3:42')).toBe(first);
    expect(buttonStateKey(42, '', '3:42', 1)).not.toBe(first);
    const timeline = generateTimelineEngine({ frames: [], characters: {} }, {
      frameRate: 30, frameCount: 1, stageW: 100, stageH: 100, backgroundColor: '#000000',
    });
    expect(timeline).toContain("item.key + ':' + e.characterId");
    expect(timeline).toContain('buttonInstanceKey(clip, characterId, name, instancePath, placeEffects?.birthFrame)');
  });

  it('retains all decoded hit records in Button CharacterInfo', () => {
    const bytes = [
      7, 0, 0, 0, 0,
      0x08, 1, 0, 1, 0, 0, 0, // hit record for shape 1, identity matrix/cxform
      0x08, 2, 0, 2, 0, 0, 0, // hit record for shape 2
      0,
    ];
    const symbols = new SymbolTable();
    symbols.set(7, { type: 'Button', characterId: 7, version: 2, rawData: Uint8Array.from(bytes) });
    const { characters } = buildDisplayList([], symbols);
    expect(characters['7'].buttonHitStates.map((record) => record.characterId)).toEqual([1, 2]);
  });

  it('paints each visual record in depth order and keeps hit-only art off the stage', () => {
    const symbols = new SymbolTable();
    const record = (flags, character, depth) => [flags, character, 0, depth, 0, 0, 0];
    const bytes = [7, 0, 0, 0, 0, ...record(7, 2, 3), ...record(1, 1, 1),
      ...record(2, 3, 1), ...record(4, 4, 1), ...record(8, 5, 2), 0];
    symbols.set(7, { type: 'Button', characterId: 7, version: 2, rawData: Uint8Array.from(bytes) });
    const { characters } = buildDisplayList([], symbols);
    for (let id = 1; id <= 5; id++) characters[id] = { ...triangle(), type: 'bitmap', assetId: id };
    const handlers = {}, painted = [], animationFrames = [];
    const canvas = { width: 100, height: 100, style: {}, setPointerCapture() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
      addEventListener(type, fn) { handlers[type] = fn; } };
    const ctx = { canvas, globalAlpha: 1, save() {}, restore() {}, clearRect() {}, fillRect() {}, setTransform() {},
      drawImage(image) { painted.push(image.id); } };
    const sandbox = { ctx, STAGE_WIDTH: 100, STAGE_HEIGHT: 100, FRAME_RATE: 24, BACKGROUND: '#000',
      requestAnimationFrame(callback) { return animationFrames.push(callback); }, PointerEvent: function () {},
      document: { getElementById: id => id === 'stage' ? canvas : null, createElement: () => ({ getContext: () => null }) },
      loaded: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [i + 1, { id: i + 1 }])),
    };
    sandbox.window = sandbox;
    sandbox.addEventListener = () => {};
    const engine = generateTimelineEngine({ frames: [{ places: [{ depth: 1, characterId: 7 }] }], characters }, {});
    runInNewContext(`${engine}\ntimeline.enter();`, sandbox);
    expect(painted.splice(0)).toEqual([1, 2]);
    const point = { clientX: 4, clientY: 4, pointerId: 1, button: 0, target: canvas, preventDefault() {} };
    handlers.pointermove(point);
    expect(painted.splice(0)).toEqual([3, 2]);
    handlers.pointerdown(point);
    expect(painted.splice(0)).toEqual([4, 2]);

    runInNewContext('timeline.start();', sandbox);
    handlers.pointermove(point);
    handlers.pointermove(point);
    handlers.pointermove(point);
    expect(painted).toEqual([]);
    animationFrames.shift()(0);
    expect(painted.splice(0)).toEqual([4, 2]);

    animationFrames.shift()(1000);
    expect(runInNewContext('timeline._ticks', sandbox)).toBe(3);
    expect(painted.splice(0)).toEqual([4, 2]);
    animationFrames.shift()(1010);
    expect(painted).toEqual([]);
  });

  it('advances instance-local visual records, preserves shared records, and freezes the hit timeline', () => {
    const matrix = (x, y) => ({ a: 1, b: 0, c: 0, d: 1, tx: x * 20, ty: y * 20 });
    const sprite = (ids) => ({ type: 'sprite', frames: ids.map((id, index) => ({
      frameIndex: index, places: [{ depth: 1, characterId: id }],
    })) });
    const shared = { depth: 2, characterId: 17 };
    const characters = {
      8: sprite([1, 2, 3]),
      9: { ...sprite([4, 5, 6]), buttonVisualStopFrame: 1 },
      10: sprite([11, 12, 13]),
      14: triangle(),
      15: { type: 'sprite', frames: [
        { frameIndex: 0, places: [{ depth: 1, characterId: 14 }] },
        { frameIndex: 1, places: [{ depth: 1, move: true, matrix: matrix(200, 0) }] },
      ] },
      16: { type: 'button', buttonStates: {
        up: [{ depth: 1, characterId: 19 }, shared],
        over: [{ depth: 1, characterId: 18 }, shared],
        down: [{ depth: 1, characterId: 18 }, shared],
      }, buttonHitStates: [{ depth: 1, characterId: 15 }] },
      17: sprite([10]),
      18: sprite([9]),
      19: { type: 'sprite', frames: [
        { frameIndex: 0, places: [{ depth: 1, characterId: 8 }] },
        { frameIndex: 1 },
        { frameIndex: 2, places: [{ depth: 1, characterId: 8 }] },
        { frameIndex: 3 },
      ] },
    };
    const ids = [1, 2, 3, 4, 5, 6, 11, 12, 13];
    for (const id of ids) characters[id] = { type: 'bitmap', assetId: id };
    const handlers = {}, painted = [];
    const canvas = { width: 100, height: 100, style: {}, setPointerCapture() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
      addEventListener(type, fn) { handlers[type] = fn; } };
    const ctx = { canvas, globalAlpha: 1, save() {}, restore() {}, clearRect() {}, fillRect() {}, setTransform() {},
      drawImage(image) { painted.push(image.id); } };
    const sandbox = { ctx, STAGE_WIDTH: 100, STAGE_HEIGHT: 100, FRAME_RATE: 24, BACKGROUND: '#000',
      requestAnimationFrame: () => 1, PointerEvent: function () {}, addEventListener() {},
      document: { getElementById: id => id === 'stage' ? canvas : null, createElement: () => ({ getContext: () => null }) },
      loaded: Object.fromEntries(ids.map(id => [id, { id }])),
    };
    sandbox.window = sandbox;
    const engine = generateTimelineEngine({ frames: [{ places: [
      { depth: 1, characterId: 16, matrix: matrix(5, 5) },
      { depth: 2, characterId: 16, matrix: matrix(55, 5) },
    ] }], characters }, { frameCount: 1, stageW: 100, stageH: 100 });
    runInNewContext(`${engine}\nensureSpritePlay(15, 2);\nensureSpritePlay(9, 3);\ntimeline.enter();`, sandbox);
    const lastPaint = () => painted.slice(-4);
    const pointer = (type, x, y) => handlers[type]({
      target: canvas, pointerId: 1, button: 0, clientX: x, clientY: y, preventDefault() {},
    });
    expect(lastPaint()).toEqual([1, 11, 1, 11]);
    sandbox.timeline.tick();
    expect(lastPaint()).toEqual([2, 12, 2, 12]);
    pointer('pointermove', 7, 7);
    expect(lastPaint()).toEqual([4, 12, 2, 12]);
    pointer('pointerdown', 7, 7);
    sandbox.timeline.tick();
    expect(lastPaint()).toEqual([5, 13, 1, 13]);
    pointer('pointerup', 7, 7);
    sandbox.timeline.tick();
    expect(lastPaint()).toEqual([5, 11, 2, 11]);
    pointer('pointermove', 30, 30);
    expect(lastPaint()).toEqual([1, 11, 2, 11]);
    sandbox.timeline.tick();
    pointer('pointermove', 7, 7);
    expect(lastPaint()).toEqual([4, 12, 1, 12]);
  });

  it('reads the stop frame of the real Learn to Fly button state sprites', async () => {
    const { doc } = await parse(readFileSync('archive/Swf/learn-to-fly.swf'));
    const { tags, symbolTable } = decode(doc);
    const { characters } = buildDisplayList(tags, symbolTable);
    expect(characters[138].buttonStates.up[0].characterId).toBe(132);
    expect(characters[138].buttonStates.over[0].characterId).toBe(136);
    expect([characters[132].buttonVisualStopFrame, characters[136].buttonVisualStopFrame]).toEqual([9, 4]);
  });

  it('retains the three authored Duck Life title labels above the button backgrounds', async () => {
    const diagnostics = new DiagnosticsCollector();
    const bytes = new Uint8Array(readFileSync('archive/flasharchive/Duck Life 1.swf'));
    const { doc } = await parse(bytes, diagnostics);
    const { tags, symbolTable } = decode(doc, diagnostics);
    const { characters } = buildDisplayList(tags, symbolTable, diagnostics);
    for (const [id, text] of [[40, 'Play'], [69, 'More Games'], [71, 'Download']]) {
      const states = characters[id].buttonStates;
      for (const records of Object.values(states)) {
        expect(records).toHaveLength(2);
        expect(characters[records[0].characterId].type).toBe('shape');
        expect(characters[records[1].characterId].text).toBe(text);
      }
    }
  });

  it('falls back to decoded bounds when shape geometry is unavailable', () => {
    const characters = { 1: { type: 'shape', bounds: { x: 1, y: 2, w: 4, h: 5 }, draws: [] } };
    expect(hitTestButtonGeometry(characters, 1, null, 2, 3)).toBe(true);
    expect(hitTestButtonGeometry(characters, 1, null, 8, 8)).toBe(false);
  });

  it('falls back to bounds for path commands the geometry checker does not support', () => {
    const characters = {
      1: {
        type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 },
        draws: [{ fill: { type: 'solid' }, path: [['M', 0, 0], ['C', 1, 1, 9, 9, 10, 10]] }],
      },
    };
    expect(hitTestButtonGeometry(characters, 1, null, 8, 8)).toBe(true);
  });

  it('keeps Knightmare Tower named sprite `link_jbIntro` on the canvas click path', async () => {
    const diagnostics = new DiagnosticsCollector();
    const bytes = new Uint8Array(readFileSync('archive/Swf/knightmare-tower.swf'));
    const { doc } = await parse(bytes, diagnostics);
    const { tags, symbolTable } = decode(doc, diagnostics);
    const displayList = buildDisplayList(tags, symbolTable, diagnostics);
    const placed = displayList.frames[51].places.find((entry) => entry.name === 'link_jbIntro');

    expect(placed).toMatchObject({ characterId: 66, name: 'link_jbIntro' });
    expect(displayList.characters[String(placed.characterId)].type).toBe('sprite');

    const actionscript = transpileActionScript(tags, diagnostics);
    expect(actionscript.fullJs).toContain('swoof.events.MouseEvent');
    const timeline = generateTimelineEngine(displayList, {
      frameRate: doc.header.frameRate, frameCount: doc.header.frameCount,
      stageW: 100, stageH: 100, backgroundColor: '#000000',
    });
    expect(timeline).toContain('clipHasPointerListener');
    expect(timeline).toContain('dispatchAs3Click');
    expect(timeline).toContain('event.stageX = point.x');
    expect(timeline).toContain('if (eventName === \'release\') dispatchAs3Click(item, point, nativeEvent)');
    expect(() => acorn.parse(`${actionscript.fullJs}\n${timeline}`, { ecmaVersion: 2020 })).not.toThrow();
  });

  it('defers nested SymbolClass frame-0 scripts until the instance is attached to Stage', () => {
    const timeline = generateTimelineEngine({ frames: [], characters: {} }, {
      frameRate: 30, frameCount: 1, stageW: 100, stageH: 100, backgroundColor: '#000000',
    });
    expect(timeline).toContain('as3DocumentReady() && clip.stage != null && !clip._swoofFrame0ScriptRun');
  });
});
