import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function makeRuntime() {
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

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
