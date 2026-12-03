import { describe, it, expect } from 'vitest';
import { runInNewContext } from 'node:vm';
import * as acorn from 'acorn';
import { AVM1_RUNTIME_STUB } from '../transpiler/avm1/avm1-transpiler.js';
import { buildDisplayList, buildFramesFromTags } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function setClicked(name, opcode = 0x1d) {
  const text = new TextEncoder().encode(name);
  return [
    0x96, text.length + 2, 0x00, 0x00, ...text, 0x00,
    0x96, 0x05, 0x00, 0x07, 0x01, 0x00, 0x00, 0x00, // 1
    opcode, 0x00,
  ];
}

function makeButton2(conditionBits, { trackAsMenu = false, name = 'clicked', opcode } = {}) {
  const bytecode = setClicked(name, opcode);
  const record = [
    2 + 2 + bytecode.length + 1,
    0,
    (conditionBits >> 8) & 0xff,
    conditionBits & 0xff,
    ...bytecode,
    0,
  ];
  const data = [7, 0, trackAsMenu ? 1 : 0, 0, 0, 0x0f, 8, 0, 1, 0, 0, 0, 0];
  const offset = data.length - 3;
  data[3] = offset & 0xff;
  data[4] = offset >> 8;
  data.push(...record);
  return Uint8Array.from(data);
}

function makeButton1() {
  const data = [7, 0, 0x09, 8, 0, 1, 0, 0, 0]; // hit+up record, identity matrix, CharacterEndFlag
  return Uint8Array.from([...data, ...setClicked('clicked')]);
}

function buttonTrackingMovie(nextFrames = []) {
  const transitions = [
    'idleToOverUp', 'overUpToIdle', 'overUpToOverDown', 'overDownToOverUp',
    'overDownToOutDown', 'outDownToOverDown', 'outDownToIdle', 'idleToOverDown', 'overDownToIdle',
  ];
  const button = (name, trackAsMenu) => ({
    type: 'button', trackAsMenu, buttonHitStates: [{ characterId: 1 }],
    actions: transitions.map(transition => ({ conditions: { [transition]: true }, script: `events.push('${name}:${transition}');` })),
  });
  const places = ['push', 'menuA', 'menuB'].map((name, index) => ({
    name, depth: index + 1, characterId: index + 2,
    matrix: { a: 1, b: 0, c: 0, d: 1, tx: index * 400, ty: 0 },
  }));
  const pushButton = button('push', false);
  for (const [keyPress, name] of [[112, 'p'], [80, 'P'], [6, 'Delete'], [127, 'DEL']]) {
    pushButton.actions.push({ conditions: { keyPress }, script: `events.push('push:${name}');` });
  }
  const engine = generateTimelineEngine({
    frames: [{ places }, ...nextFrames], characters: {
      1: { type: 'shape', draws: [{ fill: { type: 'solid', color: '#fff' }, path: [['M', 0, 0], ['L', 10, 0], ['L', 10, 10], ['Z']] }] },
      2: pushButton, 3: button('menuA', true), 4: button('menuB', true),
    },
  }, { frameCount: 1 });
  const events = [], handlers = {}, windowHandlers = {};
  const canvas = {
    style: {}, width: 100, height: 100, setPointerCapture() {},
    getBoundingClientRect: () => ({ width: 100, height: 100, left: 0, top: 0 }),
    addEventListener(type, handler) { handlers[type] = handler; },
  };
  const ctx = { canvas, save() {}, restore() {}, fillRect() {}, setTransform() {} };
  const sandbox = { ctx, events, loaded: {}, BACKGROUND: '#000', STAGE_WIDTH: 100, STAGE_HEIGHT: 100, FRAME_RATE: 24,
    document: { getElementById: id => id === 'stage' ? canvas : null, createElement: () => ({ getContext: () => null }) },
    requestAnimationFrame: () => 1, addEventListener(type, handler) { (windowHandlers[type] ||= []).push(handler); } };
  sandbox.window = sandbox;
  const { root, timeline, visualState, stateCounts } = runInNewContext(`
    ${AVM1_RUNTIME_STUB}
    ${engine}
    window.__swoof = { root };
    timeline.enter();
    ({
      root, timeline,
      visualState(name) {
        const item = _overlayItems.find(entry => entry.name === name);
        return item && (_buttonPointerStates[itemButtonKey(item)] || 'up');
      },
      stateCounts() {
        return [Object.keys(_buttonPointerStates).length, Object.keys(_buttonInputStates).length];
      }
    });
  `, sandbox);
  for (const { name } of places) {
    for (const event of ['RollOver', 'RollOut', 'Press', 'DragOut', 'DragOver', 'Release', 'ReleaseOutside']) {
      root[name]['on' + event] = () => events.push(`${name}:${event}`);
    }
  }
  const pointer = (type, x, buttons) => handlers[type]({ target: canvas, pointerId: 1, button: 0, buttons, clientX: x, clientY: 2 });
  const keyDown = (key, keyCode) => windowHandlers.keydown.forEach(handler => handler({ key, keyCode }));
  return { events, pointer, keyDown, root, timeline, visualState, stateCounts };
}

describe('DefineButton2 actions', () => {
  it('runs authored actions on the owning timeline and resolves the owner’s siblings', () => {
    const characters = { 7: { type: 'button', actions: [
      { conditions: { idleToOverDown: true }, script: 'this.logo.play(); this.but.visible = false;' },
    ] } };
    const engine = generateTimelineEngine({ frames: [], characters }, { frameCount: 1 });
    const root = { but: {} };
    const transition = new Function('root', `${engine}\nreturn fireButtonTransition;`)(root);
    const owner = { logo: { play() { this.playing = true; } }, but: { visible: true } };
    owner.but.parent = owner;
    transition({ characterId: 7, stateKey: 'nested', name: 'but', clip: owner.but },
      { name: 'idleToOverDown', from: 'idle', to: 'overDown' });
    expect(owner.logo.playing).toBe(true);
    expect(owner.but.visible).toBe(false);
    expect(root.but).toEqual({});
  });

  it('carries decoded transition/key actions through CharacterInfo into executable timeline handlers', () => {
    const rawData = makeButton2(0x0100 | (65 << 1), { trackAsMenu: true });
    const button = { type: 'Button', characterId: 7, version: 2, rawData };
    const symbols = new SymbolTable();
    symbols.set(7, button);
    const diagnostics = new DiagnosticsCollector();

    const displayList = buildDisplayList([], symbols, diagnostics);
    const info = displayList.characters['7'];
    expect(info.trackAsMenu).toBe(true);
    expect(info.actions).toHaveLength(1);
    expect(info.actions[0].conditions).toMatchObject({ idleToOverUp: true, keyPress: 65 });
    expect(info.actions[0].script).toContain('this.clicked = 1;');

    const timeline = generateTimelineEngine(displayList, {
      frameRate: 30, frameCount: 1, stageW: 100, stageH: 100, backgroundColor: '#000000',
    });
    expect(() => acorn.parse(timeline, { ecmaVersion: 2020 })).not.toThrow();
    expect(timeline).toContain('var BUTTON_ACTIONS =');
    expect(timeline).toContain('run:function()');
    expect(timeline).toContain('fireButtonTransition');
    expect(timeline).toContain('outDownToOverDown');
    expect(timeline).toContain('overDownToOverUp');
    expect(timeline).toContain('keydown');

    const as = transpileActionScript([button], diagnostics);
    expect(as.needsSwflib).toBe(true);
    expect(as.fullJs).toContain('function runClipScript');
  });

  it('shares the first identifier spelling between a legacy button and frame script in tag order', () => {
    const button = { type: 'Button', characterId: 7, version: 2, rawData: makeButton2(0x0100, { name: 'Clicked' }) };
    const frame = { type: 'DoAction', bytecode: Uint8Array.from(setClicked('cliCKed')) };
    const symbols = new SymbolTable();
    symbols.set(7, button);

    for (const swfVersion of [6, 7]) {
      for (const tags of [[button, frame], [frame, button]]) {
        const diagnostics = new DiagnosticsCollector();
        const compiled = transpileActionScript(tags, diagnostics, { swfVersion });
        const { characters } = buildDisplayList(tags, symbols, diagnostics, {
          swfVersion, legacyButtonScripts: compiled.legacyButtonScripts,
        });
        const first = tags[0] === button ? 'Clicked' : 'cliCKed';
        expect(characters[7].actions[0].script).toContain(`this.${swfVersion === 6 ? first : 'Clicked'} = 1;`);
        expect(compiled.fullJs).toContain(`this.${swfVersion === 6 ? first : 'cliCKed'} = 1;`);
      }
    }
  });

  it('decodes the SWF special key table for timeline dispatch', () => {
    const timeline = generateTimelineEngine({ frames: [], characters: {} }, {
      frameRate: 30, frameCount: 1, stageW: 100, stageH: 100, backgroundColor: '#000000',
    });
    expect(timeline).toContain('ArrowLeft: 1');
    expect(timeline).toContain('ArrowDown: 15');
    expect(timeline).toContain('PageDown: 17');
    expect(timeline).toContain('Escape: 19');
  });

  it.each([false, true])('persists authored button declarations on the owner with precompiled actions %s', precompiled => {
    const rawData = makeButton2(0x0800, { name: 'selected', opcode: 0x3c });
    const button = { type: 'Button', characterId: 7, version: 2, rawData };
    const symbols = new SymbolTable();
    symbols.set(7, button);
    const diagnostics = new DiagnosticsCollector();
    const options = { swfVersion: 6 };
    const legacyButtonScripts = precompiled ? transpileActionScript([button], diagnostics, options).legacyButtonScripts : undefined;
    const displayList = buildDisplayList([button], symbols, diagnostics, { ...options, legacyButtonScripts });
    const engine = generateTimelineEngine(displayList, { frameCount: 1 });
    const transition = new Function(`${AVM1_RUNTIME_STUB}\n${engine}\nreturn fireButtonTransition;`)();
    const owner = {}, clip = { parent: owner };
    transition({ characterId: 7, stateKey: 'owned', owner, clip }, { name: 'overDownToOverUp', to: 'overUp' });
    expect(owner.selected).toBe(1);
    expect(clip.selected).toBeUndefined();
  });

  it('traps composed ASCII and SWF special keys without matching unsupported named keys', () => {
    const { events, keyDown } = buttonTrackingMovie();
    keyDown('F1', 112);
    keyDown(String.fromCharCode(127), 46);
    expect(events).toEqual([]);

    keyDown('p', 80);
    keyDown('P', 80);
    keyDown('Delete', 46);
    expect(events).toEqual(['push:p', 'push:P', 'push:Delete']);
  });

  it('skips disabled AVM1 button actions and clears a press disabled before release', () => {
    const { events, pointer, keyDown, root, timeline, visualState } = buttonTrackingMovie();
    pointer('pointerdown', 5, 1);
    events.length = 0;
    root.push.enabled = false;

    pointer('pointerup', 5, 0);
    pointer('pointerdown', 5, 1);
    pointer('pointerup', 5, 0);
    keyDown('p', 80);
    expect(timeline.hasAvm1ButtonKeyPress(112)).toBe(false);
    expect(timeline.activateAvm1FocusedButton(root.push)).toBe(false);
    expect(events).toEqual([]);
    expect(visualState('push')).toBe('up');

    root.push.enabled = true;
    pointer('pointerdown', 5, 1);
    pointer('pointerup', 5, 0);
    keyDown('p', 80);
    expect(events).toEqual([
      'push:RollOver', 'push:idleToOverUp', 'push:Press', 'push:overUpToOverDown',
      'push:Release', 'push:overDownToOverUp', 'push:p',
    ]);
  });

  it('keeps push-button capture over neighbors and delivers drag callbacks when leaving and reentering', () => {
    const { events, pointer } = buttonTrackingMovie();
    pointer('pointermove', 5, 0);
    pointer('pointerdown', 5, 1);
    pointer('pointermove', 25, 1);
    pointer('pointermove', 5, 1);
    pointer('pointerup', 5, 0);
    expect(events).toEqual([
      'push:RollOver', 'push:idleToOverUp', 'push:Press', 'push:overUpToOverDown',
      'push:DragOut', 'push:overDownToOutDown', 'push:DragOver', 'push:outDownToOverDown',
      'push:Release', 'push:overDownToOverUp',
    ]);
  });

  it('applies live AVM1 menu tracking changes during a held press', () => {
    const { events, pointer, root } = buttonTrackingMovie();
    pointer('pointerdown', 5, 1);
    events.length = 0;
    root.push.trackAsMenu = true;
    root.menuA.trackAsMenu = false;
    pointer('pointermove', 25, 1);
    expect(events).toEqual(['push:DragOut', 'push:overDownToIdle']);

    root.menuA.trackAsMenu = true;
    pointer('pointermove', 25, 1);
    pointer('pointerup', 25, 0);
    expect(events).toEqual([
      'push:DragOut', 'push:overDownToIdle',
      'menuA:DragOver', 'menuA:idleToOverDown', 'menuA:Release', 'menuA:overDownToOverUp',
    ]);
  });

  it('keeps a renamed button captured and gives a same-symbol replacement fresh state', () => {
    const { events, pointer, root, timeline, visualState, stateCounts } = buttonTrackingMovie(buildFramesFromTags([
      { type: 'PlaceObject2', depth: 1, move: true, name: 'renamed' },
      { type: 'ShowFrame' },
      { type: 'PlaceObject2', depth: 1, move: true, characterId: 2, name: 'renamed' },
      { type: 'ShowFrame' },
    ]));
    const button = root.push;
    pointer('pointerdown', 5, 1);
    timeline.gotoAndStop(2);
    expect(root.renamed).toBe(button);
    expect(visualState('renamed')).toBe('down');
    pointer('pointerup', 5, 0);
    expect(events).toEqual([
      'push:RollOver', 'push:idleToOverUp', 'push:Press', 'push:overUpToOverDown',
      'push:Release', 'push:overDownToOverUp',
    ]);

    pointer('pointerdown', 5, 1);
    timeline.gotoAndStop(3);
    expect(root.renamed).not.toBe(button);
    root.renamed.onRelease = () => events.push('replacement:Release');
    expect(visualState('renamed')).toBe('up');
    events.length = 0;
    pointer('pointerup', 5, 0);
    expect(events).not.toContain('push:overDownToOverUp');
    expect(events).not.toContain('replacement:Release');
    events.length = 0;
    pointer('pointerdown', 5, 1);
    pointer('pointerup', 5, 0);
    expect(events).toEqual(['push:overUpToOverDown', 'replacement:Release', 'push:overDownToOverUp']);
    expect(stateCounts()).toEqual([1, 1]);
  });

  it('presses the first menu on pointerdown and releases the menu under the held pointer', () => {
    const { events, pointer } = buttonTrackingMovie();
    pointer('pointerdown', 25, 1);
    pointer('pointermove', 45, 1);
    pointer('pointerup', 45, 0);
    expect(events).toEqual([
      'menuA:RollOver', 'menuA:idleToOverUp', 'menuA:Press', 'menuA:overUpToOverDown',
      'menuA:DragOut', 'menuA:overDownToIdle', 'menuB:DragOver', 'menuB:idleToOverDown',
      'menuB:Release', 'menuB:overDownToOverUp',
    ]);
  });

  it('limits outside release to push buttons and clears a cancelled menu press', () => {
    const { events, pointer } = buttonTrackingMovie();
    pointer('pointerdown', 5, 1);
    pointer('pointerup', 70, 0);
    expect(events.splice(-4)).toEqual(['push:DragOut', 'push:overDownToOutDown', 'push:ReleaseOutside', 'push:outDownToIdle']);

    pointer('pointerdown', 25, 1);
    pointer('pointerup', 70, 0);
    expect(events.slice(-2)).toEqual(['menuA:DragOut', 'menuA:overDownToIdle']);
    expect(events).not.toContain('menuA:ReleaseOutside');

    pointer('pointerdown', 70, 1);
    pointer('pointermove', 45, 1);
    expect(events.splice(-2)).toEqual(['menuB:DragOver', 'menuB:idleToOverDown']);
    events.length = 0;
    pointer('pointercancel', 45, 0);
    expect(events).toEqual([]);
    pointer('pointerdown', 45, 1);
    pointer('pointerup', 45, 0);
    expect(events).toEqual([
      'menuB:RollOver', 'menuB:idleToOverUp', 'menuB:Press', 'menuB:overUpToOverDown',
      'menuB:Release', 'menuB:overDownToOverUp',
    ]);
  });
});

describe('DefineButton v1 actions', () => {
  it('runs its legacy action list on the normal release-over transition', () => {
    const button = { type: 'Button', characterId: 7, version: 1, rawData: makeButton1() };
    const symbols = new SymbolTable();
    symbols.set(7, button);
    const diagnostics = new DiagnosticsCollector();
    const displayList = buildDisplayList([], symbols, diagnostics);

    expect(displayList.characters['7'].actions).toHaveLength(1);
    expect(displayList.characters['7'].actions[0].conditions).toEqual({ overDownToOverUp: true });
    expect(displayList.characters['7'].actions[0].script).toContain('this.clicked = 1;');

    const timeline = generateTimelineEngine(displayList, {
      frameRate: 30, frameCount: 1, stageW: 100, stageH: 100, backgroundColor: '#000000',
    });
    expect(() => acorn.parse(timeline, { ecmaVersion: 2020 })).not.toThrow();
    expect(timeline).toContain('overDownToOverUp');
    expect(timeline).toContain('run:function()');

    const root = {};
    const transition = new Function('root', `${timeline}\nreturn fireButtonTransition;`)(root);
    const item = { characterId: 7, stateKey: 'button' };
    transition(item, { name: 'idleToOverUp', from: 'idle', to: 'overUp' });
    transition(item, { name: 'overUpToOverDown', from: 'overUp', to: 'overDown' });
    expect(root.clicked).toBeUndefined();
    transition(item, { name: 'overDownToOverUp', from: 'overDown', to: 'overUp' });
    expect(root.clicked).toBe(1);

    const as = transpileActionScript([button], diagnostics);
    expect(as.needsSwflib).toBe(true);
    expect(as.fullJs).toContain('function runClipScript');
  });
});
