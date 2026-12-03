import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { generateTimelineEngine, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

const WIDTH = 8, HEIGHT = 4;
const red = (r = 10) => [r, 0, 0, 255];
const empty = [0, 0, 0, 0];
const white = [255, 255, 255, 255];
const transform = (x = 0, y = 0) => ({ a: 1, b: 0, c: 0, d: 1, tx: x * 20, ty: y * 20 });
const row = (colors) => ({ width: colors.length, height: 1, pixels: Uint8ClampedArray.from(colors.flat()) });

function fakeCanvas(readbacks, readError) {
  const stack = [];
  let pixels, width = WIDTH, height = HEIGHT;
  const canvas = {
    get width() { return width; },
    set width(value) { width = value; reset(); },
    get height() { return height; },
    set height(value) { height = value; reset(); },
    get pixels() { return pixels; },
    getContext() { return ctx; },
    pixel(x, y) { return [...pixels.slice((y * width + x) * 4, (y * width + x + 1) * 4)]; },
  };
  const ctx = {
    canvas,
    save() { stack.push([this.x, this.y, this.globalAlpha, this.globalCompositeOperation]); },
    restore() { [this.x, this.y, this.globalAlpha, this.globalCompositeOperation] = stack.pop(); },
    setTransform(a, b, c, d, x, y) { this.x = x; this.y = y; },
    beginPath() {}, rect() {}, clip() {},
    fillRect() {
      if (this.globalCompositeOperation === 'source-in') {
        const rgb = this.fillStyle === '#fff' ? white.slice(0, 3) : [0, 0, 0];
        for (let p = 0; p < pixels.length; p += 4) if (pixels[p + 3]) pixels.set(rgb, p);
      } else {
        for (let p = 0; p < pixels.length; p += 4) pixels.set([0, 0, 0, 255], p);
      }
    },
    clearRect() { pixels.fill(0); },
    drawImage(source, dx, dy) {
      if (this.globalCompositeOperation === 'destination-in') {
        for (let p = 0; p < pixels.length; p += 4) {
          if (!source.pixels[p + 3]) pixels.fill(0, p, p + 4);
        }
        return;
      }
      for (let y = 0; y < source.height; y++) {
        for (let x = 0; x < source.width; x++) {
          const from = (y * source.width + x) * 4;
          const to = ((y + dy + this.y) * width + x + dx + this.x) * 4;
          if (source.pixels[from + 3] && this.globalCompositeOperation === 'difference') {
            const alpha = source.pixels[from + 3] / 255 * this.globalAlpha;
            for (let channel = 0; channel < 3; channel++) {
              const base = pixels[to + channel];
              pixels[to + channel] = base * (1 - alpha) + Math.abs(base - source.pixels[from + channel]) * alpha;
            }
          } else if (this.globalAlpha !== 1 && this.globalCompositeOperation === 'source-over') {
            const alpha = source.pixels[from + 3] / 255 * this.globalAlpha;
            if (!alpha) continue;
            const base = pixels[to + 3] / 255 * (1 - alpha);
            for (let channel = 0; channel < 3; channel++) {
              pixels[to + channel] = (source.pixels[from + channel] * alpha + pixels[to + channel] * base) / (alpha + base);
            }
            pixels[to + 3] = (alpha + base) * 255;
          } else if (source.pixels[from + 3] || this.globalCompositeOperation === 'copy') {
            pixels.set(source.pixels.subarray(from, from + 4), to);
          }
        }
      }
    },
    getImageData(x, y, w, h) {
      readbacks.push([x, y, w, h]);
      if (readError) throw Object.assign(new Error('Bitmap pixels unavailable'), { name: readError });
      const data = new Uint8ClampedArray(w * h * 4);
      for (let row = 0; row < h; row++) {
        const from = ((row + y) * width + x) * 4;
        data.set(pixels.subarray(from, from + w * 4), row * w * 4);
      }
      return { data, width: w, height: h };
    },
    putImageData(image, x, y) {
      for (let row = 0; row < image.height; row++) {
        const from = row * image.width * 4;
        pixels.set(image.data.subarray(from, from + image.width * 4), ((row + y) * width + x) * 4);
      }
    },
  };
  function reset() {
    pixels = new Uint8ClampedArray(width * height * 4);
    stack.length = 0;
    Object.assign(ctx, { x: 0, y: 0, globalAlpha: 1, globalCompositeOperation: 'source-over' });
  }
  reset();
  return canvas;
}

function renderMaskedBlend(blendMode, base, source, colorTransform) {
  const readbacks = [];
  const dest = fakeCanvas(readbacks);
  const data = {
    frames: [{ places: [{ depth: 1, characterId: 1 }, { depth: 2, characterId: 2 }] }],
    characters: {
      1: { type: 'bitmap' },
      2: { type: 'sprite', frames: [{ places: [
        { depth: 1, characterId: 3, clipDepth: 2 },
        { depth: 2, characterId: 4, blendMode, colorTransform },
      ] }] },
      3: { type: 'bitmap' },
      4: { type: 'bitmap' },
    },
  };
  const sandbox = {
    document: { getElementById: () => null, createElement: () => fakeCanvas(readbacks) },
    ctx: dest.getContext(), loaded: { 1: row(base), 3: row([white, white, empty, white]), 4: row(source) },
    STAGE_WIDTH: WIDTH, STAGE_HEIGHT: HEIGHT, BACKGROUND: '#000', FRAME_RATE: 24,
  };
  runInNewContext(`${SWFLIB_SOURCE}\n${generateTimelineEngine(data, {})}\ntimeline.render();`, sandbox);
  return dest;
}

describe('authored effect scratch surfaces', () => {
  it('composites alpha-only groups without reading pixels or multiplying overlapping children separately', () => {
    const readbacks = [];
    const dest = fakeCanvas(readbacks);
    const data = {
      frames: [{ places: [{ depth: 1, characterId: 1, colorTransform: { aMult: 128 } }] }],
      characters: {
        1: { type: 'sprite', frames: [{ places: [
          { depth: 1, characterId: 2 },
          { depth: 2, characterId: 2, matrix: transform(1, 0) },
        ] }] },
        2: { type: 'bitmap' },
      },
    };
    const sandbox = {
      document: { getElementById: () => null, createElement: () => fakeCanvas(readbacks) },
      ctx: dest.getContext(), loaded: { 2: row([white, white]) },
      STAGE_WIDTH: WIDTH, STAGE_HEIGHT: HEIGHT, BACKGROUND: '#000', FRAME_RATE: 24,
    };
    runInNewContext(`${SWFLIB_SOURCE}\n${generateTimelineEngine(data, {})}\ntimeline.render();`, sandbox);

    expect(readbacks).toEqual([]);
    expect([0, 1, 2].map(x => dest.pixel(x, 0))).toEqual(Array(3).fill([128, 128, 128, 255]));
    expect(dest.pixel(3, 0)).toEqual([0, 0, 0, 255]);
  });

  it.each([
    ['applies RGB and alpha with readable pixels', {}, undefined, undefined, [0, 189, 255, 13]],
    ['retains group alpha with a tainted bitmap', {}, 'SecurityError', undefined, [13, 13, 13, 255]],
    ['keeps the ordinary error path', {}, 'InvalidStateError', undefined, white],
    ['leaves alpha offsets to pixel compositing', { aAdd: 4 }, 'SecurityError', undefined, white],
    ['leaves out-of-range alpha to pixel compositing', { aMult: -13 }, 'SecurityError', undefined, white],
    ['keeps filter ordering with a tainted bitmap', {}, 'SecurityError', [{ type: 'blur', blurX: 2, blurY: 2, passes: 1 }], white],
  ])('%s', (name, color, readError, filters, expected) => {
    const readbacks = [];
    const dest = fakeCanvas(readbacks);
    const colorTransform = { rMult: 0, gMult: 113, bMult: 256, aMult: 13, gAdd: 76, bAdd: 112, ...color };
    const data = {
      frames: [{ places: [{ depth: 1, characterId: 1, colorTransform, filters }] }],
      characters: {
        1: { type: 'sprite', frames: [{ places: [
          { depth: 1, characterId: 2 },
          { depth: 2, characterId: 2, matrix: transform(1, 0) },
        ] }] },
        2: { type: 'bitmap' },
      },
    };
    const sandbox = {
      document: { getElementById: () => null, createElement: () => fakeCanvas(readbacks, readError) },
      ctx: dest.getContext(), loaded: { 2: row([white, white]) },
      STAGE_WIDTH: WIDTH, STAGE_HEIGHT: HEIGHT, BACKGROUND: '#000', FRAME_RATE: 24,
    };
    runInNewContext(`${SWFLIB_SOURCE}\n${generateTimelineEngine(data, {})}\ntimeline.render();`, sandbox);

    expect(readbacks[0]).toEqual([0, 0, WIDTH, HEIGHT]);
    expect([0, 1, 2].map(x => dest.pixel(x, 0))).toEqual(Array(3).fill(expected));
    expect(dest.pixel(3, 0)).toEqual([0, 0, 0, 255]);
  });

  it('inverts the backdrop through authored alpha and clip-depth coverage', () => {
    const base = [10, 20, 30, 255];
    const dest = renderMaskedBlend(10, Array(4).fill(base),
      [[180, 60, 90, 255], [30, 140, 60, 128], red(), empty], { rMult: 0, gMult: 128 });

    expect(dest.pixel(0, 0)).toEqual([245, 235, 225, 255]);
    expect(dest.pixel(1, 0)).toEqual([128, 128, 128, 255]);
    expect(dest.pixel(2, 0)).toEqual(base);
    expect(dest.pixel(3, 0)).toEqual(base);
  });

  it('subtracts masked, alpha-weighted source channels and floors negative results', () => {
    const tintBackdrop = [204, 13, 13, 255];
    const dest = renderMaskedBlend(9, [[127, 110, 43, 255], tintBackdrop, tintBackdrop, tintBackdrop],
      [white, [25, 52, 52, 153], red(), empty]);

    expect(dest.pixel(0, 0)).toEqual([0, 0, 0, 255]);
    expect(dest.pixel(1, 0)).toEqual([189, 5, 5, 255]);
    expect(dest.pixel(2, 0)).toEqual(tintBackdrop);
    expect(dest.pixel(3, 0)).toEqual(tintBackdrop);
  });

  it('synchronizes live AS3 color transforms and paints nested alpha once', () => {
    const readbacks = [];
    const dest = fakeCanvas(readbacks);
    const data = {
      frames: [
        { frameIndex: 0, places: [{ depth: 1, characterId: 1, name: 'holder', colorTransform: { rMult: 128, aMult: 128 } }] },
        { frameIndex: 1, places: [{ depth: 1, move: true, colorTransform: { rMult: 64, aMult: 192 } }] },
        { frameIndex: 2, places: [{ depth: 1, move: true, colorTransform: { rMult: 32, aMult: 256 } }] },
      ],
      characters: {
        1: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 2, name: 'image', matrix: transform(2, 1) }] }] },
        2: { type: 'bitmap' },
      },
    };
    const sandbox = {
      document: { getElementById: () => null, createElement: () => fakeCanvas(readbacks) },
      ctx: dest.getContext(), loaded: { 2: row([white]) }, requestAnimationFrame: () => 1,
      STAGE_WIDTH: WIDTH, STAGE_HEIGHT: HEIGHT, BACKGROUND: '#000', FRAME_RATE: 24,
    };
    sandbox.window = sandbox;
    const { main, timeline } = runInNewContext(`
      ${SWFLIB_SOURCE}
      var sharedTimelineHelpers = ${timelineHelpersSource()};
      ${generateTimelineEngine(data, { embedded: true })}
      var main = __swoof_swflib.stage.addChild(new __swoof_swflib.builtins.MovieClip());
      main._swoofHostTimeline = true;
      window.__swoof = {main};
      timeline.enter();
      ({main, timeline});
    `, sandbox);

    timeline.render();
    expect(main.holder.alpha).toBe(0.5);
    expect(dest.pixel(2, 1)).toEqual([128, 255, 255, 128]);
    timeline.gotoAndStop(2);
    expect(main.holder.alpha).toBe(0.75);
    expect(dest.pixel(2, 1)).toEqual([64, 255, 255, 191]);

    main.holder.alpha = 0.25;
    const image = main.holder.image;
    const tint = image.transform.colorTransform;
    tint.color = 0xff0000;
    tint.alphaOffset = 8;
    image.transform.colorTransform = tint;
    image.alpha = 0.5;
    timeline.gotoAndStop(3);
    expect(image.transform.concatenatedColorTransform.alphaMultiplier).toBe(0.125);
    expect(image.transform.concatenatedColorTransform.alphaOffset).toBe(2);
    expect(dest.pixel(2, 1)).toEqual([64, 0, 0, 34]);
    expect(dest.pixel(0, 0)).toEqual(empty);
  });

  it('reuses isolated and mask canvases across frames without leaking prior pixels', () => {
    const readbacks = [];
    let allocations = 0;
    const dest = fakeCanvas(readbacks);
    const data = {
      frames: [{ frameIndex: 0, removes: [], places: [
        { depth: 1, characterId: 1, clipDepth: 2, matrix: transform(3, 1) },
        { depth: 2, characterId: 2, colorTransform: { gAdd: 30 }, matrix: transform(2, 1) },
      ] }],
      characters: {
        1: { type: 'bitmap' },
        2: { type: 'sprite', frames: [{ frameIndex: 0, removes: [], places: [
          { depth: 1, characterId: 3, clipDepth: 2, matrix: transform() },
          { depth: 2, characterId: 4, colorTransform: { rAdd: 50 }, matrix: transform() },
        ] }] },
        3: { type: 'bitmap' },
        4: { type: 'bitmap' },
      },
    };
    const loaded = { 1: row([white, white, white]), 3: row([white, empty, white]), 4: row(Array(4).fill(red())) };
    const sandbox = {
      document: { getElementById: () => null, createElement() { allocations++; return fakeCanvas(readbacks); } },
      ctx: dest.getContext(), loaded, requestAnimationFrame: () => 1,
      STAGE_WIDTH: WIDTH, STAGE_HEIGHT: HEIGHT, BACKGROUND: '#000', FRAME_RATE: 24,
    };
    const timeline = runInNewContext(SWFLIB_SOURCE + '\n' + generateTimelineEngine(data, {}) + '\ntimeline;', sandbox);

    timeline.render();
    const firstAllocationCount = allocations;
    expect(firstAllocationCount).toBe(4);
    expect(readbacks).toEqual([[2, 1, 4, 1], [0, 0, WIDTH, HEIGHT]]);
    expect(dest.pixel(3, 1)).toEqual([0, 0, 0, 255]);
    expect(dest.pixel(4, 1)).toEqual([60, 30, 0, 255]);
    expect(dest.pixel(5, 1)).toEqual([0, 0, 0, 255]);

    loaded[3] = row([empty, white, empty]);
    timeline.render();
    expect(allocations).toBe(firstAllocationCount);
    expect(dest.pixel(3, 1)).toEqual([60, 30, 0, 255]);
    expect(dest.pixel(4, 1)).toEqual([0, 0, 0, 255]);
  });
});
