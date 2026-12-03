import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SymbolTable } from '../decoder/symbol-table.js';
import { decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { parse } from '../parser/swf-parser.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { AVM1_RUNTIME_BOOTSTRAP, AVM1_RUNTIME_FACTORY_SOURCE } from '../runtime/avm1-runtime.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine, timelineEngineFactorySource, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

function recordCanvases() {
  const fills = [];
  const strokes = [];
  const blits = [];
  const croppedBlits = [];
  const filteredPixels = [];
  class Path2D {
    moveTo() {}
    lineTo() {}
    closePath() {}
  }
  class Canvas {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      const stack = [];
      let transform = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
      this.ctx = {
        canvas: this,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        getTransform: () => transform,
        setTransform(a, b, c, d, e, f) { transform = { a, b, c, d, e, f }; },
        transform(a, b, c, d, e, f) {
          const prev = transform;
          this.setTransform(
            prev.a * a + prev.c * b, prev.b * a + prev.d * b,
            prev.a * c + prev.c * d, prev.b * c + prev.d * d,
            prev.a * e + prev.c * f + prev.e, prev.b * e + prev.d * f + prev.f,
          );
        },
        translate(x, y) {
          this.transform(1, 0, 0, 1, x, y);
        },
        save() { stack.push([transform, this.globalAlpha, this.globalCompositeOperation]); },
        restore() { [transform, this.globalAlpha, this.globalCompositeOperation] = stack.pop(); },
        fill() { fills.push([transform.e, this.globalAlpha, this.fillStyle]); },
        stroke() { strokes.push(transform.e); },
        beginPath() {}, rect() {}, clip() {},
        drawImage(source, ...area) {
          blits.push([this.globalCompositeOperation, transform.e]);
          if (area.length === 8) croppedBlits.push([this.globalCompositeOperation, ...area]);
        },
        getImageData() { return { data: new Uint8ClampedArray([0, 0, 0, 0, 10, 20, 30, 100]) }; },
        putImageData(image) { filteredPixels.push([...image.data]); },
      };
    }
    getContext() { return this.ctx; }
  }
  return { fills, strokes, blits, croppedBlits, filteredPixels, Path2D, Canvas };
}

describe('programmatic display masks', () => {
  it('renders nested masks in destination space and hides the stencil itself', () => {
    const { fills, strokes, blits, filteredPixels, Path2D, Canvas } = recordCanvases();
    const runtime = runInNewContext(`${SWFLIB_SOURCE}\n__swoof_swflib;`, { Path2D, OffscreenCanvas: Canvas });
    const { Shape, Sprite, ColorTransform } = runtime.builtins;
    const root = new Sprite();
    root.x = 50;
    const filteredParent = root.addChild(new Sprite());
    filteredParent.x = 10;
    filteredParent.transform.colorTransform = new ColorTransform(1, 1, 1, 1, 0, 0, 0, 20);
    const target = filteredParent.addChild(new Shape());
    target.x = -40;
    target.graphics.beginFill(0x123456);
    target.graphics.drawRect(0, 0, 10, 10);
    const stencilParent = root.addChild(new Sprite());
    stencilParent.x = -32;
    const stencil = stencilParent.addChild(new Shape());
    stencil.x = 4;
    stencil.alpha = 0;
    stencil.graphics.lineStyle(8, 0xff0000);
    stencil.graphics.beginFill(0xabcdef);
    stencil.graphics.drawRect(0, 0, 10, 10);
    target.mask = stencil;

    const ctx = new Canvas(100, 100).getContext('2d');
    ctx.translate(3, 0);
    runtime.renderDisplayTree(ctx, root, 0);

    expect(fills).toEqual([[23, 1, expect.any(String)], [25, 1, '#fff']]);
    expect(strokes).toEqual([]);
    expect(blits).toEqual([['destination-in', 0], ['source-over', 0], ['source-over', 0]]);
    expect(filteredPixels).toEqual([[0, 0, 0, 0, 10, 20, 30, 120]]);
    expect(ctx.getTransform().e).toBe(3);
  });

  it('transfers and clears mask ownership', () => {
    const { Shape } = runInNewContext(`${SWFLIB_SOURCE}\n__swoof_swflib.builtins;`);
    const first = new Shape();
    const second = new Shape();
    const stencil = new Shape();
    first.mask = stencil;
    second.mask = stencil;
    expect(first.mask).toBeNull();
    expect(second.mask).toBe(stencil);
    second.mask = null;
    first.mask = stencil;
    expect(second.mask).toBeNull();
    expect(first.mask).toBe(stencil);
  });
});

describe('authored timeline masks', () => {
  it('preserves the original Blocks mask placement through removal, reattachment and explicit unset', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/blocks.swf'));
    const symbolTable = new SymbolTable();
    for (const [id, tagCode] of [[67, TAG.DefineSprite], [50, TAG.DefineSprite], [49, TAG.DefineShape]]) {
      const tag = doc.tags.find(entry => entry.code === tagCode && (entry.data[0] | (entry.data[1] << 8)) === id);
      symbolTable.set(id, decodeTag(tag, doc, diagnostics));
    }
    const { characters } = buildDisplayList([], symbolTable, diagnostics, { swfVersion: doc.header.version });
    const engine = generateTimelineEngine({
      characters, frames: [{ places: [{ depth: 1, characterId: 67, name: 'preloader',
        matrix: { a: 1, b: 0, c: 0, d: 1, tx: 6400, ty: 4800 } }] }],
    }, { frameCount: 1, stageW: 640, stageH: 480 });
    class StencilPath {
      points = [];
      moveTo(x, y) { this.points.push([x, y]); }
      lineTo(x, y) { this.points.push([x, y]); }
      closePath() {}
    }
    const sandbox = { Path2D: StencilPath, loaded: {}, requestAnimationFrame: () => 1 };
    sandbox.window = sandbox;
    const { runtime, preloader, mask } = runInNewContext(`
      ${SWFLIB_SOURCE}
      ${engine}
      var runtime = __swoof_swflib;
      var main = runtime.stage.addChild(new MovieClip());
      main._swoofHostTimeline = true;
      window.__swoof = { main, timeline };
      timeline.enter();
      var preloader = main.preloader;
      var mask = preloader.maska;
      preloader.mask = mask;
      mask.x = -320;
      mask.y = -240;
      ({ runtime, preloader, mask });
    `, sandbox);
    const { Canvas } = recordCanvases();
    const ctx = new Canvas(860, 740).getContext('2d');
    const paint = [];
    ctx.fill = function (path) {
      const { a, b, c, d, e, f } = this.getTransform();
      const xs = path.points.map(([x, y]) => a * x + c * y + e);
      const ys = path.points.map(([x, y]) => b * x + d * y + f);
      paint.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(Math.round));
    };
    function expectStencil(bounds, hits) {
      paint.length = 0;
      expect(preloader.mask).toBe(mask);
      runtime.paintStageMask(ctx, mask);
      expect(paint).toEqual([bounds]);
      const points = [[50, 50], [320, 360], [650, 450]];
      expect(points.map(([x, y]) => runtime.pointerPassesDisplayMasks(preloader, x, y))).toEqual(hits);
    }

    preloader.gotoAndStop(141);
    expect(mask.parent).toBe(preloader);
    expectStencil([0, 0, 640, 480], [true, true, false]);
    preloader.gotoAndStop(142);
    expect(mask.parent).toBeNull();
    expectStencil([0, 0, 640, 480], [true, true, false]);

    const holder = runtime.stage.addChild(new runtime.builtins.Sprite());
    holder.x = 500;
    holder.y = 480;
    holder.addChild(mask);
    expectStencil([180, 240, 820, 720], [false, true, true]);
    holder.removeChild(mask);
    expect(mask.parent).toBeNull();
    expectStencil([180, 240, 820, 720], [false, true, true]);

    preloader.mask = null;
    expect(preloader.mask).toBeNull();
    expect(runtime.pointerPassesDisplayMasks(preloader, 50, 50)).toBe(true);
    preloader.mask = mask;
    expectStencil([-320, -240, 320, 240], [true, false, false]);
  });

  it('recycles older assigned stencils while compositing every mask in order', () => {
    const { Canvas } = recordCanvases();
    const ctx = new Canvas(80, 50).getContext('2d');
    const stencils = Array.from({ length: 12 }, (_, id) => ({ displayObject: { id } }));
    const masks = stencils.flatMap(stencil => [stencil, stencil]).concat(stencils[0]);
    const painted = [];
    const composited = [];
    let allocations = 0;
    ctx.drawImage = function (source) {
      composited.push([source.stencilId, this.globalCompositeOperation]);
    };
    const document = {
      createElement() {
        allocations++;
        return new Canvas(80, 50);
      },
    };
    const runtime = {
      paintStageMask(context, mask) {
        painted.push(mask.id);
        context.canvas.stencilId = mask.id;
      },
    };
    const engine = generateTimelineEngine({}, { stageW: 80, stageH: 50, frameCount: 1 });
    const composite = new Function('document', '__swoof_swflib', `
      var STAGE_WIDTH = 80, STAGE_HEIGHT = 50;
      ${engine}
      stencilSurfaces = new Map();
      return compositeTimelineMasks;
    `)(document, runtime);

    composite(ctx, masks, 0);

    expect(allocations).toBeLessThanOrEqual(5);
    expect(painted).toEqual([...stencils.map(stencil => stencil.displayObject.id), 0]);
    expect(composited).toEqual(masks.map(stencil => [stencil.displayObject.id, 'destination-in']));
    expect(ctx.globalCompositeOperation).toBe('source-over');
  });

  it('paints root and nested AS3 placement matrices through timeline moves and script edits', () => {
    const { Path2D, Canvas } = recordCanvases();
    const ctx = new Canvas(100, 80).getContext('2d');
    ctx.fillRect = ctx.clearRect = () => {};
    const paints = [];
    ctx.fill = () => paints.push(ctx.getTransform());
    const placeAt = x => ({ a: 1, b: 0, c: 1, d: 1, tx: x * 20, ty: 0 });
    const engine = generateTimelineEngine({
      frames: [
        { frameIndex: 0, places: [{ characterId: 1, depth: 1, name: 'holder', matrix: placeAt(10) }] },
        { frameIndex: 1, places: [{ move: true, depth: 1, matrix: placeAt(20) }] },
        { frameIndex: 2, places: [{ move: true, depth: 1, matrix: placeAt(30) }] },
      ],
      characters: {
        1: { type: 'sprite', frames: [{ places: [{ characterId: 2, depth: 1, name: 'art', matrix: placeAt(4) }] }] },
        2: { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 },
          draws: [{ path: [['M', 0, 0], ['L', 10, 0], ['L', 0, 10], ['Z']],
          fill: { type: 'solid', color: '#f00' } }] },
      },
    }, { stageW: 100, stageH: 80, frameCount: 3 });
    const sandbox = {
      ctx, Path2D, loaded: {}, STAGE_WIDTH: 100, STAGE_HEIGHT: 80, FRAME_RATE: 30, BACKGROUND: '#000',
      document: { getElementById: () => null, createElement: () => null }, requestAnimationFrame: () => 1,
    };
    sandbox.window = sandbox;
    const { main, timeline } = runInNewContext(`
      ${SWFLIB_SOURCE}
      ${engine}
      var main = __swoof_swflib.stage.addChild(new __swoof_swflib.builtins.MovieClip());
      main._swoofHostTimeline = true;
      window.__swoof = { main };
      timeline.enter();
      ({ main, timeline });
    `, sandbox);

    timeline.render();
    expect(paints.at(-1)).toEqual({ a: 1, b: 0, c: 2, d: 1, e: 14, f: 0 });
    expect(main.holder.transform.pixelBounds).toMatchObject({ x: 14, y: 0, width: 30, height: 10 });
    timeline.gotoAndStop(2);
    expect(main.holder.x).toBe(20);
    expect(paints.at(-1)).toEqual({ a: 1, b: 0, c: 2, d: 1, e: 24, f: 0 });

    main.holder.x = 40;
    main.holder.art.scaleX = 2;
    timeline.gotoAndStop(3);
    expect(main.holder.x).toBe(40);
    expect(paints.at(-1)).toEqual({ a: 2, b: 0, c: 2, d: 1, e: 44, f: 0 });
    expect(main.holder.art.transform.pixelBounds).toMatchObject({ x: 44, y: 0, width: 40, height: 10 });
  });

  it('paints an assigned authored stencil from another branch and shares its fill geometry with pointer hits', () => {
    const { fills, strokes, blits, Path2D, Canvas } = recordCanvases();
    const canvas = new Canvas(80, 50);
    const ctx = canvas.getContext('2d');
    ctx.fillRect = ctx.clearRect = () => {};
    const translate = (x, y) => ({ a: 1, b: 0, c: 0, d: 1, tx: x * 20, ty: y * 20 });
    const path = [['M', 0, 0], ['L', 10, 0], ['L', 0, 10], ['Z']];
    const engine = generateTimelineEngine({
      frames: [{ places: [
        { characterId: 1, depth: 1, name: 'target', matrix: translate(10, 4) },
        { characterId: 2, depth: 2, name: 'holder', matrix: translate(7, 3) },
      ] }],
      characters: {
        1: { type: 'sprite', frames: [{ places: [{ characterId: 4, depth: 1 }] }] },
        2: { type: 'sprite', frames: [{ places: [{ characterId: 3, depth: 1, name: 'stencil', matrix: translate(4, 5) }] }] },
        3: { type: 'sprite', frames: [{ places: [{ characterId: 5, depth: 1, matrix: translate(2, 0) }] }] },
        4: { type: 'shape', draws: [{ path, fill: { type: 'solid', color: '#f00' } }] },
        5: { type: 'shape', draws: [{ path, fill: { type: 'solid', color: '#0f0' }, stroke: { width: 4, color: '#f0f' } }] },
      },
    }, { stageW: 80, stageH: 50, frameCount: 1 });
    const sandbox = {
      ctx, Path2D, loaded: [], STAGE_WIDTH: 80, STAGE_HEIGHT: 50, FRAME_RATE: 30, BACKGROUND: '#000',
      document: {
        getElementById: () => null,
        createElement() {
          const scratch = new Canvas(80, 50);
          scratch.ctx.fillRect = scratch.ctx.clearRect = () => {};
          return scratch;
        },
      },
      requestAnimationFrame: () => 1,
    };
    sandbox.window = sandbox;
    const { runtime, main, timeline } = runInNewContext(`
      ${SWFLIB_SOURCE}
      ${engine}
      var runtime = __swoof_swflib;
      var main = runtime.stage.addChild(new runtime.builtins.MovieClip());
      main._swoofHostTimeline = true;
      window.__swoof = { main };
      timeline.enter();
      ({ runtime, main, timeline });
    `, sandbox);

    fills.length = strokes.length = blits.length = 0;
    main.target.mask = main.holder.stencil;
    timeline.render();
    expect(fills).toEqual([[10, 1, '#f00'], [13, 1, '#fff']]);
    expect(strokes).toEqual([]);
    expect(blits.filter(([op]) => op === 'destination-in')).toHaveLength(1);
    expect(runtime.pointerPassesDisplayMasks(main.target, 14, 9)).toBe(true);
    expect(runtime.pointerPassesDisplayMasks(main.target, 20, 15)).toBe(false);
    expect(runtime.pointerPassesDisplayMasks(main.holder.stencil, 14, 9)).toBe(false);

    fills.length = strokes.length = blits.length = 0;
    main.holder.stencil.x = 6;
    timeline.render();
    expect(fills).toEqual([[10, 1, '#f00'], [15, 1, '#fff']]);
    expect(runtime.pointerPassesDisplayMasks(main.target, 14, 9)).toBe(false);

    fills.length = strokes.length = blits.length = 0;
    main.target.mask = null;
    timeline.render();
    expect(fills.map(([, , color]) => color)).toEqual(['#f00', '#0f0']);
    expect(strokes).toHaveLength(1);
    expect(blits.some(([op]) => op === 'destination-in')).toBe(false);

    fills.length = strokes.length = blits.length = 0;
    const nativeStencil = main.holder.addChild(new runtime.builtins.Shape());
    nativeStencil.x = 3;
    nativeStencil.graphics.beginFill(0x0000ff);
    nativeStencil.graphics.drawRect(0, 0, 5, 5);
    main.holder.stencil.visible = false;
    main.target.mask = nativeStencil;
    timeline.render();
    expect(fills).toEqual([[10, 1, '#f00'], [10, 1, '#fff']]);
    expect(strokes).toEqual([]);
    expect(blits.filter(([op]) => op === 'destination-in')).toHaveLength(1);

    fills.length = strokes.length = blits.length = 0;
    main.target.mask = null;
    main.holder.stencil.visible = true;
    nativeStencil.mask = main.holder.stencil;
    timeline.render();
    expect(fills.map(([x, , color]) => [x, color])).toEqual([[10, '#f00'], [10, '#0000ff'], [15, '#fff']]);
    expect(strokes).toEqual([]);
    expect(blits.filter(([op]) => op === 'destination-in')).toHaveLength(1);
  });

  it('shares an AVM1 root transform between static paint, timeline masks, pointer hits and dragging', () => {
    const { fills, Path2D, Canvas } = recordCanvases();
    const handlers = {};
    const stage = new Canvas(180, 100);
    stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 180, height: 100 });
    stage.style = {};
    stage.focus = () => {};
    stage.addEventListener = (type, handler) => { (handlers[type] ||= []).push(handler); };
    const canvas = () => {
      const canvas = new Canvas(180, 100);
      canvas.ctx.fillRect = canvas.ctx.clearRect = () => {};
      return canvas;
    };
    const shape = (color, size) => ({ type: 'shape', bounds: { x: 0, y: 0, w: size, h: size },
      draws: [{ fill: { type: 'solid', color },
        path: [['M', 0, 0], ['L', size, 0], ['L', 0, size], ['Z']] }] });
    const place = (depth, characterId, x, y, props) => ({
      depth, characterId, matrix: { a: 1, b: 0, c: 0, d: 1, tx: x * 20, ty: y * 20 }, ...props,
    });
    const engine = generateTimelineEngine({
      frames: [{ places: [
        place(1, 1, 8, 4, { name: 'stencil', clipDepth: 2 }),
        place(2, 4, 7, 4, { name: 'target' }),
        place(3, 3, 60, 14),
      ] }],
      characters: {
        1: shape('#00ff00', 5), 2: shape('#ff0000', 10), 3: shape('#aabbcc', 10),
        4: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 2 }] }] },
      },
    }, { stageW: 180, stageH: 100, frameCount: 1, sharedFactory: true });
    const context = {
      ctx: stage.getContext('2d'), Path2D, loaded: {}, ASSETS: [], SYMBOL_CLASSES: [], EXPORT_ASSETS: [],
      STAGE_WIDTH: 180, STAGE_HEIGHT: 100, FRAME_RATE: 30, BACKGROUND: '#000', PointerEvent: class {},
      document: { readyState: 'complete', getElementById: id => id === 'stage' ? stage : null, createElement: canvas },
      requestAnimationFrame: () => 1,
    };
    context.ctx.fillRect = context.ctx.clearRect = () => {};
    context.window = context;
    const { root, timeline } = runInNewContext(`
      ${SWFLIB_SOURCE}
      __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
      __swoof_swflib.createTimelineEngine = ${timelineEngineFactorySource()};
      __swoof_swflib.createAvm1Runtime = ${AVM1_RUNTIME_FACTORY_SOURCE};
      var __swoof_root = {};
      ${engine}
      ${AVM1_RUNTIME_BOOTSTRAP}
      window.__swoof = { root };
      timeline.enter();
      ({ root, timeline });
    `, context);
    root._x = 30;
    root._y = 15;
    root._xscale = 150;
    root._yscale = 200;
    let presses = 0;
    root.target.onPress = () => presses++;
    fills.length = 0;
    timeline.render();
    expect(fills).toContainEqual([40.5, 1, '#ff0000']);
    expect(fills).toContainEqual([42, 1, '#fff']);
    expect(fills).toContainEqual([120, 1, '#aabbcc']);

    expect(root.target.localToGlobal({ x: 2, y: 2 })).toEqual({ x: 43.5, y: 27 });
    expect(root.target.globalToLocal({ x: 43.5, y: 27 })).toEqual({ x: 2, y: 2 });
    expect(root.target.hitTest(9, 6, true)).toBe(true);
    const click = (x, y) => {
      for (const type of ['pointerdown', 'pointerup']) {
        const event = { clientX: x, clientY: y, button: 0, pointerId: 1, isPrimary: true,
          buttons: type === 'pointerdown' ? 1 : 0, preventDefault() {} };
        for (const handler of handlers[type] || []) handler(event);
      }
    };
    click(48, 31); // Inside the target fill, outside the stencil.
    expect(presses).toBe(0);
    click(43.5, 27);
    expect(presses).toBe(1);
    expect([root._xmouse, root._ymouse]).toEqual([9, 6]);

    root.target.startDrag(true);
    expect([root.target._x, root.target._y]).toEqual([9, 6]);
    root.target.stopDrag();
  });

  it('clips an AVM1 authored target and its dynamic descendants to a moving script stencil', () => {
    const { fills, strokes, blits, croppedBlits, Path2D, Canvas } = recordCanvases();
    const handlers = {};
    const stage = new Canvas(80, 50);
    stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 80, height: 50 });
    stage.style = {};
    stage.focus = () => {};
    stage.addEventListener = (type, handler) => { (handlers[type] ||= []).push(handler); };
    const ctx = stage.getContext('2d');
    ctx.fillRect = ctx.clearRect = () => {};
    const engine = generateTimelineEngine({
      frames: [
        { frameIndex: 0, places: [{ characterId: 1, depth: 1, name: 'target' }] },
        { frameIndex: 1, removes: [1], places: [
          { characterId: 3, depth: 1, name: 'timelineStencil', clipDepth: 2 },
          { characterId: 1, depth: 2, name: 'behind' },
        ] },
      ],
      characters: {
        1: { type: 'sprite', frames: [{ places: [{ characterId: 2, depth: 1 }] }] },
        2: { type: 'shape', draws: [{ fill: { type: 'solid', color: '#f00' },
          path: [['M', 0, 0], ['L', 40, 0], ['L', 40, 40], ['L', 0, 40], ['Z']] }] },
        3: { type: 'sprite', frames: [{ places: [{ characterId: 4, depth: 1 }] }] },
        4: { type: 'shape', draws: [{ fill: { type: 'solid', color: '#0f0' },
          path: [['M', 0, 0], ['L', 10, 0], ['L', 0, 10], ['Z']] }] },
      },
    }, { stageW: 80, stageH: 50, frameCount: 2, sharedFactory: true });
    const sandbox = {
      ctx, Path2D, loaded: {}, ASSETS: [], SYMBOL_CLASSES: [], EXPORT_ASSETS: [],
      STAGE_WIDTH: 80, STAGE_HEIGHT: 50, FRAME_RATE: 30, BACKGROUND: '#000',
      document: {
        readyState: 'complete',
        getElementById: id => id === 'stage' ? stage : null,
        createElement() {
          const scratch = new Canvas(80, 50);
          scratch.ctx.fillRect = scratch.ctx.clearRect = () => {};
          return scratch;
        },
      },
      requestAnimationFrame: () => 1,
    };
    sandbox.window = sandbox;
    const { root, timeline, stencil, dynamic, clicks } = runInNewContext(`
      ${SWFLIB_SOURCE}
      __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
      __swoof_swflib.createTimelineEngine = ${timelineEngineFactorySource()};
      __swoof_swflib.createAvm1Runtime = ${AVM1_RUNTIME_FACTORY_SOURCE};
      var __swoof_root = {};
      ${engine}
      ${AVM1_RUNTIME_BOOTSTRAP}
      window.__swoof = { root };
      timeline.enter();
      var clicks = [];
      root.target.onPress = function () { clicks.push('target'); };
      var dynamic = root.target.createEmptyMovieClip('dynamic', 2);
      dynamic.x = 4;
      dynamic.beginFill(0x0000ff);
      dynamic.drawRect(0, 0, 40, 40);
      var holder = root.createEmptyMovieClip('holder', 5);
      holder.x = 11;
      holder.scaleX = 200;
      var stencil = holder.createEmptyMovieClip('stencil', 1);
      stencil.x = 3;
      stencil.y = 10;
      stencil._visible = false;
      stencil.alpha = 0;
      stencil.lineStyle(8, 0x00ff00);
      stencil.beginFill(0x00ff00);
      stencil.moveTo(0, 0);
      stencil.lineTo(10, 0);
      stencil.lineTo(0, 10);
      stencil.endFill();
      var hiddenChild = stencil.createEmptyMovieClip('hiddenChild', 2);
      hiddenChild.x = 9;
      hiddenChild._visible = false;
      hiddenChild.beginFill(0xffff00);
      hiddenChild.drawRect(0, 0, 2, 8);
      hiddenChild.endFill();
      root.target.setMask('/holder/stencil');
      ({ root, timeline, stencil, dynamic, clicks });
    `, sandbox);
    const press = (x, y) => handlers.mousedown.forEach(listener => listener({ clientX: x, clientY: y, button: 0 }));
    const reset = () => { fills.length = strokes.length = blits.length = 0; };

    reset();
    timeline.render();
    expect(fills).toEqual([[0, 1, '#f00'], [4, 1, 'rgba(0,0,255,1)'], [17, 1, '#fff']]);
    expect(strokes).toEqual([]);
    expect(blits.filter(([op]) => op === 'destination-in')).toHaveLength(1);
    press(19, 13);
    press(29, 17); // Within the stencil bounds and stroke, outside its fill.
    press(36, 13); // Inside the hidden descendant but outside the stencil's own fill.
    expect(clicks).toEqual(['target']);

    reset();
    stencil.x = 5;
    dynamic.setMask(stencil); // Transfer ownership away from the authored target.
    expect(root.target._swoofMask).toBeUndefined();
    timeline.render();
    expect(fills).toEqual([[0, 1, '#f00'], [4, 1, 'rgba(0,0,255,1)'], [21, 1, '#fff']]);
    expect(blits.filter(([op]) => op === 'destination-in')).toHaveLength(1);

    reset();
    stencil.removeMovieClip();
    expect(dynamic._swoofMask).toBeUndefined();
    timeline.render();
    expect(fills).toEqual([[0, 1, '#f00'], [4, 1, 'rgba(0,0,255,1)']]);
    expect(blits.some(([op]) => op === 'destination-in')).toBe(false);

    const authoredStencil = root.attachMovie(3, 'authoredStencil', 9);
    authoredStencil.x = 7;
    authoredStencil._visible = false;
    root.target.setMask(authoredStencil);
    reset();
    timeline.render();
    expect(fills).toEqual([[0, 1, '#f00'], [4, 1, 'rgba(0,0,255,1)'], [7, 1, '#fff']]);
    expect(root.target.hitTest(8, 1, true)).toBe(true);
    expect(root.target.hitTest(16, 7, true)).toBe(false);
    authoredStencil.removeMovieClip();

    const rectMask = root.createEmptyMovieClip('rectMask', 9);
    rectMask.x = 17.25;
    rectMask.y = 10.5;
    rectMask.beginFill(0xffffff);
    rectMask.drawRect(0, 0, 8, 2);
    rectMask.endFill();
    root.target.setMask(rectMask);
    reset();
    croppedBlits.length = 0;
    timeline.render();
    expect(fills).toEqual([[0, 1, '#f00'], [4, 1, 'rgba(0,0,255,1)'], [17.25, 1, '#fff']]);
    expect(croppedBlits).toEqual([
      ['destination-in', 16, 9, 11, 5, 16, 9, 11, 5],
      ['source-over', 16, 9, 11, 5, 16, 9, 11, 5],
    ]);
    rectMask.removeMovieClip();

    timeline.gotoAndStop(2);
    reset();
    timeline.render();
    expect(fills).toEqual([[0, 1, '#f00'], [0, 1, '#fff']]);
    expect(blits.filter(([op]) => op === 'destination-in')).toHaveLength(1);

    reset();
    const replacement = root.createEmptyMovieClip('replacement', 8);
    replacement.beginFill(0xff0000);
    replacement.drawRect(0, 0, 5, 5);
    root.timelineStencil.setMask(replacement);
    timeline.render();
    expect(fills).toEqual([[0, 1, '#0f0'], [0, 1, '#fff'], [0, 1, '#f00']]);
    expect(blits.filter(([op]) => op === 'destination-in')).toHaveLength(1);

    reset();
    replacement.removeMovieClip();
    timeline.render();
    expect(fills).toEqual([[0, 1, '#0f0'], [0, 1, '#f00']]);
    expect(blits.some(([op]) => op === 'destination-in')).toBe(false);
  });
});

it('paints a programmatically mounted linked MovieClip alongside one tag-placed instance', () => {
  const { fills, Path2D, Canvas } = recordCanvases();
  const ctx = new Canvas(80, 50).getContext('2d');
  ctx.fillRect = ctx.clearRect = ctx.beginPath = ctx.rect = ctx.clip = () => {};
  const path = [['M', 0, 0], ['L', 15, 0], ['L', 0, 15], ['Z']];
  const engine = generateTimelineEngine({
    frames: [{ places: [{ characterId: 1, depth: 1, name: 'authored' }] }],
    characters: {
      1: { type: 'sprite', frames: [{ places: [{ characterId: 2, depth: 1 },
        { characterId: 3, depth: 2, name: 'field' }] }] },
      2: { type: 'shape', draws: [{ path, fill: { type: 'solid', color: '#f00' } }] },
      3: { type: 'text', kind: 'edit', bounds: { x: 0, y: 0, w: 30, h: 12 },
        editable: false, text: '', font: 'Arial', fontSize: 12 },
    },
  }, { stageW: 80, stageH: 50, frameCount: 1 });
  const sandbox = {
    ctx, Path2D, STAGE_WIDTH: 80, STAGE_HEIGHT: 50, FRAME_RATE: 30, BACKGROUND: '#000',
    SYMBOL_CLASSES: [{ id: 1, name: 'Fixture' }], loaded: [],
  };
  sandbox.window = sandbox;
  const result = runInNewContext(`
    ${SWFLIB_SOURCE}
    class Fixture extends MovieClip {
      constructor() { super(); globalThis.__swoof_bindAs3SymbolInstance(this); }
    }
    Fixture.__swoofQualifiedName = 'Fixture';
    globalThis.Fixture = Fixture;
    ${engine}
    const main = __swoof_swflib.stage.addChild(new MovieClip());
    main._swoofHostTimeline = true;
    window.__swoof = { main };
    timeline.enter();
    const card = new Fixture();
    card.x = 14;
    main.addChild(card);
    ({ timeline, card, nativeTextField: card.field instanceof TextField, initialText: card.field.text });
  `, sandbox);
  expect(result.nativeTextField).toBe(true);
  expect(result.initialText).toBe('');
  fills.length = 0;
  result.timeline.render();
  expect(fills).toEqual([[0, 1, '#f00'], [14, 1, '#f00']]);
});
