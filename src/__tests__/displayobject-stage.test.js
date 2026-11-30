import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function makeRuntime() {
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

describe('native DisplayObject geometry initialization', () => {
  it('initializes visibility without calling a subclass setter before construction', () => {
    const { builtins: { MovieClip } } = makeRuntime();
    class PriceTag extends MovieClip {
      constructor() {
        super();
        this.visibilityChanges = [];
      }
      get visible() { return super.visible; }
      set visible(value) {
        this.visibilityChanges.push(value);
        super.visible = value;
      }
    }

    const price = new PriceTag();
    price.graphics.beginFill(0);
    price.graphics.drawRect(0, 0, 10, 10);
    price.graphics.endFill();
    expect(price.visible).toBe(true);
    expect(price.visibilityChanges).toEqual([]);
    expect(price.hitTestPoint(5, 5, true)).toBe(true);

    price.visible = false;
    expect(price.visible).toBe(false);
    expect(price.visibilityChanges).toEqual([false]);
    expect(price.hitTestPoint(5, 5, true)).toBe(false);
    expect(new PriceTag().visible).toBe(true);
  });

  it('seeds native geometry before subclass setters while keeping their scripted calls live', () => {
    const { builtins: { Point, Sprite } } = makeRuntime();
    class Component extends Sprite {
      constructor() {
        super();
        this.layoutChanges = [];
      }
      get x() { return super.x; }
      set x(value) {
        this.layoutChanges.push(['x', value]);
        super.x = value;
      }
      get scaleX() { return super.scaleX; }
      set scaleX(value) {
        this.layoutChanges.push(['scaleX', value]);
        super.scaleX = value;
      }
      get width() { return super.width; }
      set width(value) {
        this.layoutChanges.push(['width', value]);
        super.width = value;
      }
    }
    class Skin extends Component {}
    const skin = new Skin();
    const anotherSkin = new Skin();
    expect([skin.x, skin.y, skin.scaleX, skin.scaleY, skin.width, skin.height]).toEqual([0, 0, 1, 1, 0, 0]);
    expect(skin.layoutChanges).toEqual([]);
    Object.assign(skin, { x: 4, scaleX: 2, width: 20 });
    expect(skin.layoutChanges).toEqual([['x', 4], ['scaleX', 2], ['width', 20]]);
    expect([skin.x, skin.scaleX, skin.width]).toEqual([4, 2, 20]);
    expect([anotherSkin.x, anotherSkin.scaleX, anotherSkin.width]).toEqual([0, 1, 0]);
    expect(skin.localToGlobal(new Point(3, 2))).toMatchObject({ x: 10, y: 2 });

    const sprite = new Sprite();
    expect(Object.getOwnPropertyDescriptor(sprite, 'width')).toMatchObject({ value: 0, writable: true });
    expect(Object.getOwnPropertyDescriptor(sprite, 'scaleX')).toMatchObject({ value: 1, writable: true });
  });
});

describe('native DisplayObject matrix scale', () => {
  it('keeps layout scale overrides independent of painting, point conversion, and matrix writes', () => {
    const runtime = makeRuntime();
    const { Matrix, Point, Sprite } = runtime.builtins;
    class LayoutComponent extends Sprite {
      get scaleX() { return this.layoutScaleX; }
      set scaleX(value) { this.layoutScaleX = value; }
      get scaleY() { return this.layoutScaleY; }
      set scaleY(value) { this.layoutScaleY = value; }
      setNativeScaleX(value) { super.scaleX = value; }
    }

    const component = new LayoutComponent();
    component.scaleX = 2;
    component.scaleY = 3;
    expect(component.transform.matrix).toMatchObject({ a: 1, d: 1 });
    expect(component.localToGlobal(new Point(3, 2))).toMatchObject({ x: 3, y: 2 });
    const appliedScales = [];
    runtime.renderDisplayTree({
      globalAlpha: 1, save() {}, restore() {}, translate() {},
      scale(...args) { appliedScales.push(args); },
    }, component);
    expect(appliedScales).toEqual([]);

    component.transform.matrix = new Matrix(4, 0, 0, 5, 10, 20);
    expect(component.transform.matrix).toMatchObject({ a: 4, b: 0, c: 0, d: 5, tx: 10, ty: 20 });
    expect(component.localToGlobal(new Point(3, 2))).toMatchObject({ x: 22, y: 30 });
    expect([component.scaleX, component.scaleY]).toEqual([2, 3]);

    component.transform.matrix.a = 6;
    expect(component.transform.matrix.a).toBe(6);
    expect(component.scaleX).toBe(2);
    component.setNativeScaleX(7);
    expect(component.transform.matrix.a).toBe(7);
    expect(component.scaleX).toBe(2);
  });
});

describe('DisplayObject.stage', () => {
  it('inherits stage through nested display-list parents and clears on detachment', () => {
    const runtime = makeRuntime();
    const { builtins, stage } = runtime;
    const container = new builtins.Sprite();
    const nested = new builtins.Sprite();
    const child = new builtins.Sprite();

    expect(stage.stage).toBe(stage);
    expect(child.stage).toBeNull();
    stage.addChild(container);
    container.addChild(nested);
    nested.addChild(child);
    expect(container.stage).toBe(stage);
    expect(nested.stage).toBe(stage);
    expect(child.stage).toBe(stage);

    container.removeChild(nested);
    expect(nested.stage).toBeNull();
    expect(child.stage).toBeNull();
  });

  it('honors an explicitly assigned stage until that override is cleared', () => {
    const { builtins, stage } = makeRuntime();
    const otherStage = new builtins.Stage();
    const child = new builtins.Sprite();
    stage.addChild(child);

    child.stage = otherStage;
    expect(child.stage).toBe(otherStage);
    child.stage = null;
    expect(child.stage).toBe(stage);
  });
});

describe('DisplayObject enterFrame broadcasts', () => {
  it('delivers one direct frame event to a detached Shape through attachment and removal', () => {
    const runtime = makeRuntime();
    const { stage, builtins: { Event, EventDispatcher, Shape, Sprite } } = runtime;
    const parent = new Sprite();
    const clock = parent.addChild(new Shape());
    const plain = new EventDispatcher();
    const clockEvents = [], parentEvents = [], capturedEvents = [], plainEvents = [];
    const onClock = event => clockEvents.push([event.target === clock, event.currentTarget === clock, event.eventPhase]);
    clock.addEventListener(Event.ENTER_FRAME, onClock, false, 0, true);
    parent.addEventListener(Event.ENTER_FRAME, event => parentEvents.push(event.target === parent));
    parent.addEventListener(Event.ENTER_FRAME, event => capturedEvents.push(event), true);
    plain.addEventListener(Event.ENTER_FRAME, event => plainEvents.push(event));

    runtime.pulseFrameEvents();
    stage.addChild(parent);
    runtime.pulseFrameEvents();
    stage.removeChild(parent);
    runtime.pulseFrameEvents();
    clock.removeEventListener(Event.ENTER_FRAME, onClock);
    runtime.pulseFrameEvents();

    expect(clockEvents).toEqual(Array(3).fill([true, true, Event.AT_TARGET]));
    expect(parentEvents).toEqual([true, true, true, true]);
    expect(capturedEvents).toHaveLength(0);
    expect(plainEvents).toHaveLength(0);
  });

  it('clears held descendant listeners when the Loader unloads and stops', () => {
    const runtime = makeRuntime();
    const { stage, builtins: { Event, Loader, MovieClip, Shape } } = runtime;
    const loader = stage.addChild(new Loader());
    const content = new MovieClip();
    const clock = content.addChild(new Shape());
    let pulses = 0;
    clock.addEventListener(Event.ENTER_FRAME, () => pulses++);
    loader._attachLoadedContent(content, loader._loadGeneration);

    runtime.pulseFrameEvents();
    loader.unloadAndStop(false);
    runtime.pulseFrameEvents();

    expect(clock.hasEventListener(Event.ENTER_FRAME)).toBe(false);
    expect(pulses).toBe(1);
  });

  it('broadcasts frameConstructed and exitFrame to a detached display object on every pulse', () => {
    const runtime = makeRuntime();
    const { stage, builtins: { Event, Shape, Sprite } } = runtime;
    const parent = new Sprite();
    const clock = parent.addChild(new Shape());
    const seen = [];
    for (const type of [Event.ENTER_FRAME, Event.FRAME_CONSTRUCTED, Event.EXIT_FRAME]) {
      clock.addEventListener(type, event => seen.push([type, event.target === clock, event.eventPhase]));
    }
    runtime.pulseFrameEvents();
    stage.addChild(parent);
    runtime.pulseFrameEvents();
    stage.removeChild(parent);
    runtime.pulseFrameEvents();
    const sample = [true, Event.AT_TARGET];
    expect(seen).toEqual([
      [Event.ENTER_FRAME, ...sample], [Event.FRAME_CONSTRUCTED, ...sample], [Event.EXIT_FRAME, ...sample],
      [Event.ENTER_FRAME, ...sample], [Event.FRAME_CONSTRUCTED, ...sample], [Event.EXIT_FRAME, ...sample],
      [Event.ENTER_FRAME, ...sample], [Event.FRAME_CONSTRUCTED, ...sample], [Event.EXIT_FRAME, ...sample],
    ]);
  });
});

describe('DisplayObjectContainer lifecycle events', () => {
  it('dispatches ancestor and subtree events around stage attachment and detachment', () => {
    const { builtins: { Event, Sprite }, stage } = makeRuntime();
    const child = new Sprite();
    const leaf = new Sprite();
    child.addChild(leaf);
    const seen = [];
    for (const [name, object] of [['stage', stage], ['child', child], ['leaf', leaf]]) {
      for (const type of [Event.ADDED, Event.ADDED_TO_STAGE, Event.REMOVED, Event.REMOVED_FROM_STAGE]) {
        object.addEventListener(type, (event) => seen.push([name, type, event.target, child.parent, leaf.stage]));
      }
    }

    stage.addChildAt(child, 0);
    stage.removeChildAt(0);
    expect(seen).toEqual([
      ['child', Event.ADDED, child, stage, stage],
      ['stage', Event.ADDED, child, stage, stage],
      ['child', Event.ADDED_TO_STAGE, child, stage, stage],
      ['leaf', Event.ADDED_TO_STAGE, leaf, stage, stage],
      ['child', Event.REMOVED, child, stage, stage],
      ['stage', Event.REMOVED, child, stage, stage],
      ['child', Event.REMOVED_FROM_STAGE, child, stage, stage],
      ['leaf', Event.REMOVED_FROM_STAGE, leaf, stage, stage],
    ]);
    expect(child.parent).toBeNull();
    expect(leaf.stage).toBeNull();
  });

  it('dispatches both sides of a same-stage reparent and keeps same-parent reordering quiet', () => {
    const { builtins: { Event, Sprite }, stage } = makeRuntime();
    const source = stage.addChild(new Sprite());
    const destination = stage.addChild(new Sprite());
    const child = source.addChild(new Sprite());
    const leaf = child.addChild(new Sprite());
    const sibling = destination.addChild(new Sprite());
    const seen = [];
    for (const type of [Event.ADDED, Event.ADDED_TO_STAGE, Event.REMOVED, Event.REMOVED_FROM_STAGE]) {
      child.addEventListener(type, () => seen.push([type, child.parent]));
      leaf.addEventListener(type, () => seen.push([type, leaf.parent]));
    }
    destination.addChildAt(child, 0);
    expect(seen).toEqual([
      [Event.REMOVED, source],
      [Event.REMOVED_FROM_STAGE, source],
      [Event.REMOVED_FROM_STAGE, child],
      [Event.ADDED, destination],
      [Event.ADDED_TO_STAGE, destination],
      [Event.ADDED_TO_STAGE, child],
    ]);
    expect(source.numChildren).toBe(0);
    destination.addChildAt(child, 1);
    expect(destination.getChildAt(0)).toBe(sibling);
    expect(destination.getChildAt(1)).toBe(child);
    expect(seen).toHaveLength(6);
  });

  it('handles child changes made inside lifecycle listeners without duplicating entries or stage events', () => {
    const { builtins: { Event, Sprite }, stage } = makeRuntime();
    const child = new Sprite();
    const leaf = new Sprite();
    const seen = [];
    leaf.addEventListener(Event.ADDED_TO_STAGE, () => seen.push('leaf added'));
    leaf.addEventListener(Event.REMOVED_FROM_STAGE, () => seen.push('leaf removed'));
    child.addEventListener(Event.ADDED, (event) => {
      if (event.target === child) child.addChild(leaf);
    });
    child.addEventListener(Event.REMOVED, () => stage.removeChild(child));
    stage.addChild(child);
    expect(seen).toEqual(['leaf added']);
    expect(() => leaf.addChild(stage)).toThrow(/own subtree/);
    stage.removeChild(child);
    expect(seen).toEqual(['leaf added', 'leaf removed']);
    expect(stage.numChildren).toBe(0);
    expect(child.parent).toBeNull();
    expect(leaf.parent).toBe(child);
  });
});

it('removes a snapshot of an inclusive child range and dispatches each child lifecycle in order', () => {
  const { builtins, stage } = makeRuntime();
  const { Event, Sprite } = builtins;
  const holder = stage.addChild(new Sprite());
  const destination = stage.addChild(new Sprite());
  const keep = holder.addChild(new Sprite());
  const first = holder.addChild(new Sprite());
  const second = holder.addChild(new Sprite());
  const removed = [];
  first.addEventListener(Event.REMOVED, () => {
    removed.push(first);
    destination.addChild(second);
  });
  second.addEventListener(Event.REMOVED, () => { removed.push(second); });
  holder.removeChildren(1);
  expect(holder.numChildren).toBe(1);
  expect(holder.getChildAt(0)).toBe(keep);
  expect(destination.numChildren).toBe(0);
  expect(removed).toEqual([first, second, second]);
  expect(() => holder.removeChildren(1)).not.toThrow();
  expect(() => holder.removeChildren(0, 1)).toThrow(RangeError);
});
