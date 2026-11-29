import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import * as acorn from 'acorn';
import { parse } from '../parser/swf-parser.js';
import { decode, decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { buildDisplayList, buildFramesFromTags } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine, hitTestButtonGeometry, normalizeSceneGotoArguments, resolveTimelineFrame, sceneNavigationFrame, timelineEngineFactorySource, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { runInNewContext } from 'node:vm';

const scenes = [
  { name: 'Intro', offset: 0, numFrames: 3 },
  { name: 'Game', offset: 3, numFrames: 4 },
];
const frames = [
  {}, {}, {}, { label: 'start' }, {}, {}, {},
];

function makeTimeline(fixtureFrames = frames, characters = {}, fixtureScript = '') {
  const engine = generateTimelineEngine({ frames: fixtureFrames, characters, scenes }, {
    frameRate: 24, frameCount: fixtureFrames.length, stageW: 320, stageH: 240, backgroundColor: '#000',
  });
  const context = {
    console: { warn() {} },
    requestAnimationFrame: () => 1,
    loaded: {},
    FRAME_RATE: 24,
  };
  context.window = context;
  return runInNewContext(`
    ${SWFLIB_SOURCE}
    ${engine}
    var root = {};
    var main = new MovieClip();
    main._swoofHostTimeline = true;
    window.__swoof = { timeline: timeline, main: main, root: root };
    main.root = main;
    __swoof_swflib.stage.addChild(main);
    ${fixtureScript}
    timeline.render = function () {};
    ({ timeline, main, root, FRAME_SCRIPTS, SPRITE_FRAME_SCRIPTS, displayList, instanceDrawState });
  `, context);
}

describe('root timeline scenes', () => {
  it('uses live Stage frame rates while keeping catch-up paints bounded', () => {
    const { timeline, main } = makeTimeline([{ places: [] }], {}, `
      main.animationFrames = [];
      requestAnimationFrame = callback => main.animationFrames.push(callback);
    `);
    const paints = [];
    timeline.render = () => paints.push(timeline._ticks);
    main.stage.frameRate = 50;
    timeline.start();
    function pump(time) {
      main.animationFrames.shift()(time);
      return timeline._ticks;
    }
    expect([pump(0), pump(20)]).toEqual([0, 1]);
    main.stage.frameRate = 25;
    expect([pump(40), pump(60), pump(1060)]).toEqual([1, 2, 5]);
    expect(paints).toEqual([1, 2, 5]);
  });

  it('keeps movie playheads and scene callbacks independent in the shared factory', () => {
    const factory = runInNewContext(`
      var __swoof_swflib = { timelineHelpers: ${timelineHelpersSource()} };
      ${timelineEngineFactorySource()};
    `);
    const data = { frames, characters: {}, scenes, frameCount: frames.length };
    const config = { stageWidth: 320, stageHeight: 240, frameRate: 24, assets: [], symbolClasses: [] };
    function makeMovie() {
      const root = {};
      const movieGlobal = {};
      const movieWindow = { __swoof: { root } };
      const visits = [];
      const engine = factory(data, config, {
        global: movieGlobal, window: movieWindow, root, loaded: {},
        requestAnimationFrame: () => 1,
        runClipScript: (clip, script) => script.call(clip),
        _enterFrameAll: () => visits.push('enter'),
      }, {});
      engine.FRAME_SCRIPTS[0] = [function () { visits.push(this.currentScene.name); }];
      engine.FRAME_SCRIPTS[3] = [function () { visits.push(this.currentScene.name); }];
      return { ...engine, root, movieGlobal, visits };
    }
    const first = makeMovie();
    const second = makeMovie();
    first.timeline.enter();
    second.timeline.enter();
    first.timeline.gotoAndStop('start', 'Game');
    first.ensureSpritePlay(7, 2).frame = 1;

    expect(first.visits).toEqual(['Intro', 'enter', 'Game']);
    expect(second.visits).toEqual(['Intro', 'enter']);
    expect(first.timeline.frame).toBe(3);
    expect(second.timeline.frame).toBe(0);
    expect(first.root.currentScene.name).toBe('Game');
    expect(second.root.currentScene.name).toBe('Intro');
    expect(first.displayList).not.toBe(second.displayList);
    expect(second.spritePlay[7]).toBeUndefined();
    expect(first.movieGlobal.__swoof_bindAs3SymbolInstance).not.toBe(second.movieGlobal.__swoof_bindAs3SymbolInstance);
  });

  it('steps an imported Age of War 2 unit with its own symbol data under the host clock', async () => {
    const { doc } = await parse(readFileSync('Swf/age-of-war-2.swf'));
    const payload = doc.tags.find(tag => tag.code === TAG.DefineBinaryData && (tag.data[0] | (tag.data[1] << 8)) === 80);
    const { doc: units, diagnostics } = await parse(payload.data.subarray(6));
    const unit = units.tags.find(tag => tag.code === TAG.DefineSprite && (tag.data[0] | (tag.data[1] << 8)) === 133);
    const symbols = new SymbolTable();
    symbols.set(133, decodeTag(unit, units, diagnostics));
    const { characters } = buildDisplayList([], symbols, diagnostics, { swfVersion: units.header.version });
    const state = runInNewContext(`
      ${SWFLIB_SOURCE}
      __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
      var factory = ${timelineEngineFactorySource()};
      function makeOwner(characters, symbolClasses) {
        const main = __swoof_swflib.stage.addChild(new MovieClip());
        const namespace = { __swoof: { main } };
        const engine = factory({
          characters, frames: [{ places: [] }], frameCount: 1,
          scenes: [{ name: 'Scene 1', offset: 0, numFrames: 1 }],
        }, { symbolClasses, frameRate: 30, assets: [] }, {
          global: namespace, window: namespace, runtime: __swoof_swflib, loaded: {},
        }, {});
        main._swoofHostTimeline = true;
        main._swoofTimeline = engine.timeline;
        engine.timeline.render = function () {};
        engine.timeline.enter();
        return { main, namespace, timeline: engine.timeline };
      }
      const host = makeOwner({}, []);
      const assets = makeOwner(${JSON.stringify(characters)}, [{ id: 133, name: 'UnitFixture' }]);
      host.main.addChild(assets.main);
      class UnitFixture extends MovieClip {
        constructor() {
          super();
          assets.namespace.__swoof_bindAs3SymbolInstance(this);
          this.visit = [];
          this.addFrameScript(210, function () { this.visit.push(this.currentFrame); });
        }
      }
      UnitFixture.__swoofQualifiedName = 'UnitFixture';
      const units = [host.main, host.main, assets.main].map(owner => {
        const clip = owner.addChild(new UnitFixture());
        clip.gotoAndPlay('walkCycle');
        return clip;
      });
      host.timeline.tick();
      const afterHost = units.map(clip => [clip.currentFrame, clip.visit.slice()]);
      assets.timeline.tick();
      ({ afterHost, afterChild: units.map(clip => [clip.currentFrame, clip.visit]) });
    `);
    expect(state.afterHost).toEqual([[211, [211]], [211, [211]], [210, []]]);
    expect(state.afterChild).toEqual([[211, [211]], [211, [211]], [211, [211]]]);
  });

  it('resolves scene-local numbers, qualified labels, and AVM1 scene bias distinctly', () => {
    expect(resolveTimelineFrame(2, 'Game', null, scenes, 7, 0, frames)).toBe(4);
    expect(resolveTimelineFrame('Game:start', null, null, scenes, 7, 0, frames)).toBe(3);
    expect(resolveTimelineFrame('start', 'Game', null, scenes, 7, 0, frames)).toBe(3);
    expect(resolveTimelineFrame(2, null, 3, scenes, 7, 0, frames)).toBe(4);
    expect(resolveTimelineFrame('missing', null, null, scenes, 7, 5, frames)).toBe(5);
    expect(resolveTimelineFrame(2, 'missing', null, scenes, 7, 5, frames)).toBe(5);
  });

  it('accepts an AVM1 case mismatch only when the destination is unambiguous', () => {
    const labelled = [...frames];
    labelled[0] = { label: 'Start' };
    labelled[4] = { label: 'dialogue', labels: ['dialogue', 'Talk'] };
    const seek = (label, allowCaseFallback) =>
      resolveTimelineFrame(label, null, null, scenes, 7, 5, labelled, allowCaseFallback);
    expect(seek('START', true)).toBe(5);
    expect(seek('start', true)).toBe(3);
    expect(seek('Game:START', true)).toBe(3);
    expect(seek('TALK', true)).toBe(4);
    expect(seek('TALK', false)).toBe(5);
  });

  it('supports AS2 scene-first and AS3 frame-first goto argument orders', () => {
    expect(normalizeSceneGotoArguments('Game', 2, null, scenes)).toEqual({ frame: 2, scene: 'Game', sceneBias: null });
    expect(normalizeSceneGotoArguments(2, 'Game', null, scenes)).toEqual({ frame: 2, scene: 'Game', sceneBias: null });
    expect(normalizeSceneGotoArguments('Game', 'start', null, scenes)).toEqual({ frame: 'start', scene: 'Game', sceneBias: null });
  });

  it('moves nextScene/prevScene to scene starts and holds at table edges', () => {
    expect(sceneNavigationFrame(1, 1, scenes)).toBe(3);
    expect(sceneNavigationFrame(4, -1, scenes)).toBe(0);
    expect(sceneNavigationFrame(0, -1, scenes)).toBe(0);
    expect(sceneNavigationFrame(6, 1, scenes)).toBe(3);
  });

  it('transpiles ActionGotoFrame2 scene-bias flags into a root navigation argument', () => {
    // Push integer 2, then GotoFrame2(Play=1, SceneBiasFlag=1, SceneBias=3).
    const bytecode = Uint8Array.from([0x96, 5, 0, 7, 2, 0, 0, 0, 0x9f, 3, 0, 3, 3, 0]);
    const source = transpileAvm1(bytecode, new DiagnosticsCollector());
    expect(source).toContain('this.gotoAndPlay(2, null, 3);');
  });

  it('retains decoded scene labels and offsets in the display list', () => {
    const tags = [
      { type: 'SceneAndFrameLabels', scenes: [{ name: 'Intro', offset: 0 }, { name: 'Game', offset: 3 }], labels: [{ frame: 3, name: 'start' }] },
      ...Array.from({ length: 7 }, () => ({ type: 'ShowFrame' })),
    ];
    const displayList = buildDisplayList(tags, new SymbolTable());
    expect(displayList.scenes).toEqual(scenes);
    expect(displayList.frames[3].label).toBe('start');
  });

  it('resolves earlier root FrameLabel records alongside a scene-table label', () => {
    const tags = [
      { type: 'ShowFrame' },
      { type: 'FrameLabel', name: 'ready' },
      { type: 'FrameLabel', name: 'start' },
      { type: 'ShowFrame' },
      { type: 'SceneAndFrameLabels', labels: [{ frame: 1, name: 'play' }] },
    ];
    const { frames: rootFrames, scenes: rootScenes } = buildDisplayList(tags, new SymbolTable());
    for (const name of ['ready', 'start', 'play']) {
      expect(resolveTimelineFrame(name, null, null, rootScenes, 2, 0, rootFrames)).toBe(1);
    }
  });

  it('resolves the original Knightmare Tower scene by its UTF-8 name', async () => {
    const { doc } = await parse(readFileSync('Swf/knightmare-tower.swf'));
    const tags = doc.tags.filter(raw => raw.code === TAG.DefineSceneAndFrameLabelData || raw.code === TAG.ShowFrame)
      .map(raw => decodeTag(raw, doc));
    const { frames, scenes } = buildDisplayList(tags, new SymbolTable());
    expect(scenes[0].name).toBe('Séquence 1');
    expect(resolveTimelineFrame(2, 'Séquence 1', null, scenes, frames.length, 0, frames)).toBe(1);
  });

  it('exposes typed root and nested frame labels before authored scripts read them', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/knightmare-tower.swf'));
    const raw = doc.tags.find(raw => raw.code === TAG.DefineSprite && (raw.data[0] | (raw.data[1] << 8)) === 46);
    const symbols = new SymbolTable();
    symbols.set(46, decodeTag(raw, doc, diagnostics));
    const { characters } = buildDisplayList([], symbols, diagnostics, { swfVersion: doc.header.version });
    const { timeline, main } = makeTimeline([{ label: 'intro', labels: ['intro', 'opening'] }], characters, `
      var SYMBOL_CLASSES = [{ id: 46, name: 'CreditsFixture' }];
      class CreditsFixture extends MovieClip {
        constructor() {
          super();
          bindAs3SymbolInstance(this);
          this.constructedLabels = this.currentLabels;
        }
      }
      CreditsFixture.__swoofQualifiedName = 'CreditsFixture';
      main.credits = new CreditsFixture();
      main.frameLabelType = __swoof_swflib.packages.display.FrameLabel;
    `);
    const pairs = labels => Array.from(labels, label => [label.name, label.frame]);
    const typed = labels => labels.every(label => label instanceof main.frameLabelType);
    const { credits } = main;
    expect(pairs(credits.constructedLabels)).toEqual([['rollover', 2], ['rollout', 11]]);
    expect(typed(credits.constructedLabels)).toBe(true);
    credits.gotoAndStop('rollover');
    expect(credits.currentFrameLabel).toBe('rollover');
    expect(pairs(credits.currentLabels)).toEqual([['rollover', 2], ['rollout', 11]]);
    timeline.enter();
    expect(pairs(main.currentLabels)).toEqual([['intro', 1], ['opening', 1]]);
    expect(typed(main.currentLabels)).toBe(true);
  });

  it('constructs original Strike Force Heroes settings controls before an offstage frame script', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/strike-force-heroes-1.swf'));
    const raw = doc.tags.find(tag => tag.code === TAG.DefineSprite && (tag.data[0] | (tag.data[1] << 8)) === 1132);
    const symbols = new SymbolTable();
    symbols.set(1132, decodeTag(raw, doc, diagnostics));
    const { characters } = buildDisplayList([], symbols, diagnostics, { swfVersion: doc.header.version });
    const { main, timeline } = makeTimeline([{ places: [] }], characters, `
      var SYMBOL_CLASSES = [{ id: 1132, name: 'SettingsFixture' }];
      class SettingsFixture extends MovieClip {
        constructor() {
          super();
          bindAs3SymbolInstance(this);
        }
      }
      SettingsFixture.__swoofQualifiedName = 'SettingsFixture';
      main.menu = new Sprite();
      main.settings = main.menu.addChild(new SettingsFixture());
      main.visits = [];
      main.menu.addEventListener(Event.FRAME_CONSTRUCTED, () => main.visits.push(['capture']), true);
      main.settings.addEventListener(Event.FRAME_CONSTRUCTED, function (event) {
        main.visits.push(['frameConstructed', this.currentFrame, event.target === this]);
        if (this.rd_qualH) this.rd_qualH.groupName = 'qualGroup';
      });
      main.settings.addFrameScript(39, function () {
        main.visits.push(['script', this.currentFrame, this.rd_qualH.groupName]);
      });
    `);
    timeline.enter();
    expect(main.settings.stage).toBeNull();
    main.settings.gotoAndStop(40);
    expect(main.settings.rd_qualH.parent).toBe(main.settings);
    expect(main.visits).toEqual([['frameConstructed', 40, true], ['script', 40, 'qualGroup']]);
    main.settings.gotoAndStop(40);
    timeline.tick(true);
    expect(main.visits).toHaveLength(2);
    main.addChild(main.menu);
    timeline.tick(true);
    expect(main.visits.filter(visit => visit[0] === 'frameConstructed')).toHaveLength(2);
  });

  it('seeks to the original UTF-8 frame label in Grow Tower sprite 1382', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/grow-tower.swf'));
    const raw = doc.tags.find(raw => raw.code === TAG.DefineSprite && (raw.data[0] | (raw.data[1] << 8)) === 1382);
    const symbols = new SymbolTable();
    symbols.set(1382, decodeTag(raw, doc, diagnostics));
    const { characters } = buildDisplayList([], symbols, diagnostics, { swfVersion: doc.header.version });
    expect(characters[1382].frames[45].label).toBe('ｌｖｌ２');

    const engine = generateTimelineEngine({
      characters, frames: [{ places: [{ depth: 1, characterId: 1382, name: 'tower' }] }],
    }, { frameCount: 1 });
    const context = { ctx: null, loaded: {}, requestAnimationFrame: () => 1, SWF_VERSION: doc.header.version };
    context.window = context;
    const tower = runInNewContext(`
      ${SWFLIB_SOURCE}
      ${engine}
      ${AVM1_RUNTIME_STUB}
      var __swoof_root = timeline;
      window.__swoof = { root, timeline };
      timeline.enter();
      root.tower;
    `, context);
    expect(tower.currentFrame).toBe(1);
    tower.gotoAndStop('ｌｖｌ２');
    expect(tower.currentFrame).toBe(46);
    tower.gotoAndStop(1);
    tower.gotoAndStop('ＬＶＬ２');
    expect(tower.currentFrame).toBe(46);
  });

  it('honors both authored labels when the Rubiks Cube controller positions its pieces', async () => {
    const { doc, diagnostics } = await parse(readFileSync('flasharchive/Rubiks Cube.swf'));
    const symbols = new SymbolTable();
    for (const raw of doc.tags) {
      const id = raw.data[0] | (raw.data[1] << 8);
      if (raw.code === TAG.DefineSprite && [984, 1951].includes(id)) symbols.set(id, decodeTag(raw, doc, diagnostics));
    }
    const { characters } = buildDisplayList([], symbols, diagnostics, { swfVersion: doc.header.version });
    const controller = symbols.get(1951).tags.find(raw => raw.code === TAG.DoAction);
    const actions = transpileAvm1(controller.data, diagnostics);
    const engine = generateTimelineEngine({
      characters, frames: [{ places: [{ depth: 4, characterId: 1951, name: 'qb3' }] }],
    }, { frameCount: 1 });
    const context = { ctx: null, loaded: {}, requestAnimationFrame: () => 1, SWF_VERSION: doc.header.version };
    context.window = context;
    const cube = runInNewContext(`
      ${SWFLIB_SOURCE}
      ${engine}
      ${AVM1_RUNTIME_STUB}
      var __swoof_root = timeline;
      window.__swoof = { root, timeline };
      timeline.enter();
      (function () { ${actions} }).call(root.qb3);
      root.qb3;
    `, context);
    expect([cube['59'].currentFrame, cube['49'].currentFrame, cube['23'].currentFrame]).toEqual([7, 20, 33]);
    cube['59'].gotoAndStop(200);
    cube['59'].gotoAndStop('59to11');
    expect(cube['59'].currentFrame).toBe(7);
  });

  it('keeps repeated anonymous Blocks placements and their named children independent', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/blocks.swf'));
    const symbols = new SymbolTable();
    for (const raw of doc.tags) {
      const id = raw.data[0] | (raw.data[1] << 8);
      if (raw.code === TAG.DefineSprite && [67, 11, 10, 20, 19].includes(id)) symbols.set(id, decodeTag(raw, doc, diagnostics));
    }
    const { characters } = buildDisplayList([], symbols, diagnostics);
    const engine = generateTimelineEngine({
      characters, frames: [{ places: [{ depth: 1, characterId: 67, name: 'board' }] }],
    }, { frameCount: 1 });
    const context = { ctx: null, loaded: {}, requestAnimationFrame: () => 1 };
    context.window = context;
    const board = runInNewContext(`
      ${SWFLIB_SOURCE}
      ${engine}
      var root = __swoof_swflib.stage.addChild(new MovieClip());
      root._swoofHostTimeline = true;
      window.__swoof = { root, main: root, timeline };
      timeline.enter();
      root.board;
    `, context);
    const repeated = board._children.filter(clip => clip._swoofCharacterId === 11);
    expect(repeated).toHaveLength(2);
    const [left, right] = repeated;
    expect(left.name).toBe('');
    expect(right.name).toBe('');
    expect(board.glaza).toBeUndefined();
    expect(left.glaza.parent).toBe(left);
    expect(right.glaza.parent).toBe(right);
    expect(left.glaza).not.toBe(right.glaza);
    expect(left.glaza.localToGlobal({ x: 0, y: 0 })).toMatchObject({ x: -224.975, y: 272.375 });
    expect(right.glaza.localToGlobal({ x: 0, y: 0 })).toMatchObject({ x: 26.025, y: 272.375 });

    const events = [];
    left.glaza.addEventListener('removedFromStage', () => events.push('left eyes'));
    right.glaza.addEventListener('removedFromStage', () => events.push('right eyes'));
    board.gotoAndStop(11);
    expect(events).toEqual(['left eyes']);
    expect(left.parent).toBeNull();
    expect(left.glaza.stage).toBeNull();
    expect(right.parent).toBe(board);
    expect(right.glaza.stage).toBe(board.stage);
    expect(board._children.filter(clip => clip._swoofCharacterId === 11)).toEqual([right]);
  });

  it('paints new visual-only Raze 3 sprite placements from their own first frame', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/raze-3.swf'));
    const symbols = new SymbolTable();
    for (const raw of doc.tags) {
      const id = raw.data[0] | (raw.data[1] << 8);
      if ((raw.code === TAG.DefineSprite && [1330, 1306].includes(id)) ||
          ([TAG.DefineShape, TAG.DefineShape2, TAG.DefineShape3, TAG.DefineShape4].includes(raw.code) && [1304, 1305].includes(id))) {
        symbols.set(id, decodeTag(raw, doc, diagnostics));
      }
    }
    const { characters } = buildDisplayList([], symbols, diagnostics);
    const engine = generateTimelineEngine({
      characters, frames: [{ places: [{ depth: 1, characterId: 1330, name: 'sequence' }] }],
    }, { frameCount: 1 });
    const fills = [];
    let translation;
    const ctx = new Proxy({
      canvas: { width: 800, height: 600 }, globalAlpha: 1,
      setTransform(_a, _b, _c, _d, x, y) { translation = [x, y]; },
      fill(path) { fills.push({ translation, start: path.start }); },
    }, { get: (target, key) => target[key] ?? (() => {}) });
    class Path2D {
      moveTo(x, y) { this.start ??= [x, y]; }
      lineTo() {} quadraticCurveTo() {} closePath() {}
    }
    const context = { ctx, Path2D, loaded: {}, STAGE_WIDTH: 800, STAGE_HEIGHT: 600, BACKGROUND: '#fff', requestAnimationFrame: () => 1 };
    context.window = context;
    const { sequence, timeline } = runInNewContext(`
      ${SWFLIB_SOURCE}
      ${engine}
      var root = __swoof_swflib.stage.addChild(new MovieClip());
      root._swoofHostTimeline = true;
      window.__swoof = { root, main: root, timeline };
      timeline.enter();
      ({ sequence: root.sequence, timeline });
    `, context);
    sequence.gotoAndStop(54);
    timeline.render();
    timeline.tick();
    sequence.gotoAndPlay(62);
    fills.length = 0;
    timeline.tick();

    expect(sequence.currentFrame).toBe(63);
    const firstPaintAt = (x, y) => fills.find(fill => fill.translation[0] === x && fill.translation[1] === y)?.start;
    expect(firstPaintAt(542 / 20, 97 / 20)).toEqual([1.45, 0.6]); // older depth 3 uses shape 1305
    expect(firstPaintAt(241 / 20, 156 / 20)).toEqual([-3.65, 0.65]); // fresh depth 1 uses shape 1304
    const older = sequence._swoofSpriteChildren['1330:3'];
    const fresh = sequence._swoofSpriteChildren['1330:1'];
    expect([older.currentFrame, fresh.currentFrame]).toEqual([3, 1]);
    expect(sequence.getChildIndex(fresh)).toBeLessThan(sequence.getChildIndex(older));
    timeline.tick();
    expect([older.currentFrame, fresh.currentFrame]).toEqual([4, 2]);
  });

  it('inserts a newly placed lower depth beneath the existing root children before added fires', () => {
    const { timeline, main } = makeTimeline([
      { places: [{ depth: 3, characterId: 7, name: 'upper' }] },
      { places: [{ depth: 1, characterId: 7, name: 'lower' }] },
    ], { 7: { type: 'sprite', frames: [{ places: [] }] } });
    timeline.enter();
    const overlay = main.addChild(new main.constructor());
    const added = [];
    main.addEventListener('added', event => {
      if (event.target === main.lower) added.push(main.getChildIndex(main.lower));
    });
    main.gotoAndStop(2);

    expect(main.getChildAt(0)).toBe(main.lower);
    expect(main.getChildAt(1)).toBe(main.upper);
    expect(main.getChildAt(2)).toBe(overlay);
    expect(added).toEqual([0]);
  });

  it('exposes direct unnamed root sprites to indexed access and later frame mutations', () => {
    const { timeline, main } = makeTimeline([
      { places: [
        { depth: 1, characterId: 7, name: 'first' },
        { depth: 2, characterId: 8 },
        { depth: 4, characterId: 9, name: 'last' },
      ] },
      { removes: [2], places: [{ depth: 3, characterId: 8 }] },
    ], {
      7: { type: 'sprite', frames: [{ places: [] }] },
      8: { type: 'sprite', frames: [{ places: [] }] },
      9: { type: 'sprite', frames: [{ places: [] }] },
    });
    timeline.enter();
    const overlay = main.addChild(new main.constructor());
    const { first, last } = main;
    expect([...main._children]).toEqual([first, last, overlay]);
    const additions = [];
    main.addEventListener('added', event => additions.push(event.target));

    expect(main.getChildIndex(last)).toBe(2);
    const indexed = main.getChildAt(1);
    expect(indexed?._swoofCharacterId).toBe(8);
    expect(main.numChildren).toBe(4);
    expect([...main._children]).toEqual([first, indexed, last, overlay]);
    expect(additions).toEqual([]);
    expect(main.removeChildAt(1)).toBe(indexed);

    main.gotoAndStop(2);
    const replacement = main.getChildAt(1);
    expect(indexed.parent).toBeNull();
    expect(replacement?._swoofCharacterId).toBe(8);
    expect(replacement).not.toBe(indexed);
    expect([...main._children]).toEqual([first, replacement, last, overlay]);
    expect(additions).toEqual([replacement]);
  });

  it.each(['setChildIndex', 'swapChildrenAt', 'swapChildren'])('uses the authored indices for %s before any indexed read', method => {
    const { timeline, main } = makeTimeline([{ places: [
      { depth: 1, characterId: 7, name: 'first' },
      { depth: 2, characterId: 8 },
      { depth: 3, characterId: 7, name: 'third' },
    ] }], {
      7: { type: 'sprite', frames: [{ places: [] }] },
      8: { type: 'sprite', frames: [{ places: [] }] },
    });
    timeline.enter();
    const { first, third } = main;
    expect([...main._children]).toEqual([first, third]);
    const added = [];
    main.addEventListener('added', event => added.push(event.target));

    if (method === 'setChildIndex') {
      main.setChildIndex(first, 2);
      expect(main.getChildAt(0)._swoofCharacterId).toBe(8);
      expect([main.getChildAt(1), main.getChildAt(2)]).toEqual([third, first]);
    } else {
      if (method === 'swapChildrenAt') main.swapChildrenAt(0, 2);
      else main.swapChildren(first, third);
      expect(main.getChildAt(1)._swoofCharacterId).toBe(8);
      expect([main.getChildAt(0), main.getChildAt(2)]).toEqual([third, first]);
    }
    expect(added).toEqual([]);
  });

  it('inserts specified indices among unnamed authored sprites before added fires', () => {
    const { timeline, main } = makeTimeline([{ places: [
      { depth: 1, characterId: 7, name: 'first' },
      { depth: 2, characterId: 8 },
      { depth: 3, characterId: 7, name: 'third' },
    ] }], {
      7: { type: 'sprite', frames: [{ places: [] }] },
      8: { type: 'sprite', frames: [{ places: [] }] },
    });
    timeline.enter();
    const { first, third } = main;
    expect([...main._children]).toEqual([first, third]);
    const inserted = new main.constructor();
    const added = [];
    main.addEventListener('added', event => added.push([event.target, main.getChildIndex(event.target)]));

    expect(main.addChildAt(inserted, 2)).toBe(inserted);
    expect(main.getChildAt(1)._swoofCharacterId).toBe(8);
    expect([main.getChildAt(0), main.getChildAt(2), main.getChildAt(3)]).toEqual([first, inserted, third]);
    expect(added).toEqual([[inserted, 2]]);
    expect(main.addChildAt(first, 3)).toBe(first);
    expect(main.getChildAt(3)).toBe(first);
    expect(added).toEqual([[inserted, 2]]);
  });

  it('keeps repeated root placements separate and rebinds their alias on removal', () => {
    const { timeline, main } = makeTimeline([
      { places: [
        { depth: 4, characterId: 7, name: 'errtxt', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 640, ty: 1100 } },
        { depth: 162, characterId: 8, name: 'errtxt', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 640, ty: 3520 } },
      ] },
      { places: [], removes: [162] },
      { places: [], removes: [4] },
    ], {
      7: { type: 'sprite', frames: [{ places: [] }] },
      8: { type: 'sprite', frames: [{ places: [] }] },
    });
    timeline.enter();

    const children = [main.getChildAt(0), main.getChildAt(1)];
    expect(children.map(child => [child?.name, child?._swoofCharacterId, child?.y]))
      .toEqual([['errtxt', 7, 55], ['errtxt', 8, 176]]);
    expect(main.getChildByName('errtxt')).toBe(children[0]);
    expect(main.errtxt).toBe(children[1]);

    const frameAliases = [];
    main.addFrameScript(1, function () { frameAliases.push(this.errtxt); });
    main.addFrameScript(2, function () { frameAliases.push(this.errtxt); });
    main.gotoAndStop(2);
    expect(children[1].parent).toBeNull();
    expect(main.getChildAt(0)).toBe(children[0]);
    expect(main.errtxt).toBe(children[0]);
    main.gotoAndStop(3);
    expect(children[0].parent).toBeNull();
    expect(main.errtxt).toBeNull();
    expect(frameAliases).toEqual([children[0], null]);
  });

  it('rebinds retained gun-menu children after the original higher copies are removed', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/strike-force-heroes-2.swf'));
    const symbols = new SymbolTable();
    for (const raw of doc.tags) {
      const id = raw.data[0] | (raw.data[1] << 8);
      if (raw.code === TAG.DefineSprite && [491, 1577].includes(id)) symbols.set(id, decodeTag(raw, doc, diagnostics));
    }
    const { characters } = buildDisplayList([], symbols, diagnostics, { swfVersion: doc.header.version });
    const { timeline, main } = makeTimeline([{ places: [{ depth: 1, characterId: 1577, name: 'guns' }] }], characters);
    timeline.enter();
    const { guns } = main;
    guns.gotoAndStop(34);
    const side = guns.getChildByName('side');
    const top = guns.getChildByName('top');
    expect([side?._swoofDepth, guns.side?._swoofDepth, top?._swoofDepth, guns.top?._swoofDepth])
      .toEqual([39, 69, 30, 60]);
    const aliasesOnFrame42 = [];
    guns.addFrameScript(41, function () { aliasesOnFrame42.push(this.side, this.top); });
    guns.gotoAndStop(42);
    expect([guns.side, guns.top].map(child => child?._swoofDepth)).toEqual([39, 30]);
    expect(guns.side).toBe(side);
    expect(guns.top).toBe(top);
    expect(aliasesOnFrame42).toEqual([side, top]);
  });

  it('emits distinct scene navigation and ordinary frame resolution into valid engine code', () => {
    const engine = generateTimelineEngine({ frames, characters: {}, scenes }, {
      frameRate: 24, frameCount: 7, stageW: 320, stageH: 240, backgroundColor: '#000',
    });
    expect(engine).toContain('resolveTimelineFrameOperand(f, sceneName, sceneBias');
    expect(engine).toContain('sceneNavigationFrame(timeline.frame, delta, SCENES)');
    expect(engine).toContain('timeline.gotoAndStop(sceneNavigationFrame(timeline.frame, delta, SCENES) + 1)');
    expect(engine).toContain('landRootFrame(resolveFrame(f, scene, sceneBias), playing, false)');
    expect(() => acorn.parse(engine, { ecmaVersion: 2020 })).not.toThrow();
  });

  it('finishes a root frame script before running the last requested destination', () => {
    const { main, timeline } = makeTimeline();
    const visits = [];
    main.addFrameScript(0, function () {
      this.gotoAndPlay(2);
      this.gotoAndPlay('start', 'Game');
      visits.push(['after goto', this.currentFrame, this.currentScene.name]);
    }, 1, () => visits.push(['overridden destination']), 3, function () {
      visits.push(['destination', this.currentFrame, this.currentScene.name]);
      this.stop();
    });
    timeline.enter();
    timeline.tick();
    expect(visits).toEqual([['after goto', 1, 'Intro'], ['destination', 1, 'Game']]);
    expect(timeline.frame).toBe(3);
    expect(timeline.playing).toBe(false);
    expect(main._playing).toBe(false);
  });

  it('applies play or stop issued after a queued root goto at its destination', () => {
    const { main, timeline } = makeTimeline();
    const visits = [];
    main.addFrameScript(0, function () {
      this.gotoAndStop(2);
      this.play();
    }, 1, function () {
      visits.push(timeline.playing);
    }, 2, function () {
      this.gotoAndPlay('start', 'Game');
      this.stop();
    }, 3, function () {
      visits.push(timeline.playing);
    });

    timeline.enter();
    expect(timeline.frame).toBe(1);
    expect(timeline.playing).toBe(true);
    timeline.tick();
    expect(timeline.frame).toBe(3);
    expect(timeline.playing).toBe(false);
    expect(visits).toEqual([true, false]);
  });

  it('routes AS3 frame stepping and same-frame stops through the root playhead', () => {
    const { main, timeline } = makeTimeline();
    const visits = [];
    main.addFrameScript(3, () => visits.push('start'), 4, () => visits.push('step'));
    timeline.enter();
    main.nextScene();
    main.gotoAndStop(1);
    main.nextFrame();
    expect(main.currentFrame).toBe(2);
    expect(timeline.frame).toBe(4);
    main.prevFrame();
    expect(timeline.frame).toBe(3);
    expect(visits).toEqual(['start', 'step', 'start']);
  });

  it('runs newly registered frame-zero sprite actions after placements are primed', () => {
    const sprite = { type: 'sprite', frames: [{}] };
    const firstFrame = { places: [{ depth: 1, characterId: 7 }] };
    const { timeline, SPRITE_FRAME_SCRIPTS } = makeTimeline([firstFrame, ...frames.slice(1)], { 7: sprite });
    let boots = 0;
    SPRITE_FRAME_SCRIPTS[7] = [[() => { boots++; }]];
    timeline.enter();
    timeline.tick();
    expect(boots).toBe(1);
  });

  it('binds linked sprites before their constructor code and exposes later authored children', () => {
    const rootFrame = { places: [{
      depth: 1, characterId: 7, name: 'preloader',
      matrix: { a: 0.5, b: 0, c: 0, d: -0.5, tx: 20, ty: 40 },
    }] };
    const characters = {
      7: { type: 'sprite', frames: [
        { places: [{ depth: 1, characterId: 8, name: 'mask' }] },
        { label: 'finish', places: [{ depth: 2, characterId: 8, name: 'start' }] },
      ] },
      8: { type: 'sprite', frames: [{}] },
    };
    const { main, timeline } = makeTimeline([rootFrame, ...frames.slice(1)], characters, `
      var SYMBOL_CLASSES = [{ id: 7, name: 'FixturePreloader' }];
      class FixturePreloader extends MovieClip {
        constructor() {
          super();
          bindAs3SymbolInstance(this);
          this.constructedWithStage = !!this.stage;
          this.constructedWithMask = !!this.getChildByName('mask');
          this.addFrameScript(1, function () {
            this.enteredFinishWithStart = !!this.getChildByName('start');
          });
          super.stop();
        }
      }
      FixturePreloader.__swoofQualifiedName = 'FixturePreloader';
      function resolveLinkedClass(name) {
        if (name === 'FixturePreloader') return FixturePreloader;
      }
    `);
    timeline.enter();
    const preloader = main.getChildByName('preloader');
    expect(preloader.constructedWithStage).toBe(true);
    expect(preloader.constructedWithMask).toBe(true);
    expect([preloader.scaleX, preloader.scaleY]).toEqual([0.5, 0.5]);
    expect(preloader.transform.matrix.d).toBe(-0.5);
    timeline.tick();
    expect(preloader.currentFrame).toBe(1);
    preloader.nextFrame();
    expect(preloader.currentFrameLabel).toBe('finish');
    expect(preloader.enteredFinishWithStart).toBe(true);
  });

  it('supplies timeline names to AS3 constructors and preserves scripted names across moves', () => {
    const move = { depth: 1, move: true, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 40, ty: 0 } };
    const replacementName = { depth: 1, move: true, name: 'renamed' };
    const { main, timeline } = makeTimeline([
      { places: [{ depth: 1, characterId: 8, name: 'outer_node' }, { depth: 2, characterId: 7, name: 'holder' }] },
      { places: [move] },
      { places: [replacementName] },
      { removes: [1] },
    ], {
      7: { type: 'sprite', frames: [
        { places: [{ depth: 1, characterId: 8, name: 'inner_node' }] },
        { places: [move] },
        { places: [replacementName] },
        { removes: [1] },
      ] },
      8: { type: 'sprite', frames: [{}] },
    }, `
      var SYMBOL_CLASSES = [{ id: 8, name: 'FixtureNode' }];
      class FixtureNode extends MovieClip {
        constructor() {
          super();
          bindAs3SymbolInstance(this);
          this.nameAtConstruction = this.name;
          if (this.name) this.name = 'scripted_' + this.name;
        }
      }
      FixtureNode.__swoofQualifiedName = 'FixtureNode';
      function resolveLinkedClass() { return FixtureNode; }
      main.standalone = new FixtureNode();
    `);

    timeline.enter();
    const { outer_node: outer, holder } = main;
    const inner = holder.inner_node;
    expect([outer.nameAtConstruction, inner.nameAtConstruction]).toEqual(['outer_node', 'inner_node']);
    expect([outer.name, inner.name]).toEqual(['scripted_outer_node', 'scripted_inner_node']);
    expect(main.standalone.nameAtConstruction).toBe('');

    outer.name = 'later_outer';
    inner.name = 'later_inner';
    const seek = frame => {
      timeline.gotoAndStop(frame);
      holder.gotoAndStop(frame);
    };
    seek(2);
    expect([outer.name, inner.name]).toEqual(['later_outer', 'later_inner']);
    expect([outer.x, inner.x]).toEqual([2, 2]);
    seek(3);
    expect([main.renamed, holder.renamed]).toEqual([outer, inner]);
    expect([main.outer_node, holder.inner_node]).toEqual([null, null]);
    outer.name = 'retired_outer';
    inner.name = 'retired_inner';
    seek(4);
    expect([main.renamed, holder.renamed]).toEqual([null, null]);
    expect([outer.parent, inner.parent]).toEqual([null, null]);
  });

  it('binds the nearest AS3 symbol across an unlinked subclass constructor chain', () => {
    const spriteWithChild = name => ({
      type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 10, name }] }],
    });
    const { main } = makeTimeline([{}], {
      7: spriteWithChild('baseChild'),
      8: spriteWithChild('nearestChild'),
      9: spriteWithChild('explicitChild'),
      10: { type: 'sprite', frames: [{}] },
    }, `
      var SYMBOL_CLASSES = [
        { id: 7, name: 'FixtureBase' },
        { id: 8, name: 'FixtureMiddle' },
        { id: 9, name: 'FixtureExplicit' },
      ];
      class FixtureBase extends MovieClip {
        constructor() {
          super();
          bindAs3SymbolInstance(this);
          this.visits = [['base', this.getChildAt(0)]];
        }
      }
      class FixtureMiddle extends FixtureBase {
        constructor() {
          super();
          bindAs3SymbolInstance(this);
          this.visits.push(['middle', this.getChildAt(0)]);
        }
      }
      class FixtureLeaf extends FixtureMiddle {
        constructor() {
          super();
          bindAs3SymbolInstance(this);
          this.visits.push(['leaf', this.getChildAt(0)]);
        }
      }
      class FixtureExplicit extends FixtureLeaf {
        constructor() {
          super();
          bindAs3SymbolInstance(this);
          this.visits.push(['explicit', this.getChildAt(0)]);
        }
      }
      for (const type of [FixtureBase, FixtureMiddle, FixtureLeaf, FixtureExplicit]) {
        type.__swoofQualifiedName = type.name;
      }
      main.inherited = new FixtureLeaf();
      main.explicit = new FixtureExplicit();
    `);
    const { inherited, explicit } = main;
    expect(inherited.constructor.name).toBe('FixtureLeaf');
    expect(inherited._swoofCharacterId).toBe(8);
    expect(inherited.numChildren).toBe(1);
    expect(inherited.visits).toEqual(['base', 'middle', 'leaf'].map(name => [name, inherited.nearestChild]));
    expect(explicit.constructor.name).toBe('FixtureExplicit');
    expect(explicit._swoofCharacterId).toBe(9);
    expect(explicit.numChildren).toBe(1);
    expect(explicit.visits).toEqual(['base', 'middle', 'leaf', 'explicit'].map(name => [name, explicit.explicitChild]));
  });

  it('reports the transformed dimensions of the Strike Force Heroes 3 arena box', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/strike-force-heroes-3.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const boxPlace = symbolTable.get(3128).tags
      .map(tag => decodeTag(tag, diagnostics))
      .find(tag => tag?.name === 'box');
    expect(boxPlace.characterId).toBe(2038);
    const selected = new SymbolTable();
    for (const id of [26, 2038]) selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics);
    const wall = 3128;
    characters[wall] = { type: 'sprite', frames: [{ places: [boxPlace] }] };
    const { main, timeline } = makeTimeline([
      { places: [{ depth: 1, characterId: wall, name: 'wallMC' }] },
    ], characters, `
      main.collisionBitmap = function () {
        return new BitmapData(this.wallMC.box.width, this.wallMC.box.height, true, 0);
      };
      main.programmatic = new MovieClip();
      main.programmatic.width = 50;
      main.programmatic.height = 60;
    `);
    timeline.enter();
    const { wallMC, programmatic } = main;
    const box = wallMC.box;
    const bounds = box.getBounds(wallMC);
    expect([box.width, box.height]).toEqual([bounds.width, bounds.height]);
    const bitmap = main.collisionBitmap();
    expect([bitmap.width, bitmap.height]).toEqual([2872, 1148]);

    box.width = 200;
    box.height = 50;
    expect(box.getBounds(wallMC).width).toBeCloseTo(200);
    expect(box.getBounds(wallMC).height).toBeCloseTo(50);
    expect([programmatic.width, programmatic.height, programmatic.scaleX, programmatic.scaleY]).toEqual([50, 60, 1, 1]);
  });

  it('reconciles named children on sprite seeks and starts each linked instance at frame one', () => {
    const button = { depth: 1, characterId: 8, name: 'playButton' };
    const characters = {
      7: { type: 'sprite', frames: [
        { places: [button] },
        { places: [{ depth: 1, move: true, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 400, ty: 0 } }] },
        { removes: [1] },
        { places: [button] },
      ] },
      8: { type: 'sprite', frames: [{}] },
    };
    const { main, timeline } = makeTimeline([
      { places: [{ depth: 1, characterId: 7, name: 'first' }] },
      { places: [{ depth: 2, characterId: 7, name: 'second' }] },
      ...frames.slice(2),
    ], characters, `
      var SYMBOL_CLASSES = [{ id: 7, name: 'FixtureMenu' }];
      class FixtureMenu extends MovieClip {
        constructor() {
          super();
          this.playButton = null;
          bindAs3SymbolInstance(this);
          this.addFrameScript(1, function () { this.frameTwoButton = this.playButton; });
        }
      }
      FixtureMenu.__swoofQualifiedName = 'FixtureMenu';
      function resolveLinkedClass() { return FixtureMenu; }
    `);
    timeline.enter();
    const first = main.first;
    const initial = first.playButton;
    first.gotoAndStop(2);
    expect(first.frameTwoButton).toBe(initial);
    expect(first.playButton.x).toBe(20);

    main.gotoAndStop(2);
    const second = main.second;
    expect(second.currentFrame).toBe(1);
    expect(second.playButton).not.toBe(initial);
    expect(second.playButton.x).toBe(0);
    expect(first.currentFrame).toBe(2);
    timeline.tick();
    expect(second.currentFrame).toBe(2);
    expect(second.frameTwoButton).toBe(second.playButton);

    first.gotoAndStop(4); // The timeline removed and recreated the same character and name.
    expect(first.playButton).not.toBe(initial);
    expect(initial.parent).toBeNull();
    first.gotoAndStop(3);
    expect(first.playButton).toBeNull();
    first.gotoAndStop(2); // The button must be reconstructed even though frame two is move-only.
    expect(first.frameTwoButton).toBe(first.playButton);
    expect(first.playButton.x).toBe(20);
    expect(second.playButton.parent).toBe(second);
  });

  it('constructs and runs a linked sprite’s seek destination while the sprite is off stage', () => {
    const characters = {
      7: { type: 'sprite', frames: [
        { label: 'intro', places: [{ depth: 1, characterId: 8, name: 'introClip' }] },
        { label: 'local', removes: [1], places: [{ depth: 1, characterId: 8, name: 'localPanel' }] },
      ] },
      8: { type: 'sprite', frames: [{}] },
    };
    const { main, timeline } = makeTimeline([{}], characters, `
      var SYMBOL_CLASSES = [{ id: 7, name: 'FixturePanel' }];
      class FixturePanel extends MovieClip {
        constructor() {
          super();
          this.localPanel = null;
          bindAs3SymbolInstance(this);
          this.addFrameScript(1, function () {
            this.enteredPanel = this.localPanel;
            this.entries = (this.entries || 0) + 1;
          });
        }
      }
      FixturePanel.__swoofQualifiedName = 'FixturePanel';
      var holder = main.testHolder = new Sprite();
      holder.addChild(new FixturePanel());
    `);
    const holder = main.testHolder;
    const clip = holder.getChildAt(0);
    const intro = clip.introClip;
    clip.gotoAndStop('local');
    const panel = clip.localPanel;
    expect(clip.stage).toBeNull();
    expect(clip.currentFrameLabel).toBe('local');
    expect(panel?.parent).toBe(clip);
    expect(clip.getChildByName('localPanel')).toBe(panel);
    expect(intro.parent).toBeNull();
    expect(clip.enteredPanel).toBe(panel);
    expect(clip.entries).toBe(1);
    clip.gotoAndStop('local');
    expect(clip.entries).toBe(1);

    main.addChild(holder);
    timeline.enter();
    timeline.tick();
    expect(clip.enteredPanel).toBe(panel);
    expect(clip.entries).toBe(1);

    main.removeChild(holder);
    clip.gotoAndStop('intro');
    expect(clip.localPanel).toBeNull();
    clip.gotoAndStop('local');
    expect(clip.localPanel?.parent).toBe(clip);
    expect(clip.localPanel).not.toBe(panel);
    expect(clip.enteredPanel).toBe(clip.localPanel);
    expect(clip.entries).toBe(2);
    main.addChild(holder);
    timeline.tick();
    expect(clip.enteredPanel).toBe(clip.localPanel);
    expect(clip.entries).toBe(2);
  });

  it('rebinds AS3 root and nested names without detaching the placed objects', () => {
    const child = { depth: 1, characterId: 8, name: 'original' };
    const rename = { depth: 1, move: true, name: 'renamed' };
    const clear = { depth: 1, move: true, name: '' };
    const { main, timeline } = makeTimeline([
      { places: [child, { depth: 2, characterId: 7, name: 'holder' }] },
      { places: [rename] },
      { places: [clear] },
    ], {
      7: { type: 'sprite', frames: [{ places: [child] }, { places: [rename] }, { places: [clear] }] },
      8: { type: 'sprite', frames: [{}] },
    });
    timeline.enter();
    const { holder, original: outer } = main;
    const inner = holder.original;

    timeline.gotoAndStop(2);
    holder.gotoAndStop(2);
    expect(main.renamed).toBe(outer);
    expect(holder.renamed).toBe(inner);
    expect(main.getChildByName('renamed')).toBe(outer);
    expect(holder.getChildByName('renamed')).toBe(inner);
    expect([main.original, holder.original]).toEqual([null, null]);

    timeline.gotoAndStop(3);
    holder.gotoAndStop(3);
    expect([outer.name, inner.name]).toEqual(['', '']);
    expect([main.renamed, holder.renamed]).toEqual([null, null]);
    expect(outer.parent).toBe(main);
    expect(inner.parent).toBe(holder);
  });

  it('exposes the authored visual bounds and hit state of a named AS3 timeline button', () => {
    const matrix = (x, y) => ({ a: 1, b: 0, c: 0, d: 1, tx: x * 20, ty: y * 20 });
    const { main, timeline } = makeTimeline([
      { places: [{ depth: 1, characterId: 2, name: 'button', matrix: matrix(5, 4) }] },
    ], {
      1: { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 }, draws: [{
        fill: { type: 'solid' },
        path: [['M', 0, 0], ['L', 10, 0], ['L', 0, 10], ['Z']],
      }] },
      2: { type: 'button', buttonStates: { up: [{ characterId: 1, matrix: matrix(0, 0) }] },
        buttonHitStates: [{ characterId: 1, matrix: matrix(40, 0) }] },
    });
    timeline.enter();
    const { button } = main;
    const bounds = button.getBounds(main);
    expect([bounds.x, bounds.y, bounds.width, bounds.height]).toEqual([5, 4, 10, 10]);
    expect(button.hitTestPoint(46, 5)).toBe(true);
    expect(button.hitTestPoint(46, 5, true)).toBe(true);
    expect(button.hitTestPoint(54, 13)).toBe(true);
    expect(button.hitTestPoint(54, 13, true)).toBe(false);
    expect(button.hitTestPoint(7, 5)).toBe(false);
  });

  it.each(['AS3', 'AVM1'])('hides and reveals root and nested %s placements without replacing them', mode => {
    const show = { type: 'ShowFrame' };
    const place = (depth, characterId, name, visible) => ({ type: 'PlaceObject3', depth, characterId, name, visible });
    const move = visible => ({ type: 'PlaceObject3', depth: 1, move: true, visible });
    const visibilityFrames = (name, siblings = []) => buildFramesFromTags([
      place(1, 8, name), ...siblings, show,
      move(false), show,
      move(), show,
      move(true), show,
    ]);
    const characters = {
      7: { type: 'sprite', frames: visibilityFrames('inner') },
      8: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 9 }] }, {}] },
      9: { type: 'shape', draws: [{ fill: { type: 'solid' },
        path: [['M', 0, 0], ['L', 20, 0], ['L', 20, 20], ['L', 0, 20], ['Z']] }] },
    };
    const fixtureFrames = visibilityFrames('outer', [
      place(2, 7, 'holder'), place(3, 8, 'initiallyHidden', false), place(4, 9, undefined, false),
    ]);
    const avm1 = mode === 'AVM1';
    const fixtureScript = avm1 ? `
      var __swoof_root = timeline;
      ${AVM1_RUNTIME_STUB}
      main = root;
      window.__swoof = { root, timeline };
    ` : '';
    const { main, timeline, displayList, instanceDrawState } = makeTimeline(fixtureFrames, characters, fixtureScript);
    timeline.enter();
    const { outer, holder, initiallyHidden } = main;
    const inner = holder.inner;
    expect(initiallyHidden?.parent === main).toBe(true);
    expect(initiallyHidden.visible).toBe(false);
    expect(instanceDrawState(displayList[4]).visible).toBe(false);
    outer.gotoAndStop(2);
    inner.gotoAndStop(2);
    outer.scriptState = inner.scriptState = 42;
    const removed = [];
    for (const clip of [outer, inner]) {
      if (avm1) clip.onUnload = () => removed.push(clip);
      else clip.addEventListener('removed', () => removed.push(clip));
    }
    const seek = frame => {
      timeline.gotoAndStop(frame);
      holder.gotoAndStop(frame);
    };
    const nestedHit = () => hitTestButtonGeometry(characters, 7, null, 4, 4, null, 0, holder);

    seek(2);
    expect(main.outer).toBe(outer);
    expect(holder.inner).toBe(inner);
    expect([outer.visible, inner.visible]).toEqual([false, false]);
    expect(instanceDrawState(displayList[1]).visible).toBe(false);
    expect(nestedHit()).toBe(false);

    outer.visible = inner.visible = true;
    seek(3);
    expect(instanceDrawState(displayList[1]).visible).toBe(true);
    expect(nestedHit()).toBe(true);
    outer.visible = inner.visible = false;
    seek(4);
    expect([outer.visible, inner.visible]).toEqual([true, true]);
    expect([outer.scriptState, inner.scriptState]).toEqual([42, 42]);
    expect([outer.currentFrame, inner.currentFrame]).toEqual([2, 2]);
    timeline.tick();
    expect(removed).toEqual([]);
  });

  it('stops an alternating frame-script redirect cycle without recursive stack growth', () => {
    const { timeline, main } = makeTimeline();
    let visits = 0;
    main.addFrameScript(0, function () { visits++; this.gotoAndPlay(2); },
      1, function () { visits++; this.gotoAndPlay(1); });
    timeline.enter();
    expect(visits).toBe(100);
    expect(timeline.playing).toBe(false);
  });

  it('handles real root timelines without an explicit scene table as one scene', async () => {
    const bytes = new Uint8Array(readFileSync('Swf/bubble-tanks-2.swf'));
    const { doc } = await parse(bytes);
    const { tags, symbolTable } = decode(doc);
    const displayList = buildDisplayList(tags, symbolTable);
    expect(displayList.scenes).toHaveLength(1);
    expect(sceneNavigationFrame(displayList.frames.length - 1, 1, displayList.scenes)).toBe(0);
  });
});
