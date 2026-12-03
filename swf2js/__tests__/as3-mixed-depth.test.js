import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

it('uses transformed script-added SymbolClass artwork for authored pointer and wheel hits', () => {
  const canvasListeners = {}, windowListeners = {};
  const record = (listeners, type, callback, options) => {
    (listeners[type] ||= []).push({ callback, capture: options === true || options?.capture === true });
  };
  const canvas = {
    width: 100, height: 100, style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    addEventListener: (...args) => record(canvasListeners, ...args),
  };
  const ctx = {
    canvas, globalAlpha: 1,
    setTransform() {}, fillRect() {}, clearRect() {}, transform() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {}, fill() {},
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  };
  const sandbox = {
    ctx, STAGE_WIDTH: 100, STAGE_HEIGHT: 100, FRAME_RATE: 24, BACKGROUND: '#000',
    ASSETS: [], SYMBOL_CLASSES: [{ id: 3, name: 'LinkedSkin' }], loaded: [], requestAnimationFrame: () => 1,
    PointerEvent: class {}, Path2D: class { moveTo() {} lineTo() {} closePath() {} rect() {} },
    addEventListener: (...args) => record(windowListeners, ...args),
    document: {
      readyState: 'complete', getElementById: id => id === 'stage' ? canvas : null,
      createElement: () => ({ getContext: () => null }),
    },
  };
  sandbox.window = sandbox;
  const engine = generateTimelineEngine({
    frames: [{ places: [{ depth: 1, characterId: 2, name: 'control',
      matrix: { a: 1.5, b: 0, c: 0, d: 1, tx: 200, ty: 140 } }] }],
    characters: {
      2: { type: 'sprite', frames: [{ places: [] }] },
      3: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 4 }] }] },
      4: { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 },
        draws: [{ fill: { type: 'solid', color: '#fff' }, path: [['M', 0, 0], ['L', 10, 0], ['L', 0, 10], ['Z']] }] },
    },
  }, { stageW: 100, stageH: 100, frameRate: 24, frameCount: 1 });
  const { stage, builtins, root, timeline, control, skin, stencil } = runInNewContext(SWFLIB_SOURCE + '\n' + engine + `
    var { stage, builtins } = __swoof_swflib;
    var root = stage.addChild(new builtins.MovieClip());
    root._swoofHostTimeline = true;
    window.__swoof = { root, main: root, timeline };
    globalThis.LinkedSkin = class LinkedSkin extends builtins.Sprite {
      constructor() { super(); __swoof_bindAs3SymbolInstance(this); }
    };
    timeline.enter();
    var control = root.control;
    control.buttonMode = true;
    var skin = control.addChild(new LinkedSkin());
    skin.mouseEnabled = false;
    skin.transform.matrix = new builtins.Matrix(1.2, 0.2, 0.1, 1, 21, 10);
    var stencil = stage.addChild(new LinkedSkin());
    timeline.render();
    ({ stage, builtins, root, timeline, control, skin, stencil });
  `, sandbox);
  const { Point } = builtins;
  const inside = skin.localToGlobal(new Point(3, 3));
  const pick = ({ x, y } = inside) => timeline.pickAuthoredPointer(x, y, false);
  expect(pick()).toBe(control);
  expect(pick(skin.localToGlobal(new Point(8, 8)))).not.toBe(control);

  const events = [];
  const primaryEvents = ['mouseDown', 'mouseUp', 'click'];
  const recordPrimary = event => events.push([event.type, event.target]);
  for (const type of primaryEvents) control.addEventListener(type, recordPrimary);
  function pointer(type, { x, y }, options = {}) {
    const event = { target: canvas, clientX: x, clientY: y, pointerId: 1, isPrimary: true,
      pointerType: 'mouse', button: 0, buttons: type === 'pointerdown' ? 1 : 0, deltaMode: 1, deltaY: 2,
      preventDefault() { this.defaultPrevented = true; }, ...options };
    for (const [listeners, useCapture] of [[windowListeners, true], [canvasListeners, true], [canvasListeners, false], [windowListeners, false]]) {
      for (const { callback, capture } of listeners[type] || []) if (capture === useCapture) callback(event);
    }
    return event;
  }
  pointer('pointerdown', inside);
  pointer('pointerup', inside);
  expect(events).toEqual([['mouseDown', control], ['mouseUp', control], ['click', control]]);

  skin.mask = stencil;
  expect(pick()).not.toBe(control);
  skin.mask = null;
  control.mask = stencil;
  expect(pick()).not.toBe(control);
  control.mask = null;
  skin.visible = false;
  expect(pick()).not.toBe(control);
  skin.visible = true;
  control.mouseEnabled = false;
  expect(pick()).not.toBe(control);
  control.mouseEnabled = true;
  root.mouseChildren = false;
  expect(pick()).not.toBe(control);
  root.mouseChildren = true;
  skin.x += 15;
  expect(pick()).not.toBe(control);
  const moved = skin.localToGlobal(new Point(3, 3));
  expect(pick(moved)).toBe(control);
  control.removeChild(skin);
  expect(pick(moved)).not.toBe(control);

  for (const type of primaryEvents) control.removeEventListener(type, recordPrimary);
  control.buttonMode = false;
  control.addChild(skin);
  const wheelEvents = [];
  const recordWheel = event => wheelEvents.push([event.target, event.currentTarget, event.delta]);
  control.addEventListener('mouseWheel', recordWheel);
  stage.addEventListener('mouseWheel', recordWheel);
  const underlay = new builtins.SimpleButton();
  underlay.x = moved.x - 3;
  underlay.y = moved.y - 3;
  underlay.width = underlay.height = 6;
  root.addChildAt(underlay, 0);
  const underlayClicks = [];
  underlay.addEventListener('click', event => underlayClicks.push(event.target));
  timeline.render();
  expect(pick(moved)).toBeNull();
  expect(timeline.pickAuthoredPointer(moved.x, moved.y, true)).toBeNull();
  pointer('pointerdown', moved);
  pointer('pointerup', moved);
  pointer('wheel', moved);
  // The script skin still forms the control's programmatic hit area, so the underlay stays covered.
  expect(underlayClicks).toEqual([]);
  expect(wheelEvents.splice(0)).toEqual([[control, control, -2], [control, stage, -2]]);
  root.setChildIndex(underlay, 1);
  timeline.render();
  pointer('wheel', moved);
  expect(wheelEvents).toEqual([[underlay, stage, -2]]);

  control.removeEventListener('mouseWheel', recordWheel);
  wheelEvents.length = 0;
  root.setChildIndex(underlay, 0);
  const outside = new Point(95, 95);
  for (const [button, buttons, prefix] of [[1, 4, 'middle'], [2, 2, 'right']]) {
    const types = [prefix + 'MouseDown', prefix + 'MouseUp', prefix + 'Click'];
    const received = [];
    const record = event => received.push([event.type, event.target]);
    for (const type of types) control.addEventListener(type, record);
    timeline.render();
    expect(pick(moved)).toBeNull();
    expect(timeline.pickAuthoredPointer(moved.x, moved.y, true)).toBeNull();
    pointer('mousedown', moved, { button, buttons });
    pointer('mouseup', moved, { button });
    expect(received.splice(0)).toEqual(types.map(type => [type, control]));
    pointer('mousedown', moved, { button, buttons });
    pointer('mouseup', outside, { button });
    expect(received).toEqual([[types[0], control]]);
    if (button === 2) {
      expect(pointer('contextmenu', moved, { button }).defaultPrevented).toBe(true);
      expect(pointer('contextmenu', outside, { button }).defaultPrevented).toBeUndefined();
    }
    for (const type of types) control.removeEventListener(type, record);
  }
  timeline.render();
  pointer('wheel', moved);
  // With the skin covering the point, wheel stays on the control even after its listener is removed.
  expect(wheelEvents).toEqual([[control, stage, -2]]);

  control.doubleClickEnabled = true;
  const clicks = [];
  const recordClick = event => clicks.push([event.type, event.target]);
  control.addEventListener('doubleClick', recordClick);
  timeline.render();
  expect(pick(moved)).toBe(control);
  function click(timeStamp, point = moved, pointerType = 'mouse') {
    pointer('pointerdown', point, { timeStamp, pointerType });
    pointer('pointerup', point, { timeStamp: timeStamp + 10, pointerType });
  }
  click(100);
  click(200);
  expect(clicks.splice(0)).toEqual([['doubleClick', control]]);
  control.addEventListener('click', recordClick);
  click(700);
  click(720, outside);
  click(740);
  pointer('pointerdown', moved, { timeStamp: 760 });
  pointer('pointercancel', moved, { timeStamp: 770 });
  click(800);
  click(820, moved, 'touch');
  click(850, moved, 'touch');
  expect(clicks.splice(0)).toEqual(Array.from({ length: 5 }, () => ['click', control]));

  stage.doubleClickEnabled = true;
  stage.addEventListener('doubleClick', recordClick);
  click(1500, outside);
  click(1600, outside);
  expect(clicks).toEqual([['doubleClick', stage]]);
});

describe('AS3 authored and script sibling order', () => {
  it.each([
    { nested: false, scriptSibling: true },
    { nested: true, scriptSibling: true },
    { nested: false, scriptSibling: false },
    { nested: true, scriptSibling: false },
    { nested: true, scriptSibling: true, isolation: 'scroll' },
    { nested: true, scriptSibling: true, isolation: 'projected' },
    { nested: false, scriptSibling: true, isolation: 'blend' },
    { nested: false, scriptSibling: true, isolation: 'opaque' },
    { nested: false, scriptSibling: true, isolation: 'filter' },
    { nested: false, scriptSibling: true, isolation: 'mask' },
    { nested: false, scriptSibling: true, isolation: 'stage-behind' },
  ])('draws and picks from the shared child order with nested=$nested scriptSibling=$scriptSibling isolation=$isolation', ({ nested, scriptSibling, isolation }) => {
    const paints = [], listeners = {}, windowListeners = {};
    const canvas = {
      width: 100, height: 100, style: {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
      addEventListener: (name, listener) => { (listeners[name] ||= []).push(listener); },
    };
    const ctx = {
      canvas, globalAlpha: 1,
      setTransform() {}, fillRect() {}, clearRect() {}, transform() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
      fill() { paints.push(this.fillStyle); },
    };
    const sandbox = {
      ctx, STAGE_WIDTH: 100, STAGE_HEIGHT: 100, FRAME_RATE: 24, BACKGROUND: 'black',
      ASSETS: [], SYMBOL_CLASSES: [], loaded: [], requestAnimationFrame: () => 1,
      addEventListener: (name, listener) => { (windowListeners[name] ||= []).push(listener); },
      document: {
        readyState: 'complete', getElementById: name => name === 'stage' ? canvas : null,
        createElement: () => ({ getContext: () => null }),
      },
      PointerEvent: class {},
      Path2D: class { moveTo() {} lineTo() {} closePath() {} rect() {} },
    };
    sandbox.window = sandbox;
    runInNewContext(SWFLIB_SOURCE + `
      var { stage, builtins } = __swoof_swflib;
      var main = stage.addChild(new builtins.MovieClip());
      main._swoofHostTimeline = true;
      var root = main;
      var __swoof = { main, root };
    `, sandbox);
    const child = { depth: 3, characterId: 2, name: 'authored' };
    const children = scriptSibling ? [child] : [{ depth: 1, characterId: 4, name: 'lower' }, child];
    const square = [['M',0,0],['L',10,0],['L',10,10],['L',0,10],['Z']];
    const timeline = generateTimelineEngine({
      frames: [{ places: nested ? [{ depth: 1, characterId: 3, name: 'holder' }] : children }, { places: [] }],
      characters: {
        1: { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 },
          draws: [{ fill: { type: 'solid', color: '#ff0000' }, path: square }] },
        2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1 }] }] },
        3: { type: 'sprite', frames: [{ places: children }, { places: [] }] },
        4: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 5 }] }] },
        5: { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 },
          draws: [{ fill: { type: 'solid', color: '#00ff00' }, path: square }] },
      },
    }, { stageW: 100, stageH: 100, frameRate: 24, frameCount: 2 });
    runInNewContext(timeline + `
      timeline.enter();
      var owner = ${nested ? 'main.holder' : 'main'};
      owner.stop();
      var lower = owner.lower;
      if (${scriptSibling}) {
        lower = new builtins.SimpleButton();
        lower.name = 'lower';
        lower.width = lower.height = 10;
        lower.upState = new builtins.Shape();
        lower.hitTestState = new builtins.DisplayObject();
        lower.hitTestState.width = lower.hitTestState.height = 10;
        lower.upState.graphics.beginFill(0x00ff00);
        lower.upState.graphics.drawRect(0, 0, 10, 10);
        lower.upState.graphics.endFill();
        owner.addChildAt(lower, 0);
        if ('${isolation}' === 'scroll') owner.scrollRect = new builtins.Rectangle(0, 0, 50, 50);
        if ('${isolation}' === 'projected') owner.transform.matrix3D = new builtins.Matrix3D();
        if ('${isolation}' === 'blend') owner.blendMode = 'multiply';
        if ('${isolation}' === 'opaque') owner.opaqueBackground = 0x112233;
        if ('${isolation}' === 'filter') owner.filters = [new builtins.BlurFilter(2, 2, 1)];
        if ('${isolation}' === 'mask') {
          var mask = new builtins.Shape();
          mask.graphics.beginFill(0);
          mask.graphics.drawRect(0, 0, 50, 50);
          mask.graphics.endFill();
          owner.mask = mask;
        }
        if ('${isolation}' === 'stage-behind') {
          var behind = new builtins.Shape();
          behind.graphics.beginFill(0x0000ff);
          behind.graphics.drawRect(0, 0, 10, 10);
          behind.graphics.endFill();
          var front = new builtins.Shape();
          front.graphics.beginFill(0xffff00);
          front.graphics.drawRect(0, 0, 10, 10);
          front.graphics.endFill();
          var stage = __swoof_swflib.stage;
          stage.addChildAt(behind, 0);
          stage.addChild(front);
          owner._swoofStageBehind = behind;
          owner._swoofStageFront = front;
        }
      }
      var targets = [];
      for (var child of [owner.authored, lower]) {
        for (var type of ['click', 'touchBegin']) child.addEventListener(type, event => targets.push(event.target.name));
      }
    `, sandbox);
    function render() {
      paints.length = 0;
      runInNewContext('timeline.render()', sandbox);
      return [...paints];
    }
    function point(type, pointerType) {
      const event = { target: canvas, clientX: 5, clientY: 3, pointerId: 1,
        isPrimary: true, pointerType, button: 0, buttons: type === 'pointerdown' ? 1 : 0, preventDefault() {} };
      for (const callback of windowListeners[type] || []) callback(event);
      for (const callback of listeners[type] || []) callback(event);
    }
    const expected = isolation === 'stage-behind'
      ? ['#0000ff', '#00ff00', '#ff0000', '#ffff00']
      : ['#00ff00', '#ff0000'];
    expect(render()).toEqual(expected);
    if (isolation === 'stage-behind') {
      const runtime = sandbox.__swoof_swflib;
      expect(runtime.timelineAuthoredAbove(sandbox.owner.authored, sandbox.owner._swoofStageBehind, sandbox.timeline)).toBe(true);
      expect(runtime.timelineAuthoredAbove(sandbox.owner.authored, sandbox.owner._swoofStageFront, sandbox.timeline)).toBe(false);
      return;
    }
    if (isolation) return;
    point('pointerdown', 'mouse');
    point('pointerup', 'mouse');
    runInNewContext("builtins.Multitouch.inputMode = 'touchPoint'; builtins.Multitouch.mapTouchToMouse = false;", sandbox);
    point('pointerdown', 'touch');
    point('pointerup', 'touch');
    expect(sandbox.targets).toEqual(['authored', 'authored']);

    runInNewContext('owner.setChildIndex(lower, 1)', sandbox);
    expect(render()).toEqual(['#ff0000', '#00ff00']);
    point('pointerdown', 'mouse');
    point('pointerup', 'mouse');
    point('pointerdown', 'touch');
    point('pointerup', 'touch');
    expect(sandbox.targets).toEqual(['authored', 'authored', 'lower', 'lower']);

    runInNewContext('owner.removeChild(lower)', sandbox);
    expect(render()).toEqual(['#ff0000']);
    point('pointerdown', 'mouse');
    point('pointerup', 'mouse');
    expect(sandbox.targets.at(-1)).toBe('authored');
    runInNewContext('owner.gotoAndStop(2)', sandbox);
    expect(sandbox.lower.parent).toBeNull();
    expect(render()).toEqual(['#ff0000']);
    runInNewContext('owner.addChild(lower)', sandbox);
    expect(render()).toEqual(['#ff0000', '#00ff00']);
  });
});

it('materializes direct unnamed sprites silently in their existing mixed paint order', () => {
  const paints = [];
  const ctx = {
    globalAlpha: 1,
    setTransform() {}, fillRect() {}, clearRect() {}, transform() {}, save() {}, restore() {}, translate() {}, scale() {},
    fill() { paints.push(this.fillStyle); },
  };
  const sandbox = {
    ctx, STAGE_WIDTH: 100, STAGE_HEIGHT: 100, FRAME_RATE: 24, BACKGROUND: '#000',
    ASSETS: [], SYMBOL_CLASSES: [], loaded: [], requestAnimationFrame: () => 1,
    Path2D: class { moveTo() {} lineTo() {} closePath() {} rect() {} },
  };
  sandbox.window = sandbox;
  const shape = color => ({ type: 'shape', bounds: { x: 0, y: 0, w: 5, h: 5 }, draws: [
    { fill: { type: 'solid', color }, path: [['M', 0, 0], ['L', 5, 0], ['L', 5, 5], ['L', 0, 5], ['Z']] },
  ] });
  const spriteWithChild = characterId => ({ type: 'sprite', frames: [{ places: [{ depth: 1, characterId }] }] });
  const engine = generateTimelineEngine({
    frames: [{ places: [{ depth: 1, characterId: 7, name: 'holder' }, { depth: 2, characterId: 12, name: 'unobserved' }] }],
    characters: {
      7: { type: 'sprite', frames: [
        { places: [{ depth: 1, characterId: 8, name: 'first' }, { depth: 2, characterId: 9 },
          { depth: 4, characterId: 10, name: 'third' }] },
        { places: [{ depth: 3, characterId: 11 }] },
      ] },
      8: spriteWithChild(15), 9: spriteWithChild(13), 10: spriteWithChild(16),
      11: spriteWithChild(17), 12: spriteWithChild(14), 13: spriteWithChild(18), 14: spriteWithChild(19),
      15: shape('#112233'), 16: shape('#445566'), 17: shape('#777711'), 18: shape('#112277'), 19: shape('#881100'),
    },
  }, { frameCount: 1 });
  const { root, timeline, builtins } = runInNewContext(`${SWFLIB_SOURCE}\n${engine}
    var { stage, builtins } = __swoof_swflib;
    var root = stage.addChild(new MovieClip());
    window.__swoof = { root, timeline };
    timeline.enter();
    ({ root, timeline, builtins });
  `, sandbox);
  const { holder, unobserved } = root;
  const { first, third } = holder;
  expect(holder._children).toEqual([first, third]);
  expect(unobserved._children).toHaveLength(0);
  const overlay = new builtins.Shape();
  overlay.graphics.beginFill(0xee5500);
  overlay.graphics.drawRect(0, 0, 5, 5);
  holder.addChildAt(overlay, 1);
  const render = () => {
    paints.length = 0;
    timeline.render();
    return [...paints];
  };
  const additions = [];
  holder.addEventListener(builtins.Event.ADDED, event => additions.push(event.target._swoofCharacterId));
  holder.swapChildrenAt(0, 3);
  const before = render();

  const unnamed = holder.getChildAt(2);
  expect(unnamed._swoofCharacterId).toBe(9);
  expect(holder.numChildren).toBe(4);
  expect(holder._children).toEqual([third, overlay, unnamed, first]);
  expect(unnamed._children).toHaveLength(0);
  expect(unobserved._children).toHaveLength(0);
  expect(render()).toEqual(before);
  expect(additions).toEqual([]);

  expect(holder.removeChildAt(2)).toBe(unnamed);
  expect(unnamed.parent).toBeNull();
  expect(render()).not.toContain('#112277');
  holder.gotoAndStop(2);
  expect(additions).toEqual([11]);
  expect(holder.first).toBe(first);
  expect(holder.third).toBe(third);
  expect(unnamed.parent).toBeNull();
  expect(render()).toContain('#777711');
  expect(unobserved._children).toHaveLength(0);
  expect(unnamed.getChildAt(0)._swoofCharacterId).toBe(13);
  expect(unnamed.getChildAt(0)._children).toHaveLength(0);
  expect(render()).toContain('#881100');
  unobserved.removeChildren(0, 0);
  expect(unobserved.numChildren).toBe(0);
  expect(render()).not.toContain('#881100');
});

it('paints a reparented authored sprite from its new parent', () => {
  const paints = [];
  const canvas = {
    width: 100, height: 100, style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    addEventListener() {},
  };
  const ctx = {
    canvas, globalAlpha: 1,
    setTransform() {}, fillRect() {}, clearRect() {}, transform() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
    beginPath() {}, clip() {},
    fill() { paints.push(this.fillStyle); },
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  };
  const square = [['M', 0, 0], ['L', 10, 0], ['L', 10, 10], ['L', 0, 10], ['Z']];
  const sandbox = {
    ctx, STAGE_WIDTH: 100, STAGE_HEIGHT: 100, FRAME_RATE: 24, BACKGROUND: 'black',
    ASSETS: [], SYMBOL_CLASSES: [], loaded: [], requestAnimationFrame: () => 1,
    document: {
      readyState: 'complete', getElementById: name => name === 'stage' ? canvas : null,
      createElement: () => ({ getContext: () => null }),
    },
    Path2D: class { moveTo() {} lineTo() {} closePath() {} rect() {} },
  };
  sandbox.window = sandbox;
  const timeline = generateTimelineEngine({
    frames: [{ places: [
      { depth: 1, characterId: 4, name: 'stencil', clipDepth: 3 },
      { depth: 2, characterId: 2, name: 'art' },
      { depth: 3, characterId: 3, name: 'bucket' },
    ] }, { places: [] }],
    characters: {
      1: { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 },
        draws: [{ fill: { type: 'solid', color: '#ff0000' }, path: square }] },
      2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1 }] }] },
      3: { type: 'sprite', frames: [{ places: [] }] },
      4: { type: 'shape', bounds: { x: 0, y: 0, w: 4, h: 4 },
        draws: [{ fill: { type: 'solid', color: '#00ff00' }, path: square }] },
    },
  }, { stageW: 100, stageH: 100, frameRate: 24, frameCount: 2 });
  runInNewContext(SWFLIB_SOURCE + `
    var { stage, builtins } = __swoof_swflib;
    var main = stage.addChild(new builtins.MovieClip());
    main._swoofHostTimeline = true;
    window.__swoof = { main, root: main };
  ` + timeline + `
    timeline.enter();
  `, sandbox);
  const render = () => {
    paints.length = 0;
    runInNewContext('timeline.render()', sandbox);
    return paints.filter(color => color === '#ff0000').length;
  };
  expect(render()).toBe(1);
  runInNewContext('main.bucket.addChild(main.art);', sandbox);
  expect(sandbox.main.art.parent).toBe(sandbox.main.bucket);
  expect(render()).toBe(1);
  runInNewContext('timeline.tick();', sandbox);
  expect(sandbox.main.art.parent).toBe(sandbox.main.bucket);
  runInNewContext('main.removeChild(main.stencil);', sandbox);
  expect(sandbox.main.stencil._swoofReleasedFromTimeline).toBe(true);
  expect(sandbox.main.stencil.parent).toBeNull();
  // Released clip-depth masks drop out of timeline mask collection; reparented art keeps painting.
  expect(render()).toBe(1);
  expect(sandbox.main.art.parent).toBe(sandbox.main.bucket);
});
