import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { hitTestAvm1ClipGeometry } from '../transpiler/avm1/avm1-transpiler.js';
import { buildFramesFromTags } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine, timelineEngineFactorySource, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';
import { AVM1_RUNTIME_BOOTSTRAP, AVM1_RUNTIME_FACTORY_SOURCE } from '../runtime/avm1-runtime.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function createRuntime() {
  const displayList = Object.create(null);
  const create = new Function('displayList', 'EXPORT_ASSETS', 'CHARACTERS',
    `${AVM1_RUNTIME_STUB}\nreturn { root, displayList };`);
  return create(displayList, [{ id: 7, name: 'linked.Symbol' }], {
    7: { type: 'sprite', frames: [{}], bounds: { w: 100, h: 80 } },
  });
}

function createDrawingBundle(ctx, loaded = {}, authored = { frames: [{ places: [] }], characters: {} }) {
  const engine = generateTimelineEngine({ frames: authored.frames, characters: {
    7: { type: 'sprite', frames: [{}], bounds: { w: 100, h: 80 } },
    ...authored.characters,
  } }, { frameCount: 1 });
  return new Function('ctx', 'loaded', 'EXPORT_ASSETS', 'window',
    `var BACKGROUND = '#fff', STAGE_WIDTH = 100, STAGE_HEIGHT = 100;\n${AVM1_RUNTIME_STUB}\n${engine}\nreturn { root, timeline, displayList, ensureNamedClip: _ensureNamedClip };`)(
    ctx, loaded, [{ id: 7, name: 'linked.Symbol' }], { __swoof: {} });
}

function drawingContext() {
  const fills = [], strokes = [];
  const ctx = {
    globalAlpha: 1, imageSmoothingEnabled: true, fillStyle: null,
    save() {}, restore() {}, setTransform(...transform) { this.transform = transform; }, fillRect() {}, fillText() {},
    fill(path) { fills.push({ fillStyle: this.fillStyle, path, transform: this.transform }); },
    stroke(path) {
      strokes.push({
        strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, path, transform: this.transform,
        lineCap: this.lineCap, lineJoin: this.lineJoin, miterLimit: this.miterLimit,
      });
    },
    createLinearGradient(...coordinates) {
      return { coordinates, stops: [], addColorStop(position, color) { this.stops.push({ position, color }); } };
    },
    createRadialGradient(...coordinates) {
      return { coordinates, stops: [], addColorStop(position, color) { this.stops.push({ position, color }); } };
    },
    createPattern(image, repeat) {
      return { image, repeat, transform: null, setTransform(matrix) { this.transform = matrix.values; } };
    },
  };
  return { ctx, fills, strokes };
}

describe('AVM1 attachMovie', () => {
  it('inherits movie clip prototype mixins without overwriting authored accessor storage', () => {
    const { root, factoryCalls, provider } = runInNewContext(`
      ${AVM1_RUNTIME_STUB}
      var factoryCalls = [];
      Avm1MovieClip.prototype.createClassObject = function (klass) { factoryCalls.push([this.name, klass]); };
      var created = root.createEmptyMovieClip('created', 1);
      root.createClassObject('Menu');
      created.createClassObject('Menu');
      var provider = { entries: ['File'] };
      created.__dataProvider = ['row'];
      created.addProperty('dataProvider',
        function () { return this.menuDataProvider; },
        function (value) { this.menuDataProvider = value; });
      created.dataProvider = provider;
      ({ root, factoryCalls, provider });
    `);
    expect(factoryCalls).toEqual([['root', 'Menu'], ['created', 'Menu']]);
    expect(root.created.dataProvider).toBe(provider);
    expect(root.created.__dataProvider).toEqual(['row']);
  });

  it('dispatches authored unload and script-defined descendant unloads after display-list removal', () => {
    const operands = [0, ...Buffer.from('unloaded'), 0, 5, 1];
    const bytecode = [0x96, operands.length, 0, ...operands, 0x1d, 0];
    const placement = decodeTag({ code: TAG.PlaceObject2, data: Uint8Array.from([
      0xa2, 1, 0, 7, 0, ...Buffer.from('placed\0'),
      0, 0, 4, 0, 0, 0, 4, 0, 0, 0, bytecode.length, 0, 0, 0, ...bytecode, 0, 0, 0, 0,
    ]) }, { header: { version: 6 } });
    const remove = decodeTag({ code: TAG.RemoveObject2, data: Uint8Array.of(1, 0) });
    const showFrame = { type: 'ShowFrame' };
    const tags = [placement, showFrame, remove, showFrame];
    const { fullJs } = transpileActionScript(tags, undefined, { swfVersion: 6 });
    const engine = generateTimelineEngine({
      frames: buildFramesFromTags(tags),
      characters: { 7: { type: 'sprite', frames: [{}] } },
    }, { frameCount: 2 });

    const { root, timeline, placed, descendant, calls } = runInNewContext(`
      var BACKGROUND = '#fff', STAGE_WIDTH = 100, STAGE_HEIGHT = 100, FRAME_RATE = 24;
      var ctx = null, loaded = {};
      ${engine}
      var __swoof_root = timeline;
      ${fullJs}
      timeline.enter();
      var placed = root.placed;
      var descendant = placed.createEmptyMovieClip('descendant', 3), calls = [];
      descendant.onUnload = function () {
        calls.push([this === descendant, root.placed, this.parent]);
        root.createEmptyMovieClip('createdOnUnload', 1);
      };
      ({ root, timeline, placed, descendant, calls });
    `, { window: {}, requestAnimationFrame: () => 1 });

    expect(typeof placed.onUnload).toBe('function');
    expect(placed.unloaded).toBeUndefined();
    timeline.gotoAndStop(2);
    expect(root.placed).toBeUndefined();
    expect(descendant.parent).toBeNull();
    timeline.tick();
    expect(placed.unloaded).toBe(true);
    expect(calls).toEqual([[true, undefined, null]]);
    expect(root.getInstanceAtDepth(1)).toBe(root.createdOnUnload);
    timeline.tick();
    expect(calls).toHaveLength(1);
  });

  it('paints an attached bitmap as a live unnamed leaf at its nested depth', () => {
    const { ctx, fills } = drawingContext();
    const images = [];
    ctx.drawImage = function (image) {
      images.push([image, this.transform.map(value => value || 0), this.imageSmoothingEnabled, fills.length]);
    };
    const engine = generateTimelineEngine({ frames: [{ places: [] }], characters: {} }, { frameCount: 1 });
    const { bitmap, render, snapshot, replace, detach } = runInNewContext(`
      var BACKGROUND = '#fff', STAGE_WIDTH = 100, STAGE_HEIGHT = 100, loaded = {};
      ${SWFLIB_SOURCE}
      ${AVM1_RUNTIME_STUB}
      ${engine}
      const bitmap = new globals.flash.display.BitmapData(10, 6);
      const parent = root.createEmptyMovieClip('owner', 4);
      parent.x = 12.25;
      parent.y = 20.5;
      function paint(clip) { clip.beginFill(0x123456); clip.drawRect(0, 0, 3, 3); clip.endFill(); }
      paint(parent);
      const lower = parent.createEmptyMovieClip('lower', 0);
      paint(lower);
      const old = parent.createEmptyMovieClip('old', 1);
      const higher = parent.createEmptyMovieClip('higher', 2);
      paint(higher);
      parent.attachBitmap(bitmap, 1, 'always', true);
      ({
        bitmap, render: () => timeline.render(),
        snapshot: [
          parent.getInstanceAtDepth(1), parent.old, old._swoofDetached, parent.getNextHighestDepth(),
          parent.hitTest(19, 25, true), parent.hitTest(19, 25, false),
        ],
        replace: () => parent.createEmptyMovieClip('replacement', 1),
        detach: () => parent.removeMovieClip(),
      });
    `, {
      ctx, window: { __swoof: {} }, Path2D: class { moveTo() {} lineTo() {} closePath() {} },
      document: {
        createElement() {
          return { getContext() { return this.width === 100 ? null : { drawImage() {} }; } };
        },
        getElementById: () => null,
      },
    });
    expect(snapshot).toEqual([undefined, undefined, true, 3, true, true]);
    render();
    expect(fills).toHaveLength(3);
    expect(images).toEqual([[bitmap._canvas, [1, 0, 0, 1, 12, 21], true, 2]]);
    bitmap.lock();
    render();
    expect(images.at(-1)[0]).toBe(bitmap._lockedDisplayImage);
    bitmap.unlock();
    render();
    expect(images.at(-1)[0]).toBe(bitmap._canvas);
    replace();
    render();
    expect(images).toHaveLength(3);
    detach();
    const fillCount = fills.length;
    render();
    expect(fills).toHaveLength(fillCount);
  });

  it('runs registered constructors and inherited onLoad once per authored placement after siblings exist', () => {
    const actions = { depth: 1, characterId: 7, name: 'player',
      matrix: { a: 1, b: 0, c: 0, d: 1, tx: 240, ty: 0 } };
    const sibling = { depth: 4, characterId: 8, name: 'hint' };
    const timeline = generateTimelineEngine({
      frames: [
        { places: [actions, sibling], removes: [] },
        { places: [], removes: [1] },
        { places: [actions], removes: [] },
      ],
      characters: {
        7: { type: 'sprite', frames: [{ places: [], removes: [] }] },
        8: { type: 'sprite', frames: [{ places: [], removes: [] }] },
      },
    }, { frameCount: 3, stageW: 100, stageH: 100, backgroundColor: '#fff' });
    const { ctx } = drawingContext();
    const { root, timeline: engine, events, Linked } = new Function('ctx', 'EXPORT_ASSETS', 'requestAnimationFrame', `
      var loaded = {};
      var FRAME_RATE = 24, STAGE_WIDTH = 100, STAGE_HEIGHT = 100, BACKGROUND = '#fff';
      ${AVM1_RUNTIME_STUB}
      ${timeline}
      var events = [];
      function Base() {}
      Base.prototype = Object.create(globals.MovieClip.prototype);
      Base.prototype.onLoad = function () {
        events.push(['load', this.x, this.parent.hint.name, this.parent.started, this.ready]);
      };
      function Linked() {
        globals.MovieClip.call(this);
        events.push(['constructor', this.parent.player === this, this.parent.hint.name]);
        this.constructed = true;
      }
      Linked.prototype = Object.create(Base.prototype);
      globals.Object.registerClass('linked.Symbol', Linked);
      FRAME_SCRIPTS[0] = [function () {
        events.push(['root frame', this.player.constructed, this.player.ready]);
        this.started = true;
      }];
      SPRITE_FRAME_SCRIPTS[7] = [ [function () { this.ready = true; }] ];
      timeline.enter();
      timeline.stop();
      return { root, timeline, events, Linked };
    `)(ctx, [{ id: 7, name: 'linked.Symbol' }], () => 1);
    const first = root.player;
    expect(first).toBeInstanceOf(Linked);
    expect(typeof first.gotoAndStop).toBe('function');
    expect(events).toEqual([
      ['constructor', true, 'hint'], ['root frame', true, undefined], ['load', 12, 'hint', true, true],
    ]);
    engine.tick();
    expect(events).toHaveLength(3);
    engine.gotoAndStop(2);
    engine.gotoAndStop(3);
    expect(root.player).toBeInstanceOf(Linked);
    expect(root.player).not.toBe(first);
    expect(events).toEqual([
      ['constructor', true, 'hint'], ['root frame', true, undefined], ['load', 12, 'hint', true, true],
      ['constructor', true, 'hint'], ['load', 12, 'hint', true, true],
    ]);
  });

  it('returns undefined for missing and unsupported linkages without replacing the occupied depth', () => {
    const displayList = {};
    const root = new Function('displayList', 'EXPORT_ASSETS', 'CHARACTERS', `${AVM1_RUNTIME_STUB}\nreturn root;`)(
      displayList,
      [{ id: 7, name: 'valid' }, { id: 8, name: 'font' }, { id: 9, name: 'missingData' }],
      { 7: { type: 'sprite', frames: [{}] }, 8: { type: 'font' } },
    );
    const original = root.attachMovie('valid', 'original', 2);
    for (const linkage of ['unknown', 'font', 'missingData', 'Math', 'Array', 1234]) {
      expect(root.attachMovie(linkage, 'replacement', 2)).toBeUndefined();
    }
    expect(root.attachMovie('valid', 'tooLow', -16385)).toBeUndefined();
    expect(root.replacement).toBeUndefined();
    expect(root.original).toBe(original);
    expect(displayList[2]._clip).toBe(original);
  });

  it('initializes a registered constructor on the named instance and keeps its exported sprite', () => {
    const displayList = {}, events = [];
    const child = new Function('displayList', 'EXPORT_ASSETS', 'CHARACTERS', 'runSpriteFrameScripts', 'events', `
      ${AVM1_RUNTIME_STUB}
      function Linked() {
        Avm1MovieClip.call(this);
        events.push([this.parent.copy === this, this.name, this.x, this.seed]);
        this.initialized = true;
      }
      Linked.prototype = Object.create(Avm1MovieClip.prototype);
      globals.Object.registerClass('linked.Symbol', Linked);
      return root.attachMovie('linked.Symbol', 'copy', 2, { _x: 24, seed: 7 });
    `)(displayList, [{ id: 7, name: 'linked.Symbol' }], { 7: { type: 'sprite', frames: [{}] } },
      (id, frame, instance) => events.push([id, frame, instance.initialized]), events);
    expect(events).toEqual([[true, 'copy', 24, 7], [7, 0, true]]);
    expect(child._swoofCharacterId).toBe(7);
    expect(displayList[2]._clip).toBe(child);
  });

  it('measures registered linked sprites with script-created artwork and retains explicit dimensions', () => {
    const { root, panel, fixed, drawRectangle, addChildArtwork, readSize, setMember, setProperty } =
      new Function('EXPORT_ASSETS', 'CHARACTERS', `
        var displayList = {}, SWF_VERSION = 7;
        ${AVM1_RUNTIME_STUB}
        function Panel() {}
        Panel.prototype = new globals.MovieClip();
        function Fixed() { this.height = 15; }
        Fixed.prototype = new globals.MovieClip();
        globals.Object.registerClass('panel', Panel);
        globals.Object.registerClass('fixed', Fixed);
        function drawRectangle(clip, x, y, width, height) {
          clip.beginFill(0x123456);
          clip.drawRect(x, y, width, height);
          clip.endFill();
        }
        function addChildArtwork(parent) {
          var child = parent.createEmptyMovieClip('branch', 1);
          child.x = 20;
          child.y = 6;
          drawRectangle(child, 0, 0, 6, 4);
          return child;
        }
        function readSize(clip) {
          return [_member(clip, '_width'), _member(clip, '_height'), _getProperty(clip, 8), _getProperty(clip, 9)];
        }
        return {
          root, drawRectangle, addChildArtwork, readSize, setMember: _setMember, setProperty: _setProperty,
          panel: root.attachMovie('panel', 'panel', 1),
          fixed: root.attachMovie('fixed', 'fixed', 2, { _width: 0 }),
        };
      `)([{ id: 7, name: 'panel' }, { id: 8, name: 'fixed' }], {
        7: { type: 'sprite', frames: [{}] }, 8: { type: 'sprite', frames: [{}] },
      });
    expect(readSize(panel)).toEqual([0, 0, 0, 0]);
    drawRectangle(panel, 2, -3, 12, 8);
    const child = addChildArtwork(panel);
    expect(readSize(panel)).toEqual([24, 13, 24, 13]);
    setMember(root, '_yscale', 300);
    expect(readSize(panel)).toEqual([24, 13, 24, 13]);
    setMember(panel, '_xscale', -150);
    setMember(panel, '_yscale', 200);
    expect(readSize(panel)).toEqual([36, 26, 36, 26]);
    setMember(panel, '_rotation', 90);
    expect(readSize(panel)).toEqual([26, 36, 26, 36]);
    child.removeMovieClip();
    expect(readSize(panel)).toEqual([16, 18, 16, 18]);

    setMember(panel, '_width', 0);
    expect(readSize(panel)).toEqual([0, 18, 0, 18]);
    setProperty(panel, 9, 11);
    addChildArtwork(panel);
    expect(readSize(panel)).toEqual([0, 11, 0, 11]);
    setProperty(panel, 8, 17);
    setMember(panel, '_height', 0);
    expect(readSize(panel)).toEqual([17, 0, 17, 0]);
    drawRectangle(fixed, 0, 0, 50, 30);
    expect(readSize(fixed)).toEqual([0, 15, 0, 15]);
  });

  it('binds attached sprite children before its constructor and runs their actions in order', () => {
    const engine = generateTimelineEngine({
      frames: [{ places: [] }],
      characters: {
        7: { type: 'sprite', frames: [{ places: [
          { depth: 1, characterId: 8, name: 'logo' },
          { depth: 2, characterId: 9, name: 'otherLogo' },
        ] }] },
        8: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 9, name: 'art' }] }] },
        9: { type: 'sprite', frames: [{ places: [] }] },
      },
    }, { frameCount: 1, sharedFactory: true });
    const { events, beforeTick, child, root } = runInNewContext(`
      ${SWFLIB_SOURCE}
      __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
      __swoof_swflib.createTimelineEngine = ${timelineEngineFactorySource()};
      __swoof_swflib.createAvm1Runtime = ${AVM1_RUNTIME_FACTORY_SOURCE};
      var STAGE_WIDTH = 100, STAGE_HEIGHT = 100, FRAME_RATE = 24, BACKGROUND = '#fff';
      var ctx = null, loaded = {}, ASSETS = [], SYMBOL_CLASSES = [];
      var EXPORT_ASSETS = [{ id: 7, name: 'Intro' }, { id: 8, name: 'Logo' }];
      var __swoof_root = {};
      ${engine}
      ${AVM1_RUNTIME_BOOTSTRAP}
      var events = [];
      function Intro() {
        globals.MovieClip.call(this);
        events.push(['parent constructor', this.logo instanceof Logo,
          this.logo?.art?.parent === this.logo && Boolean(this.logo), this.otherLogo?.name,
          this.logo?.initialized, this.frameAction]);
        this.initialized = true;
      }
      Intro.prototype = Object.create(globals.MovieClip.prototype);
      function Logo() {
        globals.MovieClip.call(this);
        events.push(['child constructor', this.parent.frameAction, this.art?.name, this.parent.otherLogo?.name]);
        this.initialized = true;
      }
      Logo.prototype = Object.create(globals.MovieClip.prototype);
      Logo.prototype.onLoad = function () { events.push(['child load', this.frameAction]); };
      globals.Object.registerClass('Intro', Intro);
      globals.Object.registerClass('Logo', Logo);
      SPRITE_FRAME_SCRIPTS[7] = [[function () {
        events.push(['parent frame', this.initialized, this.logo.initialized]);
        this.frameAction = true;
      }]];
      SPRITE_FRAME_SCRIPTS[8] = [[function () {
        events.push(['child frame', this.initialized]);
        this.frameAction = true;
      }]];
      timeline.enter();
      timeline.stop();
      const child = root.attachMovie('Intro', 'intro', 4);
      const beforeTick = events.slice();
      timeline.tick();
      timeline.tick();
      ({ events, beforeTick, child, root });
    `, { requestAnimationFrame: () => 1 });

    expect(root.intro).toBe(child);
    expect(beforeTick).toEqual([
      ['parent constructor', true, true, 'otherLogo', undefined, undefined],
      ['parent frame', true, undefined],
    ]);
    expect(events).toEqual([
      ...beforeTick,
      ['child constructor', true, 'art', 'otherLogo'],
      ['child frame', true],
      ['child load', true],
    ]);
  });

  it('resolves ExportAssets and composes nested parent-local transforms', () => {
    const { root, displayList } = createRuntime();
    const parent = root.attachMovie('linked.Symbol', 'holder', 4,
      { x: 10, y: 20, rotation: 90, scaleX: 200, scaleY: 200 });
    expect(parent.parent).toBe(root);
    expect(root.parent).toBeNull();
    const child = parent.attachMovie('linked.Symbol', 'child', 3, { x: 2, y: 3 });
    expect([parent.x, parent.y, parent.rotation, parent.scaleX, parent.scaleY, child.x, child.y, child.scaleX, child.scaleY])
      .toEqual([10, 20, 90, 200, 200, 2, 3, 100, 100]);

    const entry = displayList[child._swoofDisplayDepth];
    expect(child._swoofCharacterId).toBe(7);
    expect(entry._clip).toBe(child);
    expect(entry.matrix.a).toBeCloseTo(0);
    expect(entry.matrix.b).toBe(2);
    expect(entry.matrix.c).toBe(-2);
    expect(entry.matrix.d).toBeCloseTo(0);
    expect([entry.matrix.tx, entry.matrix.ty]).toEqual([80, 480]);
  });

  it('keeps same-depth children under different parents distinct', () => {
    const { root, displayList } = createRuntime();
    const left = root.attachMovie('linked.Symbol', 'left', 10);
    const right = root.attachMovie('linked.Symbol', 'right', 20);
    const leftChild = left.attachMovie('linked.Symbol', 'item', 5);
    const rightChild = right.attachMovie('linked.Symbol', 'item', 5);

    expect(displayList[leftChild._swoofDisplayDepth]._clip).toBe(leftChild);
    expect(displayList[rightChild._swoofDisplayDepth]._clip).toBe(rightChild);
    expect(left._swoofChildren[5]).toBe(leftChild);
    expect(right._swoofChildren[5]).toBe(rightChild);
  });

  it('replaces the existing clip at a reused depth and clears its old name', () => {
    const { root, displayList } = createRuntime();
    const first = root.attachMovie('linked.Symbol', 'first', 10);
    const second = root.attachMovie('linked.Symbol', 'second', 10);

    expect(root._swoofChildren[10]).toBe(second);
    expect(root.first).not.toBe(first);
    expect(first.parent).toBeNull();
    expect(first.visible).toBe(false);
    expect(displayList[10]._clip).toBe(second);
  });

  it('paints nested createEmptyMovieClip drawing in parent space and hit tests it', () => {
    const { root, displayList } = createRuntime();
    const parent = root.attachMovie('linked.Symbol', 'holder', 4,
      { x: 10, y: 20, rotation: 90, scaleX: 200, scaleY: 200 });
    const ink = parent.createEmptyMovieClip('ink', 3);
    ink.beginFill(0xff0000, 100);
    ink.moveTo(0, 0); ink.lineTo(10, 0); ink.lineTo(10, 10); ink.lineTo(0, 10); ink.endFill();

    const entry = displayList[ink._swoofDisplayDepth];
    expect(entry._clip).toBe(ink);
    expect(entry._dynamicDraws).toBe(ink._swoofDraws);
    expect(entry.matrix.a).toBeCloseTo(0);
    expect(entry.matrix.b).toBe(2);
    expect([entry.matrix.tx, entry.matrix.ty]).toEqual([200, 400]);
    expect(hitTestAvm1ClipGeometry({}, ink, 8, 24)).toBe(true);
    expect(hitTestAvm1ClipGeometry({}, ink, 20, 20)).toBe(false);
  });

  it('keeps nested empty clips distinct across parent branches and replaces reused child depth', () => {
    const { root, displayList } = createRuntime();
    const left = root.attachMovie('linked.Symbol', 'left', 10);
    const right = root.attachMovie('linked.Symbol', 'right', 20);
    const leftInk = left.createEmptyMovieClip('ink', 5);
    const rightInk = right.createEmptyMovieClip('ink', 5);
    expect(displayList[leftInk._swoofDisplayDepth]._clip).toBe(leftInk);
    expect(displayList[rightInk._swoofDisplayDepth]._clip).toBe(rightInk);

    const replacement = left.createEmptyMovieClip('replacement', 5);
    expect(left._swoofChildren[5]).toBe(replacement);
    expect(leftInk.parent).toBeNull();
    expect(leftInk.visible).toBe(false);
    expect(displayList[replacement._swoofDisplayDepth]._clip).toBe(replacement);
  });

  it('keeps depth zero, signed depths, and deep branches independent', () => {
    const { root, displayList } = createRuntime();
    let parent = root.createEmptyMovieClip('parent', 0);
    const rootEntry = displayList[0];
    for (let depth = 0; depth < 70; depth++) {
      parent.x = 1;
      parent = parent.createEmptyMovieClip('child', 0);
    }
    const left = parent.attachMovie(7, 'left', 65536);
    const right = parent.attachMovie(7, 'right', -1);
    expect(displayList[0]).toBe(rootEntry);
    expect(displayList[left._swoofDisplayDepth]._clip).toBe(left);
    expect(displayList[right._swoofDisplayDepth]._clip).toBe(right);
    expect(displayList[left._swoofDisplayDepth].matrix.tx).toBe(1400);

    const leftKey = left._swoofDisplayDepth;
    left.swapDepths(right);
    expect(left.getDepth()).toBe(-1);
    expect(right.getDepth()).toBe(65536);
    expect(displayList[leftKey]._clip).toBe(left);
    left.swapDepths(root._swoofChildren[0]);
    expect(left.getDepth()).toBe(-1);
  });

  it('moves both occupied root slots atomically and removes only the owned subtree', () => {
    const { root, displayList } = createRuntime();
    const front = root.createEmptyMovieClip('front', 3);
    const back = root.attachMovie(7, 'back', 2);
    const ink = front.createEmptyMovieClip('ink', 1);
    const child = ink.attachMovie(7, 'art', 2);
    const nestedKeys = [ink._swoofDisplayDepth, child._swoofDisplayDepth];
    front.swapDepths(back);
    expect(displayList[2]._clip).toBe(front);
    expect(displayList[3]._clip).toBe(back);
    expect(root._swoofChildren[2]).toBe(front);
    expect(root._swoofChildren[3]).toBe(back);

    // A reference to an old clip can't erase its replacement or redraw its subtree.
    const replacement = root.createEmptyMovieClip('replacement', 2);
    front.removeMovieClip();
    child.drawRect(0, 0, 5, 5);
    for (const key of nestedKeys) expect(displayList[key]).toBeUndefined();
    expect(ink.parent).toBeNull();
    expect(child.parent).toBeNull();
    expect(displayList[2]._clip).toBe(replacement);
    expect(displayList[3]._clip).toBe(back);
  });

  it('draws descendants with their parent before the next depth, including after rebuild', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} closePath() {} };
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx);
      const back = root.createEmptyMovieClip('back', 2);
      const nested = back.createEmptyMovieClip('nested', 80000);
      const front = root.createEmptyMovieClip('front', 3);
      nested.beginFill(0xff0000);
      nested.drawRect(0, 0, 10, 10);
      front.beginFill(0x0000ff);
      front.drawRect(0, 0, 10, 10);
      timeline.rebuild();
      timeline.render();
      expect(fills.map(fill => fill.fillStyle)).toEqual(['rgba(255,0,0,1)', 'rgba(0,0,255,1)']);

      fills.length = 0;
      back.swapDepths(front);
      timeline.render();
      expect(fills.map(fill => fill.fillStyle)).toEqual(['rgba(0,0,255,1)', 'rgba(255,0,0,1)']);

      fills.length = 0;
      back.visible = false;
      timeline.render();
      expect(fills.map(fill => fill.fillStyle)).toEqual(['rgba(0,0,255,1)']);
    } finally {
      globalThis.Path2D = previousPath2D;
    }
  });

  it('orders children of named timeline proxies at their authored root depth', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} closePath() {} };
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline, displayList, ensureNamedClip } = createDrawingBundle(ctx);
      displayList[8] = { name: 'authoredHolder' };
      const authored = ensureNamedClip('authoredHolder');
      const nested = authored.createEmptyMovieClip('nested', 1);
      const earlier = root.createEmptyMovieClip('earlier', 7 - 16384);
      nested.beginFill(0xff0000);
      nested.drawRect(0, 0, 10, 10);
      earlier.beginFill(0x0000ff);
      earlier.drawRect(0, 0, 10, 10);
      timeline.render();
      expect(fills.map(fill => fill.fillStyle)).toEqual(['rgba(0,0,255,1)', 'rgba(255,0,0,1)']);
    } finally {
      globalThis.Path2D = previousPath2D;
    }
  });

  it('interleaves nested dynamic branches with authored siblings across depth swaps', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} closePath() {} };
    const shape = color => ({ type: 'shape', draws: [{ fill: { type: 'solid', color },
      path: [['M', 0, 0], ['L', 20, 0], ['L', 20, 20], ['L', 0, 20], ['Z']] }] });
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx, {}, {
        frames: [{ places: [{ depth: 1, characterId: 8, name: 'holder', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 200, ty: 0 } }] }],
        characters: {
          8: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 9, name: 'red' }, { depth: 3, characterId: 10 }] }] },
          9: shape('#f00'), 10: shape('#0f0'),
        },
      });
      timeline.enter();
      const holder = root.holder;
      holder.beginFill(0x0f0f0f);
      holder.drawRect(0, 0, 10, 10);
      const branch = holder.createEmptyMovieClip('branch', 5);
      branch.x = 4;
      const ink = branch.createEmptyMovieClip('ink', 2);
      ink.x = 2;
      ink.beginFill(0x0000ff);
      ink.drawRect(0, 0, 20, 20);
      const front = root.createEmptyMovieClip('front', 4);
      front.beginFill(0xffff00);
      front.drawRect(0, 0, 20, 20);
      const rendered = () => fills.map(fill => [fill.fillStyle, fill.transform[4]]);
      fills.length = 0;
      timeline.render();
      expect(rendered()).toEqual([['rgba(15,15,15,1)', 10], ['#f00', 10], ['#0f0', 10], ['rgba(0,0,255,1)', 16], ['rgba(255,255,0,1)', 0]]);
      holder.red.swapDepths(branch);
      fills.length = 0;
      timeline.render();
      expect(rendered()).toEqual([['rgba(15,15,15,1)', 10], ['rgba(0,0,255,1)', 16], ['#0f0', 10], ['#f00', 10], ['rgba(255,255,0,1)', 0]]);
    } finally {
      globalThis.Path2D = previousPath2D;
    }
  });

  it('renders beginGradientFill stops and its matrix in the dynamic painter', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx);
      const clip = root.createEmptyMovieClip('gradient', 1);
      clip.beginGradientFill('linear', [0xff0000, 0x0000ff], [1, 0.5], [0, 255],
        { a: 1, b: 0, c: 0, d: 1, tx: 5, ty: 7 }, 'reflect', 'rgb');
      expect(clip._swoofFill.stops[0].color).toBe('rgba(255,0,0,1)');
      clip.moveTo(-10, -10); clip.lineTo(10, -10); clip.lineTo(10, 10); clip.endFill();
      timeline.render();

      const fill = fills[0].fillStyle;
      expect(fill.coordinates[0]).toBeCloseTo(-7367.8);
      expect(fill.coordinates[1]).toBe(7);
      expect(fill.stops.length).toBeGreaterThan(2);
      expect(fill.stops.map((stop) => stop.color)).toContain('rgba(255,0,0,1)');
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });

  it('keeps painting after non-finite dynamic gradient endpoints', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx);
      const clip = root.createEmptyMovieClip('gradient', 1);
      const createLinearGradient = ctx.createLinearGradient;
      const createRadialGradient = ctx.createRadialGradient;
      ctx.createLinearGradient = (...coordinates) => {
        if (!coordinates.every(Number.isFinite)) throw new TypeError('Non-finite linear gradient coordinates');
        return createLinearGradient(...coordinates);
      };
      ctx.createRadialGradient = (...coordinates) => {
        if (!coordinates.every(Number.isFinite)) throw new TypeError('Non-finite radial gradient coordinates');
        return createRadialGradient(...coordinates);
      };

      clip.beginGradientFill('linear', [0xff0000, 0x0000ff], [1, 1], [0, 255], { a: NaN });
      clip.drawRect(0, 0, 6, 6);
      clip.endFill();
      clip.beginGradientFill('radial', [0xff0000, 0x0000ff], [1, 1], [0, 255], { a: Infinity });
      clip.drawRect(10, 0, 6, 6);
      clip.endFill();
      clip.beginGradientFill('linear', [0x004400, 0x008800], [1, 1], [0, 255], { a: 0.01, tx: 23 });
      clip.drawRect(20, 0, 6, 6);
      clip.endFill();

      timeline.render();
      expect(fills.map(fill => fill.fillStyle)).toEqual([
        'rgba(0,0,0,0)', 'rgba(0,0,0,0)',
        expect.objectContaining({ coordinates: [14.808, 0, 31.192, 0] }),
      ]);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });

  it('renders beginBitmapFill from BitmapData with repeat and pattern transform', () => {
    const previousPath2D = globalThis.Path2D;
    const previousDOMMatrix = globalThis.DOMMatrix;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    globalThis.DOMMatrix = class { constructor(values) { this.values = values; } };
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx);
      const image = { width: 2, height: 2 };
      const bitmapData = { _canvas: image };
      const clip = root.createEmptyMovieClip('bitmap', 2);
      clip.beginBitmapFill(bitmapData, { a: 0, b: 1, c: -1, d: 0, tx: 4, ty: 6 }, false, false);
      clip.moveTo(0, 0); clip.lineTo(8, 0); clip.lineTo(8, 8); clip.endFill();
      timeline.render();

      expect(fills[0].fillStyle.image).toBe(image);
      expect(fills[0].fillStyle.repeat).toBe('no-repeat');
      expect(fills[0].fillStyle.transform).toEqual([0, 1, -1, 0, 4, 6]);
      expect(ctx.imageSmoothingEnabled).toBe(true);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
      if (previousDOMMatrix === undefined) delete globalThis.DOMMatrix;
      else globalThis.DOMMatrix = previousDOMMatrix;
    }
  });

  it('paints and hit tests a nested pixel-hinted non-scaling stroke with square caps', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class {
      commands = [];
      moveTo(...point) { this.commands.push(['M', ...point]); }
      lineTo(...point) { this.commands.push(['L', ...point]); }
    };
    try {
      const { ctx, strokes } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx);
      const parent = root.attachMovie('linked.Symbol', 'holder', 8,
        { x: 10.4, y: 20.6, scaleX: 200, scaleY: 300 });
      const clip = parent.createEmptyMovieClip('stroke', 2);
      clip.lineStyle(2, 0xff0000, 100, true, 'none', 'square', 'bevel', 5);
      clip.moveTo(0, 0); clip.lineTo(10, 0);
      timeline.render();

      expect(strokes).toHaveLength(1);
      expect(strokes[0]).toMatchObject({
        lineWidth: 2, lineCap: 'square', lineJoin: 'bevel', miterLimit: 5,
        transform: [1, 0, 0, 1, 0, 0],
        path: { commands: [['M', 10, 21], ['L', 30, 21]] },
      });
      expect(clip.hitTest(9.1, 21.9, true)).toBe(true);
      expect(clip.hitTest(8.9, 21, true)).toBe(false);
      expect(clip.hitTest(20, 19.9, true)).toBe(false);
      expect(clip.hitTest(20, 21.9, true)).toBe(true);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });

  it('keeps an AVM1 hairline one output pixel wide and disables it when lineStyle is omitted', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class {
      commands = [];
      moveTo(...point) { this.commands.push(['M', ...point]); }
      lineTo(...point) { this.commands.push(['L', ...point]); }
    };
    try {
      const { ctx, strokes } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx);
      const clip = root.createEmptyMovieClip('hairline', 2);
      Object.assign(clip, { x: 10.4, y: 20.6, scaleX: 200, scaleY: 300 });
      clip.lineStyle(0, 0, 100, true, 'normal', 'none');
      clip.moveTo(0, 0); clip.lineTo(10, 0);
      clip.lineStyle();
      clip.lineTo(20, 0);
      timeline.render();
      expect(strokes).toHaveLength(1);
      expect(strokes[0]).toMatchObject({
        lineWidth: 1, transform: [1, 0, 0, 1, 0, 0],
        path: { commands: [['M', 10, 20.5], ['L', 30, 20.5]] },
      });
      expect(clip.hitTest(20, 20.9, true)).toBe(true);
      expect(clip.hitTest(20, 21.15, true)).toBe(false);
      expect(clip.hitTest(35, 20.5, true)).toBe(false);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });

  it.each([
    ['normal', [2, 0, 0, 3, 10, 20], true, true],
    ['horizontal', [1, 0, 0, 3, 10, 20], true, false],
    ['vertical', [2, 0, 0, 1, 10, 20], false, true],
    ['none', [1, 0, 0, 1, 0, 0], false, false],
  ])('uses %s scaling for the pen while keeping the path in stage coordinates',
    (mode, transform, wideHorizontal, wideVertical) => {
      const previousPath2D = globalThis.Path2D;
      globalThis.Path2D = class { moveTo() {} lineTo() {} };
      try {
        const { ctx, strokes } = drawingContext();
        const { root, timeline } = createDrawingBundle(ctx);
        const clip = root.createEmptyMovieClip('stroke', 2);
        Object.assign(clip, { x: 10, y: 20, scaleX: 200, scaleY: 300 });
        clip.lineStyle(2, 0, 100, false, mode, 'none');
        clip.moveTo(0, 0); clip.lineTo(10, 0);
        clip.moveTo(10, 0); clip.lineTo(10, 10);
        timeline.render();

        expect(strokes).toHaveLength(2);
        expect(strokes[0].transform.map(value => value || 0)).toEqual(transform);
        expect(strokes[0]).toMatchObject({ lineWidth: 2, lineCap: 'butt', lineJoin: 'round', miterLimit: 3 });
        expect(clip.hitTest(20, 22, true)).toBe(wideHorizontal);
        expect(clip.hitTest(31.5, 35, true)).toBe(wideVertical);
        expect(clip.hitTest(30, 49, true)).toBe(true);
        expect(clip.hitTest(9.5, 20, true)).toBe(false);
      } finally {
        if (previousPath2D === undefined) delete globalThis.Path2D;
        else globalThis.Path2D = previousPath2D;
      }
    });

  it.each([
    ['round', undefined, false],
    ['bevel', undefined, false],
    ['miter', 1, false],
    ['miter', 2, true],
  ])('uses the %s join and its miter limit for hit testing', (join, limit, hit) => {
    const { root } = createRuntime();
    const clip = root.createEmptyMovieClip('corner', 2);
    clip.lineStyle(4, 0, 100, false, 'normal', 'none', join, limit);
    clip.moveTo(0, 4); clip.lineTo(10, 4); clip.lineTo(10, 14);
    expect(hitTestAvm1ClipGeometry({}, clip, 11.7, 2.3)).toBe(hit);
    expect(hitTestAvm1ClipGeometry({}, clip, 5, 9)).toBe(false);
  });

  it('renders root lineGradientStyle with gradient stops, alpha, spread, and matrix', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    try {
      const { ctx, strokes } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx);
      const clip = root.createEmptyMovieClip('gradientStroke', 4);
      clip.lineGradientStyle(3, 'linear', [0xff0000, 0x0000ff], [1, 0.25], [0, 255],
        { a: 1, b: 0, c: 0, d: 1, tx: 5, ty: 7 }, 'reflect', 'rgb');
      clip.moveTo(0, 0); clip.lineTo(20, 10);
      timeline.render();

      expect(strokes).toHaveLength(1);
      expect(strokes[0].lineWidth).toBe(3);
      expect(strokes[0].strokeStyle.coordinates[0]).toBeCloseTo(-7367.8);
      expect(strokes[0].strokeStyle.coordinates[1]).toBe(7);
      expect(strokes[0].strokeStyle.stops.some((stop) => stop.color === 'rgba(255,0,0,1)')).toBe(true);
      expect(strokes[0].strokeStyle.stops.some((stop) => stop.color === 'rgba(0,0,255,0.25)')).toBe(true);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });

  it('renders nested radial lineGradientStyle in composed parent coordinates', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    try {
      const { ctx, strokes } = drawingContext();
      const { root, timeline, displayList } = createDrawingBundle(ctx);
      const parent = root.attachMovie('linked.Symbol', 'holder', 4,
        { x: 10, y: 20, rotation: 90, scaleX: 200, scaleY: 200 });
      expect([parent.x, parent.y, parent.rotation, parent.scaleX, parent.scaleY]).toEqual([10, 20, 90, 200, 200]);
      const clip = parent.createEmptyMovieClip('radialStroke', 3);
      clip.lineStyle(2, 0, 100, false, 'normal', 'none', 'bevel');
      clip.lineGradientStyle(4, 'radial', [0x00ff00, 0x000000], [0.75, 1], [0, 255],
        { a: 1, b: 0, c: 0, d: 1, tx: 2, ty: 3 }, 'pad', 'rgb', 0.25);
      clip.moveTo(0, 0); clip.lineTo(8, 8);
      timeline.render();

      const entry = displayList[clip._swoofDisplayDepth];
      expect(entry.matrix.tx).toBe(200);
      expect(entry.matrix.ty).toBe(400);
      expect(strokes[0]).toMatchObject({ lineWidth: 4, lineCap: 'butt', lineJoin: 'bevel' });
      expect(strokes[0].strokeStyle.coordinates.slice(0, 2)).toEqual([206.8, 3]);
      expect(strokes[0].strokeStyle.stops[0].color).toBe('rgba(0,255,0,0.75)');
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });

  it('renders root lineBitmapStyle with BitmapData repeat and smoothing options', () => {
    const previousPath2D = globalThis.Path2D;
    const previousDOMMatrix = globalThis.DOMMatrix;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    globalThis.DOMMatrix = class { constructor(values) { this.values = values; } };
    try {
      const { ctx, strokes } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx);
      const image = { width: 4, height: 4 };
      const clip = root.createEmptyMovieClip('bitmapStroke', 6);
      clip.lineStyle(5, 0xffffff, 100, false, 'normal', 'square', 'miter', 7);
      clip.lineBitmapStyle({ _canvas: image }, { a: 2, b: 0, c: 0, d: 2, tx: 4, ty: 8 }, true, false);
      clip.moveTo(0, 0); clip.lineTo(10, 10);
      timeline.render();

      expect(strokes).toHaveLength(1);
      expect(strokes[0]).toMatchObject({ lineWidth: 5, lineCap: 'square', lineJoin: 'miter', miterLimit: 7 });
      expect(strokes[0].strokeStyle.image).toBe(image);
      expect(strokes[0].strokeStyle.repeat).toBe('repeat');
      expect(strokes[0].strokeStyle.transform).toEqual([2, 0, 0, 2, 4, 8]);
      expect(ctx.imageSmoothingEnabled).toBe(true);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
      if (previousDOMMatrix === undefined) delete globalThis.DOMMatrix;
      else globalThis.DOMMatrix = previousDOMMatrix;
    }
  });

  it('renders nested lineBitmapStyle by asset id with parent transform', () => {
    const previousPath2D = globalThis.Path2D;
    const previousDOMMatrix = globalThis.DOMMatrix;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    globalThis.DOMMatrix = class { constructor(values) { this.values = values; } };
    try {
      const { ctx, strokes } = drawingContext();
      const image = { width: 8, height: 8 };
      const { root, timeline, displayList } = createDrawingBundle(ctx, { 19: image });
      const parent = root.attachMovie('linked.Symbol', 'holder', 8,
        { x: 7, y: 11, rotation: 90, scaleX: 150, scaleY: 150 });
      const clip = parent.createEmptyMovieClip('bitmapStroke', 2);
      clip.lineStyle(2, 0xffffff);
      clip.lineBitmapStyle(19, { a: 0, b: 1, c: -1, d: 0, tx: 3, ty: 4 }, false, true);
      clip.moveTo(0, 0); clip.lineTo(10, 0);
      timeline.render();

      const entry = displayList[clip._swoofDisplayDepth];
      expect(entry.matrix.tx).toBe(140);
      expect(entry.matrix.ty).toBe(220);
      expect(strokes[0].strokeStyle.image).toBe(image);
      expect(strokes[0].strokeStyle.repeat).toBe('no-repeat');
      expect(strokes[0].strokeStyle.transform).toEqual([0, 1, -1, 0, 3, 4]);
      expect(strokes[0].lineWidth).toBe(2);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
      if (previousDOMMatrix === undefined) delete globalThis.DOMMatrix;
      else globalThis.DOMMatrix = previousDOMMatrix;
    }
  });

  it('repaints compiled bitmap fills and strokes from the same BitmapData display snapshot', () => {
    function push(value) {
      const data = typeof value === 'string'
        ? [0, ...Buffer.from(value), 0]
        : [7, value & 255, value >> 8 & 255, value >> 16 & 255, value >>> 24];
      return [0x96, data.length, 0, ...data];
    }
    const source = [...push('source'), 0x1c];
    const call = (name, ...args) => [
      ...args.reverse().flatMap(arg => arg === 'source' ? source : push(arg)),
      ...push(args.length), ...push('this'), 0x1c, ...push(name), 0x52, 0x17,
    ];
    const diagnostics = new DiagnosticsCollector();
    const code = transpileAvm1(Uint8Array.from([
      ...call('beginBitmapFill', 'source'), ...call('drawRect', 0, 0, 10, 8), ...call('endFill'),
      ...call('lineStyle', 2), ...call('lineBitmapStyle', 'source'),
      ...call('moveTo', 0, 12), ...call('lineTo', 10, 12), 0,
    ]), diagnostics);
    expect(diagnostics.warnings()).toHaveLength(0);

    const { ctx, fills, strokes } = drawingContext();
    const engine = generateTimelineEngine({ frames: [{ places: [] }], characters: {} }, { frameCount: 1 });
    const { bitmap, render } = runInNewContext(`
      var BACKGROUND = '#fff', STAGE_WIDTH = 100, STAGE_HEIGHT = 100, loaded = {};
      ${SWFLIB_SOURCE}
      ${AVM1_RUNTIME_STUB}
      ${engine}
      var bitmap = new __swoof_swflib.builtins.BitmapData(4, 4, true, 0xffff0000);
      var clip = root.createEmptyMovieClip('bitmapStyles', 6);
      clip.source = bitmap;
      runClipScript(clip, function () { ${code} });
      ({ bitmap, render: () => timeline.render() });
    `, {
      ctx, window: { __swoof: {} }, Path2D: class { moveTo() {} lineTo() {} closePath() {} },
      document: {
        createElement() {
          return { getContext() { return this.width === 100 ? null : { fillRect() {}, drawImage() {} }; } };
        },
        getElementById: () => null,
      },
    });
    render();
    expect(fills.at(-1)?.fillStyle.image).toBe(bitmap._canvas);
    expect(strokes.at(-1)?.strokeStyle.image).toBe(bitmap._canvas);
    bitmap.lock();
    render();
    expect(bitmap._lockedDisplayImage).not.toBe(bitmap._canvas);
    expect(fills.at(-1).fillStyle.image).toBe(bitmap._lockedDisplayImage);
    expect(strokes.at(-1).strokeStyle.image).toBe(bitmap._lockedDisplayImage);
    bitmap.unlock();
    render();
    expect(fills.at(-1).fillStyle.image).toBe(bitmap._canvas);
    expect(strokes.at(-1).strokeStyle.image).toBe(bitmap._canvas);
  });

  it('draws, renders, and hit tests a rectangle with negative dimensions', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx);
      const clip = root.createEmptyMovieClip('rect', 9);
      clip.beginFill(0x123456, 100);
      clip.drawRect(10, 20, -8, -6);
      expect(clip._swoofDraws[0].path).toEqual([
        ['M', 2, 14], ['L', 10, 14], ['L', 10, 20], ['L', 2, 20], ['Z'],
      ]);
      expect(hitTestAvm1ClipGeometry({}, clip, 5, 17)).toBe(true);
      expect(hitTestAvm1ClipGeometry({}, clip, 12, 17)).toBe(false);
      timeline.render();
      expect(fills).toHaveLength(1);
      expect(fills[0].fillStyle).toBe('rgba(18,52,86,1)');
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });

  it('draws nested rounded rectangles with clamped radii and parent transforms', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline, displayList } = createDrawingBundle(ctx);
      const parent = root.attachMovie('linked.Symbol', 'holder', 12,
        { x: 10, y: 20, scaleX: 150, scaleY: 150 });
      const clip = parent.createEmptyMovieClip('rounded', 4);
      clip.beginFill(0xabcdef, 100);
      clip.drawRoundRect(10, 20, -8, -6, 100, 100);

      expect(clip._swoofDraws[0].path).toEqual([
        ['M', 6, 14], ['L', 6, 14], ['Q', 10, 14, 10, 17],
        ['L', 10, 17], ['Q', 10, 20, 6, 20], ['L', 6, 20],
        ['Q', 2, 20, 2, 17], ['L', 2, 17], ['Q', 2, 14, 6, 14], ['Z'],
      ]);
      expect(hitTestAvm1ClipGeometry({}, clip, 17.5, 45.5)).toBe(true);
      expect(hitTestAvm1ClipGeometry({}, clip, 13.15, 41.15)).toBe(false);
      timeline.render();
      expect(displayList[clip._swoofDisplayDepth].matrix).toMatchObject({ tx: 200, ty: 400 });
      expect(fills).toHaveLength(1);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });

  it('draws and hit tests circles through the dynamic path painter', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx);
      const clip = root.createEmptyMovieClip('circle', 15);
      clip.beginFill(0x336699, 100);
      clip.drawCircle(10, 10, -5);

      expect(clip._swoofDraws[0].path).toHaveLength(10);
      expect(clip._swoofDraws[0].path[0]).toEqual(['M', 15, 10]);
      expect(clip._swoofDraws[0].path.filter((command) => command[0] === 'Q')).toHaveLength(8);
      expect(hitTestAvm1ClipGeometry({}, clip, 10, 10)).toBe(true);
      expect(hitTestAvm1ClipGeometry({}, clip, 16, 10)).toBe(false);
      timeline.render();
      expect(fills).toHaveLength(1);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });

  it('draws and hit tests nested ellipses with negative dimensions', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline, displayList } = createDrawingBundle(ctx);
      const parent = root.attachMovie('linked.Symbol', 'holder', 18,
        { x: 10, y: 20, rotation: 90, scaleX: 150, scaleY: 150 });
      const clip = parent.createEmptyMovieClip('ellipse', 6);
      clip.beginFill(0xcc6633, 100);
      clip.drawEllipse(10, 10, -8, 4);

      expect(clip._swoofDraws[0].path[0]).toEqual(['M', 10, 12]);
      expect(clip._swoofDraws[0].path.filter((command) => command[0] === 'Q')).toHaveLength(8);
      expect(hitTestAvm1ClipGeometry({}, clip, -8, 29)).toBe(true);
      expect(hitTestAvm1ClipGeometry({}, clip, 10, 29)).toBe(false);
      timeline.render();
      expect(displayList[clip._swoofDisplayDepth].matrix).toMatchObject({ tx: 200, ty: 400 });
      expect(fills).toHaveLength(1);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });

  it('draws root complex rounded rectangles with four independent corner radii', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline } = createDrawingBundle(ctx);
      const clip = root.createEmptyMovieClip('complexRound', 22);
      clip.beginFill(0x778899, 100);
      clip.drawRoundRectComplex(0, 0, 100, 60, 10, 20, 30, 5);

      expect(clip._swoofDraws[0].path).toEqual([
        ['M', 10, 0], ['L', 80, 0], ['Q', 100, 0, 100, 20], ['L', 100, 55],
        ['Q', 100, 60, 95, 60], ['L', 30, 60], ['Q', 0, 60, 0, 30],
        ['L', 0, 10], ['Q', 0, 0, 10, 0], ['Z'],
      ]);
      expect(hitTestAvm1ClipGeometry({}, clip, 50, 30)).toBe(true);
      expect(hitTestAvm1ClipGeometry({}, clip, 0.5, 0.5)).toBe(false);
      timeline.render();
      expect(fills).toHaveLength(1);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });

  it('normalizes oversized roundRectComplex radii and keeps nested transforms', () => {
    const previousPath2D = globalThis.Path2D;
    globalThis.Path2D = class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} };
    try {
      const { ctx, fills } = drawingContext();
      const { root, timeline, displayList } = createDrawingBundle(ctx);
      const parent = root.attachMovie('linked.Symbol', 'holder', 24,
        { x: 5, y: 7, scaleX: 200, scaleY: 200 });
      const clip = parent.createEmptyMovieClip('complexRound', 3);
      clip.beginFill(0x998877, 100);
      clip.drawRoundRectComplex(20, 10, -40, 20, 40, 40, 40, 40);

      expect(clip._swoofDraws[0].path).toEqual([
        ['M', -10, 10], ['L', 10, 10], ['Q', 20, 10, 20, 20], ['L', 20, 20],
        ['Q', 20, 30, 10, 30], ['L', -10, 30], ['Q', -20, 30, -20, 20],
        ['L', -20, 20], ['Q', -20, 10, -10, 10], ['Z'],
      ]);
      expect(hitTestAvm1ClipGeometry({}, clip, 5, 47)).toBe(true);
      timeline.render();
      expect(displayList[clip._swoofDisplayDepth].matrix).toMatchObject({ tx: 100, ty: 140 });
      expect(fills).toHaveLength(1);
    } finally {
      if (previousPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = previousPath2D;
    }
  });
});
