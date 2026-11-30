import { afterEach, describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { AVM1_RUNTIME_STUB } from '../transpiler/avm1/avm1-transpiler.js';

const oldDocument = globalThis.document;
const oldPath2D = globalThis.Path2D;

afterEach(() => {
  if (oldDocument === undefined) delete globalThis.document;
  else globalThis.document = oldDocument;
  if (oldPath2D === undefined) delete globalThis.Path2D;
  else globalThis.Path2D = oldPath2D;
});

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const crosses = (yi > y) !== (yj > y);
    if (crosses && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

class HitPath {
  constructor() { this.rings = []; }
  moveTo(x, y) { this.rings.push([[x, y]]); }
  lineTo(x, y) {
    const ring = this.rings[this.rings.length - 1] || (this.rings.push([]), this.rings[0]);
    ring.push([x, y]);
  }
  closePath() {}
  quadraticCurveTo() {}
  bezierCurveTo() {}
  arc() {}
  addPath() {}
  contains(x, y) {
    return this.rings.some(ring => ring.length >= 3 && pointInRing(x, y, ring));
  }
}

function installHitCanvas() {
  globalThis.Path2D = HitPath;
  globalThis.document = {
    getElementById() { return null; },
    createElement() {
      let width = 0;
      let height = 0;
      const canvas = { pixels: new Uint8ClampedArray(0) };
      Object.defineProperties(canvas, {
        width: {
          get: () => width,
          set(value) { width = value; canvas.pixels = new Uint8ClampedArray(width * height * 4); },
        },
        height: {
          get: () => height,
          set(value) { height = value; canvas.pixels = new Uint8ClampedArray(width * height * 4); },
        },
      });
      canvas.getContext = () => ({
        canvas,
        fillStyle: '#000',
        fillRect(x, y, w, h) {
          const match = /rgba\((\d+),(\d+),(\d+),([0-9.]+)\)/.exec(this.fillStyle);
          if (!match) return;
          const rgba = [
            Number(match[1]), Number(match[2]), Number(match[3]),
            Math.round(Number(match[4]) * 255),
          ];
          for (let row = 0; row < h; row++) {
            for (let col = 0; col < w; col++) {
              const index = ((y + row) * canvas.width + (x + col)) * 4;
              canvas.pixels.set(rgba, index);
            }
          }
        },
        getImageData(x, y, w, h) {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let row = 0; row < h; row++) {
            for (let col = 0; col < w; col++) {
              const from = ((y + row) * canvas.width + x + col) * 4;
              data.set(canvas.pixels.subarray(from, from + 4), (row * w + col) * 4);
            }
          }
          return { data, width: w, height: h };
        },
        isPointInPath(path, x, y) { return path.contains(x, y); },
        isPointInStroke() { return false; },
      });
      return canvas;
    },
  };
}

function as3() {
  installHitCanvas();
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

function fillRect(graphics, x, y, w, h, color = 0xff0000) {
  graphics.beginFill(color);
  graphics.drawRect(x, y, w, h);
  graphics.endFill();
}

function fillTriangle(graphics) {
  graphics.beginFill(0x00ff00);
  graphics.moveTo(0, 0);
  graphics.lineTo(20, 0);
  graphics.lineTo(0, 20);
  graphics.endFill();
}

function avm1Root(characters) {
  return new Function('CHARACTERS', `${AVM1_RUNTIME_STUB}\nreturn root;`)(characters);
}

function triangleCharacter() {
  return {
    type: 'shape',
    bounds: { x: 0, y: 0, w: 10, h: 10 },
    draws: [{ fill: { type: 'solid', color: '#fff' }, path: [['M', 0, 0], ['L', 10, 0], ['L', 0, 10], ['Z']] }],
  };
}

function platformCharacters() {
  const ground = {
    type: 'shape',
    bounds: { x: 0, y: 0, w: 40, h: 12 },
    draws: [{
      fill: { type: 'solid', color: '#00aa00' },
      path: [['M', 0, 0], ['L', 30, 0], ['L', 30, 8], ['L', 0, 8], ['Z']],
    }],
  };
  const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  return {
    1: ground,
    2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1, matrix: identity }] }] },
    3: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 2, matrix: { ...identity, ty: 400 } }] }] },
  };
}

function hiddenPlatform(root) {
  const level = root.attachMovie(3, 'level', 1);
  level._x = -80;
  const mask = {
    x: 0, y: 20, scaleX: 100, scaleY: 100, rotation: 0, visible: false,
    _swoofCharacterId: 2, _swoofSpriteId: 2, _swoofTimelinePlayhead: { frame: 0 },
  };
  mask.parent = level;
  level._swoofSpriteChildren = { '3:1': mask };
  level._visible = false;
  return level;
}

function placeFreeVert(object, target, dy) {
  const y = object._y + dy;
  return target.hitTest(object._x, y, true) || target.hitTest(object._x + object._width, y, true);
}

describe('hit testing primitives', () => {
  describe('AVM1 MovieClip.hitTest', () => {
    it('hits a translated, scaled, and rotated shape in main-timeline coordinates', () => {
      const root = avm1Root({ 1: triangleCharacter() });
      const clip = root.attachMovie(1, 'ground', 1);
      clip._x = 10;
      clip._y = 4;
      expect(clip.hitTest(12, 6, true)).toBe(true);
      expect(clip.hitTest(18, 12, true)).toBe(false);
      expect(clip.hitTest(18, 12, false)).toBe(true);
      expect(clip.hitTest(22, 6, false)).toBe(false);

      clip._xscale = 200;
      clip._yscale = 200;
      expect(clip.hitTest(14, 8, true)).toBe(true);
      expect(clip.hitTest(28, 20, true)).toBe(false);
      expect(clip.hitTest(28, 20, false)).toBe(true);

      clip._xscale = 100;
      clip._yscale = 100;
      clip._x = 0;
      clip._y = 0;
      clip._rotation = 90;
      expect(clip.hitTest(-2, 2, true)).toBe(true);
      expect(clip.hitTest(2, 2, true)).toBe(false);
    });

    it('includes a parent offset and ignores a scrolled root', () => {
      const root = avm1Root({ 1: triangleCharacter() });
      const holder = root.createEmptyMovieClip('holder', 1);
      holder._x = 30;
      holder._y = 8;
      const clip = holder.attachMovie(1, 'ground', 1);
      clip._x = 10;
      clip._y = 4;
      expect(clip.hitTest(42, 14, true)).toBe(true);
      expect(clip.hitTest(12, 6, true)).toBe(false);

      root._x = 500;
      root._y = -40;
      root._xscale = 25;
      root._yscale = 200;
      expect(clip.hitTest(42, 14, true)).toBe(true);
      expect(clip.hitTest(542, 14, true)).toBe(false);
      expect(holder.hitTest(42, 14, true)).toBe(true);
    });

    it('keeps a hidden nested collision sprite under a scrolling root', () => {
      const root = avm1Root(platformCharacters());
      const level = hiddenPlatform(root);
      const player = { _x: -70, _y: 4, _width: 12, _height: 16 };

      expect(level.hitTest(-70, 24, true)).toBe(true);
      expect(level.hitTest(-58, 24, true)).toBe(true);
      expect(level.hitTest(-70, 10, true)).toBe(false);
      expect(level.hitTest(-45, 24, true)).toBe(false);
      expect(placeFreeVert(player, level, 20)).toBe(true);
      expect(placeFreeVert(player, level, 2)).toBe(false);

      root._x = 1438;
      root._y = -80;
      root._xscale = 50;
      expect(level.hitTest(-70, 24, true)).toBe(true);
      expect(level.hitTest(-70 + root._x, 24, true)).toBe(false);
      expect(level.hitTest(-70, 10, true)).toBe(false);
      expect(placeFreeVert(player, level, 20)).toBe(true);
      expect(placeFreeVert(player, level, 2)).toBe(false);

      const holder = root.createEmptyMovieClip('holder', 4);
      holder._x = 15;
      holder._y = 6;
      level.parent = holder;
      expect(level.hitTest(-55, 30, true)).toBe(true);
      expect(level.hitTest(-70, 24, true)).toBe(false);
      root._x = 900;
      expect(level.hitTest(-55, 30, true)).toBe(true);
    });

    it('keeps clip overlap in stage space when the root scrolls', () => {
      const root = avm1Root({ 1: triangleCharacter() });
      const left = root.attachMovie(1, 'left', 1);
      const right = root.attachMovie(1, 'right', 2);
      left._x = 4;
      right._x = 8;
      expect(left.hitTest(right)).toBe(true);
      right._x = 40;
      expect(left.hitTest(right)).toBe(false);
      right._x = 8;
      root._x = 200;
      root._y = -30;
      expect(left.hitTest(right)).toBe(true);
      expect(right.hitTest(left)).toBe(true);
    });
  });

  describe('AS3 shapes, sprites, buttons, text, and bitmaps', () => {
    it('hits a shape by its fill, its bounds, and its transform', () => {
      const { stage, builtins: { Shape, Point, Matrix } } = as3();
      const shape = stage.addChild(new Shape());
      fillTriangle(shape.graphics);
      expect(shape.hitTestPoint(2, 2, true)).toBe(true);
      expect(shape.hitTestPoint(15, 15, true)).toBe(false);
      expect(shape.hitTestPoint(15, 15, false)).toBe(true);
      expect(shape.hitTestPoint(25, 2, false)).toBe(false);

      shape.x = 40;
      shape.y = 12;
      expect(shape.hitTestPoint(42, 14, true)).toBe(true);
      expect(shape.hitTestPoint(2, 2, true)).toBe(false);
      expect(shape.hitTestPoint(55, 27, true)).toBe(false);
      expect(shape.hitTestPoint(55, 27, false)).toBe(true);

      shape.scaleX = 2;
      shape.scaleY = 3;
      expect(shape.hitTestPoint(44, 18, true)).toBe(true);
      expect(shape.hitTestPoint(40 + 18 * 2, 12 + 8 * 3, true)).toBe(false);
      expect(shape.hitTestPoint(40 + 18 * 2, 12 + 8 * 3, false)).toBe(true);

      shape.scaleX = 1;
      shape.scaleY = 1;
      shape.rotation = 90;
      const inside = shape.localToGlobal(new Point(2, 2));
      const outside = shape.localToGlobal(new Point(15, 15));
      expect(inside).toMatchObject({ x: 38, y: 14 });
      expect(shape.hitTestPoint(inside.x, inside.y, true)).toBe(true);
      expect(shape.hitTestPoint(outside.x, outside.y, true)).toBe(false);

      shape.rotation = 0;
      shape.transform.matrix = new Matrix(1, 0.5, 0, 1, 10, 4);
      expect(shape.hitTestPoint(16, 9, true)).toBe(true);
      expect(shape.hitTestPoint(40, 21, true)).toBe(false);
      shape.visible = false;
      expect(shape.hitTestPoint(16, 9, true)).toBe(false);
    });

    it('hits nested sprites in stage coordinates and skips an invisible child', () => {
      const { stage, builtins: { Sprite, Shape, Point } } = as3();
      const outer = stage.addChild(new Sprite());
      const inner = outer.addChild(new Sprite());
      const art = inner.addChild(new Shape());
      fillRect(art.graphics, 0, 0, 16, 10);
      outer.x = 7;
      outer.y = 3;
      outer.scaleX = 2;
      inner.x = 4;
      inner.y = 5;
      art.x = 1;
      art.y = 2;
      expect(art.hitTestPoint(17, 10, true)).toBe(true);
      expect(inner.hitTestPoint(17, 10, true)).toBe(true);
      expect(outer.hitTestPoint(17, 10, true)).toBe(true);
      expect(outer.hitTestPoint(7 + 2 * (4 + 1 + 16), 10, true)).toBe(false);
      expect(outer.getObjectsUnderPoint(new Point(17, 10))).toEqual([art, inner]);

      art.visible = false;
      expect(art.hitTestPoint(17, 10, true)).toBe(false);
      expect(inner.hitTestPoint(17, 10, true)).toBe(false);
      expect(outer.getObjectsUnderPoint(new Point(17, 10))).toEqual([]);
    });

    it('hits a sprite through its own graphics and through hitTestObject', () => {
      const { stage, builtins: { Sprite } } = as3();
      const drawn = stage.addChild(new Sprite());
      fillTriangle(drawn.graphics);
      drawn.x = 20;
      drawn.y = 6;
      expect(drawn.hitTestPoint(22, 8, true)).toBe(true);
      expect(drawn.hitTestPoint(35, 21, true)).toBe(false);
      expect(drawn.hitTestPoint(35, 21, false)).toBe(true);

      const other = stage.addChild(new Sprite());
      fillRect(other.graphics, 0, 0, 10, 10);
      other.x = 28;
      other.y = 8;
      expect(drawn.hitTestObject(other)).toBe(true);
      expect(other.hitTestObject(drawn)).toBe(true);
      other.x = 80;
      expect(drawn.hitTestObject(other)).toBe(false);
      other.x = 28;
      other.visible = false;
      expect(drawn.hitTestObject(other)).toBe(false);
    });

    it('hits a button through its hit state after translation and scale', () => {
      const { stage, builtins: { SimpleButton, Shape } } = as3();
      const button = stage.addChild(new SimpleButton());
      const hit = new Shape();
      fillTriangle(hit.graphics);
      button.hitTestState = hit;
      button.x = 30;
      button.y = 8;
      button.scaleX = 2;
      expect(button.hitTestPoint(34, 10, true)).toBe(true);
      expect(button.hitTestPoint(30 + 16 * 2, 8 + 8, true)).toBe(false);
      expect(button.hitTestPoint(30 + 16 * 2, 8 + 8, false)).toBe(true);
      button.visible = false;
      expect(button.hitTestPoint(34, 10, false)).toBe(false);
    });

    it('hits a translated text field by its box', () => {
      const runtime = as3();
      const { stage } = runtime;
      const field = stage.addChild(new runtime.packages.text.TextField());
      field.x = 40;
      field.y = 15;
      field.width = 80;
      field.height = 20;
      expect(field.hitTestPoint(50, 20, false)).toBe(true);
      expect(field.hitTestPoint(39, 20, false)).toBe(false);
      expect(field.hitTestPoint(120, 20, false)).toBe(false);
      field.scaleX = 2;
      expect(field.hitTestPoint(40 + 100, 20, false)).toBe(true);
      expect(field.hitTestPoint(40 + 160, 20, false)).toBe(false);
    });

    it('hits opaque bitmap pixels and misses transparent ones after a move and a scale', () => {
      const { stage, builtins: { Bitmap, BitmapData } } = as3();
      const pixels = new BitmapData(4, 4, true, 0);
      pixels.setPixel32(1, 1, 0xff00ff00);
      const bitmap = stage.addChild(new Bitmap(pixels));
      bitmap.x = 8;
      bitmap.y = 3;
      expect(bitmap.hitTestPoint(9, 4, true)).toBe(true);
      expect(bitmap.hitTestPoint(8, 3, true)).toBe(false);
      expect(bitmap.hitTestPoint(8, 3, false)).toBe(true);
      bitmap.scaleX = 2;
      bitmap.scaleY = 2;
      expect(bitmap.hitTestPoint(10, 5, true)).toBe(true);
      expect(bitmap.hitTestPoint(8, 3, true)).toBe(false);
      bitmap.x = 20;
      expect(bitmap.hitTestPoint(22, 5, true)).toBe(true);
      expect(bitmap.hitTestPoint(10, 5, true)).toBe(false);
    });

    it('hits a movie clip child in stage coordinates', () => {
      const { stage, builtins: { MovieClip, Shape } } = as3();
      const clip = stage.addChild(new MovieClip());
      const shape = clip.addChild(new Shape());
      fillRect(shape.graphics, 0, 0, 18, 9);
      clip.x = 11;
      clip.y = 6;
      clip.rotation = 0;
      shape.x = 3;
      shape.y = 4;
      expect(clip.hitTestPoint(16, 12, true)).toBe(true);
      expect(shape.hitTestPoint(16, 12, true)).toBe(true);
      expect(clip.hitTestPoint(11, 6, true)).toBe(false);
      clip.scaleY = 2;
      expect(clip.hitTestPoint(16, 6 + 2 * 5, true)).toBe(true);
      expect(clip.hitTestPoint(16, 6 + 2 * 14, true)).toBe(false);
    });
  });
});
