import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { hitTestAvm1ShapeGeometry } from '../runtime/avm1-runtime.js';
import { buildFramesFromTags } from '../transpiler/timeline/display-list.js';
import { collectActiveSpriteStreams, collectClipDepthMasks, generateTimelineEngine, hitTestButtonGeometry } from '../transpiler/timeline/timeline-codegen.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function push(...values) {
  const data = values.flatMap(value => {
    if (typeof value === 'string') return [0, ...new TextEncoder().encode(value), 0];
    if (typeof value === 'boolean') return [5, Number(value)];
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setInt32(0, value, true);
    return [7, ...bytes];
  });

  return [0x96, data.length & 0xff, data.length >>> 8, ...data];
}

function movieWithActions(actions, setup, frames = [{ places: [] }], extraCharacters = {}) {
  const listeners = {};
  const windowListeners = {};
  const canvas = {
    style: {}, width: 240, height: 200,
    addEventListener(name, listener) { (listeners[name] ??= []).push(listener); },
    getBoundingClientRect() { return { left: 10, top: 20, width: 120, height: 100 }; },
  };
  const sandbox = {
    document: { getElementById: () => canvas },
    requestAnimationFrame: () => 1,
    PointerEvent: function PointerEvent() {},
    addEventListener(name, listener) { (windowListeners[name] ??= []).push(listener); },
  };
  sandbox.window = sandbox;
  const sequence = [{ places: [] }, { places: [] }, { places: [] }];
  const engine = generateTimelineEngine({ frames, characters: {
    7: { type: 'sprite', frames: sequence }, ...extraCharacters,
  } }, { frameCount: frames.length });
  const diagnostics = new DiagnosticsCollector();
  const generated = actions.map(action => transpileAvm1(Uint8Array.from([...action, 0]), diagnostics));
  expect(diagnostics.hasErrors()).toBe(false);
  const movie = runInNewContext(`
    var ctx = null, loaded = {}, STAGE_WIDTH = 240, STAGE_HEIGHT = 200, FRAME_RATE = 30, BACKGROUND = '#000';
    ${AVM1_RUNTIME_STUB}
    ${engine}
    ${setup}
    ({ root, timeline, displayList, sortedDisplayEntries, run: [
      ${generated.map(code => `function () { ${code} }`).join(',\n')}
    ] });
  `, sandbox);
  return Object.assign(movie, {
    pointer(x, y, { outside = false } = {}) {
      const event = { clientX: 10 + x / 2, clientY: 20 + y / 2, isPrimary: true,
        target: outside ? sandbox.document : canvas };
      const bucket = outside ? windowListeners.pointermove : listeners.pointermove;
      for (const listener of bucket ?? []) listener(event);
    },
    execute(index) { movie.run[index].call(movie.root); },
  });
}

describe('AVM1 clone and drag actions', () => {
  it('replays same-frame placements and removals in tag order at root and nested depths', () => {
    const place = (depth, characterId, name) => ({ type: 'PlaceObject2', depth, characterId, name });
    const move = depth => ({ type: 'PlaceObject2', depth, move: true, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 200, ty: 0 } });
    const remove = depth => ({ type: 'RemoveObject2', depth });
    const show = { type: 'ShowFrame' };
    const frames = buildFramesFromTags([
      place(1, 7, 'authored'), place(2, 8, 'holder'), place(3, 9, 'legacy'), show,
      remove(1), place(1, 7, 'transient'), remove(1), move(1),
      { type: 'RemoveObject', depth: 3, characterId: 7 }, show,
      { type: 'RemoveObject', depth: 3, characterId: 9 }, show,
    ]);
    const characters = {
      7: { type: 'sprite', hasStream: true, frames: buildFramesFromTags([place(1, 9), show]) },
      8: { type: 'sprite', frames: buildFramesFromTags([
        place(1, 7, 'child'), show, place(1, 7, 'transient'), remove(1), move(1), show,
      ]) },
      9: { type: 'shape', draws: [{ fill: { type: 'solid', color: '#fff' },
        path: [['M', 0, 0], ['L', 10, 0], ['L', 0, 10], ['Z']] }] },
    };
    const { root, timeline, sortedDisplayEntries } = movieWithActions([], 'timeline.enter(); timeline.stop();', frames, characters);
    const { authored, holder, legacy } = root;
    const child = holder.child;
    expect(hitTestAvm1ShapeGeometry(characters, 8, { x: 2, y: 2 })).toBe(true);

    timeline.gotoAndStop(2);
    holder.gotoAndStop(2);
    expect(root.getInstanceAtDepth(-16383)).toBeUndefined();
    expect(holder.getInstanceAtDepth(-16383)).toBeUndefined();
    expect(root.legacy).toBe(legacy);
    expect([root.transient, holder.transient, authored.parent, child.parent]).toEqual([undefined, undefined, null, null]);
    expect(sortedDisplayEntries().map(item => item.entry.characterId)).toEqual([8, 9]);

    const spritePlay = { 8: { frame: 1 } };
    expect(hitTestAvm1ShapeGeometry(characters, 8, { x: 2, y: 2 }, null, spritePlay)).not.toBe(true);
    expect(hitTestButtonGeometry(characters, 8, null, 2, 2, spritePlay)).toBe(false);
    expect(collectActiveSpriteStreams(characters, { 2: { characterId: 8 } }, spritePlay)[7]).toBeUndefined();

    timeline.gotoAndStop(3);
    expect(root.legacy).toBeUndefined();
    timeline.gotoAndStop(1);
    holder.gotoAndStop(1);
    expect(root.getInstanceAtDepth(-16383)).toBe(root.authored);
    expect(holder.getInstanceAtDepth(-16383)).toBe(holder.child);
    expect(root.authored).not.toBe(authored);
    expect(holder.child).not.toBe(child);
  });

  it('keeps move-only instances and replaces them when the same symbol is placed again', () => {
    const show = { type: 'ShowFrame' };
    const placements = name => [
      { type: 'PlaceObject2', depth: 1, characterId: 7, name }, show,
      { type: 'PlaceObject2', depth: 1, move: true, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 200, ty: 0 } }, show,
      { type: 'PlaceObject2', depth: 1, move: true, characterId: 7 }, show,
    ];
    const frames = buildFramesFromTags([{ type: 'PlaceObject2', depth: 2, characterId: 8, name: 'holder' }, ...placements('outer')]);
    const holderSymbol = { type: 'sprite', frames: buildFramesFromTags(placements('inner')) };
    const { root, timeline } = movieWithActions([], 'timeline.enter(); timeline.stop();', frames, { 8: holderSymbol });
    const { outer, holder } = root;
    const inner = holder.inner;
    outer.scriptState = inner.scriptState = 'old';

    timeline.gotoAndStop(2);
    holder.gotoAndStop(2);
    expect(root.outer).toBe(outer);
    expect(holder.inner).toBe(inner);
    expect([outer._x, inner._x]).toEqual([10, 10]);

    timeline.gotoAndStop(3);
    holder.gotoAndStop(3);
    expect(root.outer).not.toBe(outer);
    expect(holder.inner).not.toBe(inner);
    expect([outer.parent, inner.parent]).toEqual([null, null]);
    expect([root.outer.scriptState, holder.inner.scriptState]).toEqual([undefined, undefined]);
    expect([root.outer._x, holder.inner._x]).toEqual([10, 10]);
  });

  it('updates root and nested aliases on an authored name move without replacing the clip', () => {
    const show = { type: 'ShowFrame' };
    const placements = original => [
      { type: 'PlaceObject2', depth: 1, characterId: 7, name: original }, show,
      { type: 'PlaceObject2', depth: 1, move: true, name: 'renamed' }, show,
      { type: 'PlaceObject2', depth: 1, move: true }, show,
      { type: 'PlaceObject2', depth: 1, move: true, name: 'renamed' }, show,
      { type: 'PlaceObject2', depth: 1, move: true, name: '' }, show,
    ];
    const frames = buildFramesFromTags([
      { type: 'PlaceObject2', depth: 2, characterId: 8, name: 'holder' }, ...placements('outer'),
    ]);
    const { root, timeline } = movieWithActions([], 'timeline.enter(); timeline.stop();', frames, {
      8: { type: 'sprite', frames: buildFramesFromTags(placements('inner')) },
    });
    const { outer, holder } = root;
    const inner = holder.inner;
    outer.gotoAndStop(2);
    inner.gotoAndStop(3);
    outer.scriptState = inner.scriptState = 'keep';
    const seek = frame => {
      timeline.gotoAndStop(frame);
      holder.gotoAndStop(frame);
    };

    seek(2);
    expect(root.renamed).toBe(outer);
    expect(holder.renamed).toBe(inner);
    expect([root.outer, holder.inner]).toEqual([undefined, undefined]);
    expect([outer.currentFrame, inner.currentFrame]).toEqual([2, 3]);
    expect([outer.scriptState, inner.scriptState]).toEqual(['keep', 'keep']);

    outer._name = inner._name = 'scripted';
    seek(3);
    expect(root.scripted).toBe(outer);
    expect(holder.scripted).toBe(inner);
    seek(4);
    expect(root.renamed).toBe(outer);
    expect(holder.renamed).toBe(inner);
    expect([root.scripted, holder.scripted]).toEqual([undefined, undefined]);

    seek(5);
    expect([outer._name, inner._name]).toEqual(['', '']);
    expect([root.renamed, holder.renamed]).toEqual([undefined, undefined]);
    expect(root.getInstanceAtDepth(-16383)).toBe(outer);
    expect(holder.getInstanceAtDepth(-16383)).toBe(inner);
    seek(1);
    expect(root.outer).toBe(outer);
    expect(holder.inner).toBe(inner);
  });

  it('swaps authored and dynamic occupants at script depths and respects later replacement', () => {
    const frames = [{ places: [
      { depth: 1, characterId: 7, name: 'one' },
      { depth: 2, characterId: 7, name: 'two' },
    ] }];
    const { root, timeline, sortedDisplayEntries } = movieWithActions([], 'timeline.enter();', frames);
    const { one, two } = root;
    const dynamic = root.createEmptyMovieClip('dynamic', 5);
    const front = -16382, back = -16383;
    expect([one.getDepth(), two.getDepth(), root.getInstanceAtDepth(5)]).toEqual([back, front, dynamic]);
    one.removeMovieClip();
    expect(root.one).toBe(one);
    one.swapDepths(two);
    expect([one.getDepth(), two.getDepth()]).toEqual([front, back]);
    dynamic.swapDepths(front);
    expect(root.getInstanceAtDepth(front)).toBe(dynamic);
    expect(root.getInstanceAtDepth(5)).toBe(one);
    expect(sortedDisplayEntries().map(item => item.entry._clip)).toEqual([two, dynamic, one]);
    const otherParent = root.createEmptyMovieClip('parent', 6);
    dynamic.swapDepths(otherParent.createEmptyMovieClip('foreign', 1));
    expect(dynamic.getDepth()).toBe(front);
    root.createEmptyMovieClip('replacement', 5);
    expect(one.parent).toBeNull();
    timeline.rebuild();
    expect(root.one).toBeUndefined();
    expect(root.getInstanceAtDepth(5)).toBe(root.replacement);
    expect(root.getInstanceAtDepth(front)).toBe(dynamic);
  });

  it('uses the same nested clip-depth range for hits after swapping authored and dynamic children', () => {
    const tagMatrix = { a: 1, b: 0, c: 0, d: 1, tx: 800, ty: 0 };
    const places = [
      { depth: 1, characterId: 9, clipDepth: 2 },
      { depth: 2, characterId: 10, name: 'authored', matrix: tagMatrix },
    ];
    const square = size => ({
      type: 'shape', draws: [{ fill: { type: 'solid', color: '#fff' },
        path: [['M', 0, 0], ['L', size, 0], ['L', size, size], ['L', 0, size], ['Z']] }],
    });
    const { root } = movieWithActions([], 'timeline.enter();', [
      { places: [{ depth: 1, name: 'holder', characterId: 8 }] },
    ], {
      8: { type: 'sprite', frames: [{ places }] },
      9: square(5),
      10: square(20),
    });
    const holder = root.holder;
    const authored = holder.authored;
    const dynamic = holder.createEmptyMovieClip('dynamic', 5);
    dynamic.beginFill(0xf00);
    dynamic.drawRect(0, 0, 20, 20);
    const placementsByDepth = Object.fromEntries(places.map(place => [place.depth, place]));
    const paintMasks = clip => collectClipDepthMasks(clip.getDepth() + 16384, placementsByDepth).map(mask => mask.characterId);
    const hits = () => [2, 12, 44].map(x => holder.hitTest(x, 2, true));
    expect([paintMasks(dynamic), paintMasks(authored)]).toEqual([[], [9]]);
    expect(hits()).toEqual([true, true, false]);

    dynamic.swapDepths(authored);
    expect([dynamic.getDepth(), authored.getDepth()]).toEqual([-16382, 5]);
    expect([paintMasks(dynamic), paintMasks(authored)]).toEqual([[9], []]);
    expect(hits()).toEqual([true, false, true]);

    authored.swapDepths(dynamic);
    expect(hits()).toEqual([true, true, false]);
  });

  it('allows a promoted authored occupant to be removed at its new nonnegative depth', () => {
    const frames = [{ places: [{ depth: 1, characterId: 7, name: 'authored' }] }];
    const { root, timeline } = movieWithActions([], 'timeline.enter();', frames);
    const { authored } = root;
    authored.swapDepths(2);
    expect(root.getNextHighestDepth()).toBe(3);
    authored.removeMovieClip();
    timeline.rebuild();
    expect(authored.parent).toBeNull();
    expect(root.getInstanceAtDepth(2)).toBeUndefined();
    expect(root.authored).toBeUndefined();
  });

  it('keeps authored clips swapped above the timeline when their original placements end', () => {
    const frames = [
      { frameIndex: 0, places: [{ depth: 1, characterId: 7, name: 'outer' }, { depth: 2, characterId: 8, name: 'holder' }] },
      { frameIndex: 1, removes: [1] },
    ];
    const holder = { type: 'sprite', frames: [
      { frameIndex: 0, places: [{ depth: 1, characterId: 7, name: 'inner' }] },
      { frameIndex: 1, removes: [1] },
    ] };
    const { root, timeline, sortedDisplayEntries } = movieWithActions([], 'timeline.enter();', frames, { 8: holder });
    const outer = root.outer, inner = root.holder.inner;
    const displaced = root.createEmptyMovieClip('displaced', 7);
    outer.swapDepths(7);
    inner.swapDepths(9);
    timeline.tick();
    expect(root.outer).toBe(outer);
    expect(root.holder.inner).toBe(inner);
    expect(root.getInstanceAtDepth(7)).toBe(outer);
    expect(displaced.parent).toBeNull();
    expect(root.holder.getInstanceAtDepth(9)).toBe(inner);
    expect(sortedDisplayEntries().map(item => item.entry._clip)).toEqual([root.holder, inner, outer]);
    timeline.tick();
    expect(outer.currentFrame).toBe(3);
    expect(inner.currentFrame).toBe(3);
  });

  it('keeps an authored clip swapped to a negative depth when its placement ends', () => {
    const frames = [
      { frameIndex: 0, places: [{ depth: 1, characterId: 7, name: 'outer' }] },
      { frameIndex: 1, removes: [1] },
    ];
    const { root, timeline } = movieWithActions([], 'timeline.enter();', frames);
    const outer = root.outer;
    const original = outer.getDepth();
    outer.swapDepths(-5);
    expect(outer.getDepth()).toBe(-5);
    timeline.tick();
    expect(outer.parent).toBe(root);
    expect(root.outer).toBe(outer);
    expect(root.getInstanceAtDepth(-5)).toBe(outer);
    expect(root.getInstanceAtDepth(original)).toBeUndefined();
  });

  it('ignores a later timeline move after two authored clips exchange negative depths', () => {
    const still = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    const moved = { a: 1, b: 0, c: 0, d: 1, tx: 400, ty: 0 };
    const frames = [
      { frameIndex: 0, places: [
        { depth: 1, characterId: 7, name: 'left', matrix: still },
        { depth: 2, characterId: 7, name: 'right', matrix: still },
      ] },
      { frameIndex: 1, places: [{ depth: 2, move: true, matrix: moved }] },
    ];
    const { root, timeline } = movieWithActions([], 'timeline.enter();', frames);
    const left = root.left;
    const right = root.right;
    const leftDepth = left.getDepth();
    const rightDepth = right.getDepth();
    left.swapDepths(right);
    expect([left.getDepth(), right.getDepth()]).toEqual([rightDepth, leftDepth]);
    timeline.tick();
    expect([left.x, right.x]).toEqual([0, 0]);
    expect(root.getInstanceAtDepth(leftDepth)).toBe(right);
    expect(root.getInstanceAtDepth(rightDepth)).toBe(left);
  });

  it('runs authored frame scripts on each placed instance and never on the library template', () => {
    const placements = [{ depth: 1, characterId: 8, name: 'left' }, { depth: 2, characterId: 8, name: 'right' }];
    const frames = [
      { frameIndex: 0, places: [] },
      { frameIndex: 1, places: placements },
      { frameIndex: 2, removes: [1, 2] },
    ];
    const parent = { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 7, name: 'child' }] }] };
    const movie = movieWithActions([], `
      root.calls = [];
      _clip(7);
      SPRITE_FRAME_SCRIPTS[7] = [
        [function () { root.calls.push(this.parent.name + ' boot'); }],
        [function () { root.calls.push(this.parent.name + ' next'); }],
      ];
      timeline.enter();
      timeline.stop();
      timeline.tick();
    `, frames, { 8: parent });
    expect(movie.root.calls).toEqual([]);
    movie.timeline.gotoAndStop(2);
    expect(movie.root.calls).toEqual(['left boot', 'right boot']);
    const leftChild = movie.root.left.child;
    expect(leftChild).not.toBe(movie.root.right.child);
    leftChild.stop();
    movie.timeline.tick();
    expect(movie.root.calls).toEqual(['left boot', 'right boot', 'right next']);
    movie.timeline.gotoAndStop(3);
    movie.timeline.tick();
    expect(leftChild.parent).toBeNull();
    expect(movie.root.calls).toEqual(['left boot', 'right boot', 'right next']);
  });

  it('uses placed geometry for the bounding box of an unnamed sprite under a scaled parent', () => {
    const parentMatrix = { a: 2, b: 0, c: 0, d: 2, tx: 200, ty: 400 };
    const childMatrix = { a: 1, b: 0, c: 0, d: 1, tx: 100, ty: 0 };
    const frames = [{ places: [{ depth: 1, name: 'holder', characterId: 8, matrix: parentMatrix }] }];
    const movie = movieWithActions([], 'timeline.enter();', frames, {
      8: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 9, matrix: childMatrix }] }] },
      9: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 10 }] }] },
      10: { type: 'shape', bounds: { x: -2, y: -3, w: 6, h: 5 } },
    });
    const child = movie.root.holder._swoofSpriteChildren['8:1'];
    expect(child.hitTest(17, 15, false)).toBe(true);
    expect(child.hitTest(15, 15, false)).toBe(false);
  });

  it('keeps an authored clip above dynamic artwork after a numeric depth change and frame move', () => {
    const frames = [
      { frameIndex: 0, places: [{ depth: 1, name: 'title', characterId: 7 }] },
      { frameIndex: 1, places: [{ depth: 1, move: true, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 60, ty: 0 } }] },
    ];
    const movie = movieWithActions([], `
      timeline.enter();
      root.attachMovie(7, 'background', 1);
      root.attachMovie(7, 'foreground', 5);
      root.title.swapDepths(root.getNextHighestDepth());
    `, frames);
    const title = movie.root.title;
    expect(title.getDepth()).toBe(6);
    movie.timeline.gotoAndStop(2);
    expect(movie.root.title).toBe(title);
    expect(title.x).toBe(0);
    expect(movie.sortedDisplayEntries().map(({ entry }) => entry.name)).toEqual(['background', 'foreground', 'title']);
  });

  it('keeps renamed root and nested placements attached at their existing depths', () => {
    const frames = [
      { places: [{ depth: 1, characterId: 8 }] },
      { places: [{ depth: 1, move: true, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 60, ty: 0 } }] },
      { removes: [1] },
    ];
    const movie = movieWithActions([], `
      SPRITE_FRAME_SCRIPTS[8] = [[function () { this._name = 'menu'; }]];
      SPRITE_FRAME_SCRIPTS[7] = [[function () { this._name = 'renamed'; }]];
      timeline.enter();
    `, frames, {
      8: { type: 'sprite', frames: [{ places: [{ depth: 2, characterId: 7, name: 'authored' }] }, { places: [] }] },
    });
    const { root, timeline } = movie;
    const menu = root.menu;
    const child = menu.renamed;
    expect(root._swoofRootChildren[1]).toBe(menu);
    expect(menu._swoofSpriteChildren['8:2']).toBe(child);
    expect(Object.hasOwn(menu, 'authored')).toBe(false);
    const transition = menu.createEmptyMovieClip('transition', 4);
    transition._name = 'pending';
    expect(menu.pending).toBe(transition);
    expect(Object.hasOwn(menu, 'transition')).toBe(false);
    timeline.gotoAndStop(2);
    timeline.tick();
    expect(root.menu).toBe(menu);
    expect(menu.x).toBe(3);
    expect(menu.renamed).toBe(child);
    expect(child.currentFrame).toBe(2);
    expect(menu.pending).toBe(transition);
    timeline.gotoAndStop(3);
    expect(Object.hasOwn(root, 'menu')).toBe(false);
    expect(transition.parent).toBeNull();
  });

  it('leaves absent variables undefined without adding children during frame scripts', () => {
    const frames = [{ places: [{ depth: 1, characterId: 7, name: 'transition' }] }];
    const movie = movieWithActions([
      [...push('progress'), ...push('transition'), 0x1c, ...push('uy'), 0x4e, 0x1d],
      [...push('course'), ...push('transition'), 0x1c, ...push('Course'), 0x4e, ...push('Char'), 0x4e, 0x1d],
    ], `
      SPRITE_FRAME_SCRIPTS[7] = [[function () { this.onEnterFrame = function () {
        if (this.uy == undefined) this.started = true;
      }; }]];
      timeline.enter();
    `, frames);
    movie.execute(0);
    movie.execute(1);
    expect(movie.root.progress).toBeUndefined();
    expect(movie.root.course).toBeUndefined();
    expect(Object.hasOwn(movie.root.transition, 'uy')).toBe(false);
    expect(Object.hasOwn(movie.root.transition, 'Course')).toBe(false);
    movie.timeline.tick();
    expect(movie.root.transition.started).toBe(true);
  });

  it('keeps authored scaling and hit geometry after an invalid transform assignment', () => {
    const movie = movieWithActions([], `
      timeline.enter();
      root.button._xscale = root.button.sc - 10;
      _setProperty.call(root.button, '', 3, 'invalid');
      root.button._rotation = undefined;
    `, [{ places: [{ depth: 1, name: 'button', characterId: 8, matrix: { a: 2, b: 0, c: 0, d: 3, tx: 400, ty: 600 } }] }], {
      8: { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 } },
    });
    const { button } = movie.root;
    expect([button.x, button.y, button.scaleX, button.scaleY, button.rotation]).toEqual([20, 30, 200, 300, 0]);
    expect(button.hitTest(28, 38, false)).toBe(true);
    button._xscale = '150';
    expect(button.scaleX).toBe(150);
  });

  it('clones within the source parent and runs the new instance from its own first frame', () => {
    const movie = movieWithActions([
      [...push('/holder/source', 'copy', 16384 + 4), 0x24],
      [...push('/holder/copy'), 0x25],
    ], `
      SPRITE_FRAME_SCRIPTS[7] = [
        [function () { this.firstFrame = this.name; }],
        [function () { this.secondFrame = this.name; }],
      ];
      var holder = root.createEmptyMovieClip('holder', 1);
      var source = holder.attachMovie(7, 'source', 3, { x: 6, y: 8, alpha: 75 });
      timeline.enter();
      source.gotoAndStop(3);
    `);
    movie.execute(0);
    const { holder } = movie.root;
    const copy = holder.copy;
    expect(copy.parent).toBe(holder);
    expect(copy.getDepth()).toBe(4);
    expect(copy.currentFrame).toBe(1);
    expect(copy.firstFrame).toBe('copy');
    expect([copy.x, copy.y, copy.alpha]).toEqual([6, 8, 75]);
    expect(movie.displayList[copy._swoofDisplayDepth]._clip).toBe(copy);
    expect(holder.source.currentFrame).toBe(3);
    movie.timeline.tick();
    expect(copy.currentFrame).toBe(2);
    expect(copy.secondFrame).toBe('copy');
    expect(holder.source.currentFrame).toBe(3);
    movie.execute(1);
    expect('copy' in holder).toBe(false);
    expect(copy.parent).toBeNull();
    expect(Object.values(movie.displayList).some(entry => entry._clip === copy)).toBe(false);
  });

  it('advances the independent authored children of attached and duplicated sprites', () => {
    const holder = { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 7, name: 'nested' }] }] };
    const { root, timeline } = movieWithActions([], `
      SPRITE_FRAME_SCRIPTS[7] = [
        [function () { this.boots = (this.boots || 0) + 1; }],
        [function () { this.advances = (this.advances || 0) + 1; }],
      ];
      var container = root.createEmptyMovieClip('container', 1);
      container.attachMovie(8, 'attached', 1);
      timeline.enter();
      timeline.stop();
    `, undefined, { 8: holder });
    const { container } = root;
    const { attached } = container;
    expect(attached.nested.boots).toBe(1);
    attached.nested.stop();
    const duplicate = attached.duplicateMovieClip('duplicate', 2);
    expect(duplicate.nested).not.toBe(attached.nested);
    timeline.tick();
    expect(duplicate.nested.boots).toBe(1);
    timeline.tick();
    expect(duplicate.nested.advances).toBe(1);
    expect([attached.nested.currentFrame, duplicate.nested.currentFrame]).toEqual([1, 2]);
    const removedChild = duplicate.nested;
    duplicate.removeMovieClip();
    const previousFrame = removedChild.currentFrame;
    timeline.tick();
    expect(removedChild.parent).toBeNull();
    expect(removedChild.currentFrame).toBe(previousFrame);
  });

  it('inherits authored clip-action records with the clone receiver and leaves assigned handlers behind', () => {
    const { root, timeline } = movieWithActions([], `
      SPRITE_FRAME_SCRIPTS[7] = [[function () { this.loadSeenByFrame = this.loadedName; }]];
      timeline.enter();
      _avm1InstallClipAction(root.source, 1, '0:0:0', function () { this.loadedName = this.name; });
      _avm1InstallClipAction(root.source, 2, '0:0:1', function () { this.authoredTicks = (this.authoredTicks || 0) + 1; });
      _avm1InstallClipAction(root.source, 0x20000, '65:0:2', function () { this.keyReceiver = this.name; });
      root.source.onEnterFrame = function () { this.assignedTicks = (this.assignedTicks || 0) + 1; };
      root.source.duplicateMovieClip('copy', 2);
    `, [{ places: [{ depth: 1, characterId: 7, name: 'source' }] }]);
    expect(root.copy.loadSeenByFrame).toBe('copy');
    root.copy._swoofKeyPressHandlers['65:0:2'].call(root.copy);
    expect(root.copy.keyReceiver).toBe('copy');
    timeline.tick();
    expect(root.copy.authoredTicks).toBe(1);
    expect(root.copy.assignedTicks).toBeUndefined();
    expect(root.source.assignedTicks).toBe(1);
  });

  it('clones dynamic drawing paths and replaces an occupied slot without sharing drawings', () => {
    const movie = movieWithActions([], `
      var source = root.createEmptyMovieClip('source', 1);
      source.customValue = 123;
      source.beginFill(0x668899);
      source.drawRect(0, 0, 10, 10);
      var replaced = root.createEmptyMovieClip('replaced', 2);
      root.replacedRef = replaced;
      source.duplicateMovieClip('copy', 2, { x: 5, alpha: 50 });
      source.clear();
    `);
    const { root, displayList } = movie;
    expect(root.replacedRef.parent).toBeNull();
    expect('replaced' in root).toBe(false);
    expect('customValue' in root.copy).toBe(false);
    expect([root.copy.x, root.copy.alpha, root.copy.getDepth()]).toEqual([5, 50, 2]);
    expect(displayList[2]._dynamicDraws[0].path.length).toBeGreaterThan(0);
    expect(root.copy.hitTest(10, 5, true)).toBe(true);
  });

  it.each([true, false])('pops the runtime-dependent drag bounds and preserves lower operands (%s)', bounded => {
    const operands = bounded ? [2, 3, 12, 13] : [];
    const movie = movieWithActions([
      [...push('sentinel', 99, ...operands, 'bounded'), 0x1c, ...push(true, '/holder/handle'), 0x27, 0x1d],
      [0x28],
    ], `
      root.bounded = ${bounded};
      var holder = root.createEmptyMovieClip('holder', 1);
      Object.assign(holder, { x: 40, y: 30, rotation: 90, scaleX: 200, scaleY: 300 });
      holder.createEmptyMovieClip('handle', 3);
      timeline.enter();
    `);
    movie.pointer(10, 70);
    movie.execute(0);
    const handle = movie.root.holder.handle;
    expect(movie.root.sentinel).toBe(99);
    expect(handle.x).toBeCloseTo(bounded ? 12 : 20);
    expect(handle.y).toBeCloseTo(10);
    movie.pointer(22, 46);
    expect(handle.x).toBeCloseTo(8);
    expect(handle.y).toBeCloseTo(6);
    movie.execute(1);
    movie.pointer(4, 130);
    expect(handle.x).toBeCloseTo(8);
    expect(handle.y).toBeCloseTo(6);
  });

  it('keeps ActionStartDrag tracking after the pointer leaves the canvas', () => {
    const movie = movieWithActions([
      [...push(true, '/piece'), 0x27],
      [0x28],
    ], `
      var piece = root.createEmptyMovieClip('piece', 1);
      Object.assign(piece, { x: 40, y: 30 });
      timeline.enter();
    `);
    movie.pointer(50, 40);
    movie.execute(0);
    const piece = movie.root.piece;
    expect([piece.x, piece.y]).toEqual([50, 40]);
    movie.pointer(90, 80, { outside: true });
    expect([piece.x, piece.y]).toEqual([90, 80]);
    movie.pointer(-20, -10, { outside: true });
    expect([piece.x, piece.y]).toEqual([-20, -10]);
    movie.execute(1);
    movie.pointer(10, 10, { outside: true });
    expect([piece.x, piece.y]).toEqual([-20, -10]);
  });
});
