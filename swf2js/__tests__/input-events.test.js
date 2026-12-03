import { describe, it, expect } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { runInNewContext } from 'node:vm';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

import { SymbolTable } from '../decoder/symbol-table.js';
import { decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';

describe('AS3 bitmap cursors', () => {
  it('registers and animates snapshots on the stage with the authored hotspot', () => {
    const canvas = { style: {}, addEventListener() {} };
    const wrap = { style: {} };
    const body = { style: {} };
    const timers = new Map();
    let nextTimer = 0, nextImage = 0;
    const sandbox = {
      document: {
        body,
        getElementById: id => id === 'stage' ? canvas : id === 'stage-wrap' ? wrap : null,
        createElement() {
          const image = ++nextImage;
          return { getContext: () => ({}), toDataURL: () => `data:image/png;base64,frame${image}` };
        },
      },
      addEventListener() {},
      CSS: { supports: () => true },
      matchMedia: () => ({ matches: true }),
      setInterval(callback, delay) {
        const id = ++nextTimer;
        timers.set(id, { callback, delay });
        return id;
      },
      clearInterval: id => timers.delete(id),
    };
    sandbox.window = sandbox;
    runInNewContext(SWFLIB_SOURCE, sandbox);
    const { packages: { ui: { Mouse, MouseCursorData } }, builtins: { BitmapData, Point, Vector } } = sandbox.__swoof_swflib;
    const cursor = new MouseCursorData();
    cursor.hotSpot = new Point(4, 6);
    cursor.data = new Vector(0, false);
    cursor.data.push(new BitmapData(20, 20), new BitmapData(20, 20));
    cursor.frameRate = 8;
    const first = 'url("data:image/png;base64,frame1") 4 6, auto';
    const second = 'url("data:image/png;base64,frame2") 4 6, auto';

    expect(Mouse.supportsNativeCursor).toBe(true);
    Mouse.registerCursor('spinner', cursor);
    expect(canvas.style.cursor).toBe('auto');
    Mouse.cursor = 'spinner';
    expect(canvas.style.cursor).toBe(first);
    expect(wrap.style.cursor).toBe(first);
    expect(body.style.cursor).toBeUndefined();
    const [timer] = timers.values();
    expect(timer.delay).toBe(125);
    cursor.data[0].dispose();
    cursor.hotSpot.x = 1;
    timer.callback();
    expect(canvas.style.cursor).toBe(second);
    timer.callback();
    expect(canvas.style.cursor).toBe(first);

    const oversized = new MouseCursorData();
    oversized.data = [new BitmapData(33, 10)];
    expect(() => Mouse.registerCursor('spinner', oversized)).toThrow(/32 by 32/);
    expect(canvas.style.cursor).toBe(first);
    Mouse.hide();
    expect(canvas.style.cursor).toBe('none');
    expect(timers.size).toBe(0);
    Mouse.show();
    expect(canvas.style.cursor).toBe(first);
    expect(timers.size).toBe(1);
    Mouse.unregisterCursor('spinner');
    expect([Mouse.cursor, canvas.style.cursor, wrap.style.cursor, timers.size]).toEqual(['auto', 'auto', 'auto', 0]);
    timer.callback();
    expect(canvas.style.cursor).toBe('auto');
  });
});

describe('browser Stage activation', () => {
  it('publishes each window or tab activation change without reacting to control focus', () => {
    const windowListeners = {}, pageListeners = {};
    const document = {
      activeElement: null, hidden: false, hasFocus: () => true, getElementById: () => null,
      addEventListener(type, listener) { (pageListeners[type] ||= []).push(listener); },
    };
    const sandbox = {
      document,
      addEventListener(type, listener, capture) { (windowListeners[type] ||= []).push({ listener, capture }); },
    };
    sandbox.window = sandbox;
    runInNewContext(SWFLIB_SOURCE, sandbox);
    const { stage, builtins: { Event, EventDispatcher, TextField, Sprite } } = sandbox.__swoof_swflib;
    const seen = [];
    for (const type of [Event.ACTIVATE, Event.DEACTIVATE]) {
      stage.addEventListener(type, e => seen.push([e.type, e.target === stage, e.bubbles, e.cancelable]));
    }
    const listener = stage.addChild(new Sprite());
    const offstage = new Sprite();
    const plain = new EventDispatcher();
    const broadcast = [];
    for (const type of [Event.ACTIVATE, Event.DEACTIVATE]) {
      listener.addEventListener(type, e => broadcast.push(['on', e.type, e.target === listener, e.bubbles]));
      offstage.addEventListener(type, e => broadcast.push(['off', e.type, e.target === offstage, e.bubbles]));
      plain.addEventListener(type, e => broadcast.push(['plain', e.type, e.target === plain, e.bubbles]));
    }
    const windowEvent = (type, target = sandbox) => {
      for (const { listener, capture } of windowListeners[type] ?? []) {
        if (target === sandbox || capture) listener({ type, target });
      }
    };
    const setHidden = hidden => {
      document.hidden = hidden;
      for (const listener of pageListeners.visibilitychange ?? []) listener({ type: 'visibilitychange' });
    };
    const field = stage.addChild(new TextField());
    stage.focus = field;
    windowEvent('blur', { tagName: 'CANVAS' });
    windowEvent('focus', { tagName: 'INPUT' });
    windowEvent('focus');
    expect(seen).toEqual([]);
    expect(broadcast).toEqual([]);

    setHidden(true);
    windowEvent('blur');
    windowEvent('focus');
    expect(seen).toEqual([['deactivate', true, false, false]]);
    expect(broadcast).toEqual([
      ['on', 'deactivate', true, false], ['off', 'deactivate', true, false],
      ['plain', 'deactivate', true, false],
    ]);
    setHidden(false);
    windowEvent('blur');
    windowEvent('blur');
    windowEvent('focus');
    expect(seen).toEqual([
      ['deactivate', true, false, false], ['activate', true, false, false],
      ['deactivate', true, false, false], ['activate', true, false, false],
    ]);
    expect(broadcast).toEqual([
      ['on', 'deactivate', true, false], ['off', 'deactivate', true, false],
      ['plain', 'deactivate', true, false],
      ['on', 'activate', true, false], ['off', 'activate', true, false],
      ['plain', 'activate', true, false],
      ['on', 'deactivate', true, false], ['off', 'deactivate', true, false],
      ['plain', 'deactivate', true, false],
      ['on', 'activate', true, false], ['off', 'activate', true, false],
      ['plain', 'activate', true, false],
    ]);
    expect(stage.focus).toBe(field);
  });
});

describe('Stage render invalidation', () => {
  it('coalesces requests into a Stage render event before the next actual root paint', () => {
    const engine = generateTimelineEngine({ frames: [{ places: [] }], characters: {} }, { frameCount: 1 });
    const sandbox = { ctx: null, FRAME_RATE: 24, STAGE_WIDTH: 20, STAGE_HEIGHT: 10, BACKGROUND: '#000', loaded: {} };
    const { stage, timeline, Event, EventDispatcher, Sprite } = runInNewContext(`${SWFLIB_SOURCE}\n${engine}\n({
      stage: __swoof_swflib.stage, timeline, Event: __swoof_swflib.builtins.Event,
      EventDispatcher: __swoof_swflib.builtins.EventDispatcher,
      Sprite: __swoof_swflib.builtins.Sprite
    });`, sandbox);
    const visits = [];
    const paint = () => visits.push(['paint']);
    stage.addEventListener(Event.RENDER, event => {
      visits.push([event.type, event.target === stage, event.bubbles, event.cancelable]);
      if (visits.length === 1) stage.invalidate();
    });
    const onStage = stage.addChild(new Sprite());
    const offStage = new Sprite();
    const plain = new EventDispatcher();
    onStage.addEventListener(Event.RENDER, event => {
      visits.push(['on', event.target === onStage, event.bubbles]);
    });
    offStage.addEventListener(Event.RENDER, event => {
      visits.push(['off', event.target === offStage, event.bubbles]);
    });
    plain.addEventListener(Event.RENDER, event => {
      visits.push(['plain', event.target === plain, event.bubbles]);
    });

    stage.invalidate();
    stage.invalidate();
    timeline.render();
    expect(visits).toEqual([]);
    sandbox.ctx = { setTransform() {}, fillRect: paint, save() {}, restore() {}, transform() {} };
    timeline.render();
    timeline.render();
    timeline.render();
    expect(visits).toEqual([
      ['render', true, false, false], ['on', true, false], ['off', true, false], ['plain', true, false], ['paint'],
      ['render', true, false, false], ['on', true, false], ['off', true, false], ['plain', true, false], ['paint'], ['paint'],
    ]);
  });
});

describe('browser keyboard input', () => {
  it('consumes native Tab when ActionScript cancels or redirects a focus change', () => {
    const listeners = {};
    const document = { activeElement: null, getElementById: () => null };
    const sandbox = { document, addEventListener(type, listener) { (listeners[type] ||= []).push(listener); } };
    sandbox.window = sandbox;
    runInNewContext(SWFLIB_SOURCE, sandbox);
    const { stage, builtins: { FocusEvent, TextField } } = sandbox.__swoof_swflib;
    const makeEditor = tabIndex => {
      const field = stage.addChild(new TextField());
      field.type = 'input';
      field.tabIndex = tabIndex;
      field._swoofOverlayElement = { _swoofTextField: field, focus() { document.activeElement = this; } };
      return field;
    };
    const first = makeEditor(1), second = makeEditor(2), redirect = makeEditor(3);
    const pressTab = (shiftKey = false) => {
      const event = { key: 'Tab', shiftKey, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      listeners.keydown[0](event);
      return event.defaultPrevented;
    };
    const activeEditor = () => document.activeElement?._swoofTextField;
    const proposed = [];
    const veto = event => {
      proposed.push([event.target === first, event.relatedObject === second, event.cancelable, event.keyCode]);
      event.preventDefault();
    };
    stage.focus = first;
    first.addEventListener(FocusEvent.KEY_FOCUS_CHANGE, veto);
    expect(pressTab()).toBe(true);
    expect(proposed).toEqual([[true, true, true, 9]]);
    expect(stage.focus).toBe(first);
    expect(activeEditor()).toBe(first);

    first.removeEventListener(FocusEvent.KEY_FOCUS_CHANGE, veto);
    first.addEventListener(FocusEvent.KEY_FOCUS_CHANGE, event => {
      stage.focus = redirect;
      event.preventDefault();
    });
    expect(pressTab()).toBe(true);
    expect(stage.focus).toBe(redirect);
    expect(activeEditor()).toBe(redirect);

    expect(pressTab(true)).toBe(true);
    expect(stage.focus).toBe(second);
    expect(activeEditor()).toBe(second);
  });

  it('respects tabChildren while traversing generated authored containers in both directions', () => {
    const listeners = {};
    const sandbox = {
      ctx: null, FRAME_RATE: 24, loaded: [], requestAnimationFrame: () => 1,
      addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    };
    sandbox.window = sandbox;
    const hold = { depth: 1, characterId: 1, name: 'holder' };
    const authored = { depth: 2, characterId: 2, name: 'nested' };
    const timeline = generateTimelineEngine({
      frames: [{ places: [hold, { ...authored, name: 'after' }] }],
      characters: { 1: { type: 'sprite', frames: [{ places: [authored] }] },
        2: { type: 'sprite', frames: [{ places: [] }] } },
    }, { frameCount: 1 });
    const result = runInNewContext(SWFLIB_SOURCE + `
      var { stage, builtins } = __swoof_swflib;
      var main = stage.addChild(new builtins.MovieClip());
      main._swoofHostTimeline = true;
      var root = main;
      window.__swoof = { main, root };
      ${timeline}
      timeline.enter();
      var { holder, after } = main;
      var nested = holder.nested;
      holder.buttonMode = nested.buttonMode = after.buttonMode = true;
      ({ stage, main, holder, nested, after, Event: builtins.Event });
    `, sandbox);
    const { stage, main, holder, nested, after, Event } = result;
    const tab = (shiftKey = false) => listeners.keydown[0]({ key: 'Tab', shiftKey });
    expect(holder.tabChildren).toBe(true);
    stage.focus = holder;
    tab();
    expect(stage.focus).toBe(nested);

    const changes = [];
    main.addEventListener(Event.TAB_CHILDREN_CHANGE, event => changes.push(event));
    holder.tabChildren = false;
    holder.tabChildren = false;
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ target: holder, bubbles: true, cancelable: false });
    expect(stage.focus).toBe(nested);
    stage.focus = holder;
    tab();
    expect(stage.focus).toBe(after);
    tab(true);
    expect(stage.focus).toBe(holder);
    stage.focus = nested;
    expect(stage.focus).toBe(nested);

    holder.tabChildren = true;
    stage.focus = after;
    tab(true);
    expect(stage.focus).toBe(nested);
    stage.tabChildren = false;
    tab();
    expect(stage.focus).toBe(nested);

    stage.tabChildren = true;
    after.tabIndex = 0;
    nested.tabIndex = 0;
    stage.focus = null;
    tab();
    expect(stage.focus).toBe(nested);
    tab();
    expect(stage.focus).toBe(after);
    tab();
    expect(stage.focus).toBe(nested);
    tab(true);
    expect(stage.focus).toBe(after);
    nested.tabEnabled = false;
    stage.focus = null;
    tab();
    expect(stage.focus).toBe(after);
    after.tabIndex = -1;
    stage.focus = null;
    tab();
    expect(stage.focus).toBe(holder);
  });

  it('clears focus when a nested authored target is replaced and when its ancestor leaves', () => {
    const sandbox = {
      ctx: null, FRAME_RATE: 24, loaded: [], requestAnimationFrame: () => 1,
      addEventListener() {},
    };
    sandbox.window = sandbox;
    const control = { depth: 1, characterId: 2, name: 'control' };
    const timeline = generateTimelineEngine({
      frames: [
        { places: [{ depth: 1, characterId: 1, name: 'holder' }] },
        { places: [], removes: [1] },
      ],
      characters: {
        1: { type: 'sprite', frames: [
          { places: [control] },
          { places: [{ ...control, characterId: 3 }] },
        ] },
        2: { type: 'sprite', frames: [{ places: [] }] },
        3: { type: 'sprite', frames: [{ places: [] }] },
      },
    }, { frameCount: 2 });
    const result = runInNewContext(SWFLIB_SOURCE + `
      var { stage, builtins } = __swoof_swflib;
      var main = stage.addChild(new builtins.MovieClip());
      main._swoofHostTimeline = true;
      var root = main;
      window.__swoof = { main, root };
      ${timeline}
      timeline.enter();
      ({ stage, main, timeline });
    `, sandbox);
    const { stage, main } = result;
    const holder = main.holder, old = holder.control;
    const order = [];
    old.addEventListener('removed', () => order.push('removed'));
    old.addEventListener('removedFromStage', () => order.push('removedFromStage'));
    holder.addEventListener('focusOut', event => {
      order.push('focusOut');
      expect(event.relatedObject).toBeNull();
      expect(stage.focus).toBeNull();
      stage.focus = event.target;
    });
    stage.focus = old;
    holder.gotoAndStop(2);
    const replacement = holder.control;
    expect(replacement).not.toBe(old);
    expect(order).toEqual(['removed', 'focusOut', 'removedFromStage']);
    expect(stage.focus).toBeNull();

    stage.focus = replacement;
    result.timeline.gotoAndStop(2);
    expect(order).toEqual(['removed', 'focusOut', 'removedFromStage', 'focusOut']);
    expect(stage.focus).toBeNull();
    expect(replacement.stage).toBeNull();
  });

  it('orders authored and programmatic controls by stage-space focus bounds', () => {
    const listeners = {};
    const sandbox = {
      ctx: null, FRAME_RATE: 24, loaded: [], requestAnimationFrame: () => 1,
      addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    };
    sandbox.window = sandbox;
    const matrix = (x, y) => ({ a: 1, b: 0, c: 0, d: 1, tx: x * 20, ty: y * 20 });
    const timeline = generateTimelineEngine({
      frames: [{ places: [{ depth: 1, characterId: 1, name: 'holder', matrix: matrix(10, 10) }] }],
      characters: {
        1: { type: 'sprite', frames: [{ places: [
          { depth: 1, characterId: 2, name: 'authored', matrix: matrix(0, 0) },
        ] }] },
        2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 3 }] }] },
        3: { type: 'shape', bounds: { x: 10, y: 0, w: 5, h: 5 } },
      },
    }, { frameCount: 1 });
    const result = runInNewContext(SWFLIB_SOURCE + `
      var { stage, builtins } = __swoof_swflib;
      var main = stage.addChild(new builtins.MovieClip());
      main._swoofHostTimeline = true;
      var root = main;
      window.__swoof = { main, root };
      ${timeline}
      timeline.enter();
      var authored = main.holder.authored;
      authored.buttonMode = true;
      function buttonAt(x, y) {
        var clip = main.addChild(new builtins.Sprite());
        clip.buttonMode = true;
        clip.x = x;
        clip.y = y;
        clip.graphics.beginFill(0);
        clip.graphics.drawRect(0, 0, 5, 5);
        return clip;
      }
      var earlier = main.addChild(new builtins.SimpleButton());
      earlier.x = 100;
      earlier.hitTestState = new builtins.Shape();
      earlier.hitTestState.graphics.beginFill(0);
      earlier.hitTestState.graphics.drawRect(-25, 0, 5, 5);
      var equal = buttonAt(80, 0);
      var later = buttonAt(85, 0);
      ({ stage, authored, earlier, equal, later });
    `, sandbox);
    const { stage, authored, earlier, equal, later } = result;
    const tab = (shiftKey = false) => listeners.keydown[0]({ key: 'Tab', shiftKey });
    tab();
    expect(stage.focus).toBe(earlier);
    tab();
    expect(stage.focus).toBe(authored);
    tab();
    expect(stage.focus).toBe(later);
    tab(true);
    expect(stage.focus).toBe(authored);

    equal.tabIndex = 0;
    tab();
    expect(stage.focus).toBe(equal);
    equal.tabIndex = -1;
    authored.parent.tabChildren = false;
    stage.focus = null;
    tab();
    expect(stage.focus).toBe(earlier);
    tab();
    expect(stage.focus).toBe(equal);
  });

  it('applies SetTabIndex at root and sprite depths and preserves script edits on unchanged frames', () => {
    const tag = (code, ...bytes) => ({ code, data: Uint8Array.of(...bytes) });
    const place = (depth, character, name) => tag(TAG.PlaceObject2, 0x22,
      depth, 0, character, 0, ...Array.from(name, ch => ch.charCodeAt(0)), 0);
    const index = (depth, value) => tag(TAG.SetTabIndex, depth, 0, value & 255, value >> 8);
    const frame = tag(TAG.ShowFrame);
    const symbols = new SymbolTable();
    symbols.set(7, { type: 'Sprite', characterId: 7, frameCount: 3,
      tags: [place(5, 8, 'nested'), index(5, 0), frame, frame, index(5, 2), frame] });
    symbols.set(8, { type: 'Sprite', characterId: 8, frameCount: 1, tags: [frame] });
    const raw = [place(1, 7, 'holder'), place(5, 8, 'peer'), index(5, 259), frame,
      frame, index(5, 4), frame];
    const timeline = generateTimelineEngine(buildDisplayList(raw.map(record => decodeTag(record)), symbols),
      { frameCount: 3 });
    const listeners = {};
    const sandbox = {
      ctx: null, FRAME_RATE: 24, loaded: [], requestAnimationFrame: () => 1,
      addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    };
    sandbox.window = sandbox;
    const result = runInNewContext(SWFLIB_SOURCE + `
      var { stage, builtins } = __swoof_swflib;
      var main = stage.addChild(new builtins.MovieClip());
      main._swoofHostTimeline = true;
      var root = main;
      window.__swoof = { main, root };
      ${timeline}
      timeline.enter();
      var { holder, peer } = main;
      holder.stop();
      var nested = holder.nested;
      nested.buttonMode = peer.buttonMode = true;
      ({ stage, holder, nested, peer, timeline });
    `, sandbox);
    const { stage, holder, nested, peer } = result;
    const tab = () => listeners.keydown[0]({ key: 'Tab' });
    expect([nested.tabIndex, peer.tabIndex]).toEqual([0, 259]);
    tab();
    expect(stage.focus).toBe(nested);
    tab();
    expect(stage.focus).toBe(peer);

    peer.tabIndex = 8;
    nested.tabIndex = 9;
    result.timeline.gotoAndStop(2);
    holder.gotoAndStop(2);
    expect([nested.tabIndex, peer.tabIndex]).toEqual([9, 8]);
    result.timeline.gotoAndStop(3);
    expect([nested.tabIndex, peer.tabIndex]).toEqual([9, 4]);
    holder.gotoAndStop(3);
    expect([nested.tabIndex, peer.tabIndex]).toEqual([2, 4]);
  });

  it('bubbles tabIndex and tabEnabled changes only when effective values change', () => {
    const { stage, builtins } = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const parent = stage.addChild(new builtins.Sprite());
    const button = parent.addChild(new builtins.SimpleButton());
    const received = [];
    for (const type of [builtins.Event.TAB_INDEX_CHANGE, builtins.Event.TAB_ENABLED_CHANGE]) {
      parent.addEventListener(type, event => received.push([
        event.type, event.target, event.bubbles, event.cancelable, button.tabIndex, button.tabEnabled,
      ]));
    }
    button.tabIndex = 0;
    button.tabIndex = 0;
    button.tabEnabled = false;
    button.tabEnabled = false;
    button.tabEnabled = true;
    button.tabIndex = -1;
    expect(received).toEqual([
      ['tabIndexChange', button, true, false, 0, true],
      ['tabEnabledChange', button, true, false, 0, false],
      ['tabEnabledChange', button, true, false, 0, true],
      ['tabIndexChange', button, true, false, -1, true],
    ]);
  });

  it('updates AVM1 Key and dispatches AS3 KeyboardEvents on the stage', () => {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const listeners = Object.create(null);
    globalThis.window = {
      addEventListener(type, fn) {
        (listeners[type] || (listeners[type] = [])).push(fn);
      },
    };

    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const { stage, builtins } = runtime;
      const { Key, KeyboardEvent } = builtins;
      const received = [];
      stage.addEventListener(KeyboardEvent.KEY_DOWN, (event) => received.push(event));
      stage.addEventListener(KeyboardEvent.KEY_UP, (event) => received.push(event));

      listeners.keydown[0]({ keyCode: 65, key: 'A', shiftKey: true, ctrlKey: false, altKey: false, location: 0 });
      expect(Key.isDown(65)).toBe(true);
      expect(Key.getCode()).toBe(65);
      expect(Key.getAscii()).toBe(65);
      expect(received[0]).toMatchObject({
        type: KeyboardEvent.KEY_DOWN, target: stage,
        keyCode: 65, charCode: 65, shiftKey: true, ctrlKey: false, altKey: false,
      });

      listeners.keyup[0]({ keyCode: 65, key: 'A', shiftKey: false, ctrlKey: false, altKey: false, location: 0 });
      expect(Key.isDown(65)).toBe(false);
      expect(received[1]).toMatchObject({ type: KeyboardEvent.KEY_UP, keyCode: 65, charCode: 65 });

      for (const [input, keyCode, charCode] of [
        [{ key: 'ArrowRight', code: 'ArrowRight' }, 39, 0],
        [{ key: 'Space', code: 'Space' }, 32, 32],
        [{ key: '!', code: 'Digit1', shiftKey: true }, 49, 33],
        [{ key: '1', code: 'Numpad1', location: 3 }, 97, 49],
        [{ code: 'KeyZ' }, 90, 0],
        [{ key: '!', code: 'Digit1', keyCode: 88 }, 88, 33],
        [{ key: 'ArrowLeft', keyCode: 0, which: 37 }, 37, 0],
      ]) {
        listeners.keydown[0](input);
        expect(Key.isDown(keyCode)).toBe(true);
        expect(Key.getCode()).toBe(keyCode);
        expect(Key.getAscii()).toBe(charCode);
        expect(received.at(-1)).toMatchObject({
          type: KeyboardEvent.KEY_DOWN, keyCode, charCode, keyLocation: input.location ?? 0,
        });
        listeners.keyup[0](input);
        expect(Key.isDown(keyCode)).toBe(false);
        expect(received.at(-1)).toMatchObject({ type: KeyboardEvent.KEY_UP, keyCode, charCode });
      }

      listeners.keydown[0]({ keyCode: 32, key: ' ', shiftKey: false, ctrlKey: false, altKey: false, location: 0 });
      listeners.blur[0]();
      expect(Key.isDown(32)).toBe(false);
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else delete globalThis.window;
    }
  });

  it('paints a yellow keyboard focus rect unless focusRect or stageFocusRect disables it', () => {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    globalThis.window = { addEventListener() {} };
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const { stage, builtins, renderDisplayTree } = runtime;
      const button = stage.addChild(new builtins.SimpleButton());
      button.width = 40;
      button.height = 20;
      button.x = 8;
      button.y = 12;
      stage.focus = button;
      const strokes = [];
      const ctx = new Proxy({
        canvas: { width: 100, height: 100 },
        globalAlpha: 1,
        strokeRect(x, y, w, h) { strokes.push([x, y, w, h]); },
      }, {
        get(target, key) {
          if (key in target) return target[key];
          if (key === 'strokeStyle' || key === 'lineWidth' || key === 'fillStyle') return '';
          return () => {};
        },
        set(target, key, value) {
          target[key] = value;
          return true;
        },
      });

      renderDisplayTree(ctx, stage);
      expect(strokes).toEqual([[8, 12, 40, 20]]);

      strokes.length = 0;
      button.focusRect = false;
      renderDisplayTree(ctx, stage);
      expect(strokes).toEqual([]);

      button.focusRect = null;
      stage.stageFocusRect = false;
      renderDisplayTree(ctx, stage);
      expect(strokes).toEqual([]);

      stage.stageFocusRect = true;
      button.focusRect = true;
      renderDisplayTree(ctx, stage);
      expect(strokes).toEqual([[8, 12, 40, 20]]);
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else delete globalThis.window;
    }
  });

  it('routes key events through Stage.focus, advances tab focus, and activates buttons', () => {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const listeners = Object.create(null);
    globalThis.window = {
      addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    };
    try {
      const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
      const { stage, builtins } = runtime;
      const first = new builtins.SimpleButton();
      const second = new builtins.SimpleButton();
      stage.addChild(first);
      stage.addChild(second);
      stage.focus = first;
      const keyTargets = [];
      const focusChanges = [];
      first.addEventListener(builtins.KeyboardEvent.KEY_DOWN, event => keyTargets.push(event.target));
      stage.addEventListener(builtins.KeyboardEvent.KEY_DOWN, event => keyTargets.push(event.target));
      first.addEventListener(builtins.FocusEvent.FOCUS_OUT, event => focusChanges.push([event.type, event.target]));
      second.addEventListener(builtins.FocusEvent.FOCUS_IN, event => focusChanges.push([event.type, event.target]));

      listeners.keydown[0]({ keyCode: 65, key: 'A', preventDefault() {} });
      expect(keyTargets).toEqual([first, first]);

      keyTargets.length = 0;
      first.mouseEnabled = false;
      listeners.keydown[0]({ keyCode: 66, key: 'B', preventDefault() {} });
      expect(stage.focus).toBe(first);
      expect(keyTargets).toEqual([stage]);
      first.mouseEnabled = true;

      let prevented = false;
      listeners.keydown[0]({ keyCode: 9, key: 'Tab', preventDefault() { prevented = true; } });
      expect(stage.focus).toBe(second);
      expect(prevented).toBe(true);
      expect(focusChanges).toEqual([
        [builtins.FocusEvent.FOCUS_OUT, first],
        [builtins.FocusEvent.FOCUS_IN, second],
      ]);

      const clicks = [];
      second.addEventListener(builtins.MouseEvent.CLICK, event => clicks.push(event.type));
      listeners.keydown[0]({ key: 'Enter', preventDefault() {} });
      listeners.keyup[0]({ key: 'Enter', preventDefault() {} });
      expect(clicks).toEqual([builtins.MouseEvent.CLICK]);

      const presses = [];
      second.addEventListener(builtins.MouseEvent.MOUSE_DOWN, () => presses.push('down'));
      second.addEventListener(builtins.MouseEvent.MOUSE_UP, () => presses.push('up'));
      listeners.keydown[0]({ key: ' ' });
      listeners.keydown[0]({ key: ' ', repeat: true });
      listeners.keydown[0]({ key: 'Enter' });
      listeners.keyup[0]({ key: 'Enter' });
      expect(presses).toEqual(['down']);
      listeners.keyup[0]({ key: ' ' });
      expect(presses).toEqual(['down', 'up']);
      expect(clicks).toHaveLength(2);

      listeners.keydown[0]({ key: 'Enter' });
      stage.focus = first;
      stage.focus = second;
      listeners.keyup[0]({ key: 'Enter' });
      expect(presses).toEqual(['down', 'up', 'down', 'up']);
      expect(clicks).toHaveLength(2);

      listeners.keydown[0]({ key: 'Enter' });
      listeners.blur[0]();
      listeners.keyup[0]({ key: 'Enter' });
      expect(presses).toEqual(['down', 'up', 'down', 'up', 'down', 'up']);
      expect(clicks).toHaveLength(2);
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else delete globalThis.window;
    }
  });
});
