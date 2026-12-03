import { describe, expect, it } from 'vitest';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

function push(value) {
  const bytes = typeof value === 'string'
    ? [0, ...new TextEncoder().encode(value), 0]
    : [7, value & 255, (value >> 8) & 255, (value >> 16) & 255, value >>> 24];
  return [0x96, bytes.length & 255, bytes.length >> 8, ...bytes];
}

function makeRuntime(bytes, timelineSource = '', version, options = {}) {
  const script = transpileAvm1(Uint8Array.from([...bytes, 0]), undefined,
    { nameSpellings: version < 7 ? new Map() : null, ...options });
  const traces = [];
  const context = { save() {}, restore() {}, setTransform() {}, fillRect() {} };
  const runtime = new Function('console', 'ctx', 'window', 'SWF_VERSION', `
    'use strict';
    var BACKGROUND = '#fff', STAGE_WIDTH = 100, STAGE_HEIGHT = 100, loaded = {};
    ${AVM1_RUNTIME_STUB}
    ${timelineSource}
    return { root, globals, timeline: typeof timeline === 'undefined' ? null : timeline,
      run: function () { ${script} } };
  `)({ log: value => traces.push(value) }, context, { __swoof: {} }, version);
  return { ...runtime, traces };
}

describe('AVM1 target paths', () => {
  it('keeps script name values separate from the native instance name', () => {
    const { root, globals, traces, run } = makeRuntime([
      ...push('_name'), ...push('instance'), 0x1d,
      ...push('name'), 0x96, 1, 0, 3, 0x1d,
      ...push('name'), 0x1c, 0x26,
      ...push('name'), ...push(12), 0x1d,
      ...push('name'), 0x1c, 0x26,
      ...push('_name'), 0x1c, 0x26,
      ...push(''), ...push(13), 0x22, 0x26,
    ], '', 7);
    for (const clip of [root, new globals.MovieClip()]) {
      run.call(clip);
      expect(traces.splice(0)).toEqual([undefined, 12, 'instance', 'instance']);
    }
  });

  it('keeps authored x and y independent from movie clip display coordinates', () => {
    const receiver = [...push('this'), 0x1c];
    const { root, globals, traces, run } = makeRuntime([
      ...push('x'), ...push('script x'), 0x1d,
      ...push('_x'), ...push(33), 0x1d,
      ...receiver, ...push('y'), ...push(4), 0x4f,
      ...receiver, ...push('translationName'), 0x1c, ...push(28), 0x4f,
      ...push('X'), 0x1c, 0x26,
      ...receiver, ...push('_x'), 0x4e, 0x26,
      ...receiver, ...push('rowName'), 0x1c, 0x4e, 0x26,
      ...push(''), ...push(1), 0x22, 0x26,
      ...push(''), ...push(0), ...push(71), 0x23,
      ...push('this:_x'), 0x1c, 0x26,
      ...push('this:x'), 0x1c, 0x26,
      ...push('this._x'), 0x1c, 0x26,
      ...push('this._y'), ...push(29), 0x1d,
      ...push('this:y'), 0x1c, 0x26,
      ...receiver, ...push('x'), 0x3a, 0x26,
      ...receiver, ...push('X'), 0x4e, 0x26,
      ...push('point'), 0x1c, ...push('x'), 0x4e, 0x26,
    ], '', 5);
    for (const clip of [root.createEmptyMovieClip('clip', 1), new globals.MovieClip()]) {
      clip.translationName = '_Y';
      clip.rowName = 'Y';
      clip.point = { x: 9 };
      run.call(clip);
      expect(traces.splice(0)).toEqual(['script x', 33, 4, 28, 71, 'script x', 71, 4, true, undefined, 9]);
      expect([clip.x, clip.y]).toEqual([71, 29]);
    }
  });

  it('keeps a timeline coordinate variable persistent without changing its display position', () => {
    const readInWith = [
      ...push('y'), 0x1c, 0x26,
      ...push('_y'), 0x1c, 0x26,
    ];
    const { root, traces, run } = makeRuntime([
      ...push('y'), ...push(3), 0x3c,
      ...push('other'), 0x1c, 0x94, 2, 0, readInWith.length, 0, ...readInWith,
      ...push('_root.clip:y'), 0x1c, 0x26,
    ], '', 7, { timelineDeclarations: true });
    const clip = root.createEmptyMovieClip('clip', 1);
    clip.y = 42;
    clip.other = root.createEmptyMovieClip('other', 2);
    clip.other.y = 29;
    run.call(clip);
    expect(traces).toEqual([3, 29, 3]);
    expect([clip.y, clip.other.y]).toEqual([42, 29]);
  });

  it('calls a colon-qualified function on its resolved clip and keeps ordinary calls on the active clip', () => {
    const { root, traces, run } = makeRuntime([
      ...push(3), ...push(1), ...push('../:play'), 0x3d, 0x26,
      ...push(4), ...push(1), ...push('qualifiedName'), 0x1c, 0x3d, 0x26,
      ...push(0), ...push('helper'), 0x3d, 0x26,
      ...push(0), ...push('/missing:play'), 0x3d, 0x26,
    ], '', 5);
    const parent = root.createEmptyMovieClip('ParentClip', 1);
    const leaf = parent.createEmptyMovieClip('Leaf', 1);
    const sibling = parent.createEmptyMovieClip('Tile.With.Dot', 2);
    const show = function (value) { return this.name + ':' + value; };
    parent.Play = show;
    sibling.Show = show;
    leaf.qualifiedName = '../TILE.WITH.DOT:SHOW';
    root.helper = function () { return this.name; };
    run.call(leaf);
    expect(traces).toEqual(['ParentClip:3', 'Tile.With.Dot:4', 'Leaf', undefined]);
  });

  it('keeps the qualified receiver when an ActionWith scope falls back to the active timeline', () => {
    const qualifiedCall = [...push(0), ...push('../:play'), 0x3d, 0x26];
    const ordinaryCall = [...push(0), ...push('helper'), 0x3d, 0x26];
    const body = [...qualifiedCall, ...ordinaryCall];
    const { root, traces, run } = makeRuntime([
      ...push('scope'), 0x1c, 0x94, 2, 0, body.length, 0, ...body,
      ...qualifiedCall, ...ordinaryCall,
    ], '', 5);
    const parent = root.createEmptyMovieClip('ParentClip', 1);
    const leaf = parent.createEmptyMovieClip('Leaf', 1);
    const receiverName = function () { return this.name; };
    parent.play = root.helper = receiverName;
    leaf.scope = { name: 'Scope', helper: receiverName };
    run.call(leaf);
    expect(traces).toEqual(['ParentClip', 'Scope', 'ParentClip', 'Leaf']);
  });

  it('uses movie-version casing for path aliases, segments and qualified variables', () => {
    const url = 'HTTPS://Example.com/KeepCase?Key=VALUE';
    for (const version of [6, 7]) {
      const { root, traces, run } = makeRuntime([
        ...push('_ROOT'), 0x1c, 0x45, 0x26,
        ...push('_PARENT'), 0x1c, 0x45, 0x26,
        ...push('_LEVEL0/scene/HOLDER:ScOrE'), ...push(7), 0x1d,
        ...push('_PaReNt:score'), 0x1c, 0x26,
        ...push('../tile.with.dot:FlAg'), ...push(8), 0x1d,
        ...push('dynamicName'), 0x1c, 0x1c, 0x26,
        ...push('targetName'), 0x1c, 0x20, 0x07, // SetTarget2; Stop
        ...push('THIS:uri'), ...push(url), 0x1d,
        ...push(''), 0x20, // Restore the script's original target.
        ...push('this:Uri'), 0x1c, 0x26,
      ], '', version);
      const holder = root.createEmptyMovieClip('Scene', 1).createEmptyMovieClip('Holder', 1);
      const tile = holder.createEmptyMovieClip('Tile.With.Dot', 1);
      const leaf = holder.createEmptyMovieClip('Leaf', 2);
      let stops = 0;
      holder.stop = () => { stops++; };
      holder.Score = 1;
      tile.Flag = 2;
      leaf.Uri = 'initial';
      leaf.dynamicName = '../TILE.WITH.DOT:fLaG';
      leaf.targetName = '_RoOt.Scene.HOLDER';
      run.call(leaf);

      if (version === 6) {
        expect(traces).toEqual(['_level0', '_level0.Scene.Holder', 7, 8, url]);
        expect([holder.Score, tile.Flag, leaf.Uri, stops]).toEqual([7, 8, url, 1]);
        expect(holder.Uri).toBeUndefined();
      } else {
        expect(traces).toEqual([undefined, undefined, undefined, undefined, 'initial']);
        expect([holder.Score, tile.Flag, leaf.Uri, stops]).toEqual([1, 2, 'initial', 0]);
      }
    }
  });
  it('returns a dot path from ActionTargetPath and a read-only slash path from property 11', () => {
    const { root, globals, traces, run } = makeRuntime([
      ...push('kept'), ...push('this'), 0x1c, 0x45, 0x26, 0x26,
      ...push(''), ...push(11), ...push('ignored'), 0x23,
      ...push(''), ...push(11), 0x22, 0x26,
      ...push(11), 0x45, 0x26,
      ...push('this'), 0x1c, ...push(1), ...push('targetPath'), 0x3d, 0x26,
    ]);
    const clip = root.createEmptyMovieClip('outer', 1).createEmptyMovieClip('inner', 1);
    clip._target = 'ignored';
    clip.target = 'script-owned property';
    run.call(clip);
    expect(traces).toEqual(['_level0.outer.inner', 'kept', '/outer/inner', undefined, '_level0.outer.inner']);
    expect(clip.target).toBe('script-owned property');
    expect(globals.targetPath(root)).toBe('_level0');
    expect(root._target).toBe('/');
    expect(globals.targetPath('/outer/inner')).toBeUndefined();
  });

  it('reads authored dimensions in parent coordinates through AVM1 properties and members', () => {
    const engine = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId: 2, name: 'holder',
        matrix: { a: 5, b: 0, c: 0, d: 4, tx: 0, ty: 0 } }] }],
      characters: {
        2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 3, name: 'marker',
          matrix: { a: 0, b: 2, c: -3, d: 0, tx: 400, ty: 800 } }] }] },
        3: { type: 'shape', bounds: { x: -2, y: 3, w: 10, h: 8 }, draws: [] },
      },
    }, { frameCount: 1 });
    const { root, timeline, traces, run } = makeRuntime([
      ...push('this'), 0x1c, ...push('_width'), 0x4e, 0x26,
      ...push('_height'), 0x1c, 0x26,
      ...push(''), ...push(8), 0x22, 0x26,
      ...push('/holder/marker'), ...push(9), 0x22, 0x26,
    ], engine, 7);
    timeline.enter();
    const clip = root.holder.marker;
    run.call(root.holder);
    expect(traces.splice(0)).toEqual([120, 80, 120, 20]);
    run.call(clip);
    expect(traces.splice(0)).toEqual([24, 20, 24, 20]);
    expect(clip.hitTest(50, 200, false)).toBe(true);
    expect(clip.hitTest(80, 200, false)).toBe(false);

    clip.scaleY = 600;
    run.call(clip);
    expect(traces.splice(0)).toEqual([48, 20, 48, 20]);
    clip._width = 0;
    run.call(clip);
    expect(traces).toEqual([0, 20, 0, 20]);
  });

  it.each([5, 8])('reads drawing-only native dimensions without overwriting script members in SWF %i', version => {
    const receiver = [...push('this'), 0x1c];
    const { root, traces, run } = makeRuntime([
      ...push('width'), ...push('layout width'), 0x1d,
      ...receiver, ...push('height'), ...push(123), 0x4f,
      ...receiver, ...push('_width'), 0x4e, 0x26,
      ...push('_height'), 0x1c, 0x26,
      ...push(''), ...push(8), 0x22, 0x26,
      ...push(''), ...push(9), 0x22, 0x26,
      ...push('this:width'), 0x1c, 0x26,
      ...receiver, ...push('height'), 0x4e, 0x26,
    ], '', version);
    const parent = root.createEmptyMovieClip('holder', 1);
    parent._xscale = 300;
    parent._yscale = 400;
    const clip = parent.createEmptyMovieClip('layer', 1);
    clip._xscale = 150;
    clip._yscale = 200;
    const child = clip.createEmptyMovieClip('child', 1);
    child._x = 20;
    child._y = 6;
    clip.beginFill(0);
    clip.drawRect(5, 10, 10, 4);
    clip.endFill();
    child.beginFill(0);
    child.drawRect(0, 0, 4, 3);
    child.endFill();

    run.call(clip);
    expect(traces.splice(0)).toEqual([28.5, 16, 28.5, 16, 'layout width', 123]);
    expect([clip._width, clip._height]).toEqual([28.5, 16]);
    clip.clear();
    run.call(clip);
    expect(traces.splice(0)).toEqual([6, 6, 6, 6, 'layout width', 123]);
    child.clear();
    run.call(clip);
    expect(traces).toEqual([0, 0, 0, 0, 'layout width', 123]);
  });

  it('sizes placed and attached sprite artwork through AVM1 members and indexed properties', () => {
    const engine = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId: 2, name: 'holder',
        matrix: { a: 3, b: 0, c: 0, d: 4, tx: 0, ty: 0 } }] }],
      characters: {
        2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 3, name: 'picture' }] }] },
        3: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 4 }] }] },
        4: { type: 'shape', bounds: { x: -2, y: 3, w: 40, h: 20 }, draws: [] },
      },
    }, { frameCount: 1 });
    const { root, timeline, traces, run } = makeRuntime([
      ...push('this'), 0x1c, ...push('_width'), ...push(25), 0x4f,
      ...push(''), ...push(9), ...push(8), 0x23,
      ...push(''), ...push(8), 0x22, 0x26,
      ...push('this'), 0x1c, ...push('_height'), 0x4e, 0x26,
    ], engine, 8);
    timeline.enter();
    const holder = root.holder;
    const attached = holder.attachMovie(3, 'attached', 2, { _xscale: 50, _yscale: 50 });
    expect([attached._width, attached._height]).toEqual([20, 10]);
    for (const clip of [attached, holder.picture]) {
      run.call(clip);
      expect(traces.splice(0)).toEqual([25, 8]);
      expect([clip._xscale, clip._yscale]).toEqual([62.5, 40]);
      expect(clip.getBounds(clip)).toEqual({ xMin: -2, yMin: 3, xMax: 38, yMax: 23 });
      const bounds = clip.getBounds(holder);
      expect(bounds.xMax - bounds.xMin).toBeCloseTo(25);
      expect(bounds.yMax - bounds.yMin).toBeCloseTo(8);
      clip._width = 0;
      expect([clip._width, clip._xscale]).toEqual([0, 0]);
      clip._width = 40;
      expect([clip._width, clip._xscale, clip._yscale]).toEqual([40, 100, 40]);
    }
  });

  it('round-trips authored and dynamic targets through rename, relative paths and timeline removal', () => {
    const engine = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId: 2, name: 'holder' }] }, { removes: [1] }],
      characters: {
        2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 3, name: 'authored' }] }] },
        3: { type: 'sprite', frames: [{}] },
      },
    }, { frameCount: 2 });
    const { root, globals, timeline, traces, run } = makeRuntime([
      ...push('/holder/renamed/text.with.dot:counter'), ...push(41), 0x1d,
      ...push('../text.with.dot:counter'), 0x1c, 0x26,
      ...push('/holder/renamed/text.with.dot'), 0x1c, 0x45, 0x26,
      ...push('_level0.holder.renamed._target'), 0x1c, 0x26,
      ...push('/holder/authored'), 0x1c, 0x26,
    ], engine);
    timeline.enter();
    const authored = root.holder.authored;
    expect(authored._target).toBe('/holder/authored');
    authored._name = 'renamed';
    const dynamic = authored.createEmptyMovieClip('text.with.dot', 4);
    const sibling = authored.createEmptyMovieClip('sibling', 5);
    run.call(sibling);
    expect(traces).toEqual([41, '_level0.holder.renamed.text.with.dot', '/holder/renamed', undefined]);
    dynamic.removeMovieClip();
    expect(globals.targetPath(dynamic)).toBeUndefined();
    timeline.tick();
    expect(globals.targetPath(authored)).toBeUndefined();
    traces.length = 0;
    run.call(root);
    expect(traces).toEqual([undefined, undefined, undefined, undefined]);
  });
});
