import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { AVM1_RUNTIME_BOOTSTRAP, AVM1_RUNTIME_FACTORY_SOURCE, AVM1_RUNTIME_STUB, SWFLIB_SOURCE } from '../runtime/index.js';
import { generateTimelineEngine, timelineEngineFactorySource, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

function setup() {
  const draws = [];
  const clips = [];
  const transformed = [];
  class Canvas {
    constructor(width, height) {
      Object.assign(this, { width, height });
      let matrix = [1, 0, 0, 1, 0, 0];
      const stack = [];
      this.context = {
        canvas: this,
        globalAlpha: 1,
        setTransform(...newMatrix) { matrix = newMatrix; },
        transform(a, b, c, d, x, y) {
          const [pa, pb, pc, pd, px, py] = matrix;
          matrix = [pa * a + pc * b, pb * a + pd * b, pa * c + pc * d, pb * c + pd * d,
            pa * x + pc * y + px, pb * x + pd * y + py];
        },
        translate(x, y) { matrix = [...matrix.slice(0, 4), matrix[4] + x, matrix[5] + y]; },
        save() { stack.push([matrix, this.globalAlpha]); },
        restore() { [matrix, this.globalAlpha] = stack.pop(); },
        beginPath() {},
        rect(...args) { clips.push([this.canvas, matrix, args]); },
        clip() {},
        drawImage(image, x, y) {
          draws.push({
            target: this.canvas, image, x, y, matrix,
            alpha: this.globalAlpha, composite: this.globalCompositeOperation,
            smoothing: this.imageSmoothingEnabled, quality: this.imageSmoothingQuality,
          });
        },
        getImageData() {
          return { data: new Uint8ClampedArray([1, 2, 3, 255, 0, 0, 0, 0]) };
        },
        putImageData(image) { transformed.push([this.canvas, [...image.data]]); },
      };
    }
    getContext() { return this.context; }
  }
  const { builtins } = runInNewContext(`${SWFLIB_SOURCE}\n__swoof_swflib;`, {
    OffscreenCanvas: Canvas, document: { getElementById: () => null, createElement: () => new Canvas() },
  });
  return { ...builtins, draws, clips, transformed };
}

it('draws a DisplayObject in local space with child transforms and applies effects only to the source', () => {
  const { BitmapData, Bitmap, Sprite, Matrix, ColorTransform, Rectangle, draws, clips, transformed } = setup();
  const source = new Sprite();
  source.x = 90;
  source.alpha = 0;
  source.blendMode = 'screen';
  source.transform.colorTransform = new ColorTransform(0, 0, 0, 0);
  const pixels = new BitmapData(2, 2);
  const child = source.addChild(new Bitmap(pixels, 'auto', true));
  child.x = 3;
  child.y = 2;
  const target = new BitmapData(10, 10);

  target.draw(source, new Matrix(1, 0, 0, 1, 2, 3), new ColorTransform(1, 1, 1, 1, 10),
    'multiply', new Rectangle(4, 3, 5, 4));

  const [raster, composite] = draws;
  expect(draws).toHaveLength(2);
  expect(raster).toMatchObject({
    image: pixels._canvas, matrix: [1, 0, 0, 1, 1, 2], alpha: 1, smoothing: true,
  });
  expect(clips).toEqual([[target._canvas, [1, 0, 0, 1, 0, 0], [4, 3, 5, 4]]]);
  expect(transformed).toEqual([[raster.target, [11, 2, 3, 255, 0, 0, 0, 0]]]);
  expect(composite).toMatchObject({
    target: target._canvas, image: raster.target, x: 4, y: 3, composite: 'multiply',
  });
});

it('supports raw image sources, quality hints, and overlapping self-draw', () => {
  const { BitmapData, Matrix, StageQuality, draws } = setup();
  const target = new BitmapData(4, 2);
  const image = { naturalWidth: 4, naturalHeight: 2 };
  target.drawWithQuality(image, null, null, null, null, true, StageQuality.LOW);
  target.draw(target, new Matrix(1, 0, 0, 1, 1, 0));

  expect(draws).toHaveLength(3);
  expect(draws[0]).toMatchObject({
    target: target._canvas, image, quality: 'low', smoothing: true,
  });
  expect(draws[1]).toMatchObject({
    image: target._canvas, matrix: [1, 0, 0, 1, 1, 0], smoothing: false,
  });
  expect(draws[2]).toMatchObject({ target: target._canvas, image: draws[1].target });
});

it('retains a loaded image when converting image-backed BitmapData to a writable canvas', () => {
  const { BitmapData, draws } = setup();
  const original = { naturalWidth: 4, naturalHeight: 2 };
  const replacement = { naturalWidth: 1, naturalHeight: 1 };
  const target = new BitmapData(4, 2);
  // Loader keeps decoded images as image-backed BitmapData until the first write.
  target._ctx = null;
  target._canvas = null;
  target._img = original;

  target.draw(replacement);

  expect(draws.map(({ target: canvas, image }) => [canvas, image])).toEqual([
    [target._canvas, original], [target._canvas, replacement],
  ]);
  expect(target._img).toBe(target._canvas);
});

it.each([false, true])('rasterizes AVM1 clip and root contents in source-local coordinates (shared: %s)', sharedFactory => {
  class Path2D {
    points = [];
    moveTo(x, y) { this.points.push([x, y]); }
    lineTo(x, y) { this.points.push([x, y]); }
    closePath() {}
  }
  class Canvas {
    pixels = new Map();
    writes = new Map();
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() {
      const canvas = this;
      let sx = 1, sy = 1, tx = 0, ty = 0, rectangle = null, clipping = null;
      return {
        globalAlpha: 1, canvas,
        setTransform(a, b, c, d, x, y) { sx = a; sy = d; tx = x; ty = y; },
        save() {}, restore() {},
        fillRect() {},
        beginPath() { rectangle = null; },
        rect(x, y, w, h) { rectangle = [x, y, x + w, y + h]; },
        clip() { clipping = rectangle; },
        clearRect() { canvas.pixels.clear(); canvas.writes.clear(); },
        fill(path) {
          const xs = path.points.map(point => point[0] * sx), ys = path.points.map(point => point[1] * sy);
          const color = this.fillStyle.startsWith('#')
            ? this.fillStyle.slice(1).match(/../g).map(component => parseInt(component, 16))
            : this.fillStyle.slice(5, -1).split(',').slice(0, 3).map(Number);
          for (let x = Math.min(...xs) + tx; x < Math.max(...xs) + tx; x++) {
            for (let y = Math.min(...ys) + ty; y < Math.max(...ys) + ty; y++) {
              const key = `${x}:${y}`;
              canvas.pixels.set(key, [...color, 255]);
              canvas.writes.set(key, (canvas.writes.get(key) || 0) + 1);
            }
          }
        },
        drawImage(image) {
          if (this.globalCompositeOperation === 'destination-in') {
            for (const key of canvas.pixels.keys()) {
              if (!image.pixels.has(key)) {
                canvas.pixels.delete(key);
                canvas.writes.delete(key);
              }
            }
            return;
          }
          for (const [key, color] of image.pixels) {
            if (clipping) {
              const [x, y] = key.split(':').map(Number);
              if (x < clipping[0] || y < clipping[1] || x >= clipping[2] || y >= clipping[3]) continue;
            }
            const backdrop = canvas.pixels.get(key);
            const blend = backdrop && this.globalCompositeOperation === 'multiply';
            canvas.pixels.set(key, blend
              ? color.map((component, i) => i === 3 ? component : Math.round(component * backdrop[i] / 255))
              : color);
          }
          for (const [key, count] of image.writes) canvas.writes.set(key, count);
        },
        getImageData(x, y, width, height) {
          const data = new Uint8ClampedArray(width * height * 4);
          for (let i = 0; i < width * height; i++) {
            data.set(canvas.pixels.get(`${x + i % width}:${y + Math.floor(i / width)}`) || [0, 0, 0, 0], i * 4);
          }
          return { data, width, height };
        },
        putImageData(image, x, y) {
          for (let i = 0; i < image.width * image.height; i++) {
            const color = Array.from(image.data.subarray(i * 4, i * 4 + 4));
            if (color[3]) canvas.pixels.set(`${x + i % image.width}:${y + Math.floor(i / image.width)}`, color);
          }
        },
      };
    }
  }
  const listeners = new Map();
  const stageCanvas = Object.assign(new Canvas(100, 100), {
    addEventListener: (type, listener) => listeners.set(type, listener),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  });
  const at = (x, y) => ({ a: 1, b: 0, c: 0, d: 1, tx: x * 20, ty: y * 20 });
  const engine = generateTimelineEngine({
    frames: [
      { places: [{ depth: 1, characterId: 7, name: 'source' },
        { depth: 2, characterId: 8, matrix: at(8, 0) },
        { depth: 3, characterId: 9, clipDepth: 4, matrix: at(9, 3) },
        { depth: 4, characterId: 8, matrix: at(8, 3) },
        { depth: 5, characterId: 8, matrix: at(8, 5) }] },
      { removes: [3] },
    ],
    characters: {
      7: { type: 'sprite', frames: [
        { places: [{ depth: 1, characterId: 8 },
          { depth: 6, characterId: 10, name: 'timelineMask', clipDepth: 7, matrix: at(1, 6) },
          { depth: 7, characterId: 8, matrix: at(0, 6) },
          { depth: 8, characterId: 8, matrix: at(4, 6) },
          { depth: 9, characterId: 11, name: 'button', matrix: at(11, 0) }] },
        { removes: [6] },
      ] },
      8: { type: 'shape', draws: [{ fill: { type: 'solid', color: '#ff0000' },
        path: [['M', 0, 0], ['L', 3, 0], ['L', 3, 2], ['L', 0, 2], ['Z']] }] },
      9: { type: 'shape', draws: [{ fill: { type: 'solid', color: '#ffffff' },
        path: [['M', 0, 0], ['L', 1, 0], ['L', 1, 2], ['L', 0, 2], ['Z']] }] },
      10: { type: 'sprite', frames: [{}] },
      11: { type: 'button', buttonStates: {
        up: [{ characterId: 8 }], over: [{ characterId: 12 }], down: [{ characterId: 13 }], hit: [{ characterId: 8 }],
      } },
      12: { type: 'shape', draws: [{ fill: { type: 'solid', color: '#00ff00' },
        path: [['M', 0, 0], ['L', 3, 0], ['L', 3, 2], ['L', 0, 2], ['Z']] }] },
      13: { type: 'shape', draws: [{ fill: { type: 'solid', color: '#0000ff' },
        path: [['M', 0, 0], ['L', 3, 0], ['L', 3, 2], ['L', 0, 2], ['Z']] }] },
    },
  }, { frameCount: 2, sharedFactory });
  const pixels = runInNewContext(`
    var loaded = {}, STAGE_WIDTH = 100, STAGE_HEIGHT = 100, FRAME_RATE = 12;
    var ASSETS = [], SYMBOL_CLASSES = [], EXPORT_ASSETS = [], BACKGROUND = '#fff', ctx = stageCanvas.getContext(), __swoof_root;
    ${SWFLIB_SOURCE}
    ${sharedFactory ? `
      __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
      __swoof_swflib.createTimelineEngine = ${timelineEngineFactorySource()};
      __swoof_swflib.createAvm1Runtime = ${AVM1_RUNTIME_FACTORY_SOURCE};
    ` : AVM1_RUNTIME_STUB}
    ${engine}
    ${sharedFactory ? AVM1_RUNTIME_BOOTSTRAP : ''}
    timeline.enter();
    const source = root.source;
    source.x = 30;
    source.alpha = 0;
    source.visible = false;
    source.timelineMask.beginFill(0xffffff); source.timelineMask.drawRect(0, 0, 1, 2); source.timelineMask.endFill();
    const child = source.createEmptyMovieClip('child', 1);
    child.x = 2;
    child.beginFill(0x0000ff); child.drawRect(0, 0, 3, 2); child.endFill();
    const masked = source.createEmptyMovieClip('masked', 2);
    masked.y = 3;
    masked.beginFill(0xff8800); masked.drawRect(0, 0, 4, 2); masked.endFill();
    const mask = source.createEmptyMovieClip('mask', 3);
    mask.x = 1; mask.y = 3;
    mask.beginFill(0xffffff); mask.drawRect(0, 0, 2, 2); mask.endFill();
    masked.setMask(mask);
    const externalTarget = source.createEmptyMovieClip('externalTarget', 4);
    externalTarget.y = 5;
    externalTarget.beginFill(0x663399); externalTarget.drawRect(0, 0, 4, 1); externalTarget.endFill();
    const externalMask = root.createEmptyMovieClip('externalMask', 25);
    externalMask.x = 32; externalMask.y = 5;
    externalMask.beginFill(0xffffff); externalMask.drawRect(0, 0, 1, 1); externalMask.endFill();
    externalTarget.setMask(externalMask);
    const sibling = root.createEmptyMovieClip('sibling', 20);
    sibling.x = 6;
    sibling.beginFill(0x00ff00); sibling.drawRect(0, 0, 2, 2); sibling.endFill();
    const bitmap = new globals.flash.display.BitmapData(10, 10);
    bitmap.draw(source, new globals.flash.geom.Matrix(1, 0, 0, 1, 1, 2));
    const local = [[1, 2], [3, 2], [5, 3], [6, 3], [0, 0], [1, 5], [2, 5], [3, 6], [4, 5]]
      .map(point => bitmap.getPixel32(...point));
    const nestedClipDepth = [1, 2, 3, 5].map(x => bitmap.getPixel32(x, 8));
    const external = [1, 2, 3, 4].map(x => bitmap.getPixel32(x, 7));
    source.scaleX = 200;
    externalMask.x = 34;
    externalMask.scaleX = 200;
    const scaledCapture = new globals.flash.display.BitmapData(10, 10);
    scaledCapture.draw(source);
    const scaledExternal = [1, 2, 3].map(x => scaledCapture.getPixel32(x, 5));
    source.scaleX = 0;
    const singularCapture = new globals.flash.display.BitmapData(10, 10);
    singularCapture.draw(source);
    const singular = [0, 3, 4].map(x => singularCapture.getPixel32(x, 5));
    source.scaleX = 100;
    externalMask.x = 3;
    externalMask.scaleX = 100;
    source.x = 1; source.alpha = 100; source.visible = true;
    root.x = 50; root.y = 10; root.scaleX = 200; root.scaleY = 200;
    root.beginFill(0xffffff); root.drawRect(0, 5, 1, 1); root.endFill();
    const wholeMovie = new globals.flash.display.BitmapData(16, 10);
    __swoof_swflib.renderTimelineStage = () => { throw new Error('The stage tree must stay out of an AVM1 root capture'); };
    wholeMovie.draw(root);
    const rootPixels = [[1, 0], [3, 0], [5, 1], [6, 0], [8, 0], [0, 5], [0, 0], [1, 3], [2, 3], [3, 4], [4, 3]]
      .map(point => wholeMovie.getPixel32(...point));
    const rootClipDepth = [[8, 3], [9, 3], [10, 3], [8, 5], [1, 6], [2, 6], [3, 6], [5, 6]]
      .map(point => wholeMovie.getPixel32(...point));
    timeline.gotoAndStop(2);
    source.gotoAndStop(2);
    const next = new globals.flash.display.BitmapData(16, 10);
    next.draw(root);
    const afterRemoval = [[8, 3], [10, 3], [1, 6], [3, 6]].map(point => next.getPixel32(...point));
    const externalMaskRoot = [1, 3, 4].map(x => wholeMovie.getPixel32(x, 5));
    externalMask.removeMovieClip();
    const removedCapture = new globals.flash.display.BitmapData(10, 10);
    removedCapture.draw(source);
    const removedMask = [0, 3, 4].map(x => removedCapture.getPixel32(x, 5));
    document.stage = stageCanvas;
    timeline.render();
    const states = [], events = [];
    source.button.onRollOver = () => events.push('over');
    source.button.onPress = () => events.push('press');
    source.button.onRelease = () => events.push('release');
    function captureButton() {
      const whole = new globals.flash.display.BitmapData(20, 10);
      const local = new globals.flash.display.BitmapData(20, 10);
      const button = new globals.flash.display.BitmapData(5, 5);
      whole.draw(root);
      local.draw(source, new globals.flash.geom.Matrix(1, 0, 0, 1, 2, 1));
      button.draw(source.button);
      states.push([whole.getPixel32(12, 0), local.getPixel32(13, 1), button.getPixel32(0, 0)]);
    }
    captureButton();
    // The browser sends stage coordinates even though BitmapData samples local pixels.
    pointer('pointermove', {clientX: 76, clientY: 12, buttons: 0});
    captureButton();
    pointer('pointerdown', {clientX: 76, clientY: 12, buttons: 1, button: 0});
    captureButton();
    pointer('pointerup', {clientX: 76, clientY: 12, buttons: 0, button: 0});
    captureButton();
    const backdrop = source.createEmptyMovieClip('filterBackdrop', 8 - 16384);
    backdrop.x = 11;
    backdrop.beginFill(0x804020); backdrop.drawRect(0, 0, 3, 2); backdrop.endFill();
    source.button.filters = [new globals.flash.filters.ColorMatrixFilter([
      0, 1, 0, 0, 0,
      0, 0, 0, 0, 0,
      0, 1, 0, 0, 0,
      0, 0, 0, 1, 0
    ])];
    source.button.blendMode = 'multiply';
    const filtered = new globals.flash.display.BitmapData(20, 10);
    filtered.draw(source);
    const ownEffectsOmitted = new globals.flash.display.BitmapData(5, 5);
    ownEffectsOmitted.draw(source.button);
    const effects = [filtered.getPixel32(11, 0), ownEffectsOmitted.getPixel32(0, 0)];
    const graphicsBackdrop = source.createEmptyMovieClip('graphicsBackdrop', 10);
    graphicsBackdrop.y = 9;
    graphicsBackdrop.beginFill(0x804020); graphicsBackdrop.drawRect(0, 0, 4, 1); graphicsBackdrop.endFill();
    const graphics = source.createEmptyMovieClip('graphicsEffects', 11);
    graphics.y = 9;
    graphics.beginFill(0x00ff00); graphics.drawRect(0, 0, 2, 1); graphics.endFill();
    const graphicsChild = graphics.createEmptyMovieClip('child', 1);
    graphicsChild.x = 2;
    graphicsChild.beginFill(0x00ff00); graphicsChild.drawRect(0, 0, 2, 1); graphicsChild.endFill();
    graphics.filters = source.button.filters;
    graphics.blendMode = 'multiply';
    const graphicsMask = source.createEmptyMovieClip('graphicsMask', 12);
    graphicsMask.x = 1; graphicsMask.y = 9;
    graphicsMask.beginFill(0xffffff); graphicsMask.drawRect(0, 0, 2, 1); graphicsMask.endFill();
    graphics.setMask(graphicsMask);
    const filteredGraphics = new globals.flash.display.BitmapData(20, 10);
    filteredGraphics.draw(source);
    const graphicsEffects = [0, 1, 2, 3].map(x => filteredGraphics.getPixel32(x, 9));
    const clippedGraphics = new globals.flash.display.BitmapData(20, 10);
    clippedGraphics.draw(source, null, null, null, new globals.flash.geom.Rectangle(0, 0, 2, 10));
    const graphicsClip = [0, 1, 2, 3].map(x => clippedGraphics.getPixel32(x, 9));
    ({ local, rootPixels, rootClipDepth, nestedClipDepth, afterRemoval, external, scaledExternal, externalMaskRoot, singular, removedMask,
      childWrites: wholeMovie._canvas.writes.get('5:1'), states, events, effects, graphicsEffects, graphicsClip });
  `, { Path2D, OffscreenCanvas: Canvas, requestAnimationFrame: () => 1,
    stageCanvas, pointer: (type, event) => listeners.get(type)?.(event),
    document: { getElementById(id) { return id === 'stage' ? this.stage : null; }, createElement: () => new Canvas() } });
  expect(pixels).toEqual({
    local: [0xffff0000, 0xff0000ff, 0xff0000ff, 0, 0, 0, 0xffff8800, 0xffff8800, 0],
    rootPixels: [0xffff0000, 0xff0000ff, 0xff0000ff, 0xff00ff00, 0xffff0000, 0xffffffff, 0, 0, 0xffff8800, 0xffff8800, 0],
    nestedClipDepth: [0, 0xffff0000, 0, 0xffff0000],
    rootClipDepth: [0, 0xffff0000, 0, 0xffff0000, 0, 0xffff0000, 0, 0xffff0000],
    afterRemoval: [0xffff0000, 0xffff0000, 0xffff0000, 0xffff0000],
    external: [0, 0, 0xff663399, 0],
    scaledExternal: [0, 0xff663399, 0],
    externalMaskRoot: [0, 0xff663399, 0],
    singular: [0xff663399, 0xff663399, 0],
    removedMask: [0xff663399, 0xff663399, 0],
    states: [
      [0xffff0000, 0xffff0000, 0xffff0000], [0xff00ff00, 0xff00ff00, 0xff00ff00],
      [0xff0000ff, 0xff0000ff, 0xff0000ff], [0xff00ff00, 0xff00ff00, 0xff00ff00],
    ],
    events: ['over', 'press', 'release'],
    effects: [0xff800020, 0xff00ff00],
    graphicsEffects: [0xff804020, 0xff800020, 0xff800020, 0xff804020],
    graphicsClip: [0xff804020, 0xff800020, 0, 0],
    childWrites: 1,
  });
});
