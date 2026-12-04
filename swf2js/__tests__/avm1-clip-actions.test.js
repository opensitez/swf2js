import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { decode, decodeTag } from '../decoder/tag-decoder.js';
import { parse } from '../parser/swf-parser.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { TAG } from '../decoder/tag-types.js';
import { AVM1_RUNTIME_FACTORY_SOURCE, AVM1_RUNTIME_STUB, SWFLIB_SOURCE } from '../runtime/index.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { OP } from '../transpiler/avm1/avm1-opcodes.js';
import { buildDisplayList, buildFramesFromTags } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

function mountAvm1Fixture(displayList, fullJs, frameRate = 24, {
  pointerEvents = true, width = 240, height = 400, viewport,
} = {}) {
  const engine = generateTimelineEngine(displayList, {
    stageW: width, stageH: height, frameRate, frameCount: displayList.frames.length,
  });
  const handlers = new Map(), windowHandlers = { keydown: [], keyup: [] };
  const canvas = { width, height, style: {}, focus() { document.activeElement = this; }, setPointerCapture() {},
    getBoundingClientRect() {
      return { width: parseFloat(this.style.width) || width, height: parseFloat(this.style.height) || height, left: 0, top: 0 };
    },
    addEventListener(type, handler) {
      const listeners = handlers.get(type) ?? [];
      listeners.push(handler);
      handlers.set(type, listeners);
    } };
  const focusOutlines = [];
  const ctx = new Proxy({ canvas, globalAlpha: 1, measureText: value => ({ width: String(value).length * 6 }),
    strokeRect(...rect) { focusOutlines.push(rect); } },
    { get: (target, key) => target[key] ?? (() => {}) });
  const stageWrap = viewport ? { style: {} } : null;
  const document = {
    getElementById: id => id === 'stage' ? canvas : id === 'stage-wrap' ? stageWrap : null,
    createElement: () => ({ getContext: () => null }),
  };
  const sandbox = { STAGE_WIDTH: width, STAGE_HEIGHT: height, FRAME_RATE: frameRate,
    BACKGROUND: '#fff', loaded: {}, document, ctx, PointerEvent: pointerEvents ? function () {} : undefined,
    Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} },
    requestAnimationFrame: () => 1, addEventListener(type, handler) { (windowHandlers[type] ??= []).push(handler); }, console };
  if (viewport) [sandbox.innerWidth, sandbox.innerHeight] = viewport;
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
  const resize = (width, height) => {
    [sandbox.innerWidth, sandbox.innerHeight] = [width, height];
    for (const listener of windowHandlers.resize ?? []) listener();
  };
  return { root, timeline, selection, handlers, windowHandlers, canvas, document, ctx, keydown, keyup, focusOutlines, resize };
}

it('keeps the authored Line Rider file dialog addressable when it contains a field named name', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/Swf/linerider1.swf'));
  const { tags, symbolTable } = decode(doc, diagnostics);
  const { characters } = buildDisplayList(tags, symbolTable, diagnostics);
  const dialog = characters[240].frames[0].places.find(place => place.name === 'fileDialog');
  const widget = characters[dialog.characterId].frames[0].places.find(place => place.name === 'name');
  const input = characters[widget.characterId].frames[0].places.find(place => place.name === 'label');
  expect([widget.characterId, input.characterId]).toEqual([63, 62]);

  const push = value => {
    const data = typeof value === 'string' ? [0, ...Buffer.from(value), 0] : [7, value, 0, 0, 0];
    return [OP.Push, data.length, 0, ...data];
  };
  const dialogPath = 'fileDialog';
  const bytecode = Uint8Array.from([
    ...push('originalName'), ...push(dialogPath), ...push(13), OP.GetProperty, OP.SetVariable,
    ...push(dialogPath), ...push(13), ...push('tracks'), OP.SetProperty,
    ...push('field'), ...push('tracks'), OP.GetVariable, ...push('name'), OP.GetMember, OP.SetVariable,
    ...push('renamed'), ...push('tracks'), OP.GetVariable, ...push('_name'), OP.GetMember, OP.SetVariable,
    OP.End,
  ]);
  const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode }], diagnostics,
    { swfVersion: doc.header.version });
  const { root, timeline } = mountAvm1Fixture({
    frames: [{ places: [dialog] }, { removes: [dialog.depth] }],
    characters: {
      [dialog.characterId]: { type: 'sprite', frames: [{ places: [widget] }] },
      [widget.characterId]: { type: 'sprite', frames: [{ places: [input] }] },
      [input.characterId]: characters[input.characterId],
    },
  }, fullJs, doc.header.frameRate);

  expect(root.originalName).toBe(dialogPath);
  expect(root.fileDialog).toBeUndefined();
  expect(root.tracks._name).toBe('tracks');
  expect(root.renamed).toBe('tracks');
  expect(root.field).toBe(root.tracks.name);
  const label = root.field.label;
  expect(label.type).toBe('input');
  expect(label._target).toBe('/tracks/name/label');

  timeline.tick();
  expect(root.tracks).toBeUndefined();
  expect(root.field.label).toBeUndefined();
  expect(label._target).toBeUndefined();
});

it('keeps a nested AVM1 input callback on the original timeline scope and its own clip receiver', () => {
  const name = value => [0, ...Buffer.from(value), 0];
  const push = (...values) => {
    const data = values.flat();
    return [OP.Push, data.length, 0, ...data];
  };
  const read = key => [...push(name(key)), OP.GetVariable];
  const configure = (clip, event, body) => [
    ...read(clip), ...push(name(event)),
    OP.DefineFunction, 5, 0, 0, 0, 0, body.length & 255, body.length >> 8, ...body, OP.SetMember,
  ];
  const onRelease = [
    ...push(name('loadedTrack'), name('layout')), OP.SetVariable,
    ...push(name('existingSetting'), [5, 1]), OP.SetVariable,
    ...read('this'), ...push(name('receivedRelease'), [5, 1]), OP.SetMember, OP.End,
  ];
  const bytecode = Uint8Array.from([
    ...configure('opener', 'onPress', [...configure('loader', 'onRelease', onRelease), OP.End]),
    OP.End,
  ]);
  const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode }], undefined, { swfVersion: 8 });
  const shape = { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 }, draws: [{
    fill: { type: 'solid', color: '#fff' }, path: [['M', 0, 0], ['L', 10, 0], ['L', 10, 10], ['L', 0, 10], ['Z']],
  }] };
  const { root, handlers, canvas } = mountAvm1Fixture({
    frames: [{ places: [
      { name: 'opener', depth: 1, characterId: 2 },
      { name: 'loader', depth: 2, characterId: 3, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 400, ty: 0 } },
    ] }],
    characters: {
      1: shape,
      2: { type: 'button', buttonHitStates: [{ characterId: 1 }] },
      3: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1 }] }] },
    },
  }, fullJs);
  root.loader.existingSetting = false;
  const click = x => {
    for (const type of ['pointermove', 'pointerdown', 'pointerup']) {
      const event = { target: canvas, pointerId: 1, button: 0, buttons: type === 'pointerdown' ? 1 : 0,
        clientX: x, clientY: 5, preventDefault() {} };
      for (const handler of handlers.get(type) ?? []) handler(event);
    }
  };

  click(5);
  expect(root.loader.onRelease).toBeTypeOf('function');
  click(25);
  expect(root.loadedTrack).toBe('layout');
  expect(root.opener.loadedTrack).toBeUndefined();
  expect(root.loader.loadedTrack).toBeUndefined();
  expect([root.loader.existingSetting, root.loader.receivedRelease]).toEqual([true, true]);
});

it('delivers one AVM1 press and release for a primary touch and ignores the compatibility mouse events', () => {
  const { root, handlers, canvas } = mountAvm1Fixture({
    frames: [{ places: [{ name: 'pad', depth: 1, characterId: 1 }] }],
    characters: { 1: { type: 'sprite', frames: [{}], bounds: { x: 0, y: 0, w: 80, h: 40 } } },
  }, AVM1_RUNTIME_STUB);
  const order = [];
  root.pad.onPress = function () { order.push('press'); };
  root.pad.onRelease = function () { order.push('release'); };
  let captured = null;
  canvas.setPointerCapture = id => { captured = id; };
  const send = (type, pointerType) => {
    const event = {
      target: canvas, pointerId: 7, pointerType, button: 0,
      buttons: type.endsWith('down') ? 1 : 0, clientX: 5, clientY: 5, isPrimary: true,
      preventDefault() { this.defaultPrevented = true; },
    };
    for (const handler of handlers.get(type) ?? []) handler(event);
    return event;
  };
  const down = send('pointerdown', 'touch');
  send('mousedown', 'touch');
  send('pointerup', 'touch');
  send('mouseup', 'touch');
  expect(order).toEqual(['press', 'release']);
  expect(captured).toBe(7);
  expect(down.defaultPrevented).toBe(true);
  order.length = 0;
  send('pointerdown', 'mouse');
  send('mousedown', 'mouse');
  send('pointerup', 'mouse');
  send('mouseup', 'mouse');
  expect(order).toEqual(['press', 'release']);
});

it.each([true, false])('uses the original Minesweeper hit-area artwork with PointerEvent=%s', async pointerEvents => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Minesweeper.swf'));
  const { tags, symbolTable } = decode(doc, diagnostics);
  const { characters } = buildDisplayList(tags, symbolTable, diagnostics);
  const location = (x, y) => ({ a: 1, b: 0, c: 0, d: 1, tx: x * 20, ty: y * 20 });
  const { root, handlers, canvas } = mountAvm1Fixture({
    frames: [{ places: [
      { name: 'radio', depth: 1, characterId: 37, matrix: location(10, 10) },
      { name: 'area', depth: 2, characterId: 2, matrix: location(150, 20) },
    ] }],
    characters,
  }, `var SWF_VERSION = ${doc.header.version};\n${AVM1_RUNTIME_STUB}`, doc.header.frameRate, { pointerEvents });
  const releases = [];
  root.radio.onRelease = function () { releases.push(this._name); };
  root.area._visible = false;
  root.area._xscale = 200;
  const click = (x, y) => {
    const types = pointerEvents ? ['pointermove', 'pointerdown', 'pointerup'] : ['mousemove', 'mousedown', 'mouseup'];
    for (const type of types) {
      const event = { target: canvas, pointerId: 1, button: 0, buttons: type.endsWith('down') ? 1 : 0,
        clientX: x, clientY: y, preventDefault() {} };
      for (const handler of handlers.get(type) ?? []) handler(event);
    }
  };
  click(15, 15);
  expect(releases).toEqual(['radio']);
  root.radio.hitArea = root.area;
  click(15, 15);
  expect(releases).toEqual(['radio']);
  click(155, 25);
  expect(releases).toEqual(['radio', 'radio']);
  root.area._x = 175;
  click(155, 25);
  expect(releases).toHaveLength(2);
  click(180, 25);
  expect(releases).toHaveLength(3);
  root.radio.hitArea = null;
  click(15, 15);
  expect(releases).toHaveLength(4);
});

it('selects the original Minesweeper difficulty and keeps the covered board after Play', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Minesweeper.swf'));
  const { tags, symbolTable } = decode(doc, diagnostics);
  const options = { swfVersion: doc.header.version };
  const { fullJs } = transpileActionScript(tags, diagnostics, options);
  const exports = tags.filter(tag => tag.type === 'ExportAssets').flatMap(tag => tag.assets);
  const displayList = buildDisplayList(tags, symbolTable, diagnostics, options);
  const { root, timeline, handlers, canvas, ctx } = mountAvm1Fixture(
    displayList, `var EXPORT_ASSETS = ${JSON.stringify(exports)};\n${fullJs}
      root.framesLoaded = root.totalFrames = ${displayList.frames.length};`,
    doc.header.frameRate, { width: 500, height: 335 }
  );
  for (let i = 0; i < 20; i++) timeline.tick();
  expect(root._currentframe).toBe(5);
  expect(root.bombs_amount).toBe(70);
  expect(root.level_tough.hitArea?._swoofCharacterId).toBe(2);
  expect(root.level_tough.hitArea._visible).toBe(false);
  const click = (x, y) => {
    for (const type of ['pointermove', 'pointerdown', 'pointerup']) {
      const event = { target: canvas, pointerId: 1, button: 0, buttons: type === 'pointerdown' ? 1 : 0,
        clientX: x, clientY: y, preventDefault() {} };
      for (const handler of handlers.get(type) ?? []) handler(event);
    }
  };
  for (const [y, mines] of [[185, 100], [145, 40]]) {
    click(360, y);
    expect(root.bombs_amount).toBe(mines);
  }

  const label = root.level_tough.flabel_mc;
  const field = label.labelField;
  expect(field._swoofCharacterId).toBe(4);
  const previous = field.getTextFormat();
  const style = new previous.constructor('Arial', 24, 0xd83221);
  field.setNewTextFormat(style);
  expect(field.getTextFormat()).toMatchObject({ font: previous.font, size: previous.size, color: previous.color });
  expect(field.getNewTextFormat()).toMatchObject({ font: 'Arial', size: 24, color: 0xd83221 });
  field.getNewTextFormat().size = 6;
  expect(field.getNewTextFormat().size).toBe(24);

  label.textStyle = style;
  label.setLabel('Hard Puzzle');
  const draws = [];
  ctx.fillText = function (text) { draws.push({ text, font: this.font, color: this.fillStyle }); };
  timeline.render();
  expect(field.text).toBe('Hard Puzzle');
  expect(field.getTextFormat()).toMatchObject({ font: 'Arial', size: 24, color: 0xd83221 });
  expect(draws).toContainEqual({ text: 'Hard Puzzle', font: '24px "Arial"', color: '#d83221' });

  click(250, 301);
  for (let i = 0; i < 5; i++) timeline.tick(true);
  expect(root._currentframe).toBe(11);
  expect([root.fwidth, root.fheight, root.bombs_left]).toEqual([30, 16, 40]);
  const cells = Object.values(root._swoofChildren);
  expect(cells).toHaveLength(480);
  // Sprite 104's Unknown label is on frame 12, where its authored Stop holds the covered artwork.
  expect(new Set(cells.map(cell => cell._currentframe))).toEqual(new Set([12]));
});

it('follows the original Riddle Transfer 2 Play Game and Credits buttons', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Riddle School - Transfer 2.swf'));
  const { tags, symbolTable } = decode(doc, diagnostics);
  const originalFrames = buildFramesFromTags(tags);
  const menu = originalFrames.findIndex(frame => frame.label === 'mainmenu');
  const symbols = new SymbolTable();
  for (const id of [96, 186, 188]) symbols.set(id, symbolTable.get(id));
  const { characters } = buildDisplayList([], symbols, diagnostics, { swfVersion: doc.header.version });
  const frames = originalFrames.map((frame, index) => ({
    label: frame.label,
    removes: frame.removes,
    places: index === menu ? frame.places.filter(place => ['b1', 'b4'].includes(place.name)) : [],
  }));
  const { root, timeline, canvas, handlers } = mountAvm1Fixture({ frames, characters },
    `var SWF_VERSION = ${doc.header.version};\n${AVM1_RUNTIME_STUB}`, doc.header.frameRate,
    { width: 800, height: 600 });
  const click = (x, y) => {
    for (const type of ['pointermove', 'pointerdown', 'pointerup']) {
      const event = { target: canvas, pointerId: 1, button: 0, buttons: type === 'pointerdown' ? 1 : 0,
        clientX: x, clientY: y, preventDefault() {} };
      for (const handler of handlers.get(type) ?? []) handler(event);
    }
  };
  root.gotoAndStop('mainmenu');
  click(500, 355);
  expect(frames[timeline.frame].label).toBe('menucredz');
  root.gotoAndStop('mainmenu');
  click(500, 205);
  expect(frames[timeline.frame].label).toBe('letthegamesbegin');
});

it('uses clip-local pointer coordinates and a wrapped angle in Portal Flash’s authored weapon action', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Portal Flash.swf'));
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

it('clears Riddle School 3’s authored mouse state on outside release or input cancellation', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Riddle School 3.swf'));
  const { tags } = decode(doc, diagnostics);
  const authored = tags.find(tag => tag.type === 'DoAction' && Buffer.from(tag.bytecode).includes('mouseIzDown\0'));
  const { fullJs } = transpileActionScript([authored], diagnostics, { swfVersion: doc.header.version });
  const { root, canvas, handlers, windowHandlers } = mountAvm1Fixture(
    { frames: [{}], characters: {} }, `${fullJs}\nroot.heldMouse = () => globals.Key.isDown(1);`);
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

  stage('pointerdown', event(canvas, 17, 1));
  page('blur', {});
  expect([root.mouseIzDown, upCount, root._xmouse, root._ymouse]).toEqual([false, 4, 44, 66]);
  page('blur', {});
  stage('pointerup', event(canvas, 17, 0));
  expect([root.mouseIzDown, upCount]).toEqual([false, 4]);
  stage('pointerdown', event(canvas, 17, 1));
  stage('pointerup', event(canvas, 17, 0));
  expect([root.mouseIzDown, upCount]).toEqual([false, 5]);

  stage('pointerdown', event(canvas, 21, 1));
  expect(root.heldMouse()).toBe(true);
  stage('lostpointercapture', { ...event(canvas, 22, 0), clientX: 0, clientY: 0 });
  expect([root.mouseIzDown, upCount]).toEqual([true, 5]);
  stage('lostpointercapture', { ...event(canvas, 21, 0), clientX: 0, clientY: 0 });
  expect([root.mouseIzDown, upCount, root._xmouse, root._ymouse]).toEqual([false, 6, 44, 66]);
  expect(root.heldMouse()).toBe(false);
  stage('pointerup', event(canvas, 21, 0));
  expect([root.mouseIzDown, upCount, root._xmouse, root._ymouse]).toEqual([false, 6, 44, 66]);
});

it('honors the Caps Lock state in N’s authored debug tick', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/N.swf'));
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

it('broadcasts AVM1 Key events to script listeners once until they are removed', () => {
  const name = value => [0, ...Buffer.from(value), 0];
  const push = (...values) => {
    const data = values.flat();
    return [0x96, data.length, 0, ...data];
  };
  const register = listener => [
    ...push(name(listener)), 0x1c, // GetVariable
    ...push([7, 1, 0, 0, 0], name('Key')), 0x1c,
    ...push(name('addListener')), 0x52, 0x17, // CallMethod, Pop
  ];
  const { fullJs } = transpileActionScript([
    { type: 'DoAction', bytecode: Uint8Array.from([...register('listener'), ...register('listener'), ...register('panel'), 0]) },
  ], undefined, { swfVersion: 8 });
  const { root, keydown, keyup } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 2, name: 'panel' }] }],
    characters: { 2: { type: 'sprite', frames: [{}] } },
  }, `${fullJs}
    FRAME_SCRIPTS[0].unshift(function () {
      root.listener = {
        events: [],
        onKeyDown() { this.events.push(['down', globals.Key.isDown(68), arguments.length]); },
        onKeyUp() { this.events.push(['up', globals.Key.isDown(68), arguments.length]); },
      };
      root.panel.onKeyDown = function () { this.downCount = (this.downCount || 0) + 1; };
      root.unregister = function () { return globals.Key.removeListener(root.listener); };
    });
  `);

  keydown('d', false, 68);
  keyup('d');
  expect(root.listener.events).toEqual([['down', true, 0], ['up', false, 0]]);
  expect(root.panel.downCount).toBe(1);

  expect(root.unregister()).toBe(true);
  expect(root.unregister()).toBe(false);
  keydown('d', false, 68);
  keyup('d');
  expect(root.listener.events).toHaveLength(2);
  expect(root.panel.downCount).toBe(2);
});

it('delivers AVM1 key events from the parent through siblings from back to front', () => {
  const { root, keydown } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 2, characterId: 2, name: 'authored' }] }],
    characters: { 2: { type: 'sprite', frames: [{}] } },
  }, `${AVM1_RUNTIME_STUB}
    FRAME_SCRIPTS[0] = FRAME_SCRIPTS[0] || [];
    FRAME_SCRIPTS[0].push(function () {
      root.order = [];
      root.onKeyDown = function () { root.order.push('root'); };
      root.authored.onKeyDown = function () { root.order.push('authored'); };
      var back = root.createEmptyMovieClip('back', -3);
      var front = root.createEmptyMovieClip('front', 4);
      back.onKeyDown = function () { root.order.push('back'); };
      front.onKeyDown = function () { root.order.push('front'); };
    });
  `);
  keydown('a', false, 65);
  expect(root.authored.getDepth()).toBe(2 - 16384);
  expect([root.back.getDepth(), root.front.getDepth()]).toEqual([-3, 4]);
  expect(root.order).toEqual(['root', 'authored', 'back', 'front']);
});

it('runs AVM1 clip key events before listeners and holds new registrations for the next key', () => {
  const { root, keydown } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 2, name: 'panel' }] }],
    characters: { 2: { type: 'sprite', frames: [{}] } },
  }, `${AVM1_RUNTIME_STUB}
    FRAME_SCRIPTS[0] = FRAME_SCRIPTS[0] || [];
    FRAME_SCRIPTS[0].push(function () {
      root.order = [];
      root.early = { onKeyDown() { root.order.push('early'); globals.Key.removeListener(root.second); globals.Key.addListener(root.nested); } };
      root.second = { onKeyDown() { root.order.push('second'); } };
      root.nested = { onKeyDown() { root.order.push('nested'); } };
      root.late = { onKeyDown() { root.order.push('late'); } };
      root.panel.onKeyDown = function () { root.order.push('clip'); globals.Key.addListener(root.late); };
      globals.Key.addListener(root.early);
      globals.Key.addListener(root.second);
    });
  `);
  keydown('a', false, 65);
  expect(root.order).toEqual(['clip', 'early']);
  root.order.length = 0;
  keydown('b', false, 66);
  expect(root.order).toEqual(['clip', 'early', 'late', 'nested']);
});

it('releases held AVM1 keys once on blur with their own key and character codes', () => {
  const { root, keydown, keyup, windowHandlers } = mountAvm1Fixture(
    { frames: [{}], characters: {} }, `${AVM1_RUNTIME_STUB}
      root.releases = [];
      globals.Key.addListener({
        onKeyUp() {
          const code = globals.Key.getCode();
          root.releases.push([code, globals.Key.getAscii(), globals.Key.isDown(code)]);
        },
      });
    `);
  const blur = () => { for (const handler of windowHandlers.blur ?? []) handler({}); };
  keydown('a', false, 65);
  keydown('a', false, 65);
  keydown('ArrowDown', false, 40);
  blur();
  expect(root.releases).toEqual([[65, 97, false], [40, 0, false]]);

  blur();
  keyup('a');
  keyup('ArrowDown');
  expect(root.releases).toHaveLength(2);
  keydown('ArrowDown', false, 40);
  keyup('ArrowDown');
  expect(root.releases.at(-1)).toEqual([40, 0, false]);
  expect(root.releases).toHaveLength(3);
});

it('writes timeline variables from an AVM1 listener while preserving its receiver', () => {
  const name = value => [0, ...Buffer.from(value), 0];
  const push = (...values) => {
    const data = values.flat();
    return [OP.Push, data.length, 0, ...data];
  };
  const set = [5, 1];
  const handler = [
    ...push(name('localFlag'), [5, 0]), OP.DefineLocal,
    ...push(name('localFlag'), set), OP.SetVariable,
    ...push(name('timelineFlag'), set), OP.SetVariable,
    ...push(name('presentOnListener'), set), OP.SetVariable,
    ...push(name('this')), OP.GetVariable, ...push(name('receiverFlag')), ...push(name('localFlag')), OP.GetVariable, OP.SetMember,
    OP.End,
  ];
  const header = [0, 0, 0, handler.length & 255, handler.length >> 8];
  const bytecode = Uint8Array.from([
    ...push(name('listener')), OP.GetVariable, ...push(name('onKeyDown')),
    OP.DefineFunction, header.length, 0, ...header, ...handler, OP.SetMember, OP.End,
  ]);
  const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode }], undefined, { swfVersion: 8 });
  const { root, keydown } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 2, name: 'panel' }] }],
    characters: { 2: { type: 'sprite', frames: [{}] } },
  }, `${fullJs}
    FRAME_SCRIPTS[0].unshift(function () { root.listener = { presentOnListener: false }; });
    FRAME_SCRIPTS[0].push(function () {
      runClipScript(root.panel, function () { globals.Key.addListener(root.listener); });
    });
  `);

  keydown('d', false, 68);
  expect(root.timelineFlag).toBe(true);
  expect(root.panel.timelineFlag).toBeUndefined();
  expect(root.listener.timelineFlag).toBeUndefined();
  expect(root.listener.presentOnListener).toBe(true);
  expect(root.listener.receiverFlag).toBe(true);
  expect(root.localFlag).toBeUndefined();
});

it('changes the timeline level from Tetris’s authored difficulty button', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Tetris.swf'));
  const { tags } = decode(doc, diagnostics);
  const settings = tags.find(tag => tag.type === 'DoAction' && Buffer.from(tag.bytecode).includes('checkButtons\0'));
  const { fullJs } = transpileActionScript([settings], diagnostics, { swfVersion: doc.header.version });
  const { root, canvas, handlers } = mountAvm1Fixture({
    frames: [{ places: [
      { depth: 1, characterId: 2, name: 'up_btn' },
      { depth: 2, characterId: 2, name: 'down_btn', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 600, ty: 0 } },
      { depth: 3, characterId: 2, name: 'ok_btn', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 1200, ty: 0 } },
    ] }],
    characters: {
      1: { type: 'shape', bounds: { x: 0, y: 0, w: 20, h: 20 }, draws: [{
        fill: { type: 'solid', color: '#000' }, path: [['M', 0, 0], ['L', 20, 0], ['L', 20, 20], ['L', 0, 20], ['Z']],
      }] },
      2: { type: 'button', buttonHitStates: [{ characterId: 1 }] },
    },
  }, `${fullJs}
    root.startLevel = 1;
    root.increaseLevel = () => _callMethod(root.up_btn, 'onPress', []);
  `, doc.header.frameRate);
  const click = x => {
    for (const type of ['pointerdown', 'pointerup']) {
      const event = { target: canvas, pointerId: 1, pointerType: 'mouse', button: 0,
        buttons: type === 'pointerdown' ? 1 : 0, clientX: x, clientY: 10, preventDefault() {} };
      for (const listener of handlers.get(type) ?? []) listener(event);
    }
  };
  expect(root.down_btn.enabled).toBe(false);
  click(40);
  expect(root.startLevel).toBe(1);

  click(10);
  expect(root.startLevel).toBe(2);
  expect(root.down_btn.enabled).toBe(true);
  expect(root.up_btn.startLevel).toBeUndefined();

  root.increaseLevel();
  expect(root.startLevel).toBe(3);
});

it('reads the primary mouse press through AVM1 Key without changing keyboard state', () => {
  const { root, canvas, handlers, windowHandlers, keydown, keyup } = mountAvm1Fixture(
    { frames: [{}], characters: {} }, `${AVM1_RUNTIME_STUB}\nroot.avm1Key = globals.Key;`);
  const key = root.avm1Key;
  const pointer = (type, buttons, target = canvas) => {
    const event = { target, pointerType: 'mouse', pointerId: 1, button: 0, buttons,
      clientX: 10, clientY: 20, preventDefault() {} };
    for (const listener of windowHandlers[type] ?? []) listener(event);
    if (target === canvas) for (const listener of handlers.get(type) ?? []) listener(event);
  };

  keydown('d', false, 68);
  expect(key.isDown(1)).toBe(false);
  pointer('pointerdown', 1);
  expect([key.isDown(1), key.isDown(68), key.getCode()]).toEqual([true, true, 68]);
  pointer('pointerup', 0, {});
  expect([key.isDown(1), key.isDown(68), key.getCode()]).toEqual([false, true, 68]);
  keyup('d');

  pointer('pointerdown', 1);
  expect(key.isDown(1)).toBe(true);
  pointer('pointercancel', 0);
  expect(key.isDown(1)).toBe(false);
});

it('delivers held rollovers to AVM1 sprites while preserving captured releases', () => {
  const { root, canvas, handlers, windowHandlers } = mountAvm1Fixture({
    frames: [{ places: [
      { depth: 1, characterId: 2, name: 'first' },
      { depth: 2, characterId: 2, name: 'second', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 600, ty: 0 } },
      { depth: 3, characterId: 3, name: 'button', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 1200, ty: 0 } },
    ] }],
    characters: {
      1: { type: 'shape', bounds: { x: 0, y: 0, w: 20, h: 20 }, draws: [{
        fill: { type: 'solid', color: '#111' }, path: [['M', 0, 0], ['L', 20, 0], ['L', 20, 20], ['L', 0, 20], ['Z']],
      }] },
      2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1 }] }] },
      3: { type: 'button', buttonHitStates: [{ characterId: 1 }] },
    },
  }, `${AVM1_RUNTIME_STUB}
    FRAME_SCRIPTS[0] = [function () {
      root.events = [];
      root.first.onPress = function () { root.events.push('first press'); };
      root.first.onDragOut = function () { root.events.push('first drag out'); };
      root.first.onReleaseOutside = function () { root.events.push('first release outside'); };
      root.second.onRollOver = function () { root.events.push(['second over', globals.Key.isDown(1)]); };
      root.second.onRollOut = function () { root.events.push('second out'); };
      root.second.onRelease = function () { root.events.push('second release'); };
      root.button.onRollOver = function () { root.events.push('button over'); };
    }];
  `);
  const pointer = (type, x, buttons) => {
    const event = { target: canvas, pointerType: 'mouse', pointerId: 1, button: 0, buttons,
      clientX: x, clientY: 10, preventDefault() {} };
    for (const fn of windowHandlers[type] ?? []) fn(event);
    for (const fn of handlers.get(type) ?? []) fn(event);
  };

  pointer('pointermove', 10, 0);
  pointer('pointerdown', 10, 1);
  pointer('pointermove', 40, 1);
  pointer('pointermove', 70, 1);
  pointer('pointermove', 40, 1);
  pointer('pointerup', 40, 0);
  expect(root.events).toEqual([
    'first press', 'first drag out', ['second over', true], 'second out',
    ['second over', true], 'first release outside',
  ]);

  root.events.length = 0;
  pointer('pointermove', 70, 0);
  pointer('pointerdown', 70, 1);
  pointer('pointermove', 40, 1);
  expect(root.events).toEqual(['second out', 'button over']);
  pointer('pointerup', 40, 0);
  expect(root.events.at(-1)).toEqual(['second over', false]);
});

it('shows and hides the HUD in Flash Sonic’s authored level keyboard action', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Flash Sonic.swf'));
  const tag = doc.tags.find(tag => tag.code === TAG.PlaceObject2 && Buffer.from(tag.data).includes('HOME\0'));
  const placed = decodeTag(tag, { header: doc.header }, diagnostics);
  expect(placed.name).toBe('sonic1');
  const placement = { ...placed, clipActions: placed.clipActions.filter(action => action.eventFlags === 2) };
  const { fullJs } = transpileActionScript([placement], diagnostics, { swfVersion: doc.header.version });
  const names = ['h', 'h1', 'h2', 'h3'];
  const { root, timeline, keydown, keyup } = mountAvm1Fixture({
    frames: [{ places: [placement] }],
    characters: { [placement.characterId]: { type: 'sprite', frames: [{}] } },
  }, fullJs);
  root.sonic1.dead = 'off';
  root.pause = 0;
  for (const [index, name] of names.entries()) root.createEmptyMovieClip(name, 100 + index).visible = false;
  const visibility = () => names.map(name => root[name].visible);

  keydown('Home');
  timeline.tick();
  expect(visibility()).toEqual([true, true, true, true]);
  keyup('Home');
  keydown('End');
  timeline.tick();
  expect(visibility()).toEqual([false, false, false, false]);
});

it('uses the viewport for Line Rider’s authored AVM1 noScale stage', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/Swf/linerider1.swf'));
  const { tags } = decode(doc, diagnostics);
  const authored = tags.find(tag => tag.type === 'DoAction' && Buffer.from(tag.bytecode).includes('noScale\0'));
  const { fullJs } = transpileActionScript([authored], diagnostics, { swfVersion: doc.header.version });
  const { root, canvas, resize } = mountAvm1Fixture({
    frames: [{}], characters: {},
  }, `${fullJs}\nroot.avm1Stage = globals.Stage;`, doc.header.frameRate,
  { width: 800, height: 600, viewport: [980, 730] });
  const stage = root.avm1Stage;
  const size = () => [stage.width, stage.height, canvas.width, canvas.height];
  expect(stage.scaleMode).toBe('noScale');
  expect(size()).toEqual([980, 730, 980, 730]);
  const listener = { sizes: [], onResize() { this.sizes.push(size()); } };
  stage.addListener?.(listener);
  stage.addListener?.(listener);

  resize(625, 475);
  expect(size()).toEqual([625, 475, 625, 475]);
  resize(625, 475);
  expect(listener.sizes).toEqual([[625, 475, 625, 475]]);
  expect([canvas.style.width, canvas.style.height]).toEqual(['625px', '475px']);

  stage.scaleMode = 'showAll';
  expect(size()).toEqual([800, 600, 800, 600]);
  expect([canvas.style.width, canvas.style.height]).toEqual(['625px', '468.75px']);
  resize(700, 500);
  expect(listener.sizes).toHaveLength(1);

  expect(stage.removeListener(listener)).toBe(true);
  expect(stage.removeListener(listener)).toBe(false);
  stage.scaleMode = 'noScale';
  resize(700, 530);
  expect(listener.sizes).toHaveLength(1);
});

it('picks authored buttons within the live AVM1 noScale viewport', () => {
  const { root, canvas, handlers, resize } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 1, characterId: 2, name: 'toolbarButton',
      matrix: { a: 1, b: 0, c: 0, d: 1, tx: 1600, ty: 1200 } }] }],
    characters: {
      1: { type: 'shape', bounds: { x: 0, y: 0, w: 20, h: 20 }, draws: [{
        fill: { type: 'solid', color: '#000' }, path: [['M', 0, 0], ['L', 20, 0], ['L', 20, 20], ['L', 0, 20], ['Z']],
      }] },
      2: { type: 'button', buttonHitStates: [{ characterId: 1 }] },
    },
  }, `${AVM1_RUNTIME_STUB}
    FRAME_SCRIPTS[0] = [function () {
      root.stage = globals.Stage;
      root.stage.scaleMode = 'noScale';
      root.activations = 0;
      root.toolbarButton.onRelease = function () { root.activations++; };
    }];
  `, 24, { width: 60, height: 40, viewport: [120, 100] });
  const click = () => {
    for (const type of ['pointermove', 'pointerdown', 'pointerup']) {
      const event = { target: canvas, pointerType: 'mouse', pointerId: 1, button: 0,
        buttons: type === 'pointerdown' ? 1 : 0, clientX: 90, clientY: 70, preventDefault() {} };
      for (const listener of handlers.get(type) ?? []) listener(event);
    }
  };

  click();
  expect(root.activations).toBe(1);
  resize(75, 65);
  click();
  expect(root.activations).toBe(1);
  root.stage.scaleMode = 'showAll';
  click();
  expect(root.activations).toBe(1);
});

it('runs Line Rider’s linked UIObject stop action on its own movie clip playhead', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/Swf/linerider1.swf'));
  const { tags } = decode(doc, diagnostics);
  const linkage = tags.filter(tag => tag.type === 'ExportAssets').flatMap(tag => tag.assets)
    .find(asset => asset.name === 'UIObject');
  const sprite = tags.find(tag => tag.type === 'Sprite' && tag.characterId === linkage.id);
  const { fullJs } = transpileActionScript([sprite], diagnostics, { swfVersion: doc.header.version });
  const { root, timeline } = mountAvm1Fixture({
    frames: [{}], characters: { [sprite.characterId]: { type: 'sprite', frames: [{}, {}] } },
  }, `var EXPORT_ASSETS = [${JSON.stringify(linkage)}];\n${fullJs}
    function UIObject() { this.constructedAs = this.name; }
    UIObject.prototype = Object.create(globals.MovieClip.prototype);
    UIObject.prototype.fromClass = function () { return this.constructedAs; };
    globals.Object.registerClass('UIObject', UIObject);
    root.componentPrototype = UIObject.prototype;
  `);
  const child = root.attachMovie('UIObject', 'component', 1);
  expect(Object.getPrototypeOf(child)).toBe(root.componentPrototype);
  expect(child.fromClass()).toBe('component');
  expect(child._swoofClonePlayhead.playing).toBe(false);
  timeline.tick();
  expect(child.currentFrame).toBe(1);

  child.nextFrame();
  expect(child.currentFrame).toBe(2);
  child.gotoAndPlay(2);
  expect(child._swoofClonePlayhead.playing).toBe(true);
});

it('runs a dynamically attached linked class load before its first EnterFrame', () => {
  const { root, timeline } = mountAvm1Fixture({
    frames: [{}], characters: { 1: { type: 'sprite', frames: [{}] } },
  }, `
    var EXPORT_ASSETS = [{ id: 1, name: 'Runner' }];
    ${AVM1_RUNTIME_STUB}
    root.events = [];
    function Runner() { root.events.push([this.name, 'construct']); }
    Runner.prototype = Object.create(globals.MovieClip.prototype);
    Runner.prototype.onLoad = function () { root.events.push([this.name, 'load', this.x]); };
    Runner.prototype.onEnterFrame = function () { root.events.push([this.name, 'frame']); };
    globals.Object.registerClass('Runner', Runner);
    SPRITE_FRAME_SCRIPTS[1] = [[function () { root.events.push([this.name, 'first frame']); }]];
  `);
  root.onEnterFrame = function () {
    delete root.onEnterFrame;
    root.attachMovie('Runner', 'replaced', 1);
    const runner = root.attachMovie('Runner', 'runner', 1);
    runner.x = 42;
  };

  timeline.tick();
  const attached = [['replaced', 'construct'], ['runner', 'construct'],
    ['replaced', 'first frame'], ['runner', 'first frame']];
  expect(root.events).toEqual(attached);
  timeline.tick();
  expect(root.events).toEqual([...attached, ['runner', 'load', 42], ['runner', 'frame']]);
  timeline.tick();
  expect(root.events).toEqual([...attached, ['runner', 'load', 42], ['runner', 'frame'], ['runner', 'frame']]);
});

it('lets an attached sprite frame see fields the caller assigns after attachMovie', () => {
  const { root, timeline } = mountAvm1Fixture({
    frames: [{}], characters: { 1: { type: 'sprite', frames: [{}] } },
  }, `
    var EXPORT_ASSETS = [{ id: 1, name: 'Unit' }];
    ${AVM1_RUNTIME_STUB}
    SPRITE_FRAME_SCRIPTS[1] = [[function () { this.reward = this.id * 2; }]];
  `);
  root.onEnterFrame = function () {
    delete root.onEnterFrame;
    const unit = root.attachMovie('Unit', 'unit', 1);
    unit.id = 5;
  };
  timeline.tick();
  expect(root.unit.id).toBe(5);
  expect(root.unit.reward).toBe(10);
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

it.each([false, true])('inherits nested ClipActions when the parent clones before frame entry with shared runtime %s', async sharedAvm1Runtime => {
  const record = (code, data = []) => {
    const header = Buffer.alloc(data.length < 63 ? 2 : 6);
    header.writeUInt16LE(code * 64 + Math.min(63, data.length));
    if (header.length === 6) header.writeUInt32LE(data.length, 2);
    return [...header, ...data];
  };
  const push = (...values) => {
    const operands = values.flatMap(value =>
      typeof value === 'string' ? [0, ...Buffer.from(value), 0] : [7, value & 255, value >> 8, 0, 0]);
    return [OP.Push, operands.length, 0, ...operands];
  };
  const handler = (event, actions) => [event, 0, 0, 0, actions.length + 1, 0, 0, 0, ...actions, OP.End];
  const placement = (name, id, depth, flags, ...handlers) => record(TAG.PlaceObject2, [
    0xa6, depth, 0, id, 0, 0, ...Buffer.from(name), 0,
    0, 0, flags, 0, 0, 0, ...handlers.flat(), 0, 0, 0, 0,
  ]);
  const template = placement('template', 1, 1, 0x41,
    handler(0x01, [
      ...push('seenPhase', '_parent'), OP.GetVariable, ...push('phase'), OP.GetMember, OP.SetVariable,
      ...push('_parent'), OP.GetVariable, ...push('loads', '_parent'), OP.GetVariable,
      ...push('loads'), OP.GetMember, ...push(1), OP.Add2, OP.SetMember,
    ]),
    handler(0x40, [...push('keyReceived', 1), OP.SetVariable]));
  const sibling = placement('sibling', 1, 2, 0x40,
    handler(0x40, [...push('siblingReceived', 1), OP.SetVariable]));
  const owner = placement('container', 2, 1, 0x01, handler(0x01, [
    ...push('loads', 0), OP.SetVariable,
    ...push('template', 'early', 16394), OP.CloneSprite,
    ...push('templateHandler', 'template'), OP.GetVariable, ...push('onKeyDown'), OP.GetMember, OP.SetVariable,
    ...push('phase', 'ready'), OP.SetVariable,
  ]));
  const showFrame = record(TAG.ShowFrame);
  const end = record(TAG.End);
  const bytes = Buffer.from([
    70, 87, 83, 6, 0, 0, 0, 0, 8, 0, 0, 24, 1, 0,
    ...record(TAG.DefineSprite, [1, 0, 1, 0, ...showFrame, ...end]),
    ...record(TAG.DefineSprite, [2, 0, 1, 0, ...template, ...sibling, ...showFrame, ...end]),
    ...owner, ...showFrame, ...end,
  ]);
  bytes.writeUInt32LE(bytes.length, 4);
  const { doc, diagnostics } = await parse(bytes);
  const { tags, symbolTable } = decode(doc, diagnostics);
  const opts = { swfVersion: doc.header.version, sharedAvm1Runtime };
  const { fullJs } = transpileActionScript(tags, diagnostics, opts);
  expect(diagnostics.hasErrors()).toBe(false);

  const sharedRuntime = sharedAvm1Runtime ? `
    __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
    __swoof_swflib.createAvm1Runtime = ${AVM1_RUNTIME_FACTORY_SOURCE};
  ` : '';
  const { root, keydown } = mountAvm1Fixture(buildDisplayList(tags, symbolTable, diagnostics, opts),
    `var EXPORT_ASSETS = [];\n${sharedRuntime}\n${fullJs}`);
  const { container } = root;
  expect(container.templateHandler).toBeUndefined();
  expect(container.early.seenPhase).toBe('ready');
  expect(container.template.seenPhase).toBe('ready');
  expect(container.loads).toBe(2);
  const late = container.template.duplicateMovieClip('late', 11);
  expect(late.seenPhase).toBe('ready');
  expect(container.loads).toBe(3);
  keydown('ArrowRight');
  expect(container.early.keyReceived).toBe(1);
  expect(late.keyReceived).toBe(1);
  expect(container.early.siblingReceived).toBeUndefined();
  expect(container.sibling.siblingReceived).toBe(1);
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

it('captures an AVM1 press so a release outside the browser window still broadcasts mouse-up', () => {
  const { root, handlers, canvas } = mountAvm1Fixture({ frames: [{}], characters: {} }, `${AVM1_RUNTIME_STUB}
    root.ups = [];
    root.onMouseUp = function () { root.ups.push([root._xmouse, root._ymouse]); };
  `);
  const captured = [];
  canvas.setPointerCapture = id => captured.push(id);
  function send(type, x, y) {
    const event = {
      pointerId: 9, button: 0, buttons: type === 'pointerdown' ? 1 : 0, isPrimary: true,
      pointerType: 'mouse', target: canvas, clientX: x, clientY: y, preventDefault() {},
    };
    for (const listener of handlers.get(type) ?? []) listener(event);
  }
  send('pointerdown', 10, 12);
  expect(captured).toEqual([9]);
  expect([root._xmouse, root._ymouse]).toEqual([10, 12]);
  send('pointerup', -30, -8);
  expect(root.ups).toEqual([[-30, -8]]);
});

it('broadcasts AVM1 mouse events from back to front and holds listener changes for the next event', () => {
  const { root, handlers, canvas } = mountAvm1Fixture({
    frames: [{ places: [{ depth: 2, characterId: 2, name: 'authored' }] }],
    characters: { 2: { type: 'sprite', frames: [{}] } },
  }, `${AVM1_RUNTIME_STUB}
    FRAME_SCRIPTS[0] = FRAME_SCRIPTS[0] || [];
    FRAME_SCRIPTS[0].push(function () {
      root.order = [];
      root.onMouseDown = function () { root.order.push('root'); };
      root.authored.onMouseDown = function () { root.order.push('authored'); globals.Mouse.addListener(root.late); };
      var back = root.createEmptyMovieClip('back', -3);
      var front = root.createEmptyMovieClip('front', 4);
      back.onMouseDown = function () { root.order.push('back'); };
      front.onMouseDown = function () { root.order.push('front'); };
      root.early = { onMouseDown() { root.order.push('early'); globals.Mouse.removeListener(root.second); } };
      root.second = { onMouseDown() { root.order.push('second'); } };
      root.late = { onMouseDown() { root.order.push('late'); } };
      globals.Mouse.addListener(root.early);
      globals.Mouse.addListener(root.second);
    });
  `);
  const down = { pointerId: 1, button: 0, buttons: 1, isPrimary: true, target: canvas,
    clientX: 5, clientY: 5, preventDefault() {} };
  for (const listener of handlers.get('pointerdown') ?? []) listener(down);
  expect(root.order).toEqual(['root', 'authored', 'back', 'front', 'early']);
  root.order.length = 0;
  for (const listener of handlers.get('pointerdown') ?? []) listener(down);
  expect(root.order).toEqual(['root', 'authored', 'back', 'front', 'early', 'late']);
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
  const source = readFileSync(new URL(`../../archive/flasharchive/${title}.swf`, import.meta.url));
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
    FRAME_SCRIPTS[0] = [function () {
      root.Scrollbar = ${motherload ? 'root.FScrollBarClass' : 'globals.mx.controls.UIScrollBar'};
    }];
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

it('runs Motherload root library initializers when their frames are reached and only once per movie', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Motherload.swf'));
  const { tags } = decode(doc, diagnostics);
  const initializers = new Map();
  let frame = 0;
  for (const tag of tags) {
    if (tag.type === 'ShowFrame') frame++;
    if (tag.type === 'DoInitAction' && [49, 166].includes(tag.spriteId)) {
      initializers.set(tag.spriteId, { tag, frame });
    }
  }
  expect([initializers.get(49).frame, initializers.get(166).frame]).toEqual([0, 2]);
  const showFrame = { type: 'ShowFrame' };
  const { jsFragments } = transpileActionScript([
    initializers.get(49).tag, showFrame, showFrame, initializers.get(166).tag,
  ], diagnostics, { swfVersion: doc.header.version });
  const openMovie = () => mountAvm1Fixture({ frames: [{}, {}, {}, {}], characters: {} }, `
    var SWF_VERSION = ${doc.header.version};
    ${AVM1_RUNTIME_STUB}
    globals.FUIComponentClass = function () {};
    ${jsFragments.join('\n')}
    FRAME_SCRIPTS[2] = [function () { this.onInitializerFrame = this.FScrollBarClass; }];
  `);
  const { root, timeline } = openMovie();
  const first = root.FScrollBarClass;
  expect(first).toBeTypeOf('function');
  expect(root.onInitializerFrame).toBeUndefined();
  timeline.tick();
  expect(root.FScrollBarClass).toBe(first);
  timeline.tick();
  const later = root.FScrollBarClass;
  expect(later).toBeTypeOf('function');
  expect(later).not.toBe(first);
  expect(root.onInitializerFrame).toBe(later);
  timeline.gotoAndStop(1);
  timeline.gotoAndStop(3);
  expect(root.FScrollBarClass).toBe(later);

  const seek = openMovie();
  const beforeSeek = seek.root.FScrollBarClass;
  seek.timeline.gotoAndStop(4);
  expect(seek.root.FScrollBarClass).toBeTypeOf('function');
  expect(seek.root.FScrollBarClass).not.toBe(beforeSeek);
  expect(seek.root.onInitializerFrame).toBeUndefined();
});

it('registers Minecraft TD library classes in tag order before the same frame’s placements', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Minecraft TD.swf'));
  const { tags } = decode(doc, diagnostics);
  const secondFrame = [];
  let frame = 0;
  for (const tag of tags) {
    if (tag.type === 'ShowFrame') frame++;
    else if (frame === 1) secondFrame.push(tag);
  }
  const spriteId = 171;
  const placement = secondFrame.find(tag => tag.type === 'PlaceObject2' && tag.characterId === spriteId);
  const initializers = secondFrame.filter(tag => tag.type === 'DoInitAction' && [171, 187].includes(tag.spriteId));
  const exports = secondFrame.filter(tag => tag.type === 'ExportAssets').flatMap(tag => tag.assets)
    .filter(asset => [171, 187].includes(asset.id));
  expect(initializers.map(tag => tag.spriteId)).toEqual([171, 187]);
  const showFrame = { type: 'ShowFrame' };
  const { jsFragments } = transpileActionScript([showFrame, ...initializers], diagnostics, { swfVersion: doc.header.version });
  const { root, timeline } = mountAvm1Fixture({
    frames: buildFramesFromTags([showFrame, placement, showFrame]),
    characters: { [spriteId]: { type: 'sprite', frames: [{}] } },
  }, `
    var SWF_VERSION = ${doc.header.version};
    var EXPORT_ASSETS = ${JSON.stringify(exports)};
    ${AVM1_RUNTIME_STUB}
    root.registrations = [];
    var registerClass = globals.Object.registerClass;
    globals.Object.registerClass = function (linkage, ctor) {
      root.registrations.push(linkage);
      return registerClass.call(this, linkage, ctor);
    };
    FRAME_SCRIPTS[0] = [function () {
      this.water_map = function () { this.constructed = true; };
      this.water_map.prototype.ready = true;
      this.egg = function () {};
    }];
    ${jsFragments.join('\n')}
    FRAME_SCRIPTS[1] = [function () {
      this.sawLinkedPlacement = this._swoofRootChildren[${placement.depth}]?.ready;
    }];
  `);
  expect(root.registrations).toEqual([]);
  timeline.tick();
  expect(root.registrations).toEqual(['water_map', 'egg']);
  expect(root.sawLinkedPlacement).toBe(true);
  const waterMap = root._swoofRootChildren[placement.depth];
  expect(waterMap.constructed).toBe(true);
  timeline.gotoAndStop(1);
  timeline.gotoAndStop(2);
  expect(root.registrations).toEqual(['water_map', 'egg']);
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

it('round-trips Selection focus through unnamed depth path segments', () => {
  const { root, selection } = mountAvm1Fixture({
    frames: [{ places: [] }],
    characters: {},
  }, AVM1_RUNTIME_STUB);
  const holder = root.createEmptyMovieClip('holder', 1);
  const unnamed = holder.createEmptyMovieClip('temp', 7);
  unnamed.focusEnabled = true;
  delete holder.temp;
  unnamed.name = '';
  expect(unnamed.getDepth()).toBe(7);
  expect(selection.setFocus(unnamed)).toBe(true);
  expect(selection.getFocus()).toBe('_level0.holder.#7');
  expect(unnamed._target).toBe('/holder/#7');
  selection.setFocus(null);
  expect(selection.setFocus('_level0.holder.#7')).toBe(true);
  expect(selection.getFocus()).toBe('_level0.holder.#7');
  expect(selection.setFocus('/holder/#7')).toBe(true);
  expect(selection.getFocus()).toBe('_level0.holder.#7');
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
  const { root, handlers, canvas, document } = mountAvm1Fixture({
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
      drawing.onRollOver = function () { this.useHandCursor = false; };
      const nested = makeDrawing(root.holder, 'nested', 1, 10, 20);
      root.authored.addProperty('skinOffset', function () { return this.skin?._x; }, function (offset) {
        const skin = makeDrawing(this, 'skin', 1, offset, 20);
        skin.setMask(makeDrawing(this, 'skinMask', 2, offset, 10));
      });
      root.authored.skinOffset = 40;
      for (const clip of [root.authored, drawing, nested]) {
        clip.onPress = function () { root.events.push(this.name + ':press'); };
        clip.onRelease = function () { root.events.push(this.name + ':release'); };
        clip.onReleaseOutside = function () { root.events.push(this.name + ':outside'); };
      }
    }];
  `);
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
  expect(canvas.style.cursor).toBe('pointer');
  document.activeElement = { tagName: 'BUTTON' };
  expect(click(8, 8)).toBe(true);
  expect(document.activeElement).toBe(canvas);
  expect(canvas.style.cursor).toBe('auto');
  expect(Object.getOwnPropertyDescriptor(root.drawing, 'useHandCursor')).toMatchObject({
    value: false, enumerable: false, writable: true,
  });
  expect(click(18, 8)).toBe(true);
  expect(canvas.style.cursor).toBe('pointer');
  expect(click(28, 8)).toBeUndefined();
  expect(canvas.style.cursor).toBe('auto');
  expect(root.authored.skin.parent).toBe(root.authored);
  expect(click(45, 45)).toBe(true);
  expect(click(55, 45)).toBeUndefined();
  root.authored.skin._visible = false;
  expect(click(45, 45)).toBeUndefined();
  expect(click(115, 105)).toBe(true);
  expect(click(8, 8, 40, 40)).toBe(true);
  expect(root.events).toEqual([
    'authored:press', 'authored:release', 'drawing:press', 'drawing:release',
    'authored:press', 'authored:release', 'authored:press', 'authored:release',
    'nested:press', 'nested:release', 'drawing:press', 'drawing:outside',
  ]);
  expect(document.activeElement).toBe(canvas);
});

it('dispatches authored roll events on a clip with no press or release handler', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Duck Life 2 - World Champion.swf'));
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
  const { doc } = await parse(readFileSync('archive/flasharchive/Doodle Jump.swf'));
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

it('activates focused controls with Space while the page body still has DOM focus', () => {
  const engine = generateTimelineEngine({ frames: [{ places: [] }], characters: {} }, {
    stageW: 240, stageH: 400, frameRate: 24, frameCount: 1,
  });
  const windowHandlers = { keydown: [], keyup: [] };
  const canvas = { width: 240, height: 400, style: {}, focus() {}, setPointerCapture() {},
    getBoundingClientRect: () => ({ width: 240, height: 400, left: 0, top: 0 }),
    addEventListener() {},
  };
  const body = { nodeName: 'BODY' };
  const document = {
    activeElement: body,
    body,
    documentElement: { nodeName: 'HTML' },
    getElementById: id => id === 'stage' ? canvas : null,
    createElement: () => ({ getContext: () => null }),
  };
  const sandbox = {
    STAGE_WIDTH: 240, STAGE_HEIGHT: 400, FRAME_RATE: 24, BACKGROUND: '#fff', loaded: {},
    document, ctx: new Proxy({ canvas, globalAlpha: 1 }, { get: (t, k) => t[k] ?? (() => {}) }),
    PointerEvent: function () {},
    Path2D: class { moveTo() {} lineTo() {} closePath() {} },
    requestAnimationFrame: () => 1,
    addEventListener(type, handler) { (windowHandlers[type] ??= []).push(handler); },
  };
  sandbox.window = sandbox;
  const { root, selection } = runInNewContext(`
    ${SWFLIB_SOURCE}
    ${engine}
    var __swoof_root = timeline;
    ${AVM1_RUNTIME_STUB}
    window.__swoof = { root, timeline };
    timeline.enter();
    ({ root, selection: Selection });
  `, sandbox);
  const button = root.createEmptyMovieClip('start', 1);
  button.focusEnabled = true;
  button.buttonMode = true;
  let clicks = 0;
  button.onRelease = () => { clicks++; };
  expect(selection.setFocus(button)).toBe(true);
  const event = { target: body, key: ' ', keyCode: 32, preventDefault() { this.defaultPrevented = true; } };
  for (const listener of windowHandlers.keydown) listener(event);
  expect(clicks).toBe(1);
  expect(event.defaultPrevented).toBe(true);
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
