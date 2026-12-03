import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

const shapeHitEnvironment = {
  document: {
    getElementById: () => null,
    createElement: () => ({ getContext: () => ({}) }),
  },
  Path2D: class {},
};

it('hit-tests the authored bounds of an affine MovieClip with no live graphics or children', () => {
  const engine = generateTimelineEngine({
    frames: [{ places: [
      { depth: 1, characterId: 3, name: 'holder', matrix: { a: 1.5, b: .25, c: -.2, d: 2, tx: 400, ty: 600 } },
    ] }],
    characters: {
      1: { type: 'shape', bounds: { x: 2, y: -3, w: 12, h: 9 }, draws: [] },
      2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1 }] }] },
      3: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 2, name: 'hitbox' }] }] },
    },
  }, { frameCount: 1 });
  const { hitbox, builtins } = runInNewContext(`${SWFLIB_SOURCE}
    var { builtins, stage } = __swoof_swflib;
    var root = stage.addChild(new builtins.MovieClip());
    ${engine}
    timeline.enterFrameScripts();
    ({ hitbox: root.holder.hitbox, builtins });`);
  const atLocal = (x, y) => {
    const point = hitbox.localToGlobal({ x, y });
    return hitbox.hitTestPoint(point.x, point.y, false);
  };

  // numChildren materializes unnamed authored shape/bitmap leaves as indexed children.
  expect(hitbox.numChildren).toBe(1);
  expect(hitbox.getBounds(hitbox)).toMatchObject({ x: 2, y: -3, width: 12, height: 9 });
  expect(atLocal(8, 1)).toBe(true);
  expect(atLocal(1, 1)).toBe(false);
  expect(atLocal(8, 8)).toBe(false);

  hitbox.graphics.beginFill(0xffffff);
  hitbox.graphics.drawRect(20, 15, 10, 10);
  hitbox.graphics.endFill();
  const child = hitbox.addChild(new builtins.Shape());
  child.graphics.beginFill(0xffffff);
  child.graphics.drawRect(40, 12, 10, 10);
  child.graphics.endFill();
  expect([atLocal(8, 1), atLocal(25, 20), atLocal(45, 15)]).toEqual([true, true, true]);

  hitbox.scrollRect = new builtins.Rectangle(2, -3, 6, 9);
  expect(atLocal(4, 1)).toBe(true);
  expect(atLocal(10, 1)).toBe(false);
});

it('finds QWOP authored body artwork at the original elbow joint', async () => {
  const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/QWOP.swf'));
  const { tags, symbolTable } = decode(doc, diagnostics);
  const { characters } = buildDisplayList(tags, symbolTable, diagnostics);
  const engine = generateTimelineEngine({
    frames: [{ places: [{
      depth: 1, characterId: 119, name: 'world',
      matrix: { a: 1.5, b: 0.25, c: -0.2, d: 2, tx: 400, ty: 600 },
    }] }],
    characters,
  }, { frameCount: 1 });
  const { world } = runInNewContext(`${SWFLIB_SOURCE}
    var { builtins, stage } = __swoof_swflib;
    var root = stage.addChild(new builtins.MovieClip());
    ${engine}
    timeline.enterFrameScripts();
    ({ world: root.world });`, shapeHitEnvironment);
  const elbow = world.__id1_.localToGlobal({ x: 0, y: 0 });
  const hits = world.getObjectsUnderPoint(elbow);

  expect(world.crfarm.hitTestPoint(elbow.x, elbow.y, true)).toBe(true);
  expect(hits).toContain(world.crfarm);
  expect(hits).toContain(world.cruarm);
  expect(hits).not.toContain(world.clfarm);
  expect(world.getObjectsUnderPoint({ x: -1000, y: -1000 })).toEqual([]);
});

it('uses the actual authored fill and its assigned stencil in getObjectsUnderPoint', () => {
  const triangle = size => ({
    type: 'shape', bounds: { x: 0, y: 0, w: size, h: size },
    draws: [{ fill: { type: 'solid', color: '#fff' }, path: [['M', 0, 0], ['L', size, 0], ['L', 0, size], ['Z']] }],
  });
  const engine = generateTimelineEngine({
    frames: [{ places: [{ depth: 1, characterId: 3, name: 'holder' }] }],
    characters: {
      1: triangle(20), 2: triangle(10),
      3: { type: 'sprite', frames: [{ places: [
        { depth: 1, characterId: 1, name: 'artwork' },
        { depth: 2, characterId: 2, name: 'stencil' },
      ] }] },
    },
  }, { frameCount: 1 });
  const { holder } = runInNewContext(`${SWFLIB_SOURCE}
    var { builtins, stage } = __swoof_swflib;
    var root = stage.addChild(new builtins.MovieClip());
    ${engine}
    timeline.enterFrameScripts();
    ({ holder: root.holder });`, shapeHitEnvironment);
  const namesAt = (x, y) => holder.getObjectsUnderPoint({ x, y }).map(item => item.name);

  expect(holder.artwork.hitTestPoint(15, 15, false)).toBe(true);
  expect(holder.artwork.hitTestPoint(15, 15, true)).toBe(false);
  expect(namesAt(8, 8)).toEqual(['artwork']);

  holder.artwork.mask = holder.stencil;
  expect(namesAt(3, 3)).toEqual(['artwork']);
  expect(namesAt(8, 8)).toEqual([]);
});
