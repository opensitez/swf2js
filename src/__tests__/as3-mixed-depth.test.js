import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

describe('AS3 authored and script sibling order', () => {
  it.each([false, true])('draws and picks from the shared child order with nested=%s', nested => {
    const paints = [], listeners = {}, windowListeners = {};
    const canvas = {
      width: 100, height: 100, style: {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
      addEventListener: (name, listener) => { (listeners[name] ||= []).push(listener); },
    };
    const ctx = {
      canvas, globalAlpha: 1,
      setTransform() {}, fillRect() {}, clearRect() {}, transform() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
      fill() { paints.push(this.fillStyle); },
    };
    const sandbox = {
      ctx, STAGE_WIDTH: 100, STAGE_HEIGHT: 100, FRAME_RATE: 24, BACKGROUND: 'black',
      ASSETS: [], SYMBOL_CLASSES: [], loaded: [], requestAnimationFrame: () => 1,
      addEventListener: (name, listener) => { (windowListeners[name] ||= []).push(listener); },
      document: {
        readyState: 'complete', getElementById: name => name === 'stage' ? canvas : null,
        createElement: () => ({ getContext: () => null }),
      },
      PointerEvent: class {},
      Path2D: class { moveTo() {} lineTo() {} closePath() {} rect() {} },
    };
    sandbox.window = sandbox;
    runInNewContext(SWFLIB_SOURCE + `
      var { stage, builtins } = __swoof_swflib;
      var main = stage.addChild(new builtins.MovieClip());
      main._swoofHostTimeline = true;
      var root = main;
      var __swoof = { main, root };
    `, sandbox);
    const child = { depth: 3, characterId: 2, name: 'authored' };
    const timeline = generateTimelineEngine({
      frames: [{ places: [nested ? { depth: 1, characterId: 3, name: 'holder' } : child] }],
      characters: {
        1: { type: 'shape', bounds: { x: 0, y: 0, w: 10, h: 10 },
          draws: [{ fill: { type: 'solid', color: '#ff0000' }, path: [['M',0,0],['L',10,0],['L',10,10],['L',0,10],['Z']] }] },
        2: { type: 'sprite', frames: [{ places: [{ depth: 1, characterId: 1 }] }] },
        3: { type: 'sprite', frames: [{ places: [child] }] },
      },
    }, { stageW: 100, stageH: 100, frameRate: 24, frameCount: 1 });
    runInNewContext(timeline + `
      timeline.enter();
      var owner = ${nested ? 'main.holder' : 'main'};
      var scripted = new builtins.SimpleButton();
      scripted.name = 'scripted';
      scripted.width = scripted.height = 10;
      scripted.upState = new builtins.Shape();
      scripted.hitTestState = new builtins.DisplayObject();
      scripted.hitTestState.width = scripted.hitTestState.height = 10;
      scripted.upState.graphics.beginFill(0x00ff00);
      scripted.upState.graphics.drawRect(0, 0, 10, 10);
      scripted.upState.graphics.endFill();
      owner.addChildAt(scripted, 0);
      var targets = [];
      for (var child of [owner.authored, scripted]) {
        for (var type of ['click', 'touchBegin']) child.addEventListener(type, event => targets.push(event.target.name));
      }
    `, sandbox);
    function render() {
      paints.length = 0;
      runInNewContext('timeline.render()', sandbox);
      return [...paints];
    }
    function point(type, pointerType) {
      const event = { target: canvas, clientX: 5, clientY: 3, pointerId: 1,
        isPrimary: true, pointerType, button: 0, buttons: type === 'pointerdown' ? 1 : 0, preventDefault() {} };
      for (const callback of windowListeners[type] || []) callback(event);
      for (const callback of listeners[type] || []) callback(event);
    }
    expect(render()).toEqual(['#00ff00', '#ff0000']);
    point('pointerdown', 'mouse');
    point('pointerup', 'mouse');
    runInNewContext("builtins.Multitouch.inputMode = 'touchPoint'; builtins.Multitouch.mapTouchToMouse = false;", sandbox);
    point('pointerdown', 'touch');
    point('pointerup', 'touch');
    expect(sandbox.targets).toEqual(['authored', 'authored']);

    runInNewContext('owner.setChildIndex(scripted, 1)', sandbox);
    expect(render()).toEqual(['#ff0000', '#00ff00']);
    point('pointerdown', 'mouse');
    point('pointerup', 'mouse');
    point('pointerdown', 'touch');
    point('pointerup', 'touch');
    expect(sandbox.targets).toEqual(['authored', 'authored', 'scripted', 'scripted']);
  });
});
