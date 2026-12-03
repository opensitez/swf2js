import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { AVM1_RUNTIME_FACTORY_SOURCE } from '../runtime/index.js';
import { TAG } from '../decoder/tag-types.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { OP } from '../transpiler/avm1/avm1-opcodes.js';
import { timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildMovieFactory(actionScript, console = globalThis.console) {
  return runInNewContext(`
    var __swoof_swflib = {
      createAvm1Runtime: ${AVM1_RUNTIME_FACTORY_SOURCE},
      timelineHelpers: ${timelineHelpersSource()},
    };
    function Stage() {}
    (function bootMovie(characterId, SWF_VERSION, STAGE_WIDTH, STAGE_HEIGHT) {
      'use strict';
      var window = { __swoof: {} };
      var displayList = {}, spritePlay = {}, CHARACTERS = { [characterId]: { type: 'shape' } };
      var ensureSpritePlay, runSpriteFrameScripts, FRAME_SCRIPTS = [], SPRITE_FRAME_SCRIPTS = {};
      var rootInitializers = [];
      var timeline = { registerRootInitializer: (frame, script) => rootInitializers.push([frame, script]) };
      var EXPORT_ASSETS = [{ name: 'sharedName', id: characterId }];
      var root = { stop: function () { window.stopped = true; } };
      var __swoof_root = root;
      ${actionScript}
      return { root, hostRoot: window.__swoof.root, globals, FRAME_SCRIPTS, SPRITE_FRAME_SCRIPTS, displayList, window, hostStage: Stage, rootInitializers,
        dispatchClipEvent: _enterFrameAll, runClipScript, nativeRegisterClass: Object.registerClass };
    });
  `, { console });
}

describe('shared AVM1 player', () => {
  it.each([5, 8])('keeps a SWF %i callback receiver and falls back to its defining sprite for missing bare reads', version => {
    function push(name) {
      const data = [0, ...Buffer.from(name), 0];
      return [OP.Push, data.length, 0, ...data];
    }
    const names = ['ownerValue', 'receiverValue', 'rootValue', 'globalValue', 'undefinedValue'];
    const handler = names.flatMap(name => [
      ...push('this'), OP.GetVariable, ...push('read_' + name), ...push(name), OP.GetVariable, OP.SetMember,
    ]);
    handler.push(OP.End);
    const header = [0, 0, 0, 1, 0, 0, handler.length & 255, handler.length >> 8];
    const action = Uint8Array.of(
      ...push('button'), OP.GetVariable, ...push('onRelease'),
      OP.DefineFunction2, header.length, 0, ...header, ...handler, OP.SetMember, OP.End,
    );
    const { fullJs } = transpileActionScript([{ type: 'Sprite', characterId: 20, tags: [{ code: TAG.DoAction, data: action }] }],
      new DiagnosticsCollector(), { swfVersion: version, sharedAvm1Runtime: true });
    const { root, globals, SPRITE_FRAME_SCRIPTS, runClipScript } = buildMovieFactory(fullJs)(1, version);
    const menu = root.createEmptyMovieClip('menu', 1);
    const button = menu.createEmptyMovieClip('button', 1);
    Object.assign(menu, Object.fromEntries(names.map(name => [name, 'owner'])));
    button.receiverValue = 'receiver';
    button.undefinedValue = undefined;
    root.rootValue = 'root';
    globals.globalValue = 'global';
    runClipScript(menu, SPRITE_FRAME_SCRIPTS[20][0][0]);
    runClipScript(button, button.onRelease);
    expect(button.read_ownerValue).toBe(version >= 6 ? 'owner' : undefined);
    expect(button.read_receiverValue).toBe('receiver');
    expect(button.read_rootValue).toBe('root');
    expect(button.read_globalValue).toBe('global');
    expect(button.read_undefinedValue).toBeUndefined();
    expect(menu.read_ownerValue).toBeUndefined();
  });

  it.each([5, 8])('resolves existing timeline writes from ordinary plain-object methods in SWF %i', version => {
    const pushString = value => withPush(withString(value));
    const define = (params, body) => {
      const header = [0, params.length, 0, ...params.flatMap(name => [...Buffer.from(name), 0]),
        body.length & 255, body.length >> 8];
      return [OP.DefineFunction, header.length, 0, ...header, ...body];
    };
    const callChoose = (receiver, value) => [
      ...withPush(withString(value), withNumber(1)), ...withGet(receiver), ...pushString('choose'), OP.CallMethod,
    ];
    const choose = define(['pick'], [
      ...pushString('item'), ...withGet('pick'), OP.SetVariable,
      ...withPush(withString('owned'), withString('updated')), OP.SetVariable,
      ...withPush(withString('newBare'), withString('receiver')), OP.SetVariable,
      ...withGet('this'), ...withPush(withString('explicit'), withString('changed')), OP.SetMember,
      ...withPush(withString('pick'), withString('formal')), OP.SetVariable,
      ...withGet('pick'), OP.Return, OP.End,
    ]);
    const ctor = define(['chooser'], [
      ...withGet('this'), ...pushString('choose'), ...withGet('chooser'), OP.SetMember,
      ...callChoose('this', 'constructed'), OP.Pop, OP.End,
    ]);
    const movie = compileWithFrame([
      ...withPush(withString('listener'), withNumber(0)), OP.InitObject, OP.SetVariable,
      ...withGet('listener'), ...withPush(withString('owned'), withString('initial')), OP.SetMember,
      ...withGet('listener'), ...pushString('choose'), ...choose, OP.SetMember,
      ...pushString('answer'), ...callChoose('listener', 'Tickle'), OP.SetVariable,
      ...pushString('ItemChooser'), ...ctor, OP.SetVariable,
      ...withGet('ItemChooser'), ...pushString('prototype'), ...withGet('Object'), ...pushString('prototype'), OP.GetMember, OP.SetMember,
      ...pushString('constructed'), ...withGet('listener'), ...pushString('choose'), OP.GetMember,
      ...withPush(withNumber(1), withString('ItemChooser')), OP.NewObject, OP.SetVariable,
    ], version);
    const { root, runClipScript, FRAME_SCRIPTS } = movie;
    const menu = root.createEmptyMovieClip('menu', 1);
    root.item = 'root';
    Object.assign(menu, { item: 'Open Hand', owned: 'timeline', explicit: 'unchanged', pick: 'timeline' });
    runClipScript(menu, FRAME_SCRIPTS[0][0]);
    expect(root.item).toBe('root');
    expect(menu.item).toBe(version >= 6 ? 'Tickle' : 'Open Hand');
    expect(menu).toMatchObject({ owned: 'timeline', explicit: 'unchanged', pick: 'timeline', answer: 'formal' });
    expect(menu.listener).toMatchObject({ owned: 'updated', newBare: 'receiver', explicit: 'changed' });
    expect(menu.listener.item).toBe(version >= 6 ? undefined : 'Tickle');
    expect(menu.newBare).toBeUndefined();
    expect(menu.listener.pick).toBeUndefined();
    expect(menu.constructed.item).toBe('constructed');
  });

  it('reports original ActionThrow values from timeline scripts and direct clip callbacks', () => {
    const bytecode = Uint8Array.of(0x96, 8, 0, 0, ...Buffer.from('thrown'), 0, 0x1c, 0x2a, 0);
    const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode }],
      new DiagnosticsCollector(), { sharedAvm1Runtime: true });
    const warnings = [];
    const { root, FRAME_SCRIPTS, runClipScript, dispatchClipEvent } =
      buildMovieFactory(fullJs, { warn: (...args) => warnings.push(args) })(1, 7);
    const script = FRAME_SCRIPTS[0][0];
    root.onEnterFrame = script;

    const values = [undefined, null, false, 0, '', { message: 'explicit value' }];
    for (const value of values) {
      root.thrown = value;
      runClipScript(root, script);
    }
    expect(warnings).toHaveLength(values.length);
    values.forEach((value, index) => {
      expect(warnings[index][0]).toBe('swoof: script error');
      expect(warnings[index][1]).toBe(value);
    });
    dispatchClipEvent();
    expect(warnings[6][0]).toBe('swoof: onEnterFrame');
    expect(warnings[6][1]).toBe(root.thrown);

    const hostError = new TypeError('host getter failed');
    Object.defineProperty(root, 'thrown', { get() { throw hostError; } });
    runClipScript(root, script);
    expect(warnings[7][0]).toBe('swoof: script error');
    expect(warnings[7][1]).toBe(hostError);
  });

  it('delivers frame and mouse broadcasts once to every attached clip in a dense movie', () => {
    const script = transpileActionScript([{ type: 'DoAction', bytecode: Uint8Array.of(0) }], new DiagnosticsCollector(), {
      sharedAvm1Runtime: true,
    });
    const { root, dispatchClipEvent } = buildMovieFactory(script.fullJs)(1, 10);
    const frameOrder = [], mouseOrder = [];
    for (let i = 0; i < 150; i++) {
      const clip = root.createEmptyMovieClip('tile' + i, i + 1);
      clip.onEnterFrame = () => frameOrder.push(i);
      clip.onMouseDown = () => mouseOrder.push(i);
    }
    root.tile149.removeMovieClip();
    const attached = Array.from({ length: 149 }, (_, i) => i);
    dispatchClipEvent();
    dispatchClipEvent('onMouseDown');
    expect(frameOrder).toEqual(attached);
    expect(mouseOrder).toEqual(attached);
  });

  it('instantiates isolated movies and preserves the host root hooks', () => {
    const bytecode = Uint8Array.of(7, 0); // Stop
    const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode }],
      new DiagnosticsCollector(), { sharedAvm1Runtime: true });
    const bootMovie = buildMovieFactory(fullJs);
    const first = bootMovie(9);
    const second = bootMovie(12);

    expect(first.root).toBe(first.hostRoot);
    expect(second.root).toBe(second.hostRoot);
    first.FRAME_SCRIPTS[0][0].call(first.root);
    expect(first.window.stopped).toBe(true);
    expect(second.window.stopped).toBeUndefined();
    expect(first.nativeRegisterClass).toBeUndefined();

    function LinkedClip() { this.linked = true; }
    first.globals.Object.registerClass('sharedName', LinkedClip);
    const firstChild = first.root.attachMovie('sharedName', 'copy', 3);
    const secondChild = second.root.attachMovie('sharedName', 'copy', 3);
    expect(firstChild.linked).toBe(true);
    expect(firstChild._swoofCharacterId).toBe(9);
    expect(firstChild.parent).toBe(first.root);
    expect(secondChild._swoofCharacterId).toBe(12);
    expect(secondChild.parent).toBe(second.root);
    first.root.attachMovie(9, 'art', 5);
    expect(first.displayList[5].characterId).toBe(9);
    expect(second.displayList[5]).toBeUndefined();
    expect(second.displayList[3].characterId).toBe(12);
  });

  it('keeps registered symbol classes separate from authored global bindings', () => {
    const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode: Uint8Array.of(0) }],
      new DiagnosticsCollector(), { sharedAvm1Runtime: true });
    const bootMovie = buildMovieFactory(fullJs);
    const first = bootMovie(9, 7);
    const second = bootMovie(12, 7);
    const namespace = { Child() {} };
    function LinkedClip() { this.version = 1; }
    function ReplacementClip() { this.version = 2; }

    first.globals.sharedName = namespace;
    first.globals.Object.registerClass('sharedName', LinkedClip);
    expect(first.globals.sharedName).toBe(namespace);
    expect(first.root.attachMovie('sharedName', 'first', 1).version).toBe(1);

    second.globals.Object.registerClass('sharedName', LinkedClip);
    expect(second.globals.sharedName).toBe(LinkedClip);
    second.globals.Object.registerClass('sharedName', ReplacementClip);
    expect(second.globals.sharedName).toBe(ReplacementClip);
    second.globals.sharedName = undefined;
    second.globals.Object.registerClass('sharedName', LinkedClip);
    expect(second.globals.sharedName).toBeUndefined();
    expect(second.root.attachMovie('sharedName', 'second', 1).version).toBe(1);
    expect(first.globals.sharedName).toBe(namespace);
  });

  it('runs root library initializers before sprite frame scripts and preserves script order', () => {
    const setClipFlag = (name) => {
      const text = Array.from(name, character => character.charCodeAt(0));
      return Uint8Array.of(0x96, text.length + 4, 0, 0, ...text, 0, 5, 1, 0x1d, 0);
    };
    const { fullJs } = transpileActionScript([
      { type: 'DoInitAction', spriteId: 7, bytecode: setClipFlag('initialized') },
      { type: 'Sprite', characterId: 7, tags: [
        { code: TAG.ShowFrame },
        { code: TAG.DoAction, data: setClipFlag('firstScript') },
        { code: TAG.DoAction, data: setClipFlag('secondScript') },
      ] },
    ], new DiagnosticsCollector(), { sharedAvm1Runtime: true });
    expect(fullJs).not.toContain('var _ss');
    const movie = buildMovieFactory(fullJs)(1);
    expect(movie.root.initialized).toBeUndefined();
    expect(movie.rootInitializers).toEqual([[0, expect.any(Function)]]);
    movie.runClipScript(movie.root, movie.rootInitializers[0][1]);
    expect(movie.root.initialized).toBe(true);
    const clip = movie.root.createEmptyMovieClip('authoredInstance', 1);
    expect(clip.initialized).toBeUndefined();
    expect(clip.firstScript).toBeUndefined();
    const [first, second] = movie.SPRITE_FRAME_SCRIPTS[7][1];
    first.call(clip);
    expect(clip.firstScript).toBe(true);
    expect(clip.secondScript).toBeUndefined();
    second.call(clip);
    expect(clip.secondScript).toBe(true);
  });

  it('binds duplicate keys and load handlers in authored order at frame entry', () => {
    const stop = Uint8Array.of(7, 0);
    const { fullJs } = transpileActionScript([
      { type: 'ShowFrame' },
      { type: 'PlaceObject2', name: 'listener', characterId: 9, clipActions: [
        { eventFlags: 0x20000 | 0x01 | 0x200 | 0x40000, keyCode: 65, bytecode: stop },
        { eventFlags: 0x20000 | 0x01, keyCode: 65, bytecode: stop },
      ] },
    ], new DiagnosticsCollector(), { sharedAvm1Runtime: true });
    expect(fullJs).toContain('_avm1ClipAction(null, 1, "listener", 9,');
    expect(fullJs).not.toContain('mc.onLoad = ');
    const movie = buildMovieFactory(fullJs)(1);
    const events = [];
    const clip = movie.root.createEmptyMovieClip('listener', 4);
    clip.stop = function () { events.push(this); };
    const [first, second] = movie.FRAME_SCRIPTS[1];
    expect(events).toEqual([]);

    first();
    const original = clip.onLoad;
    expect(clip._swoofSpriteId).toBe(9);
    expect(clip.onInitialize).toBe(original);
    expect(clip.onConstruct).toBe(original);
    expect(clip._swoofKeyPressHandlers['65:1:0']).toBe(original);
    expect(events).toEqual([clip, clip, clip]);

    second();
    expect(clip.onLoad).not.toBe(original);
    expect(clip._swoofKeyPressHandlers['65:1:1']).toBe(clip.onLoad);
    expect(events).toEqual([clip, clip, clip, clip]);

    first();
    expect(clip._swoofKeyPressHandlers['65:1:0']).not.toBe(original);
    expect(Object.keys(clip._swoofKeyPressHandlers)).toEqual(['65:1:0', '65:1:1']);
  });

  it('keeps the runaway budget per script invocation', () => {
    const bytecode = Uint8Array.of(
      0x96, 6, 0, 0, 116, 97, 107, 101, 0, // Push "take"
      0x1c, // GetVariable
      0x9d, 2, 0, 1, 0, // If to offset 16
      0x00, // End on the false path
      0x99, 2, 0, 0xfb, 0xff, // Jump back to itself when taken
    );
    const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode }],
      new DiagnosticsCollector(), { sharedAvm1Runtime: true });
    expect(fullJs).toContain('var _avm1CheckBudget = _avm1BudgetGuard();');
    expect(fullJs).not.toContain('execution limit exceeded');
    const { FRAME_SCRIPTS } = buildMovieFactory(fullJs)(1);
    const script = FRAME_SCRIPTS[0][0];
    expect(() => script.call({ take: true })).toThrow(/bytecode offset 0x10/);
    expect(() => script.call({ take: false })).not.toThrow();
  });
});

it('selects an implicit timeline without changing the activation receiver, stack, or locals', () => {
  const strings = (...values) => values.flatMap(value => [0, ...Buffer.from(value), 0]);
  const number = value => [7, value, 0, 0, 0];
  const action = (opcode, data) => [opcode, data.length, 0, ...data];
  const push = (...values) => action(0x96, values.flat());
  const bytecode = Uint8Array.from([
    ...push(strings('local'), number(7)), 0x3c, // DefineLocal
    ...push(strings('copied', 'score')), 0x1c, // Evaluate GetVariable before switching.
    ...action(0x8b, [...Buffer.from('first'), 0]), 0x1d, // SetTarget immediate, SetVariable
    ...push(strings('local'), number(8)), 0x1d, // Keep local writes local.
    ...push(strings('localCopy', 'local')), 0x1c, 0x1d,
    ...push(number(12)), ...action(0x87, [1]), 0x17, // StoreRegister, Pop
    ...push(strings('this')), 0x1c, ...push(strings('original'), number(9)), 0x4f,
    ...push(strings(''), number(0), number(11)), 0x23, // SetProperty _x on the active clip.
    ...push(strings('second')), 0x20, // Relative SetTarget2 starts at the original clip.
    ...action(0x81, [2, 0]), // GotoFrame
    ...push(strings('registerCopy'), [4, 1]), 0x1d,
    ...push(strings('targetLocal'), number(19)), 0x3c,
    ...push(strings('missing')), 0x20, 0x07, // Invalid clip makes Stop a no-op.
    ...action(0x8b, [0]), 0x07, // Restore original clip and Stop.
    0,
  ]);
  const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode }],
    new DiagnosticsCollector(), { sharedAvm1Runtime: true });
  const movie = buildMovieFactory(fullJs)(1);
  const gotos = [];
  let rootStops = 0;
  movie.root.stop = () => rootStops++;
  movie.root.score = 22;
  movie.root.first = { gotoAndStop() {}, score: 33 };
  movie.root.second = { gotoAndStop(frame) { gotos.push(frame); } };

  movie.FRAME_SCRIPTS[0][0].call(movie.root);

  expect(movie.root.first).toMatchObject({ copied: 22, localCopy: 8, x: 11 });
  expect(Object.keys(movie.root.first)).not.toContain('local');
  expect(movie.root.local).toBe(8);
  expect(movie.root.original).toBe(9);
  expect(gotos).toEqual([3]);
  expect(movie.root.second.registerCopy).toBe(12);
  expect(movie.root.second.targetLocal).toBe(19);
  expect(rootStops).toBe(1);
  expect('missing' in movie.root).toBe(false);
});

const withString = text => [0, ...Buffer.from(text), 0];
const withNumber = value => [7, value, 0, 0, 0];
const withPush = (...values) => {
  const payload = values.flat();
  return [0x96, payload.length, 0, ...payload];
};
const withGet = name => [...withPush(withString(name)), 0x1c];
const withSet = (name, value) => [...withPush(withString(name), withNumber(value)), 0x1d];

it('reads AVM1 Stage dimensions from each movie instead of the shared AS3 Stage class', () => {
  const readDimension = (property, result) => [
    ...withPush(withString(result)), ...withGet('Stage'),
    ...withPush(withString(property)), OP.GetMember, OP.SetVariable,
  ];
  const bytecode = Uint8Array.from([
    ...readDimension('width', 'stageWidth'), ...readDimension('height', 'stageHeight'), OP.End,
  ]);
  const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode }], new DiagnosticsCollector(), {
    sharedAvm1Runtime: true, swfVersion: 7,
  });
  const bootMovie = buildMovieFactory(fullJs);
  const first = bootMovie(1, 7, 550, 400);
  const second = bootMovie(1, 7, 320, 240);
  for (const movie of [first, second]) movie.FRAME_SCRIPTS[0][0].call(movie.root);

  expect(first.root).toMatchObject({ stageWidth: 550, stageHeight: 400 });
  expect(second.root).toMatchObject({ stageWidth: 320, stageHeight: 240 });
  expect(first.globals.Stage).not.toBe(second.globals.Stage);
  expect(first.hostStage).toBe(second.hostStage);
  expect(first.hostStage.width).toBeUndefined();
  expect(first.hostStage.height).toBeUndefined();
});

it('resolves an unqualified package in an AVM1 constructor with a plain object receiver', () => {
  const body = [
    ...withPush(withNumber(0)), ...withGet('com'),
    ...withPush(withString('encoders')), 0x4e, // GetMember
    ...withPush(withString('BaseN')), 0x53, 0x3e, // NewMethod, Return
  ];
  const header = [...Buffer.from('LoadEncoder'), 0, 0, 0, body.length, 0];
  const bytecode = Uint8Array.from([0x9b, header.length, 0, ...header, ...body, 0]);
  const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode }], new DiagnosticsCollector(), {
    sharedAvm1Runtime: true, swfVersion: 10,
  });
  const movie = buildMovieFactory(fullJs)(1, 10);
  class BaseN {}
  class LocalEncoder {}
  movie.globals.com = { encoders: { BaseN } };
  movie.FRAME_SCRIPTS[0][0].call(movie.root);
  expect(new movie.root.LoadEncoder()).toBeInstanceOf(BaseN);
  expect(movie.root.LoadEncoder.call({ com: { encoders: { BaseN: LocalEncoder } } })).toBeInstanceOf(LocalEncoder);
});
const withBlock = body => [0x94, 2, 0, body.length & 255, body.length >> 8, ...body];

function compileWithFrame(bytes, swfVersion) {
  const bytecode = Uint8Array.from([...bytes, 0]);
  const diagnostics = new DiagnosticsCollector();
  const { fullJs } = transpileActionScript([{ type: 'DoAction', bytecode }], diagnostics, { sharedAvm1Runtime: true, swfVersion });
  expect(diagnostics.errors()).toEqual([]);
  return buildMovieFactory(fullJs)(1, swfVersion);
}

it.each([5, 6, 8])('supplies the native enabled default for SWF %i MovieClips', swfVersion => {
  const readMember = (result, object, key) => [
    ...withPush(withString(result)), ...withGet(object), ...withPush(withString(key)), OP.GetMember, OP.SetVariable,
  ];
  const movie = compileWithFrame([
    ...withPush(withString('bareEnabled')), ...withGet('enabled'), OP.SetVariable,
    ...readMember('clipEnabled', 'control', swfVersion === 6 ? 'EnAbLeD' : 'enabled'),
    ...readMember('plainEnabled', 'data', 'enabled'),
  ], swfVersion);
  const { root, globals, FRAME_SCRIPTS } = movie;
  root.control = root.createEmptyMovieClip('control', 1);
  root.data = {};
  const run = () => FRAME_SCRIPTS[0][0].call(root);
  run();
  const expected = swfVersion >= 6 ? true : undefined;
  expect([root.bareEnabled, root.clipEnabled, root.plainEnabled]).toEqual([expected, expected, undefined]);
  expect(new globals.MovieClip().enabled).toBe(expected);
  expect(Object.keys(root.control)).not.toContain('enabled');

  if (swfVersion >= 6) {
    root.control.enabled = false;
    run();
    expect(root.clipEnabled).toBe(false);
    delete root.control.enabled;
    Object.setPrototypeOf(root.control, { get enabled() { return false; } });
    run();
    expect(root.clipEnabled).toBe(false);
  }
});

it('installs accessors on an ordinary AVM1 class prototype through addProperty', () => {
  const load = () => compileWithFrame([
    ...withPush(withString('method')), ...withGet('modelPrototype'), ...withPush(withString('addProperty')), 0x4e, 0x1d,
    ...withPush(withString('installed')), ...withGet('setter'), ...withGet('getter'),
    ...withPush(withString('level'), withNumber(3)), ...withGet('modelPrototype'), ...withPush(withString('addProperty')), 0x52, 0x1d,
    ...withGet('model'), ...withPush(withString('level'), withNumber(9)), 0x4f, // SetMember
  ], 8);
  function initialize(movie, modelPrototype, defaultLevel) {
    const model = Object.create(modelPrototype);
    Object.assign(movie.root, {
      modelPrototype, model,
      getter() { return this.savedLevel ?? defaultLevel; },
      setter(value) { this.savedLevel = value; },
    });
    movie.FRAME_SCRIPTS[0][0].call(movie.root);
    return model;
  }
  const first = load();
  const firstPrototype = {};
  const firstModel = initialize(first, firstPrototype, 8);
  expect(first.root.installed).toBe(true);
  expect(typeof first.root.method).toBe('function');
  expect(firstModel.level).toBe(9);
  expect(firstModel.savedLevel).toBe(9);
  expect(Object.create(firstPrototype).level).toBe(8);
  expect('addProperty' in firstPrototype).toBe(false);

  const second = load();
  const secondPrototype = {};
  initialize(second, secondPrototype, 4);
  expect(Object.create(secondPrototype).level).toBe(4);
  expect(second.root.method).not.toBe(first.root.method);
  const override = () => 'own method';
  initialize(second, { addProperty: override }, 4);
  expect(second.root.method).toBe(override);
  expect(second.root.installed).toBe('own method');
  initialize(second, { addProperty: undefined }, 4);
  expect(second.root.method).toBeUndefined();
  expect(second.root.installed).toBeUndefined();
});

it.each([6, 7])('keeps inherited component accessors distinct from display properties in SWF %i', version => {
  const fn = (params, body) => {
    const header = [0, params.length, 0, ...params.flatMap(name => [...Buffer.from(name), 0]), body.length, 0];
    return [OP.DefineFunction, header.length, 0, ...header, ...body];
  };
  const getter = fn([], [...withGet('this'), ...withPush(withString('_xscale')), OP.GetMember, OP.Return]);
  const setter = fn(['value'], [
    ...withGet('this'), ...withPush(withString('_xscale')), ...withGet('value'), OP.SetMember,
    ...withPush([3]), OP.Return,
  ]);
  const movie = compileWithFrame([
    ...withPush(withString('installed')), ...setter, ...getter,
    ...withPush(withString('scaleX'), withNumber(3)), ...withGet('modelPrototype'),
    ...withPush(withString('addProperty')), OP.CallMethod, OP.SetVariable,
    ...withGet('first'), ...withPush(withString(version < 7 ? 'SCALEX' : 'scaleX'), withNumber(75)), OP.SetMember,
    ...withGet('second'), ...withPush(withString('_xscale'), withNumber(60)), OP.SetMember,
    ...withPush(withString('firstRead')), ...withGet('first'), ...withPush(withString('scaleX')), OP.GetMember, OP.SetVariable,
    ...withPush(withString('secondRead')), ...withGet('second'), ...withPush(withString('scaleX')), OP.GetMember, OP.SetVariable,
  ], version);
  const { root, globals } = movie;
  root.modelPrototype = new globals.MovieClip();
  const first = root.createEmptyMovieClip('first', 1);
  const second = root.createEmptyMovieClip('second', 2);
  Object.setPrototypeOf(first, root.modelPrototype);
  Object.setPrototypeOf(second, root.modelPrototype);
  movie.FRAME_SCRIPTS[0][0].call(root);

  expect(root.installed).toBe(true);
  expect([first._xscale, second._xscale, root.modelPrototype._xscale]).toEqual([75, 60, undefined]);
  expect([first.scaleX, second.scaleX, root.modelPrototype.scaleX]).toEqual([75, 60, 100]);
  expect([root.firstRead, root.secondRead]).toEqual([75, 60]);
});

it('persists root and sprite frame declarations across actions and keeps each instance independent', () => {
  const declare = Uint8Array.from([
    ...withPush(withString('count'), withNumber(7)), 0x3c,
    ...withGet('bindingName'), ...withPush(withNumber(25)), 0x3c,
    ...withPush(withString('saved')), 0x41,
    ...withPush(withString('empty')), 0x41,
    0,
  ]);
  const next = Uint8Array.from([
    ...withPush(withString('count')), ...withGet('count'), 0x50, 0x1d,
    ...withPush(withString('observed')), ...withGet('calculated'), 0x1d,
    0,
  ]);
  const tags = [
    { type: 'DoAction', bytecode: declare }, { type: 'ShowFrame' }, { type: 'DoAction', bytecode: next },
    { type: 'Sprite', characterId: 7, tags: [
      { code: TAG.DoAction, data: declare }, { code: TAG.ShowFrame }, { code: TAG.DoAction, data: next },
    ] },
  ];
  const { fullJs } = transpileActionScript(tags, new DiagnosticsCollector(), { sharedAvm1Runtime: true, swfVersion: 8 });
  const { root, FRAME_SCRIPTS, SPRITE_FRAME_SCRIPTS } = buildMovieFactory(fullJs)(7, 8);
  const first = root.createEmptyMovieClip('first', 1), second = root.createEmptyMovieClip('second', 2);
  for (const clip of [root, first, second]) Object.assign(clip, { bindingName: 'calculated', saved: 9 });

  FRAME_SCRIPTS[0][0].call(root);
  SPRITE_FRAME_SCRIPTS[7][0][0].call(first);
  SPRITE_FRAME_SCRIPTS[7][0][0].call(second);
  for (const clip of [root, first, second]) {
    expect(clip).toMatchObject({ count: 7, calculated: 25, saved: 9 });
    expect(Object.hasOwn(clip, 'empty')).toBe(true);
    expect(clip.empty).toBeUndefined();
  }

  FRAME_SCRIPTS[1][0].call(root);
  SPRITE_FRAME_SCRIPTS[7][1][0].call(first);
  expect(root).toMatchObject({ count: 8, observed: 25 });
  expect(first).toMatchObject({ count: 8, observed: 25 });
  expect(second.count).toBe(7);
  expect(second.observed).toBeUndefined();
});

it('shares an authored clip load declaration with later events and keeps explicit function locals separate', () => {
  const functionBody = [
    ...withPush(withString('speed'), withNumber(100)), 0x3c,
    ...withGet('speed'), 0x3e,
  ];
  const functionHeader = [...Buffer.from('readScratch'), 0, 0, 0, functionBody.length, 0];
  const onLoad = Uint8Array.from([
    ...withPush(withString('speed'), withNumber(7)), 0x3c,
    0x9b, functionHeader.length, 0, ...functionHeader, ...functionBody,
    0,
  ]);
  const onEnterFrame = Uint8Array.from([
    ...withPush(withString('speed')), ...withGet('speed'), 0x50, 0x1d, 0,
  ]);
  const tags = [{ type: 'PlaceObject2', name: 'controller', characterId: 9, clipActions: [
    { eventFlags: 1, bytecode: onLoad }, { eventFlags: 2, bytecode: onEnterFrame },
  ] }];
  const { fullJs } = transpileActionScript(tags, new DiagnosticsCollector(), { sharedAvm1Runtime: true, swfVersion: 8 });
  const { root, FRAME_SCRIPTS } = buildMovieFactory(fullJs)(9, 8);
  const controller = root.createEmptyMovieClip('controller', 4);
  for (const action of FRAME_SCRIPTS[0]) action.call(root);
  expect(controller.speed).toBe(7);
  expect(controller.readScratch()).toBe(100);
  expect(controller.speed).toBe(7);
  controller.onEnterFrame();
  expect(controller.speed).toBe(8);
  expect(root.speed).toBeUndefined();
});

it('retains nested With objects after exit in SWF 6 while keeping the invocation receiver', () => {
  const body = [
    ...withGet('key'), ...withGet('key'), 0x1c, 0x50, 0x1d, // Increment by computed name.
    ...withGet('this'), ...withPush(withString('outerValue')), ...withGet('label'), 0x4f,
    ...withGet('this'), ...withPush(withString('parameterValue')), ...withGet('key'), 0x4f,
    ...withGet('score'), 0x3e,
  ];
  const header = [0, 1, 0, ...Buffer.from('key'), 0, body.length, 0];
  const define = [0x9b, header.length, 0, ...header, ...body];
  for (const version of [5, 6, 7]) {
    const movie = compileWithFrame([
      ...withGet('outer'), ...withBlock([
        ...withGet('inner'), ...withBlock([
          ...withGet('this'), ...withPush(withString('callback')), ...define, 0x4f,
        ]),
      ]),
    ], version);
    const inner = { score: 10, key: 'wrong' };
    movie.root.outer = { label: 17, score: 50, inner };
    movie.FRAME_SCRIPTS[0][0].call(movie.root);
    const receiver = { score: 30, label: 40, callback: movie.root.callback };
    expect(receiver.callback('score')).toBe(version >= 6 ? 11 : 31);
    expect(receiver.outerValue).toBe(version >= 6 ? 17 : 40);
    expect(receiver.parameterValue).toBe('score');
    expect(receiver.score).toBe(version >= 6 ? 30 : 31);
    expect(inner.score).toBe(version >= 6 ? 11 : 10);
    expect(movie.root.outer.score).toBe(50);
  }
});

it('resolves SetTarget2 from the defining clip of a captured With closure', () => {
  const body = [
    ...withPush(withString('child')), 0x20,
    ...withSet('score', 9), ...withSet('targetOnly', 12),
    ...withPush(withString('localOnly'), withNumber(13)), 0x3c,
    ...withSet('localOnly', 17),
    ...withGet('this'), ...withPush(withString('explicit'), withNumber(7)), 0x4f,
    ...withGet('this'), ...withPush(withString('observed')), ...withGet('localOnly'), 0x4f,
    ...withPush(withString('')), 0x20,
    ...withSet('baseOnly', 15),
  ];
  const header = [0, 0, 0, body.length, 0];
  for (const version of [5, 6, 7]) {
    const movie = compileWithFrame([
      ...withGet('scope'), ...withBlock([
        ...withGet('this'), ...withPush(withString('callback')),
        0x9b, header.length, 0, ...header, ...body, 0x4f,
      ]),
    ], version);
    const definingClip = movie.root.createEmptyMovieClip('defining', 2);
    const receiver = movie.root.createEmptyMovieClip('receiver', 3);
    const authoredChild = definingClip.createEmptyMovieClip('child', 1);
    const receiverChild = receiver.createEmptyMovieClip('child', 1);
    definingClip.scope = { score: 1 };
    authoredChild.score = 2;
    authoredChild.localOnly = 33;
    receiverChild.score = 3;
    movie.FRAME_SCRIPTS[0][0].call(definingClip);
    definingClip.callback.call(receiver);
    expect(receiver.explicit).toBe(7);
    expect(receiver.observed).toBe(17);
    expect(authoredChild.localOnly).toBe(33);
    expect(definingClip.scope.score).toBe(version >= 6 ? 9 : 1);
    expect(authoredChild.score).toBe(2);
    expect(receiverChild.score).toBe(version >= 6 ? 3 : 9);
    expect(authoredChild.targetOnly).toBe(version >= 6 ? 12 : undefined);
    expect(receiverChild.targetOnly).toBe(version >= 6 ? undefined : 12);
    expect(definingClip.baseOnly).toBe(version >= 6 ? 15 : undefined);
    expect(receiver.baseOnly).toBe(version >= 6 ? undefined : 15);
  }
});

it('keeps Number aliases, boxes, prototype methods and constants movie-local', () => {
  const bytes = [
    ...withPush(withString('Alias')), ...withGet('Number'), 0x1d,
    ...withPush(withString('mixedCaseRead')), ...withGet('nUmBeR'), 0x1d,
    ...withPush(withString('directResult'), [3], withNumber(1), withString('Number')), 0x3d, 0x1d,
    ...withPush(withString('aliasResult'), [3], withNumber(1), withString('Alias')), 0x3d, 0x1d,
    ...withPush(withString('defaultResult'), withNumber(0), withString('Alias')), 0x3d, 0x1d,
    ...withPush(withString('boxed'), withString('077'), withNumber(1), withString('Number')), 0x40, 0x1d,
    ...withPush(withString('aliasBox'), withString('077'), withNumber(1)), ...withGet('Alias'), 0x40, 0x1d,
    ...withPush(withString('unboxed'), withNumber(0)), ...withGet('aliasBox'), ...withPush(withString('valueOf')), 0x52, 0x1d,
    ...withPush(withString('formatted'), withNumber(0)), ...withGet('aliasBox'), ...withPush(withString('toString')), 0x52, 0x1d,
    ...withPush(withString('constructorRead')), ...withGet('aliasBox'), ...withPush(withString('constructor')), 0x4e, 0x1d,
    ...withPush(withString('instance')), ...withGet('boxed'), ...withGet('Alias'), 0x54, 0x1d,
    ...withPush(withString('primitiveInstance'), withNumber(1)), ...withGet('Alias'), 0x54, 0x1d,
    ...withPush(withString('cast')), ...withGet('Alias'), ...withGet('aliasBox'), 0x2b, 0x1d,
    ...withPush(withString('constant')), ...withGet('Alias'), ...withPush(withString('MAX_VALUE')), 0x4e, 0x1d,
  ];
  const movies = [5, 6, 7].map(version => compileWithFrame(bytes, version));
  for (const [index, movie] of movies.entries()) {
    movie.FRAME_SCRIPTS[0][0].call(movie.root);
    const expected = index === 0 ? 77 : 63;
    expect(movie.root.Alias).toBe(movie.globals.Number);
    expect(movie.root.mixedCaseRead).toBe(index < 2 ? movie.globals.Number : undefined);
    expect(movie.root).toMatchObject({
      directResult: index < 2 ? 0 : NaN, aliasResult: index < 2 ? 0 : NaN,
      defaultResult: 0, unboxed: expected, formatted: String(expected), instance: true,
      primitiveInstance: false, constant: Number.MAX_VALUE,
    });
    expect(movie.root.cast).toBe(movie.root.aliasBox);
    expect(movie.root.constructorRead).toBe(movie.root.Alias);
    expect(movie.root.aliasBox.constructor).toBe(movie.root.Alias);
    expect(Object.getPrototypeOf(movie.root.boxed)).toBe(movie.root.Alias.prototype);
    expect(Object.getOwnPropertyDescriptor(movie.root.Alias, 'MAX_VALUE')).toMatchObject({
      writable: false, configurable: false, enumerable: false,
    });
  }
  movies[0].root.Alias.prototype.movieOnly = 42;
  expect(movies[0].root.aliasBox.movieOnly).toBe(42);
  expect(movies[1].root.aliasBox.movieOnly).toBeUndefined();
});

it('resolves existing mixed-case clip, with-scope, member and local names only through SWF 6', () => {
  const script = [
    ...withSet('Score', 6), ...withSet('SCORE', 9),
    ...withPush(withString('scoreValue')), ...withGet('score'), 0x1d,
    ...withPush(withString('Count'), withNumber(3)), 0x3c,
    ...withSet('COUNT', 4),
    ...withPush(withString('localValue')), ...withGet('count'), 0x1d,
    ...withGet('data'), ...withPush(withString('vaLue'), withNumber(8)), 0x4f,
    ...withPush(withString('memberValue')), ...withGet('data'), ...withPush(withString('VALUE')), 0x4e, 0x1d,
  ];
  const scoped = [
    ...withGet('data'),
    ...withBlock([
      ...withSet('CoNfIgUrEd', 7),
      ...withPush(withString('scopeResult')), ...withGet('configured'), 0x1d,
    ]),
  ];
  for (const version of [6, 7]) {
    const movie = compileWithFrame(script, version);
    movie.root.data = { Value: 1 };
    movie.FRAME_SCRIPTS[0][0].call(movie.root);
    const withMovie = compileWithFrame(scoped, version);
    withMovie.root.data = { Configured: 1 };
    withMovie.FRAME_SCRIPTS[0][0].call(withMovie.root);
    if (version === 6) {
      expect(movie.root).toMatchObject({ Score: 9, scoreValue: 9, localValue: 4, memberValue: 8 });
      expect(movie.root.data).toEqual({ Value: 8 });
      expect(withMovie.root.scopeResult).toBe(7);
      expect(withMovie.root.data).toEqual({ Configured: 7 });
    } else {
      expect(movie.root).toMatchObject({ Score: 6, SCORE: 9, COUNT: 4 });
      expect(movie.root.scoreValue).toBeUndefined();
      expect(movie.root.localValue).toBeUndefined();
      expect(movie.root.memberValue).toBeUndefined();
      expect(movie.root.data).toEqual({ Value: 1, vaLue: 8 });
      expect(withMovie.root.scopeResult).toBeUndefined();
      expect(withMovie.root.data).toEqual({ Configured: 1 });
    }
  }
});

it('reuses the first statically known spelling across legacy frames without changing string values', () => {
  const tags = [
    { type: 'DoAction', bytecode: Uint8Array.from([...withSet('ghBVal', 162), 0]) },
    { type: 'ShowFrame' },
    { type: 'DoAction', bytecode: Uint8Array.from([
      ...withGet('scope'),
      ...withBlock([
        ...withPush(withString('duration')), ...withGet('ghBval'), 0x1d,
        ...withPush(withString('caption'), withString('ghBval')), 0x1d,
      ]), 0,
    ]) },
  ];
  for (const swfVersion of [6, 7]) {
    const { fullJs } = transpileActionScript(tags, new DiagnosticsCollector(), { sharedAvm1Runtime: true, swfVersion });
    expect(fullJs).toContain(`_avm1GetWithVariable(_avm1With, _avm1Locals, "${swfVersion === 6 ? 'ghBVal' : 'ghBval'}"`);
    const movie = buildMovieFactory(fullJs)(1, swfVersion);
    movie.root.scope = {};
    for (const scripts of movie.FRAME_SCRIPTS) scripts?.forEach(script => script.call(movie.root));
    expect(movie.root.caption).toBe('ghBval');
    expect(movie.root.duration).toBe(swfVersion === 6 ? 162 : undefined);
  }
});

it('deletes own AVM1 members by static and dynamic name with the movie’s casing rules', () => {
  for (const version of [6, 7]) {
    const movie = compileWithFrame([
      ...withGet('data'), ...withPush(withString('Caption'), withNumber(1)), 0x4f,
      ...withPush(withString('deletedStatic')), ...withGet('data'), ...withPush(withString('CAPTION')), 0x3a, 0x1d,
      ...withPush(withString('deletedDynamic')), ...withGet('data'), ...withGet('key'), 0x3a, 0x1d,
      ...withPush(withString('deletedInherited')), ...withGet('data'), ...withPush(withString('Inherited')), 0x3a, 0x1d,
      ...withPush(withString('deletedFixed')), ...withGet('data'), ...withPush(withString('Hard')), 0x3a, 0x1d,
    ], version);
    const prototype = { Inherited: 1 };
    movie.root.data = Object.assign(Object.create(prototype), { Value: 2 });
    Object.defineProperty(movie.root.data, 'Hard', { value: 3, configurable: false });
    movie.root.key = 'vAlUe';
    movie.FRAME_SCRIPTS[0][0].call(movie.root);
    const legacy = version === 6;
    expect(movie.root).toMatchObject({ deletedStatic: legacy, deletedDynamic: legacy, deletedInherited: false, deletedFixed: false });
    expect(Object.keys(movie.root.data)).toEqual(legacy ? [] : ['Value', 'Caption']);
    expect(prototype.Inherited).toBe(1);
    expect(movie.root.data.Hard).toBe(3);
  }
});

it('consumes Delete2 results and searches With, local and timeline bindings in order', () => {
  for (const version of [6, 7]) {
    const movie = compileWithFrame([
      ...withPush(withString('Local'), withNumber(4)), 0x3c,
      ...withGet('scope'),
      ...withBlock([
        ...withPush(withString('deletedWith')), ...withGet('key'), 0x3b, 0x1d,
      ]),
      ...withPush(withString('deletedLocal'), withString('LOCAL')), 0x3b, 0x1d,
      ...withPush(withString('currentLocal')), ...withGet('Local'), 0x1d,
      ...withPush(withString('deletedClip'), withString('FLAG')), 0x3b, 0x1d,
      ...withPush(withString('deletedAgain'), withString('FLAG')), 0x3b, 0x1d,
    ], version);
    movie.root.scope = { Flag: 3 };
    movie.root.Flag = 1;
    movie.root.Local = 9;
    movie.root.key = 'fLaG';
    movie.FRAME_SCRIPTS[0][0].call(movie.root);
    const legacy = version === 6;
    expect(movie.root).toMatchObject({
      deletedWith: legacy, deletedLocal: legacy, currentLocal: legacy ? undefined : 4, deletedClip: legacy, deletedAgain: false,
    });
    expect(Object.keys(movie.root.scope)).toEqual(legacy ? [] : ['Flag']);
    expect(movie.root.Flag).toBe(legacy ? undefined : 1);
  }
});

it('deletes a persistent frame declaration without With', () => {
  const movie = compileWithFrame([
    ...withPush(withString('Local'), withNumber(4)), 0x3c,
    ...withPush(withString('deleted'), withString('LOCAL')), 0x3b, 0x1d,
    ...withPush(withString('value')), ...withGet('Local'), 0x1d,
  ], 6);
  movie.root.Local = 9;
  movie.FRAME_SCRIPTS[0][0].call(movie.root);
  expect(movie.root).toMatchObject({ deleted: true, value: undefined });
  expect(Object.hasOwn(movie.root, 'Local')).toBe(false);
});

it('stores the evaluated operand once and leaves it on the AVM1 stack', () => {
  const movie = compileWithFrame([
    ...withPush(withString('stackValue')), ...withGet('sample'),
    0x87, 1, 0, 1, // StoreRegister 1
    0x1d, // SetVariable consumes the same value.
    ...withPush(withString('registerValue'), [4, 1]), 0x1d,
  ]);
  let reads = 0;
  Object.defineProperty(movie.root, 'sample', { get: () => ++reads });
  movie.FRAME_SCRIPTS[0][0].call(movie.root);
  expect(reads).toBe(1);
  expect(movie.root).toMatchObject({ stackValue: 1, registerValue: 1 });
});

const extraOperand = withPush(withNumber(99));
const inconsistentJoin = [
  ...withPush(withNumber(0), [5, 1]), // Push 0 and true.
  0x9d, 2, 0, extraOperand.length, 0, ...extraOperand, 0x17, // True skips the extra operand.
];

it('constructs named and computed AVM1 classes through both operand stacks', () => {
  const body = [
    ...withGet('this'), ...withPush(withString('value')), ...withGet('seed'), 0x4f,
    ...withPush(withString('discarded'), [5, 1], withNumber(1)), 0x43, 0x3e, // Return an object.
  ];
  const header = [...Buffer.from('Authored'), 0, 1, 0, ...Buffer.from('seed'), 0, body.length, 0];
  const authored = [0x9b, header.length, 0, ...header, ...body];
  const factoryBody = [
    ...withPush(withString('parameter'), withNumber(15), withNumber(2), withString('factory')),
    0x40, 0x3e,
  ];
  const factoryHeader = [...Buffer.from('Build'), 0, 1, 0, ...Buffer.from('factory'), 0, factoryBody.length, 0];
  for (const runtimeStack of [false, true]) {
    const count = runtimeStack ? withGet('count') : withPush(withNumber(2));
    const movie = compileWithFrame([
      ...authored,
      0x9b, factoryHeader.length, 0, ...factoryHeader, ...factoryBody,
      ...withPush(withString('LocalAlias')), ...withGet('Authored'), 0x3c,
      ...withPush(withString('localResult'), withNumber(7), withNumber(1), withString('LocalAlias')), 0x40, 0x1d,
      ...withPush(withString('NamedNumber')), ...withGet('Number'), 0x1d,
      ...withPush(withString('aliasResult'), withString('077'), withNumber(1), withString('NamedNumber')), 0x40, 0x1d,
      ...withPush(withString('targetResult'), withString('target'), withNumber(8)), ...count, ...withGet('className'), 0x40, 0x1d,
      ...withPush(withString('movieResult'), withString('movie'), withNumber(9)), ...count, ...withPush(withString('MovieOnly')), 0x40, 0x1d,
      ...withPush(withString('pkg')), ...withGet('library'), 0x3c,
      ...withPush(withString('localPackage'), withString('local package'), withNumber(10)), ...count, ...withPush(withString('pkg.Native')), 0x40, 0x1d,
      ...withPush(withString('globalPackage'), withString('global package'), withNumber(11)), ...count, ...withPush(withString('sdk.Tool')), 0x40, 0x1d,
      ...withGet('scope'), ...withBlock([
        ...withPush(withString('withResult'), withString('with'), withNumber(12)), ...count, ...withPush(withString('Scoped')), 0x40, 0x1d,
      ]),
      ...withPush(withString('methodResult'), withString('method'), withNumber(13)), ...count,
      ...withGet('library'), ...withGet('methodName'), 0x53, 0x1d,
      ...withPush(withString('methodAlias'), withNumber(14), withNumber(1)), ...withGet('Authored'),
      ...withPush([3]), 0x53, 0x1d,
      ...withPush(withString('missingObject'), withNumber(0), withString('MissingClass')), 0x40, 0x1d,
      ...withPush(withString('missingReceiver'), withNumber(0), [3], withString('Native')), 0x53, 0x1d,
      ...withSet('continued', 1),
    ], 6);
    const clip = movie.root.createEmptyMovieClip('scopeTest', 2);
    function Native(value, label) { return { value, label }; }
    clip.TargetCtor = Native;
    clip.library = { Native };
    clip.className = 'targetctor';
    clip.methodName = 'nATIVE';
    clip.count = 2;
    clip.scope = { Scoped: Native };
    movie.root.MovieOnly = Native;
    movie.globals.sdk = { Tool: Native };
    const script = movie.FRAME_SCRIPTS[0][0];
    expect(String(script).includes('var _avm1Stack')).toBe(runtimeStack);
    script.call(clip);
    expect(clip.localResult).toBeInstanceOf(clip.Authored);
    expect(clip.localResult).toEqual({ value: 7 });
    expect(clip.Build(Native)).toEqual({ value: 15, label: 'parameter' });
    expect(clip.aliasResult.valueOf()).toBe(63);
    expect(clip).toMatchObject({
      targetResult: { value: 8, label: 'target' }, movieResult: { value: 9, label: 'movie' },
      localPackage: { value: 10, label: 'local package' }, globalPackage: { value: 11, label: 'global package' },
      withResult: { value: 12, label: 'with' }, methodResult: { value: 13, label: 'method' },
      methodAlias: { value: 14 }, missingObject: undefined, missingReceiver: undefined, continued: 1,
    });
  }
});

it.each([4, 5, 6, 7])('coerces AVM1 branch and logical operands in SWF %i', version => {
  for (const runtimeStack of [false, true]) {
    const fallthrough = [...withPush(withString('fellThrough'), [5, 1]), 0x1d];
    const right = [...withPush(withNumber(0), withString('right')), 0x3d];
    const movie = compileWithFrame([
      ...(runtimeStack ? inconsistentJoin : []),
      ...withGet('input'), 0x9d, 2, 0, fallthrough.length, 0, ...fallthrough,
      ...withPush(withString('notResult')), ...withGet('input'), 0x12, 0x1d,
      ...withPush(withString('andResult')), ...withGet('input'), ...right, 0x10, 0x1d,
      ...withPush(withString('orResult')), ...withGet('input'), ...right, 0x11, 0x1d,
    ], version);
    const script = movie.FRAME_SCRIPTS[0][0];
    expect(String(script).includes('var _avm1Stack')).toBe(runtimeStack);
    let rightReads = 0;
    movie.root.right = () => { rightReads++; return '2'; };
    const values = [['0', false], ['text', false], ['2', true], ['', false], [null, false], [NaN, false], [{}, true]];
    for (const [input, legacyTruthy] of values) {
      movie.root.input = input;
      movie.root.fellThrough = false;
      script.call(movie.root);
      const truthy = version >= 7 && typeof input === 'string' ? Boolean(input) : legacyTruthy;
      expect(movie.root.fellThrough).toBe(!truthy);
      expect(movie.root.notResult).toBe(version === 4 ? Number(!truthy) : !truthy);
      expect(movie.root.andResult).toBe(version === 4 ? Number(truthy) : truthy);
      expect(movie.root.orResult).toBe(version === 4 ? 1 : true);
    }
    expect(rightReads).toBe(values.length * 2);
  }
});

it.each([5, 6, 7, 8, 9, 10])('coerces AVM1 bitwise operands in SWF %i', version => {
  for (const runtimeStack of [false, true]) {
    const movie = compileWithFrame([
      ...(runtimeStack ? inconsistentJoin : []),
      ...withPush(withString('integer')), ...withGet('word'), 0x18, 0x1d,
      ...withPush(withString('mask')), ...withGet('left'), ...withGet('right'), 0x60, 0x1d,
      ...withPush(withString('or')), ...withGet('word'), ...withPush(withNumber(1)), 0x61, 0x1d,
      ...withPush(withString('xor')), ...withGet('word'), ...withPush(withNumber(1)), 0x62, 0x1d,
      ...withPush(withString('shift')), ...withGet('word'), ...withPush(withNumber(33)), 0x63, 0x1d,
      ...withPush(withString('signed')), ...withGet('negativeFive'), ...withPush(withNumber(1)), 0x64, 0x1d,
      ...withPush(withString('unsigned')), ...withGet('negativeOne'), ...withPush(withNumber(32)), 0x65, 0x1d,
    ], version);
    const script = movie.FRAME_SCRIPTS[0][0];
    expect(String(script).includes('var _avm1Stack')).toBe(runtimeStack);
    const order = [];
    Object.assign(movie.root, {
      word: '010', negativeFive: -5, negativeOne: -1,
      left: { valueOf() { order.push('left'); return 2 ** 32 + 7.9; } },
      right: { valueOf() { order.push('right'); return '003'; } },
    });
    script.call(movie.root);
    const integer = version === 5 ? 10 : 8;
    expect(movie.root).toMatchObject({
      integer, mask: 3, or: integer | 1, xor: integer ^ 1, shift: integer * 2,
      signed: -3, unsigned: version === 8 || version === 9 ? -1 : 0xffffffff,
    });
    expect(order).toEqual(['right', 'left']);
  }
});

it.each([false, true])('retains pending values through SetMember with runtime stack %s', runtimeStack => {
  const fixedRead = [...withGet('this'), ...withPush(withString('score')), 0x4e];
  const dynamicRead = [...withGet('record'), ...withGet('key'), 0x4e];
  const movie = compileWithFrame([
    ...(runtimeStack ? inconsistentJoin : []),
    ...withPush(withString('beforeFixed')), ...fixedRead,
    ...withGet('this'), ...withPush(withString('score'), withNumber(9)), 0x4f, 0x1d,
    ...withPush(withString('beforeDynamic')), ...dynamicRead,
    ...withGet('record'), ...withGet('key'), ...withPush(withNumber(15)), 0x4f, 0x1d,
  ], 7);
  const script = movie.FRAME_SCRIPTS[0][0];
  expect(String(script).includes('var _avm1Stack')).toBe(runtimeStack);
  let current = 5;
  const events = [];
  Object.assign(movie.root, {
    score: 3, key: 'value',
    record: {
      get value() { events.push(['read', current]); return current; },
      set value(value) { events.push(['write', value]); current = value; },
    },
  });
  script.call(movie.root);
  expect(movie.root).toMatchObject({ beforeFixed: 3, score: 9, beforeDynamic: 5 });
  expect(events).toEqual([['read', 5], ['write', 15]]);
});

it.each([false, true])('resolves unqualified clip-action globals with runtime stack %s', runtimeStack => {
  const bytecode = Uint8Array.from([
    ...(runtimeStack ? inconsistentJoin : []),
    ...withPush(withString('result'), withNumber(0)),
    ...withGet('RacePhysics'), ...withPush(withString('update')), 0x52, 0x1d,
    ...withPush(withString('computedResult'), withNumber(0)),
    ...withGet('helperName'), 0x1c, ...withPush(withString('update')), 0x52, 0x1d,
    0,
  ]);
  const { fullJs } = transpileActionScript([{
    type: 'PlaceObject2', name: 'controller', characterId: 9,
    clipActions: [{ eventFlags: 2, bytecode }],
  }], new DiagnosticsCollector(), { sharedAvm1Runtime: true, swfVersion: 7 });
  expect(fullJs.includes('var _avm1Stack')).toBe(runtimeStack);
  const movie = buildMovieFactory(fullJs)(1, 7);
  const clip = movie.root.createEmptyMovieClip('controller', 3);
  const globalPhysics = { calls: 0, update() { return ++this.calls; } };
  movie.globals.RacePhysics = globalPhysics;
  clip.helperName = 'RacePhysics';
  movie.FRAME_SCRIPTS[0][0].call(movie.root);

  movie.dispatchClipEvent();
  expect([clip.result, clip.computedResult, globalPhysics.calls]).toEqual([1, 2, 2]);

  clip.RacePhysics = { calls: 10, update: globalPhysics.update };
  movie.dispatchClipEvent();
  expect([clip.result, clip.computedResult, globalPhysics.calls]).toEqual([11, 12, 2]);
});

it.each([5, 6, 7])('preserves pending SetProperty reads and rejects invalid slots in SWF %i', version => {
  for (const runtimeStack of [false, true]) {
    const write = (index, value) => [...withPush(withString(''), index, withNumber(value)), 0x23];
    const movie = compileWithFrame([
      ...(runtimeStack ? inconsistentJoin : []),
      ...withPush(withString('beforeX'), withString(''), withNumber(0)), 0x22,
      ...write(withNumber(0), 9), 0x1d,
      ...withPush(withString('_root')), ...withGet('computedSlot'), ...withPush(withNumber(15)), 0x23,
      ...write(withString('-0.5'), 11),
      ...write(withString('custom'), 77),
      ...write(withString('4294967296'), 78),
      ...write(withString('-1'), 79),
      ...write(withNumber(4), 99),
      ...write(withString('5.5'), 99),
      ...write(withString('021'), 1),
    ], version);
    const script = movie.FRAME_SCRIPTS[0][0];
    expect(String(script).includes('var _avm1Stack')).toBe(runtimeStack);
    const conversions = [];
    Object.assign(movie.root, {
      x: 3, y: 5, custom: 6, focusRect: false,
      currentFrame: 3, totalFrames: 5,
      computedSlot: { valueOf() { conversions.push('index'); return '1.9'; } },
    });
    script.call(movie.root);
    expect(movie.root).toMatchObject({ beforeX: 3, x: 11, y: 15, custom: 6, currentFrame: 3, totalFrames: 5 });
    expect(Boolean(movie.root.focusRect)).toBe(version >= 6);
    expect(conversions).toEqual(['index']);
  }
});

it.each([4, 5, 6, 7])('reads only indexed display properties in SWF %i', version => {
  for (const runtimeStack of [false, true]) {
    const readSlot = (result, index, target = '') => [
      ...withPush(withString(result), withString(target)), ...index, 0x22, 0x1d,
    ];
    const literalSlot = index => withPush(withNumber(index));
    const textSlot = value => withPush(withString(value));
    const movie = compileWithFrame([
      ...(runtimeStack ? inconsistentJoin : []),
      ...readSlot('position', literalSlot(0)),
      ...readSlot('childPosition', textSlot('0.9'), 'child'),
      ...readSlot('fraction', textSlot('-0.5')),
      ...readSlot('coerced', withGet('computedSlot'), '_root'),
      ...readSlot('badNegative', textSlot('-1')),
      ...readSlot('badLarge', textSlot('4294967296')),
      ...readSlot('customResult', textSlot('custom')),
      ...readSlot('missingTarget', literalSlot(0), 'missing'),
      ...readSlot('qualityResult', literalSlot(19)),
      ...withPush(withString(''), withNumber(19), withString('HIGH')), 0x23,
      ...readSlot('updatedQuality', literalSlot(19)),
    ], version);
    const script = movie.FRAME_SCRIPTS[0][0];
    expect(String(script).includes('var _avm1Stack')).toBe(runtimeStack);
    const conversions = [];
    Object.assign(movie.root, {
      x: 3, y: 5, custom: 7, quality: 'LOW',
      computedSlot: { valueOf() { conversions.push('index'); return '1.9'; } },
    });
    const child = movie.root.createEmptyMovieClip('child', 1);
    child.x = 8;
    script.call(movie.root);
    expect(movie.root).toMatchObject({
      position: 3, childPosition: 8, fraction: 3, coerced: 5,
      badNegative: 0, badLarge: 0, customResult: version === 4 ? 3 : 0, missingTarget: 0,
      qualityResult: version === 4 ? 0 : 'LOW',
      updatedQuality: version === 4 ? 0 : 'HIGH',
    });
    expect(movie.root.quality).toBe(version === 4 ? 'LOW' : 'HIGH');
    expect(conversions).toEqual(['index']);
  }
});

it('retains the shared RandomNumber call for a literal bound', () => {
  const movie = compileWithFrame([
    ...withPush(withString('randomValue'), withNumber(1)), 0x30, 0x1d,
  ], 6);
  const script = movie.FRAME_SCRIPTS[0][0];
  script.call(movie.root);
  expect(movie.root.randomValue).toBe(0);
});

it('applies Flash numeric coercion to missing operands in both AVM1 stack paths', () => {
  for (const swfVersion of [6, 7]) {
    for (const runtimeStack of [false, true]) {
      const movie = compileWithFrame([
        ...(runtimeStack ? inconsistentJoin : []),
        ...withPush(withString('missingNumber')), ...withGet('unsetValue'), 0x4a, 0x1d, // ToNumber
        ...withPush(withString('nullNumber'), [2]), 0x4a, 0x1d,
        ...withPush(withString('incremented')), ...withGet('unsetValue'), 0x50, 0x1d, // Increment
        ...withPush(withString('decremented'), [2]), 0x51, 0x1d, // Decrement
        ...withPush(withString('subtracted'), withNumber(8)), ...withGet('unsetValue'), 0x0b, 0x1d,
        ...withPush(withString('multiplied'), [2], withNumber(8)), 0x0c, 0x1d,
        ...withPush(withString('divided'), [2], withNumber(8)), 0x0d, 0x1d,
        ...withPush(withString('remainder'), [2], withNumber(8)), 0x3f, 0x1d,
        ...withPush(withString('sum'), withString('12'), withString('3')), 0x0a, 0x1d, // ActionAdd
        ...withPush(withString('float'), [1, 0, 0, 0, 0xbf], withNumber(8)), 0x0c, 0x1d,
      ], swfVersion);
      const script = movie.FRAME_SCRIPTS[0][0];
      expect(String(script).includes('var _avm1Stack')).toBe(runtimeStack);
      script.call(movie.root);
      const results = ['missingNumber', 'nullNumber', 'incremented', 'decremented',
        'subtracted', 'multiplied', 'divided', 'remainder'].map(key => movie.root[key]);
      expect(results).toEqual(swfVersion === 6 ? [0, 0, 1, -1, 8, 0, 0, 0] : Array(8).fill(NaN));
      expect(movie.root.sum).toBe(15);
      expect(movie.root.float).toBe(-4);
    }
  }
});

it('selects the Add2 operation after AVM1 primitive conversion in both stack paths', () => {
  for (const swfVersion of [6, 7]) {
    for (const runtimeStack of [false, true]) {
      const movie = compileWithFrame([
        ...(runtimeStack ? inconsistentJoin : []),
        ...withPush(withString('missingSum'), withNumber(3), [3]), 0x47, 0x1d,
        ...withPush(withString('nullSum'), [2], withNumber(3)), 0x47, 0x1d,
        ...withPush(withString('booleanSum'), [5, 1], [5, 1]), 0x47, 0x1d,
        ...withPush(withString('missingText'), withString('MiXeD:'), [3]), 0x47, 0x1d,
        ...withPush(withString('nullText'), [2], withString(':UP')), 0x47, 0x1d,
        ...withPush(withString('boolText'), [5, 0], withString(':UP')), 0x47, 0x1d,
        ...withPush(withString('objectResult')), ...withGet('left'), ...withGet('right'), 0x47, 0x1d,
        ...withPush(withString('objectText'), withString('Case:')), ...withGet('fallback'), 0x47, 0x1d,
        ...withPush(withString('objectNumber'), withNumber(1)), ...withGet('fallback'), 0x47, 0x1d,
        ...withPush(withString('objectCase'), withNumber(1)), ...withGet('variant'), 0x47, 0x1d,
        ...withPush(withString('dateResult'), withString('Date:')), ...withGet('date'), 0x47, 0x1d,
      ], swfVersion);
      const conversions = [];
      movie.root.left = { valueOf() { conversions.push('left'); return 4; } };
      movie.root.right = { valueOf() { conversions.push('right'); return 'Answer'; } };
      movie.root.fallback = {
        valueOf() { return this; },
        toString() { conversions.push('string'); return 'HostCase'; },
      };
      movie.root.variant = { VALUEOF() { return 6; } };
      movie.root.date = new movie.globals.Date(0);
      movie.root.date.toString = () => 'Epoch';
      const script = movie.FRAME_SCRIPTS[0][0];
      expect(String(script).includes('var _avm1Stack')).toBe(runtimeStack);
      script.call(movie.root);
      const legacy = swfVersion === 6;
      expect(movie.root).toMatchObject({
        missingSum: legacy ? 3 : NaN, nullSum: legacy ? 3 : NaN, booleanSum: 2,
        missingText: legacy ? 'MiXeD:' : 'MiXeD:undefined', nullText: 'null:UP', boolText: 'false:UP',
        objectResult: '4Answer', objectText: 'Case:HostCase', objectNumber: NaN,
        objectCase: legacy ? 7 : NaN, dateResult: 'Date:Epoch',
      });
      expect(conversions).toEqual(['right', 'left', 'string']);
    }
  }
});

it('preserves the distinct numeric and abstract comparison results in both AVM1 stack paths', () => {
  const nan = [1, 0, 0, 0xc0, 0x7f];
  const oneAndHalf = [1, 0, 0, 0xc0, 0x3f];
  for (const swfVersion of [6, 7]) {
    for (const runtimeStack of [false, true]) {
      const movie = compileWithFrame([
        ...(runtimeStack ? inconsistentJoin : []),
        ...withPush(withString('numericLess'), withString('2'), withString('10')), 0x0f, 0x1d,
        ...withPush(withString('textLess'), withString('2'), withString('10')), 0x48, 0x1d,
        ...withPush(withString('textGreater'), withString('2'), withString('10')), 0x67, 0x1d,
        ...withPush(withString('legacyEq'), withString('01'), withString('1')), 0x0e, 0x1d,
        ...withPush(withString('typedEq'), withString('01'), withString('1')), 0x49, 0x1d,
        ...withPush(withString('typedCase'), withString('Case'), withString('case')), 0x49, 0x1d,
        ...withPush(withString('floatEq'), oneAndHalf, withString('1.50')), 0x49, 0x1d,
        ...withPush(withString('floatGreater'), oneAndHalf, withNumber(1)), 0x67, 0x1d,
        ...withPush(withString('legacyNaN'), nan, nan), 0x0e, 0x1d,
        ...withPush(withString('typedNaN'), nan, nan), 0x49, 0x1d,
        ...withPush(withString('stringNaN'), nan, withString('NaN')), 0x49, 0x1d,
        ...withPush(withString('legacyUnordered'), nan, withNumber(1)), 0x0f, 0x1d,
        ...withPush(withString('lessUnordered'), nan, withNumber(1)), 0x48, 0x1d,
        ...withPush(withString('greaterUnordered'), withNumber(1), nan), 0x67, 0x1d,
        ...withPush(withString('legacyMissing'), [3], withNumber(0)), 0x0e, 0x1d,
        ...withPush(withString('typedMissing'), [3], withNumber(0)), 0x49, 0x1d,
        ...withPush(withString('missingLess'), [2], withNumber(1)), 0x48, 0x1d,
        ...withPush(withString('objectLess')), ...withGet('object'), ...withPush(withNumber(2)), 0x48, 0x1d,
      ], swfVersion);
      movie.root.object = { valueOf() { return this; }, toString() { return '1'; } };
      const script = movie.FRAME_SCRIPTS[0][0];
      expect(String(script).includes('var _avm1Stack')).toBe(runtimeStack);
      script.call(movie.root);
      expect(movie.root).toMatchObject({
        numericLess: true, textLess: false, textGreater: true, legacyEq: true, typedEq: false, typedCase: false,
        floatEq: true, floatGreater: true, legacyNaN: false, typedNaN: true, stringNaN: false,
        legacyUnordered: false, lessUnordered: undefined, greaterUnordered: undefined,
        legacyMissing: swfVersion === 6, typedMissing: false, missingLess: swfVersion === 6 ? true : undefined,
        objectLess: false,
      });
    }
  }
});

it('consumes computed call argument counts from the AVM1 operand stack', () => {
  const movie = compileWithFrame([
    ...withPush(withString('methodResult'), withNumber(21)), ...withGet('oneArgument'),
    ...withPush(withNumber(7), withNumber(1)), ...withGet('package'),
    ...withPush(withString('TestValue')), 0x53, // NewMethod leaves the outer call's argument and count on the stack.
    ...withPush(withString('combine')), 0x52, 0x1d,
    ...withPush(withString('functionResult'), withString('second'), withString('first')),
    ...withGet('twoArguments'), ...withPush(withString('format')), 0x3d, 0x1d,
  ]);
  function TestValue(value) { this.value = value; }
  TestValue.prototype.combine = function (right) { return this.value + right; };
  movie.root.package = { TestValue };
  movie.root.oneArgument = 1;
  movie.root.twoArguments = 2;
  movie.root.format = function (first, second) { return `${first}/${second}`; };

  movie.FRAME_SCRIPTS[0][0].call(movie.root);

  expect(movie.root).toMatchObject({ methodResult: 28, functionResult: 'first/second' });
});

it('preserves a previously pushed register value after an overwrite', () => {
  const storeRegister = [0x87, 1, 0, 1];
  for (const dynamic of [false, true]) {
    const movie = compileWithFrame([
      // A computed argument count selects the runtime operand stack.
      ...(dynamic ? [...withGet('argumentCount'), ...withPush(withString('noop')), 0x3d, 0x17] : []),
      ...withPush(withNumber(3)), ...storeRegister, 0x17,
      ...withPush(withString('oldValue'), [4, 1], withNumber(9)), ...storeRegister, 0x17, 0x1d,
      ...withPush(withString('newValue'), [4, 1]), 0x1d,
    ]);
    movie.root.argumentCount = 0;
    movie.root.noop = () => {};
    movie.FRAME_SCRIPTS[0][0].call(movie.root);
    expect(movie.root).toMatchObject({ oldValue: 3, newValue: 9 });
  }
});

it('peeks at the current enumeration key without consuming it', () => {
  const movie = compileWithFrame([
    ...withGet('entries'), 0x55, // Enumerate2
    0x87, 1, 0, 1, // StoreRegister 1 peeks at the key
    ...withPush(withString('peeked')), 0x4d, 0x1d, // StackSwap, SetVariable consumes the key
    ...withPush(withString('stored'), [4, 1]), 0x1d,
  ]);
  movie.root.entries = { item: 1 };
  movie.FRAME_SCRIPTS[0][0].call(movie.root);
  expect(movie.root).toMatchObject({ stored: 'item', peeked: 'item' });
});

it('uses nested with objects for reads, writes and calls without replacing this or locals', () => {
  const callback = [...withGet('local'), 0x3e];
  const movie = compileWithFrame([
    ...withPush(withString('local'), withNumber(7)), 0x3c, // DefineLocal
    ...withGet('outer'),
    ...withBlock([
      ...withPush(withString('called'), withNumber(0), withString('compute')), 0x3d, 0x1d,
      ...withPush(withString('local'), withNumber(8)), 0x3c, // Outer has its own local property
      ...withPush(withString('score')), 0x41, // DefineLocal2 keeps an existing property
      ...withPush(withString('callback')),
      0x9b, 5, 0, 0, 0, 0, callback.length, 0, ...callback, 0x1d, // DefineFunction

      ...withGet('inner'),
      ...withBlock([
        ...withSet('score', 15), // Found on outer
        ...withSet('innerValue', 12),
        ...withPush(withString('saved'), withNumber(30)), 0x3c,
        ...withGet('this'), ...withPush(withString('explicit'), withNumber(2)), 0x4f,
      ]),
    ]),
    ...withPush(withString('outsideLocal')), ...withGet('local'), 0x1d,
    ...withPush(withString('savedOutside')), ...withGet('saved'), 0x1d,
  ]);
  movie.root.score = 1;
  movie.root.outer = {
    score: 10, local: 20, called: 0, callback: null, inner: { innerValue: 0 },
    compute() { return this.score * 2; },
  };

  movie.FRAME_SCRIPTS[0][0].call(movie.root);

  expect(movie.root.outer).toMatchObject({ score: 15, local: 8, called: 20, inner: { innerValue: 12 } });
  expect(movie.root.score).toBe(1);
  expect(movie.root.explicit).toBe(2);
  expect(movie.root.outsideLocal).toBe(7);
  expect(movie.root.outer.callback()).toBe(7);
  expect(movie.root.savedOutside).toBe(30);
  expect('saved' in movie.root.outer.inner).toBe(false);
});

it('skips a null with body and unwinds the timeline on a forward branch out of the body', () => {
  const afterWith = withSet('continued', 17);
  const movie = compileWithFrame([
    ...withPush([2]), ...withBlock(withSet('skipped', 1)),
    0x8b, 6, 0, ...Buffer.from('first'), 0,
    ...withGet('scope'),
    ...withBlock([
      0x8b, 7, 0, ...Buffer.from('second'), 0,
      0x81, 2, 0, 1, 0, // GotoFrame 2 on second.
      0x99, 2, 0, afterWith.length + 1, 0, // Jump beyond the child body.
      0x00, // The child continuation still begins immediately after this.
    ]),
    ...afterWith,
    0x81, 2, 0, 2, 0, // GotoFrame 3 on restored first.
  ]);
  const gotos = [];
  movie.root.scope = {};
  movie.root.first = { gotoAndStop(frame) { gotos.push(['first', frame]); } };
  movie.root.second = { gotoAndStop(frame) { gotos.push(['second', frame]); } };

  movie.FRAME_SCRIPTS[0][0].call(movie.root);

  expect(gotos).toEqual([['second', 2], ['first', 3]]);
  expect(movie.root.first.continued).toBe(17);
  expect('skipped' in movie.root).toBe(false);
});

it('propagates an explicit return from within a with body', () => {
  const movie = compileWithFrame([
    ...withGet('scope'),
    ...withBlock([...withPush(withNumber(42)), 0x3e]),
    ...withSet('fellThrough', 1),
  ]);
  movie.root.scope = {};
  expect(movie.FRAME_SCRIPTS[0][0].call(movie.root)).toBe(42);
  expect('fellThrough' in movie.root).toBe(false);
});

it('lists only child clips and script variables when for…in enumerates a MovieClip', () => {
  // Pacman hides its ghosts with `for (g in Ghost) Ghost[g]._visible = false`; listing the
  // runtime's own members there hid the clip's internal child list, so the ghosts never came back.
  const body = [...withPush([4, 0], withNumber(1)), ...withGet('keys'), ...withPush(withString('push')), 0x52, 0x17];
  const test = [0x87, 1, 0, 0, ...withPush([2]), 0x49];
  const jumpBack = -(test.length + 5 + body.length + 5);
  const movie = compileWithFrame([
    ...withGet('holder'), 0x55, // Enumerate2
    ...test, 0x9d, 2, 0, body.length + 5, 0, // If the key is null, leave the loop
    ...body, 0x99, 2, 0, jumpBack & 0xff, (jumpBack >> 8) & 0xff,
  ]);
  const { root } = movie;
  root.holder = root.createEmptyMovieClip('holder', 1);
  root.holder.createEmptyMovieClip('ghost', 1);
  root.holder.score = 3;
  root.keys = [];
  movie.FRAME_SCRIPTS[0][0].call(root);
  expect([...root.keys].sort()).toEqual(['ghost', 'score']);
});
