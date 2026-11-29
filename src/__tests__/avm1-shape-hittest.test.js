import { describe, expect, it } from 'vitest';
import { AVM1_RUNTIME_STUB, hitTestAvm1ClipGeometry, hitTestAvm1ShapeGeometry } from '../transpiler/avm1/avm1-transpiler.js';

function triangle() {
  return {
    type: 'shape',
    bounds: { x: 0, y: 0, w: 10, h: 10 },
    draws: [{ fill: { type: 'solid', color: '#fff' }, path: [['M', 0, 0], ['L', 10, 0], ['L', 0, 10], ['Z']] }],
  };
}

describe('AVM1 MovieClip.hitTest shapeFlag', () => {
  it('tests authored shape paths instead of accepting the entire bounding box', () => {
    const characters = { 1: triangle() };
    expect(hitTestAvm1ShapeGeometry(characters, 1, { x: 2, y: 2 })).toBe(true);
    expect(hitTestAvm1ShapeGeometry(characters, 1, { x: 8, y: 8 })).toBe(false);
  });

  it('tests dynamic MovieClip paths and filled strokes', () => {
    const draws = [{ fill: 'rgba(255,0,0,1)', path: [['M', 0, 0], ['L', 10, 0], ['L', 0, 10], ['Z']] }];
    expect(hitTestAvm1ShapeGeometry({}, null, { x: 2, y: 2 }, draws)).toBe(true);
    expect(hitTestAvm1ShapeGeometry({}, null, { x: 8, y: 8 }, draws)).toBe(false);
  });

  it('reports AVM1 drawing and child bounds in the requested coordinate space', () => {
    const root = new Function('displayList', `${AVM1_RUNTIME_STUB}\nreturn root;`)({});
    const holder = root.createEmptyMovieClip('holder', 1);
    holder.x = 100;
    holder.scaleX = 200;
    holder.scaleY = 150;
    const clip = holder.createEmptyMovieClip('drawing', 1);
    clip.x = 10;
    clip.y = 20;
    clip.beginFill(0x123456);
    clip.drawRect(-3, 4, 8, 6);
    clip.endFill();
    const child = clip.createEmptyMovieClip('edge', 1);
    child.x = -5;
    child.y = 4;
    child.beginFill(0x456789);
    child.moveTo(0, 0);
    child.curveTo(6, 20, 12, 0);
    child.endFill();

    expect(clip.getBounds(clip)).toEqual({ xMin: -5, yMin: 4, xMax: 7, yMax: 14 });
    expect(clip.getBounds('../')).toEqual({ xMin: 5, yMin: 24, xMax: 17, yMax: 34 });
    expect(clip.getBounds(root)).toEqual({ xMin: 110, yMin: 36, xMax: 134, yMax: 51 });
    child.clear();
    expect(clip.getBounds(clip)).toEqual({ xMin: -3, yMin: 4, xMax: 5, yMax: 10 });
  });

  it('maps global coordinates through clip transforms before testing geometry', () => {
    const clip = { x: 10, y: 20, scaleX: 200, scaleY: 200, _swoofCharacterId: 1 };
    expect(hitTestAvm1ClipGeometry({ 1: triangle() }, clip, 12, 24)).toBe(true);
    expect(hitTestAvm1ClipGeometry({ 1: triangle() }, clip, 18, 36)).toBe(false);
  });

  it('recurses through authored sprite placements and their transforms', () => {
    const characters = {
      1: triangle(),
      2: {
        type: 'sprite',
        frames: [{ frameIndex: 0, places: [{ depth: 1, characterId: 1, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 200, ty: 0 } }], removes: [] }],
      },
    };
    expect(hitTestAvm1ShapeGeometry(characters, 2, { x: 12, y: 2 })).toBe(true);
    expect(hitTestAvm1ShapeGeometry(characters, 2, { x: 18, y: 8 })).toBe(false);
  });

  it('tests authored fills, script drawings and dynamic descendants in the same instance', () => {
    const characters = {
      1: triangle(),
      2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1 }] }] },
    };
    const root = new Function('displayList', 'CHARACTERS', `${AVM1_RUNTIME_STUB}\nreturn root;`)({}, characters);
    const holder = root.createEmptyMovieClip('holder', 1);
    holder.x = 10;
    const sprite = holder.attachMovie(2, 'sprite', 1);
    sprite.beginFill(0xff0000);
    sprite.drawRect(20, 0, 5, 5);
    const child = sprite.createEmptyMovieClip('child', 5);
    child.x = 40;
    child.beginFill(0x00ff00);
    child.drawRect(0, 0, 5, 5);

    for (const clip of [holder, sprite]) {
      expect(clip.hitTest(12, 2, true)).toBe(true);
      expect(clip.hitTest(32, 2, true)).toBe(true);
      expect(clip.hitTest(52, 2, true)).toBe(true);
      expect(clip.hitTest(42, 2, true)).toBe(false);
    }
    child.removeMovieClip();
    expect(holder.hitTest(52, 2, true)).toBe(false);
  });

  it('uses the full authored affine matrix and rejects collapsed shapes', () => {
    const root = new Function('displayList', 'CHARACTERS', `${AVM1_RUNTIME_STUB}\nreturn root;`)({}, { 1: triangle() });
    const clip = root.attachMovie(1, 'skewed', 1);
    clip._swoofAuthoredMatrix = { a: 1, b: 0, c: 2, d: 1, tx: 0, ty: 0 };
    clip._swoofAuthoredScaleX = clip.scaleX;
    clip._swoofAuthoredScaleY = clip.scaleY;
    clip._swoofAuthoredRotation = clip.rotation;
    expect(clip.hitTest(15, 7, true)).toBe(true);
    expect(clip.hitTest(27, 9, true)).toBe(false);
    expect(clip.hitTest(NaN, 0, true)).toBe(false);
    clip.scaleX = 0;
    expect(clip.hitTest(0, 2, true)).toBe(false);
  });

  it('keeps authored skew in paint and geometry after rescaling and rotation', () => {
    const characters = { 1: triangle() };
    const { root, paintMatrix } = new Function('displayList', 'CHARACTERS',
      `${AVM1_RUNTIME_STUB}\nreturn { root, paintMatrix: _clipWorldMatrix };`,
    )({}, characters);
    const clip = root.attachMovie(1, 'skewed', 1);
    clip._swoofAuthoredMatrix = { a: 1, b: 0, c: 2, d: 1, tx: 0, ty: 0 };
    clip._swoofAuthoredScaleX = 100;
    clip._swoofAuthoredScaleY = Math.hypot(2, 1) * 100;
    clip._swoofAuthoredRotation = 0;
    clip.x = 20;
    clip.scaleX = -200;
    clip.scaleY = clip._swoofAuthoredScaleY * 2;
    expect(paintMatrix(clip)).toEqual({ a: -2, b: -0, c: 4, d: 2, tx: 400, ty: 0 });
    expect(clip.hitTest(36, 10, true)).toBe(true);

    clip.rotation = 90;
    const matrix = paintMatrix(clip);
    expect(matrix.a).toBeCloseTo(0);
    expect(matrix.b).toBeCloseTo(-2);
    expect(matrix.c).toBeCloseTo(-2);
    expect(matrix.d).toBeCloseTo(4);
    expect(clip.hitTest(10, 16, true)).toBe(true);
    expect(hitTestAvm1ClipGeometry(characters, clip, 10, 16)).toBe(true);
    expect(clip.hitTest(10, 29, true)).toBe(false);
  });

  it('clips direct and ancestor shape hits to the assigned mask while preserving bounds hits', () => {
    const root = new Function('displayList', `${AVM1_RUNTIME_STUB}\nreturn root;`)({});
    const holder = root.createEmptyMovieClip('holder', 1);
    holder.x = 10;
    const target = holder.createEmptyMovieClip('target', 1);
    target.width = target.height = 20;
    target.beginFill(0xff0000);
    target.drawRect(0, 0, 20, 20);
    const mask = root.createEmptyMovieClip('mask', 2);
    mask.x = 15;
    mask.beginFill(0);
    mask.drawRect(0, 0, 10, 10);
    target.setMask(mask);
    expect(target.hitTest(16, 2, true)).toBe(true);
    expect(target.hitTest(12, 2, true)).toBe(false);
    expect(target.hitTest(12, 2, false)).toBe(true);
    expect(holder.hitTest(16, 2, true)).toBe(true);
    expect(holder.hitTest(12, 2, true)).toBe(false);
    expect(mask.hitTest(16, 2, true)).toBe(false);
    target.setMask(null);
    expect(holder.hitTest(12, 2, true)).toBe(true);
    expect(mask.hitTest(16, 2, true)).toBe(true);
  });

  it('uses bounds fallback only when shape geometry is unavailable', () => {
    expect(hitTestAvm1ShapeGeometry({ 1: { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 }, draws: [] } }, 1, { x: 8, y: 8 })).toBe(null);
    expect(AVM1_RUNTIME_STUB).toContain('hitTestAvm1ClipGeometry(');
    expect(AVM1_RUNTIME_STUB).toContain('hitTestAvm1ShapeGeometry(');
  });

  it('does not turn a clip with no artwork into a hit at its origin', () => {
    const root = new Function('EXPORT_ASSETS', 'CHARACTERS', `${AVM1_RUNTIME_STUB}\nreturn root;`)(
      [{ id: 1, name: 'fallback' }],
      { 1: { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 }, draws: [] } },
    );
    const container = root.createEmptyMovieClip('container', 1);
    container.x = 225;
    container.y = 150;
    const empty = container.createEmptyMovieClip('empty', 1);
    expect(empty.hitTest(225, 150, true)).toBe(false);
    expect(empty.hitTest(225, 150, false)).toBe(false);

    const clip = container.attachMovie('fallback', 'clip', 2);
    expect(clip.hitTest(230, 155, true)).toBe(true);
    expect(clip.hitTest(240, 155, true)).toBe(false);
  });
});
