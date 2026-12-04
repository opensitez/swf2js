import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { AVM1_RUNTIME_STUB, SWFLIB_SOURCE } from '../runtime/index.js';

function mountMenuRuntime(avm1 = false) {
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.style = {};
      this.attributes = {};
      this.listeners = new Map();
    }
    addEventListener(type, callback) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(callback);
    }
    removeEventListener(type, callback) { this.listeners.get(type)?.delete(callback); }
    dispatch(type, fields = {}) {
      const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...fields };
      for (const callback of this.listeners.get(type) || []) callback(event);
      return event;
    }
    setAttribute(name, value) { this.attributes[name] = value; }
    appendChild(child) { this.children.push(child); child.parent = this; }
    remove() { this.parent?.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
    contains(node) { return node === this || this.children.some(child => child.contains(node)); }
    focus() { document.activeElement = this; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 160, bottom: 120, width: 160, height: 120 }; }
  }

  const canvas = new Element('canvas');
  canvas.width = 160;
  canvas.height = 120;
  const document = new Element('document');
  document.body = new Element('body');
  document.activeElement = canvas;
  document.readyState = 'complete';
  document.getElementById = id => id === 'stage' ? canvas : null;
  document.createElement = tag => new Element(tag);

  const window = new Element('window');
  const sandbox = { document, window, console, innerWidth: 320, innerHeight: 240, log: [] };
  runInNewContext(SWFLIB_SOURCE, sandbox);
  if (avm1) runInNewContext(AVM1_RUNTIME_STUB, sandbox);
  const menu = () => document.body.children.find(element => element.attributes.role === 'menu');
  const open = (x, y) => canvas.dispatch('contextmenu', { clientX: x, clientY: y, button: 2 });
  return { runtime: sandbox.__swoof_swflib, menu, open, canvas, document, sandbox };
}

describe('Flash context menus', () => {
  it('renders playback commands below custom items and honors built-in flags', () => {
    const { runtime, menu, open, sandbox } = mountMenuRuntime();
    const { ContextMenu, ContextMenuItem } = runtime.builtins;
    const commands = runtime.stage.contextMenu = new ContextMenu();
    commands.customItems = [new ContextMenuItem('Instructions')];
    commands.builtInItems.quality = false;
    commands.builtInItems.forwardAndBack = false;
    const timeline = { playing: false, loop: true,
      play() { this.playing = true; }, stop() { this.playing = false; }, gotoAndStop() {} };
    sandbox.__swoof = { timeline };

    open(20, 20);
    expect(menu().children.map(element => element.textContent)).toEqual(['Instructions', undefined, 'Play', '✓  Loop', 'Rewind']);
    menu().children[2].dispatch('click');
    expect(timeline.playing).toBe(true);

    timeline.playing = false;
    timeline.loop = false;
    timeline.frame = 2;
    timeline.frameCount = 3;
    timeline.gotoAndPlay = frame => { timeline.frame = frame - 1; timeline.playing = true; };
    open(20, 20);
    menu().children[3].dispatch('click');
    expect(timeline).toMatchObject({ loop: true, overrideFinalStop: true, frame: 0, playing: true });

    commands.hideBuiltInItems();
    open(20, 20);
    expect(menu().children.map(element => element.textContent)).toEqual(['Instructions']);
  });

  it('picks the nested AS3 owner, refreshes menu items, and dispatches selection with the hit target', () => {
    const { runtime, menu, open, canvas, document } = mountMenuRuntime();
    const { Sprite, TextField, ContextMenu, ContextMenuItem, ContextMenuEvent } = runtime.builtins;
    const owner = new Sprite();
    const field = new TextField();
    owner.x = 20;
    field.width = 50;
    field.height = 30;
    runtime.stage.addChild(owner);
    owner.addChild(field);
    const commands = owner.contextMenu = new ContextMenu();
    commands.hideBuiltInItems();
    const disabled = new ContextMenuItem('Unavailable', false, false);
    const chosen = new ContextMenuItem('Before', true);
    const final = new ContextMenuItem('Last command');
    const events = [];
    commands.addEventListener(ContextMenuEvent.MENU_SELECT, event => {
      events.push([event.type, event.mouseTarget, event.contextMenuOwner]);
      chosen.caption = 'Updated at opening';
      commands.customItems = [disabled, chosen, new ContextMenuItem('Hidden', false, true, false), final];
    });
    chosen.addEventListener(ContextMenuEvent.MENU_ITEM_SELECT, event => events.push([event.type, event.mouseTarget, event.contextMenuOwner]));

    expect(open(40, 14).defaultPrevented).toBe(true);
    const popup = menu();
    expect(popup.children.map(element => element.textContent)).toEqual(['Unavailable', undefined, 'Updated at opening', 'Last command']);
    expect(popup.children[0].disabled).toBe(true);
    expect(document.activeElement).toBe(popup.children[2]);
    popup.dispatch('keydown', { key: 'End' });
    expect(document.activeElement).toBe(popup.children[3]);
    popup.dispatch('keydown', { key: 'ArrowUp' });
    document.activeElement.dispatch('click');
    expect(menu()).toBeUndefined();
    expect(document.activeElement).toBe(canvas);
    expect(events).toEqual([['menuSelect', field, owner], ['menuItemSelect', field, owner]]);
    expect(open(130, 80).defaultPrevented).toBe(false);
  });

  it('invokes authored AVM1 menu callbacks with the clip and the selected item', () => {
    const { canvas, menu, open, document, sandbox } = mountMenuRuntime(true);
    const clip = runInNewContext(`
      var panel = root.createEmptyMovieClip('panel', 3);
      panel.beginFill(0x505050);
      panel.drawRect(0, 0, 60, 40);
      panel.endFill();
      panel.onPress = function () { log.push('press'); };
      panel.menu = new ContextMenu(function (object, commands) {
        log.push(['open', object, commands]);
        commands.customItems[0].caption = 'Temporarily mute music';
      });
      panel.menu.hideBuiltInItems();
      panel.menu.customItems.push(new ContextMenuItem('Mute', function (object, item) {
        log.push(['select', object, item]);
      }));
      panel;
    `, sandbox);
    canvas.dispatch('mousedown', { clientX: 20, clientY: 20, button: 2 });
    expect(open(20, 20).defaultPrevented).toBe(true);
    expect(menu().children[0].textContent).toBe('Temporarily mute music');
    menu().dispatch('keydown', { key: 'Escape' });
    expect(menu()).toBeUndefined();
    expect(document.activeElement).toBe(canvas);
    open(20, 20);
    menu().children[0].dispatch('click');
    expect(sandbox.log).toEqual([['open', clip, clip.menu], ['open', clip, clip.menu], ['select', clip, clip.menu.customItems[0]]]);
    expect(clip.menu.copy().customItems[0]).not.toBe(clip.menu.customItems[0]);
  });
});
