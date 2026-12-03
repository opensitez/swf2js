import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SymbolTable } from '../decoder/symbol-table.js';
import { TAG } from '../decoder/tag-types.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

function fixture() {
  const log = [];
  class Canvas {
    constructor(width = 40, height = 30) {
      this.width = width;
      this.height = height;
      const stack = [];
      this.ctx = {
        canvas: this,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        fillStyle: '',
        matrix: [1, 0, 0, 1, 0, 0],
        getTransform() {
          const [a, b, c, d, e, f] = this.matrix;
          return { a, b, c, d, e, f };
        },
        setTransform(...matrix) { this.matrix = matrix; },
        transform(a, b, c, d, x, y) {
          const [m, n, j, k, tx, ty] = this.matrix;
          this.matrix = [m * a + j * b, n * a + k * b, m * c + j * d, n * c + k * d,
            m * x + j * y + tx, n * x + k * y + ty];
        },
        translate(x, y) { this.transform(1, 0, 0, 1, x, y); },
        save() { stack.push([this.globalAlpha, this.globalCompositeOperation, this.fillStyle, this.matrix]); },
        restore() { [this.globalAlpha, this.globalCompositeOperation, this.fillStyle, this.matrix] = stack.pop(); },
        clearRect() {},
        beginPath() {},
        rect(...rect) { log.push(['viewport', ...this.matrix, ...rect]); },
        clip() {},
        fillRect(...rect) { log.push(['rect', this.globalCompositeOperation, this.globalAlpha, this.fillStyle, ...rect]); },
        fill() { log.push(['vector', this.globalAlpha, this.fillStyle, ...this.matrix]); },
        drawImage(image) { log.push([image.kind || 'composite', this.globalAlpha, ...this.matrix]); },
        isPointInPath(path, x, y) { return path.circle && Math.hypot(x - path.circle.x, y - path.circle.y) <= path.circle.r; },
      };
    }
    getContext() { return this.ctx; }
  }
  class Path2D {
    rect() {}
    moveTo() {}
    lineTo() {}
    closePath() {}
    arc(x, y, r) { this.circle = { x, y, r }; }
  }
  const canvas = new Canvas();
  const sandbox = {
    OffscreenCanvas: Canvas, Path2D, ctx: canvas.getContext(),
    document: { getElementById: () => null, createElement: () => new Canvas() },
    requestAnimationFrame: () => 1,
    STAGE_WIDTH: canvas.width, STAGE_HEIGHT: canvas.height, BACKGROUND: '#000', FRAME_RATE: 24,
  };
  return { canvas, sandbox, log };
}

describe('opaque bitmap surfaces', () => {
  it('uses the stationary scroll viewport for stage bounds and overlap tests', () => {
    const { sandbox } = fixture();
    const { builtins: { Matrix, Rectangle, Shape, Sprite } } =
      runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', sandbox);
    const stageSpace = new Sprite(), clip = new Sprite();
    const overflow = new Shape();
    overflow.graphics.lineStyle(4);
    overflow.graphics.beginFill(0xff0000);
    overflow.graphics.drawRect(-100, -100, 200, 200);
    expect(overflow.getBounds(overflow)).toEqual(new Rectangle(-102, -102, 204, 204));
    expect(overflow.getRect(overflow)).toEqual(new Rectangle(-100, -100, 200, 200));
    clip.addChild(overflow);
    stageSpace.addChild(clip);
    clip.transform.matrix = new Matrix(0, 2, -1, 0, 20, 5);
    clip.scrollRect = new Rectangle(8, 1, 6, 4);
    expect(clip.getBounds(clip)).toEqual(new Rectangle(0, 0, 6, 4));
    expect(clip.getRect(stageSpace)).toEqual(new Rectangle(17, -11, 4, 12));
    expect(stageSpace.getBounds(stageSpace)).toEqual(new Rectangle(16, 5, 4, 12));
    expect(clip.transform.pixelBounds).toEqual(new Rectangle(16, 5, 4, 12));
    expect(stageSpace.transform.pixelBounds).toEqual(clip.transform.pixelBounds);
    const targetSpace = new Sprite();
    targetSpace.transform.matrix = new Matrix(2, 0, 0, 1, 10, 0);
    expect(clip.getBounds(targetSpace)).toEqual(new Rectangle(3.5, -11, 2, 12));

    clip.removeChild(overflow);
    const probe = new Shape();
    probe.graphics.beginFill(0);
    probe.graphics.drawRect(17, 8, 1, 1);
    expect(clip.hitTestObject(probe)).toBe(true);
    probe.y = -14;
    expect(clip.hitTestObject(probe)).toBe(false);

    stageSpace.scrollRect = new Rectangle(3, 2, 50, 40);
    clip.scrollRect = new Rectangle(18, 3, 6, 4);
    expect(clip.transform.pixelBounds).toEqual(new Rectangle(13, 3, 4, 12));
    expect(stageSpace.transform.pixelBounds).toEqual(new Rectangle(0, 0, 50, 40));
    clip.scrollRect = new Rectangle(18, 3, 0, 4);
    expect(clip.hitTestObject(probe)).toBe(false);
  });
  it('scrolls nested programmatic content and uses the viewport for coordinate conversion and hits', () => {
    const { canvas, sandbox, log } = fixture();
    const { builtins: { Matrix, Point, Rectangle, Shape, Sprite }, renderDisplayTree } =
      runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', sandbox);
    const container = new Sprite();
    const child = new Shape();
    child.x = 2;
    child.graphics.beginFill(0xff0000);
    child.graphics.drawRect(0, 0, 28, 10);
    container.addChild(child);
    container.transform.matrix = new Matrix(0, 2, -1, 0, 20, 5);
    const viewport = new Rectangle(8.8, 1.2, 6, 4);
    container.scrollRect = viewport;
    viewport.x = 100;
    container.scrollRect.y = 100;
    expect(container.scrollRect.x).toBe(8.8);
    expect(container.scrollRect.y).toBe(1.2);
    renderDisplayTree(canvas.ctx, container, 0);
    expect(log.splice(0)).toEqual([
      ['viewport', 0, 2, -1, 0, 20, 5, 0, 0, 6, 4],
      ['vector', 1, '#ff0000', 0, 2, -1, 0, 21, -7],
    ]);
    const global = child.localToGlobal(new Point(8, 2));
    expect(global).toMatchObject({ x: 19, y: 9 });
    expect(child.globalToLocal(global)).toMatchObject({ x: 8, y: 2 });
    expect(child.hitTestPoint(19, 9, false)).toBe(true);
    expect(child.hitTestPoint(19, 19, false)).toBe(false);
    expect(container.getObjectsUnderPoint(new Point(19, 19))).toHaveLength(0);
    expect(child.hitTestPoint(19, 15, false)).toBe(true);
    child.scrollRect = new Rectangle(4, 0, 10, 4);
    expect(child.hitTestPoint(19, 9, false)).toBe(true);
    expect(child.hitTestPoint(19, 15, false)).toBe(false);
    child.scrollRect = null;

    container.scrollRect = new Rectangle(14, 1, 6, 4);
    expect(child.globalToLocal(global)).toMatchObject({ x: 14, y: 2 });
    container.scrollRect = new Rectangle(0, 0, 0, 4);
    renderDisplayTree(canvas.ctx, container, 0);
    expect(log).toHaveLength(0);
    expect(child.hitTestPoint(19, 9, false)).toBe(false);

    container.scrollRect = null;
    expect(child.hitTestPoint(19, 19, false)).toBe(true);
  });
  it('rasterizes cached vectors in the local affine matrix and places them with its inverse', () => {
    const { canvas, sandbox, log } = fixture();
    const { builtins, renderDisplayTree } = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', sandbox);
    const shape = new builtins.Shape();
    expect(shape.cacheAsBitmapMatrix).toBeNull();
    shape.cacheAsBitmapMatrix = new builtins.Matrix(2, 0, 0, 2, 5, 6);
    shape.graphics.beginFill(0x0088ff);
    shape.graphics.drawRect(0, 0, 4, 6);
    shape.x = 7;
    shape.y = 8;
    renderDisplayTree(canvas.ctx, shape, 0);
    expect(log.splice(0)).toEqual([['vector', 1, '#0088ff', 1, 0, 0, 1, 7, 8]]);

    shape.cacheAsBitmap = true;
    renderDisplayTree(canvas.ctx, shape, 0);
    expect(log.splice(0)).toEqual([
      ['vector', 1, '#0088ff', 2, 0, 0, 2, 1, 1],
      ['composite', 1, 0.5, 0, 0, 0.5, 6.5, 7.5],
    ]);
    shape.transform.matrix = new builtins.Matrix(0, 1, -1, 0, 15, 8);
    shape.alpha = 0.5;
    renderDisplayTree(canvas.ctx, shape, 0);
    expect(log.splice(0)).toEqual([['composite', 0.5, 0, 0.5, -0.5, 0, 15.5, 7.5]]);

    shape.cacheAsBitmapMatrix.a = 4;
    renderDisplayTree(canvas.ctx, shape, 0);
    expect(log.splice(0)[0]).toEqual(['vector', 1, '#0088ff', 4, 0, 0, 2, 1, 1]);
    shape.graphics.clear();
    shape.graphics.beginFill(0xff0000);
    shape.graphics.drawRect(0, 0, 4, 6);
    renderDisplayTree(canvas.ctx, shape, 0);
    expect(log.splice(0)[0]).toEqual(['vector', 1, '#ff0000', 4, 0, 0, 2, 1, 1]);
  });

  it('reuses locked BitmapData and repaints directly after unlock', () => {
    const { canvas, sandbox, log } = fixture();
    const { builtins, renderDisplayTree } = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', sandbox);
    const source = new builtins.BitmapData(6, 8, true, 0xff0000ff);
    const bitmap = new builtins.Bitmap(source);
    source._canvas.kind = 'live bitmap';
    bitmap.cacheAsBitmap = true;
    bitmap.cacheAsBitmapMatrix = new builtins.Matrix(2, 0, 0, 2);
    log.length = 0;
    renderDisplayTree(canvas.ctx, bitmap, 0);
    expect(log.splice(0).map(entry => entry[0])).toEqual(['live bitmap']);
    source.lock();
    source._lockedDisplayImage.kind = 'locked bitmap';
    log.length = 0;
    renderDisplayTree(canvas.ctx, bitmap, 0);
    expect(log.splice(0).map(entry => entry[0])).toEqual(['locked bitmap', 'composite']);
    bitmap.x = 12;
    renderDisplayTree(canvas.ctx, bitmap, 0);
    expect(log.splice(0).map(entry => entry[0])).toEqual(['composite']);
    source.unlock();
    renderDisplayTree(canvas.ctx, bitmap, 0);
    expect(log.splice(0).map(entry => entry[0])).toEqual(['live bitmap']);
  });

  it('paints an intrinsic circle backdrop without expanding shape hits and reuses the cached raster across alpha changes', () => {
    const { canvas, sandbox, log } = fixture();
    const { builtins, renderDisplayTree } = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', sandbox);
    const shape = new builtins.Shape();
    shape.x = 5;
    shape.y = 6;
    shape.graphics.beginFill(0x0088ff);
    shape.graphics.drawCircle(5, 5, 5);
    shape.opaqueBackground = 0xff0000;
    shape.cacheAsBitmap = true;
    shape.alpha = 0.5;
    renderDisplayTree(canvas.ctx, shape, 0);
    expect(log.splice(0)).toEqual([
      ['vector', 1, '#0088ff', 1, 0, 0, 1, 5, 6],
      ['rect', 'destination-over', 1, '#ff0000', 5, 6, 10, 10],
      ['composite', 0.5, 1, 0, 0, 1, 0, 0],
    ]);
    expect(shape.hitTestPoint(10, 11, true)).toBe(true);
    expect(shape.hitTestPoint(5, 6, true)).toBe(false);

    shape.alpha = 0.75;
    renderDisplayTree(canvas.ctx, shape, 0);
    expect(log.splice(0)).toEqual([['composite', 0.75, 1, 0, 0, 1, 0, 0]]);

    shape.opaqueBackground = 0;
    shape.x++;
    shape.graphics.clear();
    shape.graphics.beginFill(0xffff00);
    shape.graphics.drawRect(0, 0, 3, 4);
    renderDisplayTree(canvas.ctx, shape, 0);
    expect(log.splice(0)).toEqual([
      ['vector', 1, '#ffff00', 1, 0, 0, 1, 6, 6],
      ['rect', 'destination-over', 1, '#000000', 6, 6, 3, 4],
      ['composite', 0.75, 1, 0, 0, 1, 0, 0],
    ]);
    shape.cacheAsBitmap = false;
    shape.opaqueBackground = null;
    renderDisplayTree(canvas.ctx, shape, 0);
    expect(log).toEqual([['vector', 0.75, '#ffff00', 1, 0, 0, 1, 6, 6]]);
    shape.filters = [new builtins.BlurFilter()];
    expect(shape.cacheAsBitmap).toBe(true);
    shape.filters = [];
    expect(shape.cacheAsBitmap).toBe(false);
  });

  it('preserves authored background across moves and bypasses stale cache after an asset replacement or a disable tag', () => {
    const { sandbox, log } = fixture();
    const symbols = new SymbolTable();
    symbols.set(1, { type: 'Bitmap', characterId: 1 });
    const done = { type: 'ShowFrame' };
    const timelineData = buildDisplayList([
      { type: 'PlaceObject3', depth: 1, characterId: 1, opaqueBackground: { r: 12, g: 34, b: 56, a: 0 },
        cacheAsBitmap: true, matrix: { a: 1, d: 1, tx: 60, ty: 80 } }, done,
      { type: 'PlaceObject3', depth: 1, move: true }, done,
      { type: 'PlaceObject3', depth: 1, move: true, cacheAsBitmap: false }, done,
    ], symbols);
    sandbox.loaded = { 1: { kind: 'image', width: 7, height: 6 } };
    const timeline = runInNewContext(SWFLIB_SOURCE + '\n' + generateTimelineEngine(timelineData, {}) + '\ntimeline;', sandbox);
    const surfaceCalls = () => log.splice(0).filter(call => call[0] === 'image' || call[1] === 'destination-over');
    timeline.render();
    expect(surfaceCalls()).toEqual([
      ['image', 1, 1, 0, 0, 1, 3, 4],
      ['rect', 'destination-over', 1, '#0c2238', 3, 4, 7, 6],
    ]);
    timeline.gotoAndStop(2);
    expect(surfaceCalls()).toEqual([]);

    sandbox.loaded[1] = { kind: 'image', width: 8, height: 6 };
    timeline.render();
    expect(surfaceCalls()).toContainEqual(['rect', 'destination-over', 1, '#0c2238', 3, 4, 8, 6]);
    timeline.gotoAndStop(3);
    expect(surfaceCalls()).toContainEqual(['rect', 'destination-over', 1, '#0c2238', 3, 4, 8, 6]);
    timeline.render();
    expect(surfaceCalls()).toContainEqual(['rect', 'destination-over', 1, '#0c2238', 3, 4, 8, 6]);
  });

  it('preserves the editable text overlay and uses the overall backdrop opacity', () => {
    const { canvas, sandbox, log } = fixture();
    const { builtins, renderDisplayTree } = runInNewContext(SWFLIB_SOURCE + '\n__swoof_swflib;', sandbox);
    const field = new builtins.TextField();
    field.type = 'input';
    field.width = 20;
    field.height = 10;
    field.alpha = 0.5;
    field.opaqueBackground = 0xaabbcc;
    canvas.ctx.globalAlpha = 0.75;
    const overlays = [];
    renderDisplayTree(canvas.ctx, field, 0, false, null, false, false, false, (item, context) => {
      overlays.push([item, context.globalAlpha]);
      return true;
    });
    expect(overlays).toEqual([[field, 0.375]]);
    expect(log).toEqual([
      ['rect', 'destination-over', 1, '#aabbcc', 0, 0, 20, 10],
      ['composite', 0.375, 1, 0, 0, 1, 0, 0],
    ]);
  });

  it('draws nested PlaceObject3 background in the parent coordinate space', () => {
    const { sandbox, log } = fixture();
    const symbols = new SymbolTable();
    symbols.set(1, { type: 'Bitmap', characterId: 1 });
    symbols.set(2, { type: 'Sprite', characterId: 2, frameCount: 1, tags: [
      { code: TAG.PlaceObject3, data: Uint8Array.of(2, 0x44, 1, 0, 1, 0, 1, 12, 34, 56, 255) },
      { code: TAG.ShowFrame, data: new Uint8Array() },
    ] });
    const timelineData = buildDisplayList([
      { type: 'PlaceObject2', depth: 1, characterId: 2, matrix: { a: 2, d: 1, tx: 100, ty: 60 } },
      { type: 'ShowFrame' },
    ], symbols);
    sandbox.loaded = { 1: { kind: 'image', width: 4, height: 3 } };
    const timeline = runInNewContext(SWFLIB_SOURCE + '\n' + generateTimelineEngine(timelineData, {}) + '\ntimeline;', sandbox);
    timeline.render();
    expect(log).toContainEqual(['rect', 'destination-over', 1, '#0c2238', 5, 3, 8, 3]);
    log.length = 0;
    timeline.render();
    expect(log.some(call => call[1] === 'destination-over')).toBe(false);
  });

  it('publishes authored flags on a named instance and restores defaults on an earlier frame', () => {
    const { sandbox } = fixture();
    const symbols = new SymbolTable();
    symbols.set(1, { type: 'Bitmap', characterId: 1 });
    const done = { type: 'ShowFrame' };
    const timelineData = buildDisplayList([
      { type: 'PlaceObject2', depth: 1, characterId: 1, name: 'art' }, done,
      { type: 'PlaceObject3', depth: 1, move: true, cacheAsBitmap: true,
        opaqueBackground: { r: 12, g: 34, b: 56, a: 255 } }, done,
      { type: 'PlaceObject3', depth: 1, move: true }, done,
    ], symbols);
    sandbox.loaded = { 1: { kind: 'image', width: 4, height: 3 } };
    sandbox.root = {};
    const timeline = runInNewContext(SWFLIB_SOURCE + '\n' + generateTimelineEngine(timelineData, {}) + '\ntimeline;', sandbox);
    timeline.enterFrameScripts();
    expect(sandbox.root.art.opaqueBackground).toBeNull();
    timeline.gotoAndStop(2);
    timeline.enterFrameScripts();
    expect(sandbox.root.art).toMatchObject({ opaqueBackground: 0x0c2238, cacheAsBitmap: true });
    sandbox.root.art.opaqueBackground = 0x998877;
    timeline.gotoAndStop(3);
    timeline.enterFrameScripts();
    expect(sandbox.root.art.opaqueBackground).toBe(0x998877);
    timeline.gotoAndStop(1);
    timeline.enterFrameScripts();
    expect(sandbox.root.art).toMatchObject({ opaqueBackground: null, cacheAsBitmap: false });
  });
});
