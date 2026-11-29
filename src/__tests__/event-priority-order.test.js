import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function makeRuntime() {
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

describe('EventDispatcher priority ordering', () => {
  it('coerces priorities to int and preserves registration order for ties', () => {
    const { builtins } = makeRuntime();
    const dispatcher = new builtins.EventDispatcher();
    const calls = [];
    const first = () => calls.push('first');
    const second = () => calls.push('second');
    const high = () => calls.push('high');

    dispatcher.addEventListener('tick', first, false, 1.8);
    dispatcher.addEventListener('tick', second, false, 1.2);
    dispatcher.addEventListener('tick', high, false, 2);
    // Duplicate registration cannot alter the priority of the existing record.
    dispatcher.addEventListener('tick', first, false, 999);

    dispatcher.dispatchEvent(new builtins.Event('tick'));
    expect(calls).toEqual(['high', 'first', 'second']);
    expect(dispatcher._listeners.tick.map((record) => record.priority)).toEqual([2, 1, 1]);
  });

  it('clones redispatched events and preserves the outer target for remaining listeners', () => {
    const { builtins } = makeRuntime();
    const loaderInfo = new builtins.LoaderInfo();
    const asset = new builtins.Sprite();
    const calls = [];
    const progress = new builtins.ProgressEvent('progress', false, true, 3, 5);
    loaderInfo.addEventListener('progress', event => {
      calls.push([event.target, event.currentTarget]);
      expect(asset.dispatchEvent(event)).toBe(false);
    });
    asset.addEventListener('progress', event => {
      calls.push([event.target, event.currentTarget]);
      expect(event).not.toBe(progress);
      expect([event.bytesLoaded, event.bytesTotal]).toEqual([3, 5]);
      event.preventDefault();
    });
    loaderInfo.addEventListener('progress', event => calls.push([event.target, event.currentTarget]));

    expect(loaderInfo.dispatchEvent(progress)).toBe(true);
    expect(calls).toEqual([[loaderInfo, loaderInfo], [asset, asset], [loaderInfo, loaderInfo]]);
    expect(progress.target).toBe(loaderInfo);
  });

  it('exposes Flash context menu selection events and native package class names', () => {
    const { builtins, packages } = makeRuntime();
    const menu = new packages.ui.ContextMenu();
    const item = new packages.ui.ContextMenuItem('HIGH', true, false, true);
    const { ContextMenuEvent } = packages.events;
    const events = [];
    menu.hideBuiltInItems();
    menu.customItems.push(item);
    item.addEventListener(ContextMenuEvent.MENU_ITEM_SELECT, event => events.push(event.contextMenuOwner));

    item.dispatchEvent(new ContextMenuEvent(ContextMenuEvent.MENU_ITEM_SELECT, false, false, null, menu));
    expect(menu).toBeInstanceOf(builtins.EventDispatcher);
    expect(item).toMatchObject({ caption: 'HIGH', separatorBefore: true, enabled: false, visible: true });
    expect(events).toEqual([menu]);
    expect(packages.utils.getDefinitionByName('flash.ui::ContextMenuItem')).toBe(item.constructor);
  });

  it('treats capture and non-capture registrations as separate listeners', () => {
    const { builtins } = makeRuntime();
    const root = new builtins.Sprite();
    const child = new builtins.Sprite();
    root.addChild(child);
    const calls = [];
    const listener = (event) => calls.push(event.eventPhase);
    root.addEventListener('tick', listener, true);
    root.addEventListener('tick', listener, false);

    child.dispatchEvent(new builtins.Event('tick', true));
    expect(calls).toEqual([builtins.Event.CAPTURING_PHASE, builtins.Event.BUBBLING_PHASE]);
  });
});

it('dispatches an Event subclass whose target accessor preserves the original source', () => {
  const { builtins } = makeRuntime();
  const { Event, MouseEvent, Sprite } = builtins;
  const parent = new Sprite();
  const dispatcher = parent.addChild(new Sprite());
  const source = new Sprite();
  let clones = 0;
  class RelayedMouseEvent extends MouseEvent {
    get target() { return source; }
    clone() { clones++; return new RelayedMouseEvent(this.type, true); }
  }
  const seen = [];
  dispatcher.addEventListener('relay', event => seen.push([event.target, event.currentTarget, event.eventPhase]));
  parent.addEventListener('relay', event => seen.push([event.target, event.currentTarget, event.eventPhase]));
  const event = new RelayedMouseEvent('relay', true);
  dispatcher.dispatchEvent(event);
  expect(clones).toBe(0);
  dispatcher.dispatchEvent(event);
  expect(clones).toBe(1);
  expect(seen).toEqual([
    [source, dispatcher, Event.AT_TARGET], [source, parent, Event.BUBBLING_PHASE],
    [source, dispatcher, Event.AT_TARGET], [source, parent, Event.BUBBLING_PHASE],
  ]);
});

it('keeps keyboard event data when a listener relays it to another dispatcher', () => {
  const { builtins } = makeRuntime();
  const { EventDispatcher, KeyboardEvent } = builtins;
  const first = new EventDispatcher();
  const second = new EventDispatcher();
  const source = new KeyboardEvent('keyDown', true, false, 110, 78, 2, true, true, true, true, true);
  let received;
  first.addEventListener('keyDown', event => { second.dispatchEvent(event); });
  second.addEventListener('keyDown', event => { received = event; });
  first.dispatchEvent(source);
  expect(received).toBeInstanceOf(KeyboardEvent);
  expect(received).not.toBe(source);
  expect(received.target).toBe(second);
  expect(received).toMatchObject({
    charCode: 110, keyCode: 78, keyLocation: 2, ctrlKey: true, altKey: true,
    shiftKey: true, controlKey: true, commandKey: true,
  });
});
