import { describe, expect, it } from 'vitest';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { dispatchAvm1ClipKeyEvent } from '../transpiler/avm1/avm1-transpiler.js';

describe('AVM1 clip keyboard events', () => {
  it('delivers keyDown and keyUp once per clip and keyPress only for its configured code', () => {
    const calls = [];
    const root = { onKeyDown() { calls.push(['root-down', this]); } };
    const child = {
      onKeyDown() { calls.push(['child-down', this]); },
      onKeyUp() { calls.push(['child-up', this]); },
      _swoofKeyPressHandlers: {
        '65:0:0'() { calls.push(['press-a', this]); },
        '65:0:1'() { calls.push(['press-a-2', this]); },
      },
    };
    root.child = child;
    const clips = { 1: child };

    expect(dispatchAvm1ClipKeyEvent(root, clips, 'onKeyDown', 66)).toBe(2);
    expect(dispatchAvm1ClipKeyEvent(root, clips, 'onKeyDown', 65)).toBe(4);
    expect(dispatchAvm1ClipKeyEvent(root, clips, 'onKeyUp', 65)).toBe(1);
    expect(calls.map(([name]) => name)).toEqual([
      'root-down', 'child-down', 'root-down', 'child-down', 'press-a', 'press-a-2', 'child-up',
    ]);
    expect(calls.every(([_, receiver]) => receiver === root || receiver === child)).toBe(true);
  });

  it('binds CLIP actions onKeyPress to the decoded key code', () => {
    const compiled = transpileActionScript([{
      type: 'PlaceObject2',
      name: 'keyboardClip',
      characterId: 7,
      clipActions: [{ eventFlags: 0x20000, keyCode: 65, bytecode: Uint8Array.of(0x07, 0x00) }],
    }], new DiagnosticsCollector());

    const window = new EventTarget(), canvas = new EventTarget();
    const document = { activeElement: canvas, getElementById: id => id === 'stage' ? canvas : null };
    const clip = new Function('window', 'document', `var FRAME_SCRIPTS = [];\n${compiled.fullJs}\nFRAME_SCRIPTS[0][0].call(root);\nreturn root.keyboardClip;`)(window, document);
    const calls = [];
    clip.stop = function () { calls.push(['press', this]); };
    clip.onKeyUp = function () { calls.push(['up', this]); };
    const send = (type, key) => window.dispatchEvent(Object.assign(new Event(type), { key, keyCode: key.charCodeAt(0) }));
    send('keydown', 'B');
    expect(calls).toEqual([]);
    send('keydown', 'A');
    send('keyup', 'A');
    expect(calls.map(([event]) => event)).toEqual(['press', 'up']);
    expect(calls.every(([, receiver]) => receiver === clip)).toBe(true);
  });
});
