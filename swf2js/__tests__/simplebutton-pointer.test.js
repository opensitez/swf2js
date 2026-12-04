import { describe, expect, it, vi } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function createHarness(pointerEvents) {
  const canvasListeners = Object.create(null);
  const windowListeners = Object.create(null);
  const canvas = {
    width: 100,
    height: 100,
    style: {},
    addEventListener(type, fn) { (canvasListeners[type] || (canvasListeners[type] = [])).push(fn); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
    setPointerCapture(id) { this.capturedPointer = id; },
  };
  const fakeWindow = {
    addEventListener(type, fn) { (windowListeners[type] || (windowListeners[type] = [])).push(fn); },
  };
  if (pointerEvents) fakeWindow.PointerEvent = function PointerEvent() {};
  const stageWrap = { style: {} };
  const body = { style: { cursor: 'crosshair' } };
  const fakeDocument = {
    readyState: 'complete', body,
    getElementById(id) {
      if (id === 'stage-wrap') return stageWrap;
      return id === 'stage' ? canvas : null;
    },
  };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.window = fakeWindow;
  globalThis.document = fakeDocument;
  try {
    const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
    const { stage, builtins } = runtime;
    const button = new builtins.SimpleButton();
    button.width = 20;
    button.height = 20;
    stage.addChild(button);
    const events = [];
    button.addEventListener(builtins.MouseEvent.MOUSE_DOWN, () => events.push('down'));
    button.addEventListener(builtins.MouseEvent.MOUSE_UP, () => events.push('up'));
    button.addEventListener(builtins.MouseEvent.CLICK, () => events.push('click'));
    return {
      canvas, stageWrap, body, canvasListeners, windowListeners, events, stage, builtins, button, runtime,
      restore() {
        if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
        else delete globalThis.window;
        if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
        else delete globalThis.document;
      },
    };
  } catch (error) {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete globalThis.window;
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
    throw error;
  }
}

function event(extra = {}) {
  return {
    clientX: 5, clientY: 5, button: 0, buttons: 1,
    preventDefault() { this.prevented = true; },
    ...extra,
  };
}

describe('AS3 SimpleButton pointer input', () => {
  it('sizes a button from its visible state and picks the transformed children of its separate hit state', () => {
    const harness = createHarness(true);
    try {
      const { stage, builtins: { SimpleButton, Shape, Sprite }, canvasListeners, windowListeners } = harness;
      const state = (left, width) => {
        const container = new Sprite();
        const shape = container.addChild(new Shape());
        shape.x = left;
        shape.graphics.beginFill(0x224466);
        shape.graphics.drawRect(0, 0, width, 10);
        shape.graphics.endFill();
        return container;
      };
      const up = state(2, 30), over = state(2, 20), hit = state(4, 9);
      hit.x = 3;
      const button = stage.addChild(new SimpleButton(up, over, null, hit));
      button.x = 30;
      button.y = 30;
      button.scaleX = 2;
      expect([button.width, button.height]).toEqual([60, 10]);
      expect(button.hitTestPoint(40, 35, true)).toBe(false);
      expect(button.hitTestPoint(50, 35, true)).toBe(true);
      const presses = [];
      button.addEventListener('mouseDown', e => presses.push(e.currentTarget));
      const pointer = event({ clientX: 50, clientY: 35, pointerId: 1, pointerType: 'mouse' });
      canvasListeners.pointermove[0](pointer);
      expect(button.width).toBe(40);
      canvasListeners.pointerdown[0](pointer);
      windowListeners.pointerup[0]({ ...pointer, buttons: 0 });
      expect(presses).toEqual([button]);
      expect(hit.parent).toBeNull();
    } finally {
      harness.restore();
    }
  });

  it('drags an AS3 Sprite in parent coordinates until stopped or replaced', () => {
    const harness = createHarness(true);
    try {
      const { stage, builtins: { Sprite, Rectangle }, canvasListeners, windowListeners } = harness;
      const parent = stage.addChild(new Sprite());
      Object.assign(parent, { x: 10, y: 20, scaleX: 2, scaleY: 2 });
      const sprite = parent.addChild(new Sprite());
      Object.assign(sprite, { x: 6, y: 8 });
      const move = (x, y) => canvasListeners.pointermove[0](event({
        clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', buttons: 0,
      }));

      move(26, 42);
      const bounds = new Rectangle(5, 6, 15, 14);
      sprite.startDrag(false, bounds);
      bounds.width = 0;
      move(42, 56);
      expect([sprite.x, sprite.y]).toEqual([14, 15]);
      windowListeners.pointerup[0](event({ clientX: 42, clientY: 56, pointerId: 1, pointerType: 'mouse', buttons: 0 }));
      move(89, 92);
      expect([sprite.x, sprite.y]).toEqual([20, 20]);

      const replacement = parent.addChild(new Sprite());
      replacement.startDrag(true);
      expect([replacement.x, replacement.y]).toEqual([39.5, 36]);
      move(30, 40);
      expect([sprite.x, sprite.y]).toEqual([20, 20]);
      expect([replacement.x, replacement.y]).toEqual([10, 10]);
      replacement.stopDrag();
      move(34, 44);
      expect([replacement.x, replacement.y]).toEqual([10, 10]);

      replacement.startDrag(true);
      parent.removeChild(replacement);
      parent.addChild(replacement);
      move(50, 60);
      expect([replacement.x, replacement.y]).toEqual([12, 12]);
    } finally {
      harness.restore();
    }
  });

  it('keeps Sprite.startDrag tracking after the pointer leaves the canvas', () => {
    const harness = createHarness(true);
    try {
      const { stage, builtins: { Sprite }, canvasListeners, windowListeners, canvas } = harness;
      const sprite = stage.addChild(new Sprite());
      Object.assign(sprite, { x: 10, y: 12 });
      canvasListeners.pointermove[0](event({
        clientX: 20, clientY: 24, pointerId: 1, pointerType: 'mouse', buttons: 0, target: canvas,
      }));
      sprite.startDrag(true);
      expect([sprite.x, sprite.y]).toEqual([20, 24]);
      windowListeners.pointermove[0](event({
        clientX: 70, clientY: 55, pointerId: 1, pointerType: 'mouse', buttons: 0, target: {},
      }));
      expect([sprite.x, sprite.y]).toEqual([70, 55]);
      sprite.stopDrag();
      windowListeners.pointermove[0](event({
        clientX: 5, clientY: 5, pointerId: 1, pointerType: 'mouse', buttons: 0, target: {},
      }));
      expect([sprite.x, sprite.y]).toEqual([70, 55]);
    } finally {
      harness.restore();
    }
  });

  it('routes pointer hits through InteractiveObject.hitArea even when that Sprite is invisible', () => {
    const harness = createHarness(true);
    try {
      const { stage, builtins: { Sprite }, canvasListeners, windowListeners, events } = harness;
      const fill = (display, color, w = 40, h = 40) => {
        display.graphics.beginFill(color);
        display.graphics.drawRect(0, 0, w, h);
        display.graphics.endFill();
      };
      const control = stage.addChild(new Sprite());
      control.name = 'control';
      control.x = 10;
      control.y = 10;
      fill(control, 0xff0000, 20, 20);
      const area = stage.addChild(new Sprite());
      area.name = 'area';
      area.x = 60;
      area.y = 10;
      fill(area, 0x00ff00);
      area.visible = false;
      const clicks = [];
      control.addEventListener('click', () => clicks.push('control'));
      area.addEventListener('click', () => clicks.push('area'));
      const click = (x, y) => {
        canvasListeners.pointermove[0](event({
          clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', buttons: 0,
        }));
        canvasListeners.pointerdown[0](event({
          clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', buttons: 1,
        }));
        windowListeners.pointerup[0](event({
          clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', buttons: 0,
        }));
      };

      click(15, 15);
      expect(clicks).toEqual(['control']);

      control.hitArea = area;
      click(15, 15);
      expect(clicks).toEqual(['control']);
      click(70, 20);
      expect(clicks).toEqual(['control', 'control']);
      expect(area.visible).toBe(false);

      area.x = 20;
      click(70, 20);
      expect(clicks).toHaveLength(2);
      click(30, 20);
      expect(clicks).toHaveLength(3);

      control.hitArea = null;
      click(15, 15);
      expect(clicks).toHaveLength(4);
      click(30, 20);
      expect(clicks).toHaveLength(4);
    } finally {
      harness.restore();
    }
  });

  it('updates Sprite.dropTarget under the pointer during startDrag and keeps it after stopDrag', () => {
    const harness = createHarness(true);
    try {
      const { stage, builtins: { Sprite, Shape }, canvasListeners } = harness;
      const fill = (display, color) => {
        display.graphics.beginFill(color);
        display.graphics.drawRect(0, 0, 40, 40);
        display.graphics.endFill();
      };
      const targetA = stage.addChild(new Sprite());
      targetA.name = 'targetA';
      targetA.x = 10;
      targetA.y = 10;
      fill(targetA, 0xff0000);
      const targetB = stage.addChild(new Sprite());
      targetB.name = 'targetB';
      targetB.x = 60;
      targetB.y = 10;
      fill(targetB, 0x00ff00);
      const dragged = stage.addChild(new Sprite());
      dragged.name = 'dragged';
      dragged.x = 0;
      dragged.y = 0;
      fill(dragged, 0x0000ff);
      const move = (x, y) => canvasListeners.pointermove[0](event({
        clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', buttons: 0,
      }));

      expect(dragged.dropTarget).toBe(null);
      move(20, 20);
      dragged.startDrag(true);
      expect(dragged.dropTarget).toBe(targetA);
      expect(dragged.dropTarget).not.toBe(dragged);

      move(70, 20);
      expect(dragged.dropTarget).toBe(targetB);

      move(5, 80);
      expect(dragged.dropTarget).toBe(null);

      move(25, 25);
      expect(dragged.dropTarget).toBe(targetA);
      dragged.stopDrag();
      move(70, 20);
      expect(dragged.dropTarget).toBe(targetA);

      const shapeSkin = stage.addChild(new Shape());
      shapeSkin.x = 100;
      shapeSkin.y = 10;
      fill(shapeSkin, 0xffff00);
      dragged.startDrag(true);
      move(110, 20);
      expect(dragged.dropTarget).toBe(shapeSkin);
    } finally {
      harness.restore();
    }
  });

  it('routes tip and eraser contacts with stable touch intent while leaving pen hover out', () => {
    const harness = createHarness(true);
    try {
      const { button, builtins, canvasListeners, windowListeners, events } = harness;
      const { Multitouch, TouchEventIntent } = builtins;
      const contacts = [];
      for (const type of ['touchBegin', 'touchMove', 'touchEnd']) {
        button.addEventListener(type, touch => contacts.push(touch));
      }
      function send(type, id, buttons, extra = {}) {
        const callbacks = type === 'pointerup' ? windowListeners : canvasListeners;
        callbacks[type][0](event({ pointerType: 'pen', pointerId: id, buttons, ...extra }));
      }
      send('pointerdown', 9, 1);
      send('pointerup', 9, 0);
      expect(events.splice(0)).toEqual(['down', 'up', 'click']);
      expect(contacts).toEqual([]);

      Multitouch.inputMode = 'touchPoint';
      Multitouch.mapTouchToMouse = false;
      send('pointermove', 9, 0);
      send('pointerdown', 9, 2, { button: 2 });
      send('pointerup', 9, 0, { button: 2 });
      send('pointerdown', 9, 1, { pressure: 0.25 });
      send('pointermove', 9, 3, { pressure: 0.75 });
      send('pointerup', 9, 0, { pressure: 0 });
      send('pointerdown', 10, 32, { button: 5 });
      send('pointerup', 10, 0, { button: 5 });
      expect(events).toEqual([]);
      expect(contacts.map(e => [e.type, e.touchPointID, e.touchIntent])).toEqual([
        ['touchBegin', 9, TouchEventIntent.PEN], ['touchMove', 9, TouchEventIntent.PEN],
        ['touchEnd', 9, TouchEventIntent.PEN], ['touchBegin', 10, TouchEventIntent.ERASER],
        ['touchEnd', 10, TouchEventIntent.ERASER],
      ]);
      expect(contacts[1].pressure).toBe(0.75);
      expect(contacts[4].clone().touchIntent).toBe(TouchEventIntent.ERASER);
    } finally {
      harness.restore();
    }
  });

  it('routes stylus proximity hover separately from tip contact in touchPoint mode', () => {
    const harness = createHarness(true);
    try {
      const { button, builtins, canvasListeners, windowListeners } = harness;
      const { Multitouch, TouchEvent, TouchEventIntent } = builtins;
      const proximity = [];
      const contacts = [];
      for (const type of [
        TouchEvent.PROXIMITY_BEGIN, TouchEvent.PROXIMITY_MOVE, TouchEvent.PROXIMITY_END,
        TouchEvent.PROXIMITY_OVER, TouchEvent.PROXIMITY_OUT,
      ]) {
        button.addEventListener(type, event => proximity.push(event));
      }
      for (const type of [TouchEvent.TOUCH_BEGIN, TouchEvent.TOUCH_END]) {
        button.addEventListener(type, event => contacts.push(event.type));
      }
      function send(type, buttons, extra = {}) {
        const callbacks = type === 'pointerup' || type === 'pointerleave' ? windowListeners : canvasListeners;
        const list = callbacks[type] || canvasListeners[type];
        list[0](event({ pointerType: 'pen', pointerId: 3, buttons, ...extra }));
      }
      Multitouch.inputMode = 'touchPoint';
      Multitouch.mapTouchToMouse = false;
      send('pointermove', 0);
      send('pointermove', 0, { pressure: 0.1 });
      send('pointerdown', 1, { pressure: 0.4 });
      send('pointerup', 0, { pressure: 0 });
      canvasListeners.pointerleave[0](event({ pointerType: 'pen', pointerId: 3, buttons: 0 }));
      expect(contacts).toEqual(['touchBegin', 'touchEnd']);
      expect(proximity.map(e => [e.type, e.touchPointID, e.touchIntent])).toEqual([
        [TouchEvent.PROXIMITY_OVER, 3, TouchEventIntent.PEN],
        [TouchEvent.PROXIMITY_BEGIN, 3, TouchEventIntent.PEN],
        [TouchEvent.PROXIMITY_MOVE, 3, TouchEventIntent.PEN],
        [TouchEvent.PROXIMITY_END, 3, TouchEventIntent.PEN],
        [TouchEvent.PROXIMITY_OUT, 3, TouchEventIntent.PEN],
        [TouchEvent.PROXIMITY_OVER, 3, TouchEventIntent.PEN],
        [TouchEvent.PROXIMITY_BEGIN, 3, TouchEventIntent.PEN],
        [TouchEvent.PROXIMITY_END, 3, TouchEventIntent.PEN],
        [TouchEvent.PROXIMITY_OUT, 3, TouchEventIntent.PEN],
      ]);
    } finally {
      harness.restore();
    }
  });

  it('writes coalesced touch samples as stage-position and pressure float triples', () => {
    const harness = createHarness(true);
    try {
      const { button, builtins, canvas, canvasListeners } = harness;
      const { Multitouch, TouchEvent, ByteArray, Endian } = builtins;
      Multitouch.inputMode = 'touchPoint';
      Multitouch.mapTouchToMouse = false;
      canvas.getBoundingClientRect = () => ({ left: 10, top: 20, width: 200, height: 200 });
      button.x = 2;
      const moves = [], begins = [];
      button.addEventListener('touchMove', event => moves.push(event));
      button.addEventListener('touchBegin', event => begins.push(event));
      const contact = (x, y, extra) => event({ pointerType: 'touch', pointerId: 5, clientX: x, clientY: y, ...extra });
      canvasListeners.pointerdown[0](contact(18, 28));
      const intermediate = { pointerId: 5, clientX: 20, clientY: 30, pressure: 0.25 };
      canvasListeners.pointermove[0](contact(30, 40, {
        pressure: 0.5,
        getCoalescedEvents: () => [intermediate, { pointerId: 6, clientX: 22, clientY: 32, pressure: 0.75 }],
      }));
      intermediate.clientX = 150;
      canvasListeners.pointermove[0](contact(31, 40));
      canvasListeners.pointermove[0](contact(32, 42, {
        pressure: 0.75, getCoalescedEvents: () => [contact(32, 42, { pressure: 0.75 })],
      }));
      expect(moves[0]).toMatchObject({ target: button, stageX: 10, localX: 8, touchPointID: 5 });
      const result = new ByteArray();
      result.endian = Endian.LITTLE_ENDIAN;
      result.writeByte(0xa5);
      expect(moves[0].clone().getSamples(result, true)).toBe(2);
      expect([result.position, result.length]).toEqual([25, 25]);
      expect(Array.from(result._getU8().slice(1, 5))).toEqual([0, 0, 160, 64]);
      result.position = 0;
      expect(result.readUnsignedByte()).toBe(0xa5);
      const read = count => Array.from({ length: count }, () => result.readFloat());
      expect(read(6)).toEqual([5, 5, 0.25, 10, 10, 0.5]);
      expect(moves[1].getSamples(result)).toBe(1);
      expect([result.position, result.length]).toEqual([12, 12]);
      result.position = 0;
      expect(read(3)).toEqual([10.5, 10, 1]);
      expect(moves[2].getSamples(result)).toBe(1);
      result.position = 0;
      expect(read(3)).toEqual([11, 11, 0.75]);
      expect(begins[0].getSamples(result)).toBe(0);
      expect([result.position, result.length]).toEqual([0, 0]);

      result.writeFloat(12);
      result.writeFloat(16);
      result.writeFloat(0.5);
      const scripted = new TouchEvent('touchMove', true, false, 7, true, 12, 16, 1, 1, 0.5,
        null, false, false, false, false, false, 0, null, result, false);
      expect(result.position).toBe(12);
      result.clear();
      expect(scripted.clone().getSamples(result)).toBe(1);
      result.position = 0;
      expect(read(3)).toEqual([12, 16, 0.5]);
    } finally {
      harness.restore();
    }
  });

  it('reports separate press and tap positions and rejects conflicts and cancellation', () => {
    const harness = createHarness(true);
    try {
      const { button, builtins, stage, canvasListeners, windowListeners } = harness;
      const { Multitouch, GestureEvent, PressAndTapGestureEvent } = builtins;
      Multitouch.mapTouchToMouse = false;
      button.x = 2;
      button.scaleX = 2;
      const taps = [], otherGestures = [];
      stage.addEventListener(PressAndTapGestureEvent.GESTURE_PRESS_AND_TAP, event => taps.push(event));
      for (const type of ['gestureTwoFingerTap', 'gesturePan', 'gestureZoom']) {
        stage.addEventListener(type, event => otherGestures.push(event.type));
      }
      function contact(type, id, x, timeStamp) {
        const listeners = type === 'pointerdown' || type === 'pointermove' ? canvasListeners : windowListeners;
        listeners[type][0](event({ pointerType: 'touch', pointerId: id, clientX: x, timeStamp, isPrimary: id === 1 }));
      }
      contact('pointerdown', 1, 10, 100);
      contact('pointerdown', 2, 22, 420);
      contact('pointerup', 2, 24, 450);
      expect(taps).toHaveLength(1);
      expect(taps[0]).toBeInstanceOf(GestureEvent);
      expect(taps[0].clone()).toBeInstanceOf(PressAndTapGestureEvent);
      expect(taps[0]).toMatchObject({ phase: 'all', target: button, bubbles: true, stageX: 10,
        localX: 4, tapStageX: 24, tapLocalX: 11 });
      contact('pointerup', 1, 10, 490);
      expect(otherGestures).toEqual([]);

      contact('pointerdown', 1, 10, 1000);
      contact('pointerdown', 2, 22, 1320);
      contact('pointerup', 1, 10, 1350);
      contact('pointerup', 2, 22, 1380);
      contact('pointerdown', 1, 10, 2000);
      contact('pointerdown', 2, 22, 2320);
      contact('pointercancel', 2, 22, 2340);
      contact('pointerup', 1, 10, 2350);
      contact('pointerdown', 1, 10, 3000);
      contact('pointerdown', 2, 22, 3320);
      contact('pointermove', 2, 35, 3350);
      contact('pointerup', 2, 22, 3380);
      contact('pointerup', 1, 10, 3400);
      expect(otherGestures).toContain('gesturePan');
      expect(otherGestures).not.toContain('gestureTwoFingerTap');
      expect(taps).toHaveLength(1);
    } finally {
      harness.restore();
    }
  });

  it('reports a cardinal single-contact swipe on its initial target and excludes multi-contact gestures', () => {
    const harness = createHarness(true);
    try {
      const { button, builtins, stage, canvasListeners, windowListeners } = harness;
      const { Multitouch, TransformGestureEvent } = builtins;
      Multitouch.mapTouchToMouse = false;
      button.width = button.height = 100;
      const seen = [];
      stage.addEventListener(TransformGestureEvent.GESTURE_SWIPE, event => seen.push(event));
      function contact(type, id, x, y, timeStamp) {
        const listeners = type === 'pointerdown' || type === 'pointermove' ? canvasListeners : windowListeners;
        listeners[type][0](event({ pointerType: 'touch', pointerId: id, clientX: x, clientY: y, timeStamp, isPrimary: id === 1 }));
      }
      const samples = [[50, 5, 110, 5], [80, 10, 10, 10], [15, 10, 15, 70], [15, 90, 15, 30]];
      for (const [sx, sy, ex, ey] of samples) {
        contact('pointerdown', 1, sx, sy, 100);
        contact('pointerup', 1, ex, ey, 200);
      }
      expect(seen.map(e => [e.offsetX, e.offsetY])).toEqual([[1, 0], [-1, 0], [0, 1], [0, -1]]);
      expect(seen[0]).toBeInstanceOf(TransformGestureEvent);
      expect(seen[0]).toMatchObject({ phase: 'all', target: button, stageX: 110, localX: 110,
        scaleX: 1, scaleY: 1, rotation: 0, velocity: 600, bubbles: true, cancelable: false });

      contact('pointerdown', 1, 10, 20, 1000);
      contact('pointerup', 1, 80, 20, 1600);
      contact('pointerdown', 1, 10, 20, 2000);
      contact('pointerup', 1, 80, 90, 2100);
      contact('pointerdown', 1, 10, 20, 3000);
      contact('pointermove', 1, 80, 20, 3100);
      contact('pointercancel', 1, 80, 20, 3200);
      contact('pointerdown', 1, 10, 20, 4000);
      contact('pointerdown', 2, 20, 20, 4020);
      contact('pointerup', 2, 20, 20, 4050);
      contact('pointermove', 1, 80, 20, 4080);
      contact('pointerup', 1, 80, 20, 4090);
      expect(seen).toHaveLength(4);
    } finally {
      harness.restore();
    }
  });

  it('reports one bubbling gesture for a short two-finger tap and ignores invalid pairs', () => {
    const harness = createHarness(true);
    try {
      const { button, builtins, stage, canvasListeners, windowListeners } = harness;
      const { GestureEvent, Multitouch } = builtins;
      Multitouch.mapTouchToMouse = false;
      const seen = [];
      stage.addEventListener(GestureEvent.GESTURE_TWO_FINGER_TAP, gesture => seen.push(gesture));
      function contact(type, id, x, timeStamp) {
        const listeners = type === 'pointerdown' || type === 'pointermove' ? canvasListeners : windowListeners;
        listeners[type][0](event({ pointerType: 'touch', pointerId: id, clientX: x, timeStamp, isPrimary: id === 1 }));
      }
      contact('pointerdown', 1, 4, 0);
      contact('pointerdown', 2, 12, 20);
      contact('pointermove', 1, 5, 40);
      contact('pointerup', 2, 12, 60);
      expect(seen).toEqual([]);
      contact('pointerup', 1, 6, 80);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBeInstanceOf(GestureEvent);
      expect(seen[0]).toMatchObject({ phase: 'all', target: button, bubbles: true, stageX: 9, localX: 9 });
      expect(seen[0].clone().stageX).toBe(9);

      contact('pointerdown', 1, 4, 100);
      contact('pointerdown', 2, 12, 110);
      contact('pointermove', 1, 15, 130);
      contact('pointerup', 1, 4, 140);
      contact('pointerup', 2, 12, 150);
      contact('pointerdown', 1, 4, 200);
      contact('pointerdown', 2, 12, 220);
      contact('pointerup', 2, 12, 230);
      contact('pointercancel', 1, 4, 250);
      contact('pointerdown', 1, 4, 300);
      contact('pointerdown', 2, 12, 500);
      contact('pointerup', 1, 4, 530);
      contact('pointerup', 2, 12, 550);
      contact('pointerdown', 1, 4, 600);
      contact('pointerdown', 2, 12, 620);
      contact('pointerup', 1, 4, 650);
      contact('pointerup', 2, 12, 1300);
      contact('pointerdown', 1, 4, 1400);
      contact('pointerdown', 2, 12, 1410);
      contact('pointerdown', 3, 16, 1420);
      contact('pointerup', 3, 16, 1430);
      contact('pointerup', 2, 12, 1440);
      contact('pointerup', 1, 4, 1450);
      contact('pointerdown', 1, 4, 1500);
      contact('pointerdown', 2, 12, 1510);
      Multitouch.inputMode = 'touchPoint';
      contact('pointerup', 1, 4, 1520);
      contact('pointerup', 2, 12, 1530);
      expect(seen).toHaveLength(1);
    } finally {
      harness.restore();
    }
  });

  it('drags one sprite by its active touch ID within transformed parent bounds', () => {
    const harness = createHarness(true);
    try {
      const { stage, builtins, canvasListeners, windowListeners } = harness;
      const { Sprite, Rectangle, Multitouch } = builtins;
      Multitouch.inputMode = 'touchPoint';
      Multitouch.mapTouchToMouse = false;
      const parent = stage.addChild(new Sprite());
      parent.x = 20;
      parent.scaleX = 2;
      const sprite = parent.addChild(new Sprite());
      sprite.x = 10;
      sprite.y = 10;
      const other = parent.addChild(new Sprite());
      function contact(type, id, x, y) {
        const listeners = type === 'pointerdown' || type === 'pointermove' ? canvasListeners : windowListeners;
        listeners[type][0](event({ pointerId: id, pointerType: 'touch', clientX: x, clientY: y }));
      }
      stage.addEventListener('touchBegin', event => {
        if (event.touchPointID === 1) sprite.startTouchDrag(event.touchPointID, false, new Rectangle(5, 6, 25, 20));
      });
      contact('pointerdown', 1, 45, 12);
      expect([sprite.x, sprite.y]).toEqual([10, 10]);
      contact('pointermove', 1, 60, 22);
      expect([sprite.x, sprite.y]).toEqual([17.5, 20]);
      contact('pointermove', 1, 90, 40);
      expect([sprite.x, sprite.y]).toEqual([30, 26]);
      contact('pointerdown', 2, 50, 7);
      contact('pointermove', 2, 55, 12);
      expect([sprite.x, sprite.y]).toEqual([30, 26]);
      sprite.stopTouchDrag(2);
      contact('pointermove', 1, 42, 9);
      expect([sprite.x, sprite.y]).toEqual([8.5, 7]);
      other.startTouchDrag(2, true);
      expect([other.x, other.y]).toEqual([17.5, 12]);
      contact('pointermove', 1, 70, 50);
      expect([sprite.x, sprite.y]).toEqual([8.5, 7]);
      contact('pointercancel', 2, 90, 45);
      contact('pointermove', 2, 65, 15);
      expect([other.x, other.y]).toEqual([17.5, 12]);
      other.startTouchDrag(1, true);
      other.stopTouchDrag(1);
      contact('pointermove', 1, 44, 11);
      expect([other.x, other.y]).toEqual([25, 50]);
    } finally {
      harness.restore();
    }
  });

  it('dispatches touch roll transitions per contact without bubbling and taps only a short same-target contact', () => {
    const harness = createHarness(true);
    try {
      const { button, builtins, canvasListeners, windowListeners, stage } = harness;
      const { Multitouch, SimpleButton } = builtins;
      Multitouch.inputMode = 'touchPoint';
      Multitouch.mapTouchToMouse = false;
      button.name = 'first';
      const other = stage.addChild(new SimpleButton());
      other.name = 'other';
      other.x = 30;
      other.width = other.height = 20;
      const events = [];
      const record = e => events.push([e.type, e.touchPointID, e.target.name, e.relatedObject?.name, e.bubbles]);
      for (const type of ['touchOver', 'touchOut', 'touchRollOver', 'touchRollOut', 'touchTap']) {
        stage.addEventListener(type, record);
      }
      for (const clip of [button, other]) {
        clip.addEventListener('touchRollOver', record);
        clip.addEventListener('touchRollOut', record);
      }
      function contact(type, id, x, timeStamp) {
        const handlers = type === 'pointerdown' || type === 'pointermove' ? canvasListeners : windowListeners;
        handlers[type][0](event({ pointerType: 'touch', pointerId: id, clientX: x, timeStamp }));
      }
      contact('pointerdown', 1, 5, 0);
      contact('pointerdown', 2, 35, 0);
      contact('pointermove', 1, 35, 10);
      expect(events.splice(0)).toEqual([
        ['touchRollOver', 1, 'first', undefined, false], ['touchOver', 1, 'first', undefined, true],
        ['touchRollOver', 2, 'other', undefined, false], ['touchOver', 2, 'other', undefined, true],
        ['touchOut', 1, 'first', 'other', true], ['touchRollOut', 1, 'first', 'other', false],
        ['touchRollOver', 1, 'other', 'first', false], ['touchOver', 1, 'other', 'first', true],
      ]);
      contact('pointercancel', 2, 35, 20);
      contact('pointerup', 1, 5, 30);
      contact('pointerdown', 3, 5, 100);
      contact('pointerup', 3, 6, 150);
      contact('pointerdown', 4, 5, 200);
      contact('pointerup', 4, 5, 1000);
      expect(events.filter(e => e[0] === 'touchTap')).toEqual([['touchTap', 3, 'first', undefined, true]]);
      expect(events.slice(0, 2)).toEqual([
        ['touchOut', 2, 'other', undefined, true], ['touchRollOut', 2, 'other', undefined, false],
      ]);
      expect(stage.focus).toBeNull();
    } finally {
      harness.restore();
    }
  });

  it('keeps a two-contact gesture targeted and uses incremental transform phases', () => {
    const harness = createHarness(true);
    try {
      const { button, stage, builtins, canvasListeners, windowListeners, events } = harness;
      const { GestureEvent, Multitouch, TransformGestureEvent } = builtins;
      button.width = 27;
      Multitouch.mapTouchToMouse = false;
      const samples = [];
      const types = ['gesturePan', 'gestureZoom', 'gestureRotate'];
      for (const type of types) stage.addEventListener(type, gesture => samples.push(gesture));
      function contact(type, id, x, y) {
        const listeners = type === 'pointerup' ? windowListeners : canvasListeners;
        listeners[type][0](event({ pointerType: 'touch', pointerId: id, isPrimary: id === 1, clientX: x, clientY: y }));
      }
      contact('pointerdown', 1, 5, 5);
      contact('pointerdown', 2, 15, 5);
      expect(samples).toEqual([]);
      contact('pointermove', 2, 25, 5);
      contact('pointermove', 2, 5, 25);
      contact('pointermove', 2, 5, 45);
      contact('pointerup', 1, 5, 5);
      contact('pointerup', 2, 5, 45);
      expect(samples.every(e => e.target === button && e instanceof TransformGestureEvent && e instanceof GestureEvent)).toBe(true);
      expect(samples.map(e => [e.type, e.phase, e.scaleX, e.rotation, e.offsetX, e.offsetY])).toEqual([
        ['gesturePan', 'begin', 1, 0, 5, 0], ['gestureZoom', 'begin', 2, 0, 0, 0],
        ['gesturePan', 'update', 1, 0, -10, 10], ['gestureRotate', 'begin', 1, 90, 0, 0],
        ['gesturePan', 'update', 1, 0, 0, 10], ['gestureZoom', 'update', 2, 0, 0, 0],
        ['gesturePan', 'end', 1, 0, 0, 0], ['gestureZoom', 'end', 1, 0, 0, 0], ['gestureRotate', 'end', 1, 0, 0, 0],
      ]);
      expect(samples[5].clone()).toMatchObject({ stageX: 5, stageY: 25, scaleY: 2, phase: 'update' });
      expect(events).toEqual([]);
      expect(stage.focus).toBeNull();
    } finally {
      harness.restore();
    }
  });

  it('routes simultaneous touch IDs by current position and flags canceled touch ends', () => {
    const harness = createHarness(true);
    try {
      const { button, builtins, stage, canvasListeners, windowListeners, events } = harness;
      const { Multitouch, MultitouchInputMode, SimpleButton, TouchEvent } = builtins;
      const other = stage.addChild(new SimpleButton());
      other.x = 30;
      other.width = other.height = 20;
      const collected = [];
      for (const type of [TouchEvent.TOUCH_BEGIN, TouchEvent.TOUCH_MOVE, TouchEvent.TOUCH_END]) {
        stage.addEventListener(type, touch => collected.push(touch));
      }
      const sample = (id, x, extra) => event({
        pointerId: id, pointerType: 'touch', isPrimary: id === 11,
        clientX: x, width: 9, height: 6, pressure: 0.75, ...extra,
      });
      expect(Multitouch.inputMode).toBe(MultitouchInputMode.GESTURE);
      canvasListeners.pointerdown[0](sample(11, 5));
      windowListeners.pointerup[0](sample(11, 5));
      expect(collected).toEqual([]);
      expect(events.splice(0)).toEqual(['down', 'up', 'click']);

      Multitouch.inputMode = MultitouchInputMode.TOUCH_POINT;
      Multitouch.mapTouchToMouse = false;
      canvasListeners.pointerdown[0](sample(11, 5));
      canvasListeners.pointerdown[0](sample(21, 34, { shiftKey: true }));
      canvasListeners.pointermove[0](sample(11, 38));
      windowListeners.pointercancel[0](sample(21, 99));
      windowListeners.pointerup[0](sample(21, 34));
      windowListeners.pointerup[0](sample(11, 80));
      expect(events).toEqual([]);
      expect(collected.map(touch => [
        touch.type, touch.touchPointID, touch.isPrimaryTouchPoint, touch.target, touch.stageX,
        touch.localX, touch.sizeX, touch.pressure, touch.isTouchPointCanceled,
      ])).toEqual([
        ['touchBegin', 11, true, button, 5, 5, 9, 0.75, false],
        ['touchBegin', 21, false, other, 34, 4, 9, 0.75, false],
        ['touchMove', 11, true, other, 38, 8, 9, 0.75, false],
        ['touchEnd', 21, false, other, 34, 4, 9, 0.75, true],
        ['touchEnd', 11, true, stage, 80, 80, 9, 0.75, false],
      ]);
      const clone = collected[3].clone();
      expect(clone).toBeInstanceOf(TouchEvent);
      expect([clone.shiftKey, clone.stageX, clone.isTouchPointCanceled]).toEqual([true, 34, true]);

      Multitouch.mapTouchToMouse = true;
      canvasListeners.pointerdown[0](sample(11, 6));
      canvasListeners.lostpointercapture[0](sample(11, 0));
      expect(collected.at(-1)).toMatchObject({ touchPointID: 11, isTouchPointCanceled: true, stageX: 6 });
      expect(events.splice(0)).toEqual(['down', 'up']);
      canvasListeners.pointerdown[0](sample(11, 7));
      windowListeners.pointerup[0](sample(11, 7));
      expect(events.splice(0)).toEqual(['down', 'up', 'click']);

      canvasListeners.pointerdown[0](sample(21, 35));
      Multitouch.inputMode = MultitouchInputMode.NONE;
      expect(collected.at(-1)).toMatchObject({ touchPointID: 21, isTouchPointCanceled: true });
      const count = collected.length;
      windowListeners.pointerup[0](sample(21, 35));
      expect(collected).toHaveLength(count);
    } finally {
      harness.restore();
    }
  });

  it.each(['Sprite', 'MovieClip'])('uses dynamic tab defaults and activates a focused button-mode %s', (className) => {
    const harness = createHarness(true);
    try {
      const { stage, button, builtins, canvasListeners, windowListeners } = harness;
      const sprite = new builtins[className]();
      sprite.graphics.beginFill(0xff3300);
      sprite.graphics.drawRect(0, 0, 20, 20);
      sprite.graphics.endFill();
      sprite.x = 30;
      stage.addChild(sprite);

      const key = (type, key, flags = {}) => windowListeners[type][0]({ key, ...flags });
      expect(sprite.tabEnabled).toBe(false);
      sprite.buttonMode = true;
      expect(sprite.tabEnabled).toBe(true);
      sprite.buttonMode = false;
      expect(sprite.tabEnabled).toBe(false);
      sprite.buttonMode = true;
      key('keydown', 'Tab');
      expect(stage.focus).toBe(button);
      key('keydown', 'Tab');
      expect(stage.focus).toBe(sprite);

      const input = [];
      for (const type of ['mouseDown', 'mouseUp', 'click']) sprite.addEventListener(type, () => input.push(type));
      key('keydown', ' ');
      key('keydown', ' ', { repeat: true });
      key('keyup', 'Enter');
      expect(input).toEqual(['mouseDown']);
      key('keyup', ' ');
      expect(input.splice(0)).toEqual(['mouseDown', 'mouseUp', 'click']);

      key('keydown', 'Enter');
      stage.focus = button;
      stage.focus = sprite;
      key('keyup', 'Enter');
      expect(input.splice(0)).toEqual(['mouseDown', 'mouseUp']);
      key('keydown', 'Enter');
      sprite.buttonMode = false;
      key('keyup', 'Enter');
      expect(input.splice(0)).toEqual(['mouseDown', 'mouseUp']);

      sprite.tabEnabled = false;
      sprite.buttonMode = true;
      expect(sprite.tabEnabled).toBe(false);
      stage.focus = button;
      const pointer = event({ clientX: 35, pointerType: 'mouse', pointerId: 1 });
      canvasListeners.pointerdown[0](pointer);
      windowListeners.pointerup[0](pointer);
      expect(stage.focus).toBeNull();
      expect(input.splice(0)).toEqual(['mouseDown', 'mouseUp', 'click']);
      sprite.tabEnabled = true;
      canvasListeners.pointerdown[0](pointer);
      windowListeners.pointerup[0](pointer);
      expect(stage.focus).toBe(sprite);
      expect(input).toEqual(['mouseDown', 'mouseUp', 'click']);
    } finally {
      harness.restore();
    }
  });

  it('updates the native cursor from hovered button and sprite flags', () => {
    const harness = createHarness(true);
    try {
      const { button, stage, canvas, stageWrap, body, canvasListeners, builtins } = harness;
      const { Mouse, MouseCursor, Sprite } = builtins;
      const move = (extra) => canvasListeners.pointermove[0](event({ pointerType: 'mouse', ...extra }));
      expect(button.useHandCursor).toBe(true);
      move();
      expect(canvas.style.cursor).toBe('pointer');
      button.useHandCursor = false;
      expect(canvas.style.cursor).toBe('auto');
      button.useHandCursor = true;
      Mouse.cursor = MouseCursor.IBEAM;
      expect(canvas.style.cursor).toBe('text');
      Mouse.hide();
      Mouse.cursor = MouseCursor.HAND;
      expect(canvas.style.cursor).toBe('none');
      expect(stageWrap.style.cursor).toBe('none');
      expect(body.style.cursor).toBe('crosshair');
      Mouse.show();
      expect(canvas.style.cursor).toBe('grab');
      expect(stageWrap.style.cursor).toBe('grab');
      expect(body.style.cursor).toBe('crosshair');
      Mouse.cursor = MouseCursor.AUTO;
      expect(canvas.style.cursor).toBe('pointer');
      canvasListeners.pointerleave[0](event({ pointerType: 'mouse' }));
      expect(canvas.style.cursor).toBe('auto');
      move({ pointerType: 'touch' });
      expect(canvas.style.cursor).toBe('auto');

      const sprite = new Sprite();
      sprite.graphics.beginFill(0xff3300);
      sprite.graphics.drawRect(0, 0, 20, 20);
      sprite.graphics.endFill();
      stage.addChild(sprite);
      move();
      expect(canvas.style.cursor).toBe('auto');
      sprite.buttonMode = true;
      expect(canvas.style.cursor).toBe('pointer');
      sprite.useHandCursor = false;
      expect(canvas.style.cursor).toBe('auto');
    } finally {
      harness.restore();
    }
  });

  it('dispatches touch pointer events and suppresses click after pointercancel', () => {
    const harness = createHarness(true);
    try {
      const down = event({ pointerId: 3, pointerType: 'touch' });
      harness.canvasListeners.pointerdown[0](down);
      expect(harness.canvas.style.touchAction).toBe('none');
      expect(harness.canvas.capturedPointer).toBe(3);
      expect(down.prevented).toBe(true);
      expect(harness.events).toEqual(['down']);

      harness.windowListeners.pointercancel[0](event({ pointerId: 3, pointerType: 'touch', buttons: 0 }));
      expect(harness.events).toEqual(['down', 'up']);

      harness.canvasListeners.pointerdown[0](event({ pointerId: 4, pointerType: 'touch' }));
      harness.windowListeners.pointerup[0](event({ pointerId: 4, pointerType: 'touch', buttons: 0 }));
      expect(harness.events).toEqual(['down', 'up', 'down', 'up', 'click']);
    } finally {
      harness.restore();
    }
  });

  it('uses transformed ancestor mask fills for Sprite and SimpleButton pointer picks', () => {
    const harness = createHarness(true);
    const oldPath = globalThis.Path2D;
    globalThis.Path2D = class {
      points = [];
      moveTo(x, y) { this.points.push([x, y]); }
      lineTo(x, y) { this.points.push([x, y]); }
      closePath() {}
    };
    globalThis.document.createElement = () => ({
      getContext: () => ({
        isPointInStroke: () => true,
        isPointInPath(path, x, y) {
          let inside = false;
          for (let i = 0, j = path.points.length - 1; i < path.points.length; j = i++) {
            const [a, b] = path.points[i], [c, d] = path.points[j];
            if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) inside = !inside;
          }
          return inside;
        },
      }),
    });
    try {
      const { stage, button, builtins, canvasListeners, windowListeners } = harness;
      const container = stage.addChild(new builtins.Sprite());
      container.x = 20; container.y = 10;
      container.addChild(button);
      const target = container.addChild(new builtins.Sprite());
      target.x = 20;
      target.graphics.beginFill(0);
      target.graphics.drawRect(0, 0, 20, 20);
      target.graphics.endFill();
      const stencil = stage.addChild(new builtins.Sprite());
      stencil.x = 24; stencil.y = 12;
      stencil.scaleX = 3;
      const shape = stencil.addChild(new builtins.Shape());
      shape.graphics.beginFill(0);
      shape.graphics.moveTo(0, 0);
      shape.graphics.lineTo(12, 0);
      shape.graphics.lineTo(0, 12);
      shape.graphics.endFill();
      container.mask = stencil;
      const hits = [];
      stage.addEventListener(builtins.MouseEvent.CLICK, e => hits.push(e.target));
      function click(x, y) {
        canvasListeners.pointerdown[0](event({ clientX: x, clientY: y, pointerId: 4 }));
        windowListeners.pointerup[0](event({ clientX: x, clientY: y, pointerId: 4, buttons: 0 }));
      }
      click(27, 14);
      click(44, 14);
      click(52, 22); // Inside the stencil bounds but outside its triangle.
      click(21, 14); // Inside the button but outside the stencil bounds.
      expect(hits).toEqual([button, target, stage, stage]);
      shape.graphics.clear();
      shape.graphics.lineStyle(8, 0);
      shape.graphics.moveTo(0, 0);
      shape.graphics.lineTo(12, 0);
      click(27, 14);
      expect(hits).toEqual([button, target, stage, stage, stage]);
    } finally {
      harness.restore();
      if (oldPath === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = oldPath;
    }
  });

  it('keeps click behavior with the mouse fallback when Pointer Events are unavailable', () => {
    const harness = createHarness(false);
    try {
      harness.canvasListeners.mousedown[0](event());
      harness.windowListeners.mouseup[0](event({ buttons: 0 }));
      expect(harness.events).toEqual(['down', 'up', 'click']);
    } finally {
      harness.restore();
    }
  });

  it.each([false, true])('routes independent middle and right sequences with Pointer Events %s', (pointerEvents) => {
    const { canvasListeners, windowListeners, stage, button, builtins, events, restore } = createHarness(pointerEvents);
    try {
      const { MouseEvent } = builtins;
      const seen = [];
      for (const type of [MouseEvent.MIDDLE_MOUSE_DOWN, MouseEvent.MIDDLE_MOUSE_UP, MouseEvent.MIDDLE_CLICK,
        MouseEvent.RIGHT_MOUSE_DOWN, MouseEvent.RIGHT_MOUSE_UP, MouseEvent.RIGHT_CLICK]) {
        stage.addEventListener(type, (e) => seen.push([e.type, e.target, e.buttonDown, e.ctrlKey]));
      }
      canvasListeners.mousedown[0](event({ button: 1, buttons: 4 }));
      windowListeners.mouseup[0](event({ button: 1, buttons: 0, clientX: 140 }));
      canvasListeners.mousedown[0](event({ button: 1, buttons: 4 }));
      windowListeners.mouseup[0](event({ button: 1, buttons: 0 }));
      canvasListeners.mousedown[0](event({ button: 2, buttons: 2, ctrlKey: true }));
      const contextMenu = event({ button: 2, buttons: 2 });
      canvasListeners.contextmenu[0](contextMenu);
      windowListeners.mouseup[0](event({ button: 2, buttons: 0 }));

      expect(contextMenu.prevented).toBe(true);
      expect(seen).toEqual([
        [MouseEvent.MIDDLE_MOUSE_DOWN, button, true, false],
        [MouseEvent.MIDDLE_MOUSE_DOWN, button, true, false],
        [MouseEvent.MIDDLE_MOUSE_UP, button, false, false],
        [MouseEvent.MIDDLE_CLICK, button, false, false],
        [MouseEvent.RIGHT_MOUSE_DOWN, button, true, true],
        [MouseEvent.RIGHT_MOUSE_UP, button, false, false],
        [MouseEvent.RIGHT_CLICK, button, false, false],
      ]);
      expect(events).toEqual([]);
      expect(stage.focus).toBeNull();
    } finally {
      restore();
    }
  });

  it('routes secondary presses, releases, and clicks over authored content and empty Stage', () => {
    const { canvasListeners, windowListeners, stage, runtime, builtins, restore } = createHarness(true);
    try {
      const { MouseEvent, MovieClip } = builtins;
      const authored = stage.addChild(new MovieClip());
      authored.name = 'authored';
      runtime.setCanvasAuthoredTarget(target => target === authored);
      runtime.setCanvasAuthoredTouchPick((x, y, touch) => !touch && x >= 30 && x < 60 ? { target: authored } : null);
      const seen = [];
      for (const type of [MouseEvent.RIGHT_MOUSE_DOWN, MouseEvent.RIGHT_MOUSE_UP, MouseEvent.RIGHT_CLICK]) {
        stage.addEventListener(type, e => seen.push([e.type, e.target === stage ? 'stage' : e.target.name]));
      }
      const press = x => canvasListeners.mousedown[0](event({ clientX: x, button: 2, buttons: 2 }));
      const release = x => windowListeners.mouseup[0](event({ clientX: x, button: 2, buttons: 0 }));
      press(40);
      release(80);
      press(40);
      release(40);
      press(80);
      const menu = event({ clientX: 80, button: 2, buttons: 2 });
      canvasListeners.contextmenu[0](menu);
      release(80);
      press(80);
      release(100);

      expect(seen).toEqual([
        ['rightMouseDown', 'authored'], ['rightMouseUp', 'stage'],
        ['rightMouseDown', 'authored'], ['rightMouseUp', 'authored'], ['rightClick', 'authored'],
        ['rightMouseDown', 'stage'], ['rightMouseUp', 'stage'], ['rightClick', 'stage'],
        ['rightMouseDown', 'stage'],
      ]);
      expect(menu.prevented).toBe(true);
    } finally {
      restore();
    }
  });

  it('retains a primary release when another mouse button stays held', () => {
    const { canvasListeners, windowListeners, events, restore } = createHarness(true);
    try {
      canvasListeners.pointerdown[0](event({ pointerId: 4, pointerType: 'mouse' }));
      canvasListeners.mousedown[0](event({ button: 2, buttons: 3 }));
      windowListeners.mouseup[0](event({ button: 0, buttons: 2 }));
      windowListeners.pointerup[0](event({ pointerId: 4, pointerType: 'mouse', button: 2, buttons: 0 }));
      windowListeners.mouseup[0](event({ button: 2, buttons: 0 }));
      expect(events).toEqual(['down', 'up', 'click']);
    } finally {
      restore();
    }
  });

  it('recognizes an enabled primary double click while preserving ordinary and touch clicks', () => {
    const { canvasListeners, windowListeners, button, builtins, events, restore } = createHarness(true);
    try {
      const { MouseEvent } = builtins;
      const gesture = (timeStamp, pointerType = 'mouse', clientX = 5) => {
        canvasListeners.pointerdown[0](event({ pointerId: 4, pointerType, timeStamp, clientX }));
        windowListeners.pointerup[0](event({ pointerId: 4, pointerType, timeStamp: timeStamp + 10, clientX, buttons: 0 }));
      };
      expect(button.doubleClickEnabled).toBe(false);
      button.addEventListener(MouseEvent.DOUBLE_CLICK, () => events.push('double'));
      gesture(100);
      gesture(200);
      button.doubleClickEnabled = true;
      gesture(700);
      gesture(810);
      gesture(1000, 'touch');
      gesture(1110, 'touch');
      gesture(1500);
      gesture(1600, 'mouse', 15);
      expect(events).toEqual([
        'down', 'up', 'click', 'down', 'up', 'click',
        'down', 'up', 'click', 'down', 'up', 'double',
        'down', 'up', 'click', 'down', 'up', 'click',
        'down', 'up', 'click', 'down', 'up', 'click',
      ]);
    } finally {
      restore();
    }
  });

  it('bubbles vertical wheel deltas from the hit button and targets Stage over empty space', () => {
    const { canvasListeners, stage, button, builtins, restore } = createHarness(true);
    try {
      button.x = 2;
      const wheel = [];
      stage.addEventListener(builtins.MouseEvent.MOUSE_WHEEL, (e) => {
        wheel.push([e.target === button ? 'button' : e.target === stage ? 'stage' : 'other',
          e.stageX, e.localX, e.delta, e.cancelable]);
      });
      canvasListeners.wheel[0](event({ buttons: 0, deltaMode: 1, deltaY: -3 }));
      canvasListeners.wheel[0](event({ buttons: 0, deltaMode: 0, deltaY: 80 }));
      canvasListeners.wheel[0](event({ buttons: 0, deltaMode: 0, deltaY: 0, deltaX: 30 }));
      canvasListeners.wheel[0](event({ buttons: 0, deltaMode: 1, deltaY: 3, clientX: 40 }));
      canvasListeners.wheel[0](event({ buttons: 0, deltaMode: 1, deltaY: 3, clientX: 100 }));
      expect(wheel).toEqual([
        ['button', 5, 3, 3, false],
        ['button', 5, 3, -2, false],
        ['stage', 40, 40, -3, false],
      ]);
    } finally {
      restore();
    }
  });

  it('dispatches mouseWheelHorizontal for browser deltaX with the same hit target as vertical wheel', () => {
    const { canvasListeners, stage, button, builtins, restore } = createHarness(true);
    try {
      button.x = 2;
      const horizontal = [];
      const vertical = [];
      stage.addEventListener(builtins.MouseEvent.MOUSE_WHEEL_HORIZONTAL, (e) => {
        horizontal.push([e.target === button ? 'button' : e.target === stage ? 'stage' : 'other',
          e.type, e.stageX, e.localX, e.delta, e.bubbles]);
      });
      stage.addEventListener(builtins.MouseEvent.MOUSE_WHEEL, (e) => {
        vertical.push([e.type, e.delta]);
      });
      canvasListeners.wheel[0](event({ buttons: 0, deltaMode: 1, deltaY: 0, deltaX: -2 }));
      canvasListeners.wheel[0](event({ buttons: 0, deltaMode: 0, deltaY: 0, deltaX: 80 }));
      canvasListeners.wheel[0](event({ buttons: 0, deltaMode: 1, deltaY: -1, deltaX: 3, clientX: 40 }));
      expect(horizontal).toEqual([
        ['button', 'mouseWheelHorizontal', 5, 3, 2, true],
        ['button', 'mouseWheelHorizontal', 5, 3, -2, true],
        ['stage', 'mouseWheelHorizontal', 40, 40, -3, true],
      ]);
      expect(vertical).toEqual([['mouseWheel', 1]]);
    } finally {
      restore();
    }
  });

  it('routes wheel input through the authored pointer pick in display order', () => {
    const { canvas, canvasListeners, stage, button, runtime, builtins, restore } = createHarness(true);
    try {
      const { MouseEvent, MovieClip } = builtins;
      const authored = stage.addChild(new MovieClip());
      Object.assign(authored, { x: 4, y: 8 });
      authored.name = 'authored';
      button.name = 'programmatic';
      runtime.setCanvasAuthoredTarget(target => target === authored);
      runtime.setCanvasAuthoredTouchPick((x, y, touch) => !touch && x < 30 ? { target: authored } : null);
      const hits = [];
      const record = e => hits.push([e.target.name, e.currentTarget === stage ? 'stage' : e.currentTarget.name,
        e.localX, e.localY, e.delta]);
      authored.addEventListener(MouseEvent.MOUSE_WHEEL, record);
      stage.addEventListener(MouseEvent.MOUSE_WHEEL, record);
      const wheel = x => canvasListeners.wheel[0](event({ clientX: x, clientY: 10, deltaMode: 1, deltaY: 2 }));
      wheel(8);
      runtime.setCanvasTimelineOrder((x, y, touch, target) => target === button);
      wheel(8);
      canvas._swoofAvm1Pointer = true;
      const avm1Wheel = vi.fn();
      canvas._swoofAvm1Wheel = avm1Wheel;
      wheel(40);

      expect(hits).toEqual([
        ['programmatic', 'stage', 8, 10, -2],
        ['authored', 'authored', 4, 2, -2],
        ['authored', 'stage', 4, 2, -2],
      ]);
      expect(avm1Wheel).toHaveBeenCalledWith(expect.objectContaining({ clientX: 40 }), -2);
    } finally {
      restore();
    }
  });

  it('clears held input on lost capture and ignores unrelated pointers and buttons', () => {
    const { canvasListeners, windowListeners, events, restore } = createHarness(true);
    try {
      canvasListeners.pointerdown[0](event({ pointerId: 3 }));
      canvasListeners.pointerdown[0](event({ pointerId: 4, isPrimary: false }));
      windowListeners.pointerup[0](event({ pointerId: 4, buttons: 0 }));
      windowListeners.pointerup[0](event({ pointerId: 3, button: 2 }));
      expect(events).toEqual(['down']);

      canvasListeners.lostpointercapture[0]({ pointerId: 3 });
      windowListeners.pointerup[0](event({ pointerId: 3, buttons: 0 }));
      expect(events).toEqual(['down', 'up', 'up']);

      canvasListeners.pointerdown[0](event({ pointerId: 5 }));
      for (const blur of windowListeners.blur) blur();
      expect(events).toEqual(['down', 'up', 'up', 'down', 'up']);
    } finally {
      restore();
    }
  });

  it('sends releaseOutside to the pressed button and mouseUp to the button under the pointer', () => {
    const { canvasListeners, windowListeners, events, button, stage, builtins, restore } = createHarness(false);
    try {
      const { MouseEvent, SimpleButton } = builtins;
      const other = new SimpleButton();
      other.x = 20;
      other.width = other.height = 20;
      stage.addChild(other);
      button.addEventListener(MouseEvent.RELEASE_OUTSIDE, () => events.push('outside'));
      other.addEventListener(MouseEvent.MOUSE_UP, () => events.push('other up'));
      canvasListeners.mousedown[0](event());
      windowListeners.mouseup[0](event({ clientX: 25, buttons: 0 }));
      expect(events).toEqual(['down', 'other up', 'outside']);
    } finally {
      restore();
    }
  });

  it('supplies mouse and roll transition data to both neighboring buttons', () => {
    const { canvasListeners, stage, button, builtins, restore } = createHarness(false);
    try {
      const { MouseEvent, SimpleButton, Sprite } = builtins;
      const parent = new Sprite();
      stage.addChild(parent);
      stage.removeChild(button);
      parent.addChild(button);
      const other = new SimpleButton();
      other.x = 20;
      other.width = other.height = 20;
      parent.addChild(other);
      const received = [];
      const record = (e) => received.push(e.clone());
      button.addEventListener(MouseEvent.MOUSE_OUT, record);
      other.addEventListener(MouseEvent.ROLL_OVER, record);
      const parentRolls = [];
      parent.addEventListener(MouseEvent.ROLL_OVER, (e) => parentRolls.push(e.target));
      parent.addEventListener(MouseEvent.ROLL_OUT, (e) => parentRolls.push(e.target));
      stage.addEventListener(MouseEvent.ROLL_OVER, record);
      canvasListeners.mousemove[0](event({ buttons: 0 }));
      canvasListeners.mousemove[0](event({ clientX: 25, buttons: 0, ctrlKey: true, shiftKey: true }));
      expect(parentRolls).toEqual([parent]);
      expect(received).toMatchObject([
        { type: MouseEvent.MOUSE_OUT, relatedObject: other, localX: 25, stageX: 25, buttonDown: false, ctrlKey: true, shiftKey: true, bubbles: true },
        { type: MouseEvent.ROLL_OVER, relatedObject: button, localX: 5, stageX: 25, buttonDown: false, ctrlKey: true, shiftKey: true, bubbles: false },
      ]);
      canvasListeners.mouseleave[0](event({ clientX: 100, buttons: 0 }));
      expect(parentRolls).toEqual([parent, parent]);
    } finally {
      restore();
    }
  });

  it('sends nested roll-over from the outside in and roll-out from the inside out', () => {
    const { canvasListeners, stage, button, builtins, restore } = createHarness(false);
    try {
      const { MouseEvent, Sprite } = builtins;
      const parent = new Sprite();
      stage.addChild(parent);
      stage.removeChild(button);
      parent.addChild(button);
      const order = [];
      parent.addEventListener(MouseEvent.ROLL_OVER, () => order.push('parent-over'));
      parent.addEventListener(MouseEvent.ROLL_OUT, () => order.push('parent-out'));
      button.addEventListener(MouseEvent.ROLL_OVER, () => order.push('child-over'));
      button.addEventListener(MouseEvent.ROLL_OUT, () => order.push('child-out'));
      canvasListeners.mousemove[0](event({ buttons: 0 }));
      expect(order).toEqual(['parent-over', 'child-over']);
      canvasListeners.mouseleave[0](event({ clientX: 100, buttons: 0 }));
      expect(order).toEqual(['parent-over', 'child-over', 'child-out', 'parent-out']);
    } finally {
      restore();
    }
  });

  it('sends nested touch roll-over from the outside in and roll-out from the inside out', () => {
    const harness = createHarness(true);
    try {
      const { canvasListeners, windowListeners, stage, button, builtins } = harness;
      const { Multitouch, Sprite } = builtins;
      Multitouch.inputMode = 'touchPoint';
      Multitouch.mapTouchToMouse = false;
      const parent = stage.addChild(new Sprite());
      stage.removeChild(button);
      parent.addChild(button);
      parent.name = 'parent';
      button.name = 'child';
      const order = [];
      const record = e => order.push(`${e.currentTarget.name}:${e.type}:${e.bubbles}`);
      for (const type of ['touchRollOver', 'touchRollOut', 'touchOver', 'touchOut']) {
        parent.addEventListener(type, record);
        button.addEventListener(type, record);
      }
      function contact(type, x) {
        const handlers = type === 'pointerup' || type === 'pointercancel' ? windowListeners : canvasListeners;
        handlers[type][0](event({ pointerType: 'touch', pointerId: 1, clientX: x, clientY: 5 }));
      }
      contact('pointerdown', 5);
      expect(order).toEqual([
        'parent:touchRollOver:false', 'child:touchRollOver:false',
        'child:touchOver:true', 'parent:touchOver:true',
      ]);
      contact('pointerup', 80);
      expect(order.slice(4)).toEqual([
        'child:touchOut:true', 'parent:touchOut:true',
        'child:touchRollOut:false', 'parent:touchRollOut:false',
      ]);
    } finally {
      harness.restore();
    }
  });

  it('picks a programmatic control through Shape and linked skins under layout scale overrides', () => {
    const harness = createHarness(true);
    try {
      const { canvasListeners, windowListeners, stage, button, builtins, runtime } = harness;
      stage.removeChild(button);
      const { Sprite, Shape, MouseEvent } = builtins;
      class LayoutControl extends Sprite {
        get scaleX() { return this.layoutScaleX ?? 1; }
        set scaleX(value) { this.layoutScaleX = value; }
        get scaleY() { return this.layoutScaleY ?? 1; }
        set scaleY(value) { this.layoutScaleY = value; }
      }
      const control = stage.addChild(new LayoutControl());
      control.x = 10;
      control.y = 4;
      control.scaleX = 3;
      control.scaleY = 2;
      const skin = control.addChild(new Shape());
      skin.graphics.beginFill(0xff0000);
      skin.graphics.drawRect(0, 0, 16, 10);
      skin.graphics.endFill();
      skin.x = 2;
      skin.y = 1;
      const events = [];
      control.addEventListener(MouseEvent.CLICK, e => events.push(e.target));
      function click(x, y) {
        canvasListeners.pointerdown[0](event({
          clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1,
        }));
        windowListeners.pointerup[0](event({
          clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0,
        }));
      }
      click(14, 7);
      expect(events).toEqual([control]);
      events.length = 0;
      click(40, 7);
      expect(events).toEqual([]);

      control.removeChild(skin);
      const linked = control.addChild(new Sprite());
      linked.mouseEnabled = false;
      linked.x = 20;
      linked.y = 0;
      linked.graphics.beginFill(0x00ff00);
      linked.graphics.drawRect(0, 0, 8, 8);
      linked.graphics.endFill();
      click(32, 6);
      expect(events).toEqual([control]);
      events.length = 0;
      click(14, 7);
      expect(events).toEqual([]);

      linked.mouseEnabled = true;
      linked._swoofStandaloneArtworkId = 'skin';
      const { Point } = builtins;
      runtime.registerAuthoredMaskSource(linked, {
        hitArtwork(clip, x, y) {
          const local = clip.globalToLocal(new Point(x, y));
          return local.x >= 0 && local.y >= 0 && local.x < 8 && local.y < 8;
        },
      });
      // mouseEnabled skins still route to the control through the linked-artwork helper.
      linked.mouseEnabled = false;
      click(32, 6);
      expect(events).toEqual([control]);
    } finally {
      harness.restore();
    }
  });

  it('clears mouse focus on blank or non-tabbable hits with cancelable attempts', () => {
    const { canvasListeners, windowListeners, stage, button, builtins, restore } = createHarness(false);
    try {
      const { FocusEvent, SimpleButton } = builtins;
      const plain = new SimpleButton();
      plain.tabEnabled = false;
      plain.x = 30;
      plain.width = plain.height = 20;
      stage.addChild(plain);
      const attempts = [], losses = [];
      let cancel = true;
      stage.addEventListener(FocusEvent.MOUSE_FOCUS_CHANGE, e => {
        attempts.push([e.target, e.relatedObject, e.cancelable]);
        if (cancel) e.preventDefault();
      });
      button.addEventListener(FocusEvent.FOCUS_OUT, e => losses.push(e.relatedObject));
      function click(x) {
        canvasListeners.mousedown[0](event({ clientX: x }));
        windowListeners.mouseup[0](event({ clientX: x, buttons: 0 }));
      }

      stage.focus = button;
      click(80);
      expect(attempts.splice(0)).toEqual([[button, null, true]]);
      expect(stage.focus).toBe(button);
      click(35);
      expect(attempts.splice(0)).toEqual([[button, plain, true]]);
      expect(stage.focus).toBe(button);
      expect(losses).toEqual([]);

      cancel = false;
      click(35);
      expect(attempts.splice(0)).toEqual([[button, plain, true]]);
      expect(losses).toEqual([null]);
      expect(stage.focus).toBeNull();
      click(35);
      expect(attempts.splice(0)).toEqual([[stage, plain, true]]);
      expect(stage.focus).toBeNull();

      stage.focus = plain;
      click(80);
      expect(attempts).toEqual([]);
      expect(stage.focus).toBe(plain);
      stage.focus = stage;
      click(80);
      expect(attempts).toEqual([]);
      expect(stage.focus).toBe(stage);

      stage.focus = button;
      click(5);
      expect(attempts).toEqual([]);
      click(80);
      expect(attempts).toEqual([[button, null, true]]);
      expect(stage.focus).toBeNull();
    } finally {
      restore();
    }
  });

  it('allows cancellation of button focus and reports a noncancelable click', () => {
    const { canvasListeners, windowListeners, stage, button, builtins, restore } = createHarness(false);
    try {
      const { FocusEvent, MouseEvent } = builtins;
      const focusChanges = [], clicks = [];
      stage.addEventListener(FocusEvent.MOUSE_FOCUS_CHANGE, (e) => {
        focusChanges.push(e.relatedObject);
        e.preventDefault();
      });
      button.addEventListener(MouseEvent.CLICK, (e) => {
        e.preventDefault();
        clicks.push(e);
      });
      canvasListeners.mousedown[0](event());
      windowListeners.mouseup[0](event({ buttons: 0 }));
      expect(stage.focus).toBeNull();
      expect(focusChanges).toEqual([button]);
      expect(clicks).toMatchObject([{ cancelable: false, defaultPrevented: false }]);
    } finally {
      restore();
    }
  });
});
