import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { decode, decodeTag } from '../decoder/tag-decoder.js';
import { parse } from '../parser/swf-parser.js';
import { TAG } from '../decoder/tag-types.js';
import { AVM1_RUNTIME_STUB, SWFLIB_SOURCE } from '../runtime/index.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { buildDisplayList, buildFramesFromTags } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

function mountAvm1Fixture(displayList, fullJs, frameRate = 24, { pointerEvents = true } = {}) {
  const width = 240, height = 400;
  const engine = generateTimelineEngine(displayList, {
    stageW: width, stageH: height, frameRate, frameCount: displayList.frames.length,
  });
  const handlers = new Map(), windowHandlers = { keydown: [], keyup: [] };
  const canvas = { width, height, style: {}, focus() {}, setPointerCapture() {},
    getBoundingClientRect: () => ({ width, height, left: 0, top: 0 }),
    addEventListener(type, handler) {
      const listeners = handlers.get(type) ?? [];
      listeners.push(handler);
      handlers.set(type, listeners);
    } };
  const focusOutlines = [];
  const ctx = new Proxy({ canvas, globalAlpha: 1, measureText: value => ({ width: String(value).length * 6 }),
    strokeRect(...rect) { focusOutlines.push(rect); } },
    { get: (target, key) => target[key] ?? (() => {}) });
  const document = {
    getElementById: id => id === 'stage' ? canvas : null,
    createElement: () => ({ getContext: () => null }),
  };
  const sandbox = { STAGE_WIDTH: width, STAGE_HEIGHT: height, FRAME_RATE: frameRate,
    BACKGROUND: '#fff', loaded: {}, document, ctx, PointerEvent: pointerEvents ? function () {} : undefined,
    Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} },
    requestAnimationFrame: () => 1, addEventListener(type, handler) { (windowHandlers[type] ??= []).push(handler); }, console };
  sandbox.window = sandbox;
  const { root, timeline, selection } = runInNewContext(`
    ${SWFLIB_SOURCE}
    ${engine}
    var __swoof_root = timeline;
    ${fullJs}
    window.__swoof = { root, timeline };
    timeline.enter();
    ({ root, timeline, selection: Selection });
  `, sandbox);

  function dispatchKey(type, key, shiftKey = false, keyCode) {
    const event = { target: canvas, key, shiftKey, keyCode, preventDefault() { this.defaultPrevented = true; } };
    for (const listener of windowHandlers[type]) listener(event);
    return event.defaultPrevented;
  }
  const keydown = (key, shiftKey, keyCode) => dispatchKey('keydown', key, shiftKey, keyCode);
  const keyup = key => dispatchKey('keyup', key);
  return { root, timeline, selection, handlers, windowHandlers, canvas, keydown, keyup, focusOutlines };
}

it('uses clip-local pointer coordinates and a wrapped angle in Portal Flash’s authored weapon action', async () => {
  const { doc, diagnostics } = await parse(readFileSync('flasharchive/Portal Flash.swf'));
  const { tags } = decode(doc, diagnostics);
  const actor = tags.find(tag => tag.type === 'Sprite' && tag.characterId === 972);
  const [weaponTag, weapon] = actor.tags.filter(tag => tag.code === TAG.PlaceObject2)
    .map(tag => [tag, decodeTag(tag, { header: doc.header }, diagnostics)])
    .find(([, placement]) => placement.name === 'wpn');
  expect(weapon.characterId).toBe(811);
  const { fullJs } = transpileActionScript([{ ...actor, tags: [weaponTag] }], diagnostics,
    { swfVersion: doc.header.version });
  const matrix = { a: 0.8, b: 0.1, c: 0.3, d: 0.9, tx: 2000, ty: 2800 };
  const { root, timeline, handlers, canvas } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, name: 'actor', characterId: actor.characterId, matrix }] }],
    characters: {
      [actor.characterId]: { type: 'sprite', frames: [{ places: [weapon] }] },
      [weapon.characterId]: { type: 'sprite', frames: [{}] },
    },
  }, `${fullJs}
    root.pointerSamples = [];
    globals.Math.atan2 = function (y, x) {
      root.pointerSamples.push([x, y]);
      return Math.atan2(y, x);
    };
  `);
  root.running = true;
  const transform = (m, { x, y }) => ({ x: m.a * x + m.c * y + m.tx / 20, y: m.b * x + m.d * y + m.ty / 20 });
  const point = transform(matrix, transform(weapon.matrix, { x: 20, y: 15 }));
  const event = { target: canvas, isPrimary: true, pointerType: 'mouse', pointerId: 1,
    button: 0, buttons: 0, clientX: point.x, clientY: point.y, preventDefault() {} };
  for (const listener of handlers.get('pointermove') ?? []) listener(event);
  expect([root._xmouse, root._ymouse]).toEqual([point.x, point.y]);
  const clip = root.actor.wpn;
  const initialRotation = clip._rotation;
  clip._xmouse = 100;
  clip._ymouse = 200;
  expect(clip._xmouse).toBeCloseTo(20);
  expect(clip._ymouse).toBeCloseTo(15);

  timeline.tick();
  expect(root.pointerSamples).toHaveLength(1);
  expect(root.pointerSamples[0][0]).toBeCloseTo(20);
  expect(root.pointerSamples[0][1]).toBeCloseTo(15);
  expect(clip._rotation).toBeCloseTo(initialRotation + 14);

  clip._rotation = 450;
  expect(clip._rotation).toBe(90);
  clip._rotation = -810;
  expect(clip._rotation).toBe(-90);
});

it('clears Riddle School 3’s authored mouse state on release or cancellation outside the stage', async () => {
  const { doc, diagnostics } = await parse(readFileSync('flasharchive/Riddle School 3.swf'));
  const { tags } = decode(doc, diagnostics);
  const authored = tags.find(tag => tag.type === 'DoAction' && Buffer.from(tag.bytecode).includes('mouseIzDown\0'));
  const { fullJs } = transpileActionScript([authored], diagnostics, { swfVersion: doc.header.version });
  const { root, canvas, handlers, windowHandlers } = mountAvm1Fixture({ frames: [{}], characters: {} }, fullJs);
  const original = root.onMouseUp;
  let upCount = 0;
  root.onMouseUp = function () { upCount++; original.call(this); };
  const body = {};
  const event = (target, pointerId, buttons, button = 0) => ({ target, isPrimary: true, pointerId,
    pointerType: 'mouse', buttons, button, clientX: target === canvas ? 44 : 249,
    clientY: target === canvas ? 66 : 419, preventDefault() {} });
  const stage = (type, sample) => { for (const listener of handlers.get(type) ?? []) listener(sample); };
  const page = (type, sample) => { for (const listener of windowHandlers[type] ?? []) listener(sample); };

  stage('pointerdown', event(canvas, 1, 1));
  expect(root.mouseIzDown).toBe(true);
  page('pointerup', event(body, 2, 0));
  expect(root.mouseIzDown).toBe(true);
  page('pointerup', event(body, 1, 0));
  expect([root.mouseIzDown, upCount, root._xmouse, root._ymouse]).toEqual([false, 1, 249, 419]);

  stage('pointerdown', event(canvas, 1, 1));
  const inside = event(canvas, 1, 0);
  stage('pointerup', inside);
  page('pointerup', inside);
  expect([root.mouseIzDown, upCount]).toEqual([false, 2]);

  stage('pointerdown', event(canvas, 1, 1));
  page('pointercancel', event(body, 1, 0, -1));
  page('pointerup', event(body, 1, 0));
  expect([root.mouseIzDown, upCount]).toEqual([false, 3]);
});

it('honors the Caps Lock state in N’s authored debug tick', async () => {
  const { doc, diagnostics } = await parse(readFileSync('flasharchive/N.swf'));
  const { tags } = decode(doc, diagnostics);
  const authored = tags.find(tag => tag.type === 'DoAction' && Buffer.from(tag.bytecode).includes('App_Tick_RunningGame_Debug\0'));
  const { fullJs } = transpileActionScript([authored], diagnostics, { swfVersion: doc.header.version });
  const { root, canvas, windowHandlers } = mountAvm1Fixture({ frames: [{}], characters: {} }, `${fullJs}\nroot.flashKey = Key;`);
  let mouseSamples = 0;
  root.input = { MousePressed() { mouseSamples++; return false; } };
  const sendKey = (type, locks) => {
    const event = { target: canvas, key: 'a', code: 'KeyA', keyCode: 65,
      getModifierState: name => locks.includes(name), preventDefault() {} };
    for (const listener of windowHandlers[type]) listener(event);
    root.App_Tick_RunningGame_Debug();
  };

  sendKey('keydown', []);
  expect(mouseSamples).toBe(1);
  sendKey('keydown', ['CapsLock', 'NumLock']);
  expect(mouseSamples).toBe(1);
  expect(root.flashKey.isToggled(root.flashKey.CAPSLOCK)).toBe(true);
  expect(root.flashKey.isToggled(144)).toBe(true);
  expect(root.flashKey.isToggled(65)).toBe(false);

  sendKey('keyup', ['NumLock']);
  expect(mouseSamples).toBe(2);
  expect(root.flashKey.isToggled(20)).toBe(false);
  expect(root.flashKey.isToggled(144)).toBe(true);
});

it.each([5, 6])('dispatches nested clip actions using SWF %i event flag widths', async version => {
  function record(code, data = []) {
    const header = Buffer.alloc(data.length < 63 ? 2 : 6);
    header.writeUInt16LE(code * 64 + Math.min(63, data.length));
    if (header.length === 6) header.writeUInt32LE(data.length, 2);
    return [...header, ...data];
  }
  function flags(bits) {
    return version < 6 ? [bits, 0] : [bits, 0, 0, 0];
  }
  function handler(event, variable) {
    const operands = [0, ...Buffer.from(variable), 0, 5, 1];
    const actions = [0x96, operands.length, 0, ...operands, 0x1d, 0];
    return [...flags(event), actions.length, 0, 0, 0, ...actions];
  }

  const onLoad = 0x01;
  const onKeyDown = 0x40;
  const childPlacement = record(TAG.PlaceObject2, [
    0xa6, 1, 0, 1, 0, 0, ...Buffer.from('child\0'),
    0, 0, ...flags(onLoad | onKeyDown),
    ...handler(onLoad, 'loaded'), ...handler(onKeyDown, 'keyReceived'), ...flags(0),
  ]);
  const showFrame = record(TAG.ShowFrame);
  const end = record(TAG.End);
  const bytes = Buffer.from([
    70, 87, 83, version, 0, 0, 0, 0, 8, 0, 0, 24, 1, 0,
    ...record(TAG.DefineSprite, [1, 0, 1, 0, ...showFrame, ...end]),
    ...record(TAG.DefineSprite, [2, 0, 1, 0, ...childPlacement, ...showFrame, ...end]),
    ...record(TAG.PlaceObject2, [0x26, 1, 0, 2, 0, 0, ...Buffer.from('container\0')]),
    ...showFrame, ...end,
  ]);
  bytes.writeUInt32LE(bytes.length, 4);
  const { doc, diagnostics } = await parse(bytes);
  const { tags, symbolTable } = decode(doc, diagnostics);
  const opts = { swfVersion: doc.header.version };
  const { fullJs } = transpileActionScript(tags, diagnostics, opts);
  expect(diagnostics.hasErrors()).toBe(false);

  const { root, keydown } = mountAvm1Fixture(buildDisplayList(tags, symbolTable, diagnostics, opts), fullJs);
  expect(root.container.child.loaded).toBe(true);
  expect(root.container.child.keyReceived).toBeUndefined();
  keydown('ArrowRight');
  expect(root.container.child.keyReceived).toBe(true);
  expect(root.keyReceived).toBeUndefined();
});

it('matches an authored ClipEventKeyPress by its typed ASCII or special key', () => {
  const onKeyPress = [0, 0, 2, 0];
  const handler = (key, label) => {
    const operands = [0, ...Buffer.from('matched\0'), 0, ...Buffer.from(label + '\0')];
    const actions = [0x96, operands.length, 0, ...operands, 0x1d, 0];
    return [...onKeyPress, actions.length + 1, 0, 0, 0, key, ...actions];
  };
  const place = decodeTag({
    code: TAG.PlaceObject2,
    data: Uint8Array.from([
      0xa6, 1, 0, 1, 0, 0, ...Buffer.from('control\0'),
      0, 0, ...onKeyPress,
      ...handler(99, 'lower'), ...handler(67, 'upper'), ...handler(112, 'letter-p'),
      ...handler(2, 'arrow'), ...handler(32, 'space'), ...handler(0, 'invalid'), 0, 0, 0, 0,
    ]),
  }, { header: { version: 7 } });
  const tags = [place, { type: 'ShowFrame' }];
  const { fullJs } = transpileActionScript(tags, undefined, { swfVersion: 7 });
  const { root, keydown } = mountAvm1Fixture({
    frames: buildFramesFromTags(tags),
    characters: { 1: { type: 'sprite', frames: [{}] } },
  }, fullJs);
  keydown('c', false, 67);
  expect(root.control.matched).toBe('lower');
  keydown('C', true, 67);
  expect(root.control.matched).toBe('upper');
  keydown('F1', false, 112);
  expect(root.control.matched).toBe('upper');
  keydown('p', false, 80);
  expect(root.control.matched).toBe('letter-p');
  keydown('ArrowRight');
  expect(root.control.matched).toBe('arrow');
  keydown(undefined, false, 67);
  expect(root.control.matched).toBe('upper');
  keydown(undefined, false, 0);
  expect(root.control.matched).toBe('upper');
  for (const key of [' ', 'Space', 'Spacebar']) {
    root.control.matched = undefined;
    keydown(key);
    expect(root.control.matched).toBe('space');
  }
});

it.each([false, true])('resolves clip action variables on the clip and globals with ActionWith=%s', withScope => {
  const push = value => {
    const operands = [0, ...Buffer.from(value), 0];
    return [0x96, operands.length, 0, ...operands];
  };
  const read = name => [...push(name), 0x1c];
  const save = (name, operands) => [...push(name), ...operands, 0x1d];
  const body = [
    ...save('missingBeforeWrite', read('rootOnly')),
    ...save('globalFallback', read('service')),
    ...save('ownValue', read('shared')),
    ...save('computedMissing', [...read('missingName'), 0x1c]),
    ...save('computedGlobal', [...read('globalName'), 0x1c]),
    ...save('explicitRoot', read('_root:rootOnly')),
    ...save('computedRoot', [...read('rootName'), 0x1c]),
  ];
  const functionBody = [...read('rootOnly'), 0x3e, 0];
  const functionHeader = [...Buffer.from('readFromFunction\0'), 0, 0, functionBody.length, 0];
  const withBody = [
    ...save('gotWithValue', read('withValue')),
    ...save('missingWhileWith', read('rootOnly')),
    ...save('globalWhileWith', read('service')),
  ];
  const withActions = [...read('scope'), 0x94, 2, 0, withBody.length, 0, ...withBody];
  const bytecode = Uint8Array.from([
    ...body,
    ...(withScope ? withActions : []),
    0x9b, functionHeader.length, 0, ...functionHeader, ...functionBody,
    0,
  ]);
  const { fullJs } = transpileActionScript([
    { type: 'PlaceObject2', depth: 1, name: 'child', characterId: 1, clipActions: [{ eventFlags: 1, bytecode }] },
  ], undefined, { swfVersion: 5 });
  const { root } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 1, name: 'child' }] }],
    characters: { 1: { type: 'sprite', frames: [{}] } },
  }, `${fullJs}
    root.rootOnly = 'movie';
    root.service = 'wrong receiver';
    globals.service = 'global';
    globals.shared = 'global';
    FRAME_SCRIPTS[0].unshift(function () {
      this.child.shared = 'instance';
      this.child.missingName = 'RoOtOnLy';
      this.child.globalName = 'SeRvIcE';
      this.child.rootName = '_RoOt:RoOtOnLy';
      this.child.scope = { withValue: 'active With' };
    });
  `);
  expect(root.child.missingBeforeWrite).toBeUndefined();
  expect(root.child.computedMissing).toBeUndefined();
  expect(root.child.globalFallback).toBe('global');
  expect(root.child.computedGlobal).toBe('global');
  expect(root.child.ownValue).toBe('instance');
  expect(root.child.explicitRoot).toBe('movie');
  expect(root.child.computedRoot).toBe('movie');
  if (withScope) {
    expect(root.child.gotWithValue).toBe('active With');
    expect(root.child.missingWhileWith).toBeUndefined();
    expect(root.child.globalWhileWith).toBe('global');
  }
  expect(root.child.readFromFunction()).toBe('movie');
});

it('broadcasts pointer down and up once and targets the separate button transitions', () => {
  const { root, handlers, canvas } = mountAvm1Fixture({
    frames: [{ places: [
      { depth: 1, characterId: 2, name: 'button' },
      { depth: 2, characterId: 2, name: 'other', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 1000, ty: 0 } },
    ] }],
    characters: {
      1: { type: 'shape', bounds: { x: 0, y: 0, w: 20, h: 20 }, draws: [{
        fill: { type: 'solid', color: '#f00' },
        path: [['M', 0, 0], ['L', 20, 0], ['L', 20, 20], ['L', 0, 20], ['Z']],
      }] },
      2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1 }] }] },
    },
  }, `${AVM1_RUNTIME_STUB}
    FRAME_SCRIPTS[0] = [function () {
      root.events = [];
      for (const clip of [root.button, root.other]) {
        for (const name of ['onMouseDown', 'onMouseUp', 'onPress', 'onRelease', 'onReleaseOutside']) {
          clip[name] = function () { root.events.push(this.name + ':' + name); };
        }
      }
    }];
  `);
  function point(type, x) {
    const event = { pointerId: 1, button: 0, target: canvas, clientX: x, clientY: 5, preventDefault() {} };
    for (const listener of handlers.get(type) ?? []) listener(event);
  }

  point('pointermove', 5);
  point('pointerdown', 5);
  expect(Array.from(root.events).sort()).toEqual(['button:onMouseDown', 'button:onPress', 'other:onMouseDown']);
  root.events.length = 0;
  point('pointerup', 5);
  expect(Array.from(root.events).sort()).toEqual(['button:onMouseUp', 'button:onRelease', 'other:onMouseUp']);

  point('pointerdown', 5);
  point('pointermove', 55);
  root.events.length = 0;
  point('pointerup', 55);
  expect(Array.from(root.events).sort()).toEqual(['button:onMouseUp', 'button:onReleaseOutside', 'other:onMouseUp']);
});

it.each(['pointermove', 'mousemove'])('broadcasts %s once after updating stage coordinates', input => {
  const { root, handlers, canvas } = mountAvm1Fixture({
    frames: [{ places: [
      { depth: 1, characterId: 1, name: 'first' },
      { depth: 2, characterId: 1, name: 'second' },
    ] }],
    characters: { 1: { type: 'sprite', frames: [{}] } },
  }, `${AVM1_RUNTIME_STUB}
    FRAME_SCRIPTS[0] = [function () {
      root.moves = [];
      for (const clip of [root, root.first, root.second]) {
        clip.onMouseMove = function () { root.moves.push([this.name, root._xmouse, root._ymouse]); };
      }
    }];
  `, 24, { pointerEvents: input === 'pointermove' });
  function move(type, x, y, isPrimary) {
    const event = { pointerId: 1, button: 0, target: canvas, clientX: x, clientY: y, isPrimary, preventDefault() {} };
    for (const listener of handlers.get(type) ?? []) listener(event);
  }

  move(input, 11, 22, input === 'pointermove' ? true : undefined);
  if (input === 'pointermove') move('mousemove', 30, 50, undefined);
  move('pointermove', 40, 60, false);
  expect(root.moves).toEqual([['root', 11, 22], ['first', 11, 22], ['second', 11, 22]]);
  expect([root._xmouse, root._ymouse]).toEqual([11, 22]);
});

it('dispatches stage mouse events to an AVM1 Mouse listener until it is removed', () => {
  const name = value => [0, ...Buffer.from(value), 0];
  const push = (...values) => {
    const data = values.flat();
    return [0x96, data.length, 0, ...data];
  };
  const register = method => [
    ...push(name('listener')), 0x1c, // GetVariable
    ...push([7, 1, 0, 0, 0], name('Mouse')), 0x1c,
    ...push(name(method)), 0x52, // CallMethod
  ];
  const { fullJs } = transpileActionScript([
    { type: 'DoAction', bytecode: Uint8Array.from([...register('addListener'), 0x17, ...register('addListener'), 0x17, 0]) },
  ], undefined, { swfVersion: 8 });
  const { root, handlers, canvas } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 2, name: 'panel' }] }],
    characters: {
      1: { type: 'shape', bounds: { x: 0, y: 0, w: 20, h: 20 }, draws: [{
        fill: { type: 'solid', color: '#f00' }, path: [['M', 0, 0], ['L', 20, 0], ['L', 20, 20], ['L', 0, 20], ['Z']],
      }] },
      2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 3, name: 'top' }] }] },
      3: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1 }] }] },
    },
  }, `${fullJs}
    FRAME_SCRIPTS[0].unshift(function () {
      root.listener = {
        events: [],
        onMouseWheel(delta, target) { this.events.push([delta, target.name, root._xmouse]); },
        onMouseMove() { this.events.push('move'); },
        onMouseDown() { this.events.push('down'); },
        onMouseUp() { this.events.push('up'); },
      };
      root.unregister = function () { return globals.Mouse.removeListener(root.listener); };
    });
  `);
  function dispatch(type, options = {}) {
    const event = { pointerId: 1, button: 0, target: canvas, clientX: 5, clientY: 5, preventDefault() {}, ...options };
    for (const listener of handlers.get(type) ?? []) listener(event);
  }
  dispatch('wheel', { deltaMode: 1, deltaY: -3 });
  dispatch('wheel', { deltaMode: 0, deltaY: 80, clientX: 25 });
  dispatch('wheel', { deltaY: 0, deltaX: 30 });
  dispatch('pointermove');
  dispatch('pointerdown');
  dispatch('pointerup');
  expect(root.listener.events).toEqual([[3, 'top', 5], [-2, 'root', 25], 'move', 'down', 'up']);

  expect(root.unregister()).toBe(true);
  expect(root.unregister()).toBe(false);
  dispatch('wheel', { deltaMode: 1, deltaY: -1 });
  dispatch('pointerdown');
  expect(root.listener.events).toHaveLength(5);
});

it.each(['pointerdown', 'mousedown'])('wheel-scrolls AVM1 Canvas text selected through %s within its painted bounds and mask', clickEvent => {
  const translate = (x, y) => ({ a: 1, b: 0, c: 0, d: 1, tx: x * 20, ty: y * 20 });
  const lines = 'One\nTwo\nThree\nFour';
  const { root, timeline, handlers, canvas, selection } = mountAvm1Fixture({
    frames: [{ places: [
      { depth: 1, characterId: 1, clipDepth: 2, matrix: translate(36, 10) },
      { depth: 2, characterId: 2, name: 'credits', matrix: translate(10, 10) },
    ] }],
    characters: {
      1: { type: 'shape', bounds: { x: 0, y: 0, w: 30, h: 20 }, draws: [{
        fill: { type: 'solid', color: '#000' }, path: [['M', 0, 0], ['L', 30, 0], ['L', 30, 20], ['L', 0, 20], ['Z']],
      }] },
      2: { type: 'text', kind: 'edit', readOnly: true, multiline: true, wordWrap: true, fontSize: 10,
        bounds: { x: 30, y: 3, w: 100, h: 12 }, text: lines },
    },
  }, `var SWF_VERSION = 8; ${AVM1_RUNTIME_STUB}
    FRAME_SCRIPTS[0] = [function () {
      root.paintedText = [];
      ctx.fillText = function (text) { root.paintedText.push(text); };
      root.createTextField('notes', 100, 10, 60, 160, 12);
      root.notes.multiline = true;
      root.notes.defaultTextFormat.size = 10;
      root.notes.text = ${JSON.stringify(lines)};
      root.createEmptyMovieClip('focusTarget', 101).focusEnabled = true;
    }];
  `, 24, { pointerEvents: clickEvent === 'pointerdown' });
  function pointer(type, x, y, options = {}) {
    const event = { pointerId: 1, button: 0, target: canvas, clientX: x, clientY: y, ...options,
      preventDefault() { this.defaultPrevented = true; } };
    for (const listener of handlers.get(type) ?? []) listener(event);
    return event.defaultPrevented;
  }
  function wheel(x, y, deltaY = 2) {
    return pointer('wheel', x, y, { deltaMode: 1, deltaY });
  }
  const positions = [];
  root.credits.addListener({ onScroller: field => positions.push(field.scroll) });

  expect(wheel(50, 15)).toBeUndefined();
  expect(root.credits.scroll).toBe(1);
  pointer(clickEvent, 80, 15); // Inside the field, outside its stencil.
  expect(wheel(50, 15)).toBeUndefined();
  pointer(clickEvent, 50, 15);
  expect(wheel(80, 15)).toBeUndefined();
  root.paintedText.length = 0;
  expect(wheel(50, 15)).toBe(true);
  expect(root.credits.scroll).toBe(3);
  expect(root.paintedText).toContain('Three');
  expect(wheel(50, 15, 99)).toBe(true);
  expect(root.credits.scroll).toBe(4);
  expect(wheel(50, 15, 1)).toBeUndefined();
  expect(positions).toEqual([3, 4]);

  pointer(clickEvent, 15, 65);
  root.notes.mouseWheelEnabled = false;
  expect(wheel(15, 65)).toBeUndefined();
  root.notes.mouseWheelEnabled = true;
  expect(wheel(15, 65)).toBe(true);
  expect(root.notes.scroll).toBe(3);
  expect(wheel(15, 65, -99)).toBe(true);
  expect(root.notes.scroll).toBe(1);
  expect(wheel(50, 15, -3)).toBeUndefined();
  expect(root.credits.scroll).toBe(4);
  root.credits.scroll = 99;
  root.credits.scroll = 2;
  expect(positions).toEqual([3, 4, 2]);
  root.credits.text = 'Replacement';
  timeline.render();
  timeline.render();
  expect(root.credits.scroll).toBe(1);
  expect(positions).toEqual([3, 4, 2, 1]);

  expect(selection.setFocus(root.focusTarget)).toBe(true);
  expect(wheel(15, 65)).toBeUndefined();
  root.notes.selectable = false;
  pointer(clickEvent, 15, 65);
  expect(wheel(15, 65)).toBeUndefined();
  root.notes.selectable = true;
  expect(wheel(15, 65)).toBeUndefined();
  pointer(clickEvent, 15, 65);
  expect(wheel(15, 65)).toBe(true);

  const viewports = [];
  root.notes.onScroller = field => viewports.push([field.scroll, field.hscroll]);
  root.notes.text = 'This line is wider than the field '.repeat(3) + '\nTwo\nThree\nFour';
  root.notes.hscroll = 10;
  timeline.render();
  expect(viewports).toEqual([[3, 10]]);
  root.notes.text = 'Replacement';
  timeline.render();
  expect(viewports).toEqual([[3, 10], [1, 0]]);
});

it.each([
  ['Motherload', 49],
  ['Super Smash Flash', 2528],
])('notifies the original %s scrollbar component registered with its TextField', async (title, spriteId) => {
  const source = readFileSync(new URL(`../../flasharchive/${title}.swf`, import.meta.url));
  const { doc, diagnostics } = await parse(source);
  const { tags } = decode(doc, diagnostics);
  const init = tags.find(tag => tag.type === 'DoInitAction' && tag.spriteId === spriteId);
  const { jsFragments } = transpileActionScript([init], diagnostics, { swfVersion: doc.header.version });
  const motherload = title === 'Motherload';
  const { root, timeline } = mountAvm1Fixture({ frames: [{}], characters: {} }, `
    var SWF_VERSION = ${doc.header.version};
    ${AVM1_RUNTIME_STUB}
    globals.FUIComponentClass = function () {};
    globals.mx.controls = { scrollClasses: { ScrollBar: function () {} } };
    globals.mx.core = { UIObject: { mergeClipParameters: function () { return {}; } } };
    ${jsFragments.join('\n')}
    root.Scrollbar = ${motherload ? `root.sprite_${spriteId}.FScrollBarClass` : 'globals.mx.controls.UIScrollBar'};
  `);
  const field = root.createTextField('notes', 1, 0, 0, 80, 12);
  field.multiline = true;
  field.text = 'One\nTwo\nThree\nFour';

  const updates = [];
  const scrollbar = Object.create(root.Scrollbar.prototype);
  scrollbar.horizontal = false;
  scrollbar.__get__horizontal = () => false;
  scrollbar.onTextChanged = () => {};
  if (motherload) scrollbar.setScrollPosition = value => updates.push(value);
  else Object.defineProperty(scrollbar, 'scrollPosition', { set: value => updates.push(value) });

  scrollbar.setScrollTarget(field);
  expect(scrollbar.textField).toBe(field);
  field.scroll = 2;
  field.scroll = 3;
  timeline.render();
  expect(updates).toEqual([2, 3]);
  field.text = 'Replacement';
  timeline.render();
  timeline.render();
  expect(field.scroll).toBe(1);
  expect(updates).toEqual([2, 3, 1]);
});

it('finishes the active load handler before dispatching loads from sprite navigation', () => {
  const { root, selection } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 1, name: 'controller' },
      { depth: 2, characterId: 2, name: 'map' }] }],
    characters: {
      1: { type: 'sprite', frames: [{}] },
      2: { type: 'sprite', frames: [{}, { places: [{ depth: 1, characterId: 1, name: 'first' },
        { depth: 2, characterId: 1, name: 'removed' }] }, { removes: [2],
        places: [{ depth: 2, characterId: 1, name: 'second' }] }] },
    },
  }, `${AVM1_RUNTIME_STUB}
    function registerLoad(clip) {
      _avm1InstallClipAction(clip, 1, clip.name, function () {
        root.events.push([this.name, root.ready]);
        this.createEmptyMovieClip('focusTarget', 50).focusEnabled = true;
        Selection.setFocus('focusTarget');
      });
    }
    SPRITE_FRAME_SCRIPTS[2] = [[function () {
      this.initializations = (this.initializations || 0) + 1;
    }], [function () {
      root.events.push(['initializations', this.initializations]);
      registerLoad(this.first);
      registerLoad(this.removed);
    }], [function () { registerLoad(this.second); }]];
    FRAME_SCRIPTS[0] = [function () {
      root.events = [];
      _avm1InstallClipAction(this.controller, 1, 'controller', function () {
        var map = this.parent.map;
        map.gotoAndStop(2);
        root.events.push(['frame', map.currentFrame, typeof map.first.onLoad]);
        map.gotoAndStop(3);
        root.ready = true;
      });
    }];
  `);
  expect(root.events).toEqual([['initializations', 1], ['frame', 2, 'function'], ['first', true], ['second', true]]);
  expect(selection.getFocus()).toBe('_level0.map.second.focusTarget');
});

it('resolves relative Selection focus paths from lifecycle, frame and mouse callback clips', () => {
  const { root, timeline, selection, handlers, canvas } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 1, name: 'controller' }] }],
    characters: { 1: { type: 'sprite', frames: [{}] } },
  }, `${AVM1_RUNTIME_STUB}
    FRAME_SCRIPTS[0] = [function () {
      root.focusByEvent = {};
      root.createEmptyMovieClip('focusTarget', 50).focusEnabled = true;
      this.controller.createEmptyMovieClip('focusTarget', 50).focusEnabled = true;
      for (const [flag, event] of [[0x200, 'initialize'], [0x40000, 'construct'], [1, 'load'], [2, 'frame'], [8, 'move']]) {
        _avm1InstallClipAction(this.controller, flag, event, function () {
          Selection.setFocus('focusTarget');
          root.focusByEvent[event] = Selection.getFocus();
          if (event === 'initialize') throw new Error('fixture initializer error');
        });
      }
    }];
  `);
  const childPath = '_level0.controller.focusTarget';
  expect(root.focusByEvent.initialize).toBe(childPath);
  expect(root.focusByEvent.construct).toBe(childPath);
  expect(root.focusByEvent.load).toBe(childPath);
  selection.setFocus(null);
  timeline.tick();
  expect(root.focusByEvent.frame).toBe(childPath);

  selection.setFocus(null);
  const pointer = { pointerId: 1, button: 0, isPrimary: true, target: canvas, clientX: 5, clientY: 5 };
  for (const handler of handlers.get('pointermove') ?? []) handler(pointer);
  expect(root.focusByEvent.move).toBe(childPath);

  expect(selection.setFocus('focusTarget')).toBe(true);
  expect(selection.getFocus()).toBe('_level0.focusTarget');
});

it.each([true, false])('resolves Selection paths from the input callback clip with pointer events=%s', pointerEvents => {
  const { root, selection, handlers, canvas, keydown, keyup } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 1, name: 'controller' }] }],
    characters: {
      1: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 2 }] }] },
      2: { type: 'shape', bounds: { x: 0, y: 0, w: 20, h: 20 }, draws: [{
        fill: { type: 'solid', color: '#f00' },
        path: [['M', 0, 0], ['L', 20, 0], ['L', 20, 20], ['L', 0, 20], ['Z']],
      }] },
    },
  }, `${AVM1_RUNTIME_STUB}
    FRAME_SCRIPTS[0] = [function () {
      root.focusByEvent = [];
      root.createEmptyMovieClip('focusTarget', 50).focusEnabled = true;
      this.controller.createEmptyMovieClip('focusTarget', 50).focusEnabled = true;
      for (const [flag, event] of [[64, 'keydown'], [128, 'keyup'], [0x20000, '65:0:keyPress'], [1024, 'press'], [2048, 'release']]) {
        _avm1InstallClipAction(this.controller, flag, event, function () {
          Selection.setFocus('focusTarget');
          root.focusByEvent.push([event, Selection.getFocus()]);
        });
      }
    }];
  `, 24, { pointerEvents });

  keydown('A');
  keyup('A');
  const prefix = pointerEvents ? 'pointer' : 'mouse';
  for (const type of ['move', 'down', 'up']) {
    const event = { pointerId: 1, button: 0, isPrimary: true, target: canvas,
      clientX: 5, clientY: 5, preventDefault() {} };
    for (const handler of handlers.get(prefix + type) ?? []) handler(event);
  }
  expect(root.focusByEvent).toEqual(['keydown', '65:0:keyPress', 'keyup', 'press', 'release']
    .map(event => [event, '_level0.controller.focusTarget']));

  root.controller.onKeyDown = null;
  expect(selection.setFocus(root.controller)).toBe(true);
  expect(keydown('Enter')).toBe(true);
  expect(root.focusByEvent.slice(-2)).toEqual([
    ['press', '_level0.controller.focusTarget'], ['release', '_level0.controller.focusTarget'],
  ]);
});

it('picks script-drawn AVM1 controls by painted depth, geometry and masks on primary pointer input', () => {
  const { root, handlers, canvas } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 1, name: 'authored' },
      { depth: 2, characterId: 3, name: 'holder', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 2000, ty: 1800 } }] }],
    characters: {
      1: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 2 }] }] },
      2: { type: 'shape', bounds: { x: 0, y: 0, w: 20, h: 20 }, draws: [{
        fill: { type: 'solid', color: '#f00' },
        path: [['M', 0, 0], ['L', 20, 0], ['L', 20, 20], ['L', 0, 20], ['Z']],
      }] },
      3: { type: 'sprite', frames: [{}] },
    },
  }, `${AVM1_RUNTIME_STUB}
    FRAME_SCRIPTS[0] = [function () {
      root.events = [];
      function makeDrawing(owner, name, depth, offset, width) {
        const clip = owner.createEmptyMovieClip(name, depth);
        clip.x = clip.y = offset;
        clip.beginFill(0x00f); clip.drawRect(0, 0, width, 20); clip.endFill();
        return clip;
      }
      const drawing = makeDrawing(root, 'drawing', 100, 5, 20);
      drawing.setMask(makeDrawing(root, 'mask', 101, 5, 10));
      const nested = makeDrawing(root.holder, 'nested', 1, 10, 20);
      for (const clip of [root.authored, drawing, nested]) {
        clip.onPress = function () { root.events.push(this.name + ':press'); };
        clip.onRelease = function () { root.events.push(this.name + ':release'); };
        clip.onReleaseOutside = function () { root.events.push(this.name + ':outside'); };
      }
    }];
  `);
  let focusCount = 0;
  canvas.focus = () => { focusCount++; };
  const dispatch = (type, x, y) => {
    const event = { pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true, target: canvas,
      clientX: x, clientY: y, preventDefault() { this.defaultPrevented = true; } };
    for (const handler of handlers.get(type) ?? []) handler(event);
    return event.defaultPrevented;
  };
  const click = (x, y, releaseX = x, releaseY = y) => {
    dispatch('pointermove', x, y);
    const consumed = dispatch('pointerdown', x, y);
    dispatch('pointerup', releaseX, releaseY);
    return consumed;
  };
  expect(click(2, 2)).toBe(true);
  expect(click(8, 8)).toBe(true);
  expect(click(18, 8)).toBe(true);
  expect(click(28, 8)).toBeUndefined();
  expect(click(115, 105)).toBe(true);
  expect(click(8, 8, 40, 40)).toBe(true);
  expect(root.events).toEqual([
    'authored:press', 'authored:release', 'drawing:press', 'drawing:release',
    'authored:press', 'authored:release', 'nested:press', 'nested:release', 'drawing:press', 'drawing:outside',
  ]);
  expect(focusCount).toBe(3);
});

it('dispatches authored roll events on a clip with no press or release handler', async () => {
  const { doc, diagnostics } = await parse(readFileSync('flasharchive/Duck Life 2 - World Champion.swf'));
  const { tags, symbolTable } = decode(doc, diagnostics);
  const place = tags.find(tag => tag.characterId === 59 && tag.depth === 20 && tag.clipActions?.length === 2);
  expect(place.clipActions.map(action => action.eventFlags)).toEqual([0x2000, 0x4000]);
  const authored = [place, { type: 'ShowFrame' }];
  const options = { swfVersion: doc.header.version };
  const { characters } = buildDisplayList(tags, symbolTable, diagnostics, options);
  const { fullJs } = transpileActionScript(authored, diagnostics, options);
  const { root, handlers, canvas } = mountAvm1Fixture({ frames: buildFramesFromTags(authored), characters }, fullJs);
  const clip = root._swoofRootChildren[20];
  expect(clip.onPress).toBeUndefined();
  expect(clip.onRelease).toBeUndefined();
  expect(clip.hitTest(45, 346, true)).toBe(true);

  function move(x, y) {
    const event = { pointerId: 1, pointerType: 'mouse', isPrimary: true, target: canvas,
      clientX: x, clientY: y, preventDefault() {} };
    for (const handler of handlers.get('pointermove') ?? []) handler(event);
  }
  expect(clip.alpha).toBe(100);
  move(45, 346);
  expect(clip.alpha).toBe(50);
  move(239, 20);
  expect(clip.alpha).toBe(100);
});

it('runs each unnamed Doodle Jump placement’s load and release actions on its own instance', async () => {
  const { doc } = await parse(readFileSync('flasharchive/Doodle Jump.swf'));
  const { tags, symbolTable } = decode(doc);
  const displayList = buildDisplayList(tags, symbolTable);
  const { fullJs } = transpileActionScript(tags);
  const { root, timeline, selection, handlers, canvas, keydown } = mountAvm1Fixture(displayList, fullJs, doc.header.frameRate);

  for (const [depth, text, frame] of [[3, 'scores', 5], [5, 'options', 4], [7, 'info', 6], [8, 'play', 2]]) {
    timeline.gotoAndStop(1);
    const clip = root._swoofRootChildren[depth];
    expect(clip.name).toBe('');
    expect(clip.button_txt.text).toBe(text);
    const label = clip.button_txt;
    const point = { x: label.x + label.width / 2, y: label.y + label.height / 2 };
    clip.localToGlobal(point);
    for (const type of ['pointermove', 'pointerdown', 'pointerup']) {
      const event = { pointerId: 1, button: 0, target: canvas, clientX: point.x, clientY: point.y, preventDefault() {} };
      for (const listener of handlers.get(type) ?? []) listener(event);
    }
    expect(root.currentFrame).toBe(frame);
  }

  timeline.gotoAndStop(1);
  const focus = [];
  selection.addListener({ onSetFocus: (_old, next) => focus.push(next) });
  expect(keydown('Tab')).toBe(true);
  expect(focus.at(-1)).toBe(root._swoofRootChildren[8]);
  expect(keydown('Enter')).toBe(true);
  expect(root.currentFrame).toBe(2);
  expect(focus.at(-1)).toBeNull();

  const first = root.createEmptyMovieClip('first', 100);
  const second = root.createEmptyMovieClip('second', 101);
  first.focusEnabled = true;
  first.tabIndex = 2;
  second.tabIndex = 1;
  expect(selection.setFocus('_root.first')).toBe(true);
  expect(selection.getFocus()).toBe('_level0.first');
  expect([selection.getBeginIndex(), selection.getEndIndex(), selection.getCaretIndex()]).toEqual([-1, -1, -1]);
  expect(keydown('Tab', true)).toBe(true);
  expect(selection.getFocus()).toBe('_level0.second');
  let keyPresses = 0, releases = 0;
  second.onRelease = () => { releases++; };
  second._swoofKeyPressHandlers = { '13:0:0': () => { keyPresses++; } };
  expect(keydown('Enter')).toBe(true);
  expect(keyPresses).toBe(1);
  expect(releases).toBe(0);
  second.removeMovieClip();
  expect(selection.getFocus()).toBeNull();
});

it('tabs to and activates an authored DefineButton with its transformed focus outline', () => {
  const matrix = tx => ({ a: 1, b: 0, c: 0, d: 1, tx, ty: 0 });
  const buttonRecord = { characterId: 1, depth: 1, matrix: matrix(200) };
  const { root, selection, keydown, focusOutlines } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 2, name: 'button', matrix: matrix(100) }] }],
    characters: {
      1: { type: 'shape', bounds: { x: 0, y: 0, w: 20, h: 10 }, draws: [] },
      2: { type: 'button', buttonStates: { up: [buttonRecord] }, buttonHitStates: [buttonRecord],
        actions: [
          { conditions: { overDownToOverUp: true }, script: 'root.activations = (root.activations || 0) + 1;' },
          { conditions: { keyPress: 32 }, script: 'root.special = true;' },
        ] },
    },
  }, AVM1_RUNTIME_STUB);
  expect(keydown('Tab')).toBe(true);
  expect(selection.getFocus()).toBe('_level0.button');
  expect(focusOutlines.at(-1)).toEqual([15, 0, 20, 10]);
  expect(keydown('Enter')).toBe(true);
  expect(root.activations).toBe(1);
  expect(keydown(' ')).toBe(true);
  expect(root.special).toBe(true);
  expect(root.activations).toBe(1);
  root.button._focusrect = false;
  keydown('Enter');
  expect(root.activations).toBe(1);
});

it('uses an authored SetTabIndex of zero in the AVM1 tab order', () => {
  const setIndex = (depth, index) => decodeTag({
    code: TAG.SetTabIndex,
    data: Uint8Array.of(depth, 0, index, 0),
  });
  const { root, selection, keydown } = mountAvm1Fixture({
    frames: buildFramesFromTags([
      { type: 'PlaceObject2', depth: 1, characterId: 1, name: 'one' },
      setIndex(1, 1),
      { type: 'PlaceObject2', depth: 2, characterId: 1, name: 'zero' },
      setIndex(2, 0),
      { type: 'ShowFrame' },
    ]),
    characters: { 1: { type: 'sprite', frames: [{}] } },
  }, AVM1_RUNTIME_STUB);
  const scriptZero = root.createEmptyMovieClip('scriptZero', 10);
  scriptZero.tabEnabled = true;
  scriptZero.tabIndex = 0;
  expect(root.zero.tabIndex).toBe(0);

  expect(keydown('Tab')).toBe(true);
  expect(selection.getFocus()).toBe('_level0.zero');
  expect(keydown('Tab')).toBe(true);
  expect(selection.getFocus()).toBe('_level0.one');
  expect(keydown('Tab', true)).toBe(true);
  expect(selection.getFocus()).toBe('_level0.zero');

  root.zero.tabIndex = -1;
  expect(keydown('Tab')).toBe(true);
  expect(selection.getFocus()).toBe('_level0.one');
});

it.each(['member', 'indexed'])('hides and restores an AVM1 button through a numeric %s visibility write', mode => {
  const string = value => [0, ...Buffer.from(value), 0];
  const number = value => [7, value, 0, 0, 0];
  const push = (...values) => {
    const payload = values.flat();
    return [0x96, payload.length, 0, ...payload];
  };
  const setVisibility = value => Uint8Array.from([
    ...(mode === 'member'
      ? [...push(string('button')), 0x1c, ...push(string('_visible'), number(value)), 0x4f]
      : [...push(string('button'), number(7), number(value)), 0x23]),
    ...push(string('observed'), string('button'), number(7)), 0x22, 0x1d,
    0,
  ]);
  const { fullJs } = transpileActionScript([
    { type: 'DoAction', bytecode: setVisibility(0) },
    { type: 'ShowFrame' },
    { type: 'DoAction', bytecode: setVisibility(1) },
  ], undefined, { swfVersion: 7 });
  const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const buttonRecord = { characterId: 1, depth: 1, matrix };
  const { root, timeline, handlers, canvas, selection } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 2, name: 'button', matrix }] }, {}],
    characters: {
      1: { type: 'shape', bounds: { x: 0, y: 0, w: 20, h: 20 }, draws: [{
        fill: { type: 'solid', color: '#f00' }, path: [['M', 0, 0], ['L', 20, 0], ['L', 20, 20], ['L', 0, 20], ['Z']],
      }] },
      2: { type: 'button', buttonStates: { up: [buttonRecord] }, buttonHitStates: [buttonRecord],
        actions: [{ conditions: { overDownToOverUp: true }, script: 'root.activated = true;' }] },
    },
  }, fullJs);
  function click() {
    for (const type of ['pointermove', 'pointerdown', 'pointerup']) {
      const event = { pointerId: 1, button: 0, target: canvas, clientX: 5, clientY: 5, preventDefault() {} };
      for (const listener of handlers.get(type) ?? []) listener(event);
    }
  }

  expect(root.button._visible).toBe(false);
  expect(root.observed).toBe(false);
  expect(selection.setFocus(root.button)).toBe(false);
  click();
  expect(root.activated).toBeUndefined();

  timeline.gotoAndStop(2);
  expect(root.button._visible).toBe(true);
  expect(root.observed).toBe(true);
  expect(selection.setFocus(root.button)).toBe(true);
  click();
  expect(root.activated).toBe(true);
});
