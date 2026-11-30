import { afterEach, describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE, AVM1_RUNTIME_FACTORY_SOURCE } from '../runtime/index.js';
import { readFileSync } from 'node:fs';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine, timelineEngineFactorySource, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

const previousGlobals = {};
for (const key of ['document', 'window', 'ctx']) previousGlobals[key] = globalThis[key];
afterEach(() => {
  for (const key of Object.keys(previousGlobals)) {
    if (previousGlobals[key] === undefined) delete globalThis[key];
    else globalThis[key] = previousGlobals[key];
  }
  delete globalThis.__swoof_applyTextSelection;
});

function makeCanvas() {
  const canvas = { width: 320, height: 240, style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 240 }) };
  canvas.addEventListener = () => {};
  canvas.context = {
    canvas, globalAlpha: 1,
    setTransform() {}, clearRect() {}, fillRect() {}, fillText() {}, drawImage() {},
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, transform() {},
  };
  canvas.getContext = () => canvas.context;
  return canvas;
}

function makeElement(tagName) {
  const listeners = Object.create(null);
  return {
    tagName: tagName.toUpperCase(), value: '', style: {}, dataset: {}, isConnected: true,
    children: [], focusCount: 0, selection: null,
    selectionStart: 0, selectionEnd: 0, selectionDirection: 'none',
    appendChild(child) { this.children.push(child); child.parentNode = this; },
    remove() { this.isConnected = false; },
    focus() { this.focusCount++; },
    setSelectionRange(start, end, direction = 'none') {
      this.selection = [start, end];
      this.selectionStart = start;
      this.selectionEnd = end;
      this.selectionDirection = direction;
    },
    addEventListener(type, listener) { (listeners[type] || (listeners[type] = [])).push(listener); },
    dispatchEvent(event) {
      event.target = this;
      event.defaultPrevented = false;
      if (typeof event.preventDefault !== 'function') event.preventDefault = function () { this.defaultPrevented = true; };
      for (const listener of listeners[event.type] || []) listener.call(this, event);
      return !event.defaultPrevented;
    },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 240 }; },
  };
}

function mountEditableField({ multiline, initialText = 'abc', fieldText = 'abcdef', variableName = '', maxLength = 0, rootValues = {}, globals = {}, character }) {
  const stage = makeCanvas();
  const hud = makeElement('div');
  const created = [];
  globalThis.document = {
    activeElement: null,
    getElementById(id) { return id === 'stage' ? stage : id === 'stage-hud' ? hud : null; },
    createElement(tagName) {
      const element = tagName === 'canvas' ? makeCanvas() : makeElement(tagName);
      created.push(element);
      return element;
    },
  };
  globalThis.ctx = stage.context;
  const field = new Function(`${SWFLIB_SOURCE}\nreturn new __swoof_swflib.builtins.TextField();`)();
  field.name = 'entry';
  field.text = fieldText;
  const host = Object.assign({ entry: field }, rootValues);
  globalThis.window = { __swoof: { main: host, root: host } };
  const engine = generateTimelineEngine({
    frames: [{ places: [{ depth: 1, characterId: 1, name: 'entry' }] }],
    characters: {
      1: {
        type: 'text', editable: true, multiline, password: false, text: initialText,
        variableName, maxLength,
        bounds: { x: 0, y: 0, w: 100, h: 20 }, fontSize: 12,
        ...character,
      },
    },
  }, { stageW: 320, stageH: 240, frameRate: 24, frameCount: 1, backgroundColor: '#000' });
  const timeline = new Function('STAGE_WIDTH', 'STAGE_HEIGHT', 'FRAME_RATE', 'BACKGROUND', 'ctx', 'globals', `${engine}\nreturn timeline;`)(
    320, 240, 24, '#000', stage.context, globals);
  return { field, timeline, hud, created };
}

describe('TextField.setSelection native overlay binding', () => {
  it('uses the style and family of a linked non-outline font in the native input', () => {
    const symbols = new SymbolTable();
    symbols.set(2, { type: 'Font', characterId: 2, version: 2, name: 'Linked Device Face', flags: 3 });
    symbols.set(1, { type: 'EditText', characterId: 1, fontId: 2, fontHeight: 280, hasText: true, initialText: 'input' });
    const { characters } = buildDisplayList([], symbols);
    const { field, timeline, hud } = mountEditableField({ character: characters[1] });
    timeline.render();
    const input = hud.children.find(child => child.tagName === 'INPUT');
    expect(input).toMatchObject({
      value: 'input', style: { fontFamily: '"Linked Device Face", Arial, sans-serif', fontWeight: 'bold', fontStyle: 'italic' },
    });
    field.defaultTextFormat.bold = false;
    timeline.render();
    expect(input.style).toMatchObject({ fontWeight: 'normal', fontStyle: 'italic' });
  });

  it.each([
    ['input', false],
    ['textarea', true],
  ])('updates an editable %s selection only when requested', (tagName, multiline) => {
    const { field, timeline, hud } = mountEditableField({ multiline });
    timeline.render();
    const input = hud.children.find((child) => child.tagName === tagName.toUpperCase());
    expect(input).toBeDefined();
    expect(input.value).toBe('abc');
    expect(input._swoofTextField).toBe(field);
    expect(input.focusCount).toBe(0);
    expect(input.selection).toBeNull();

    field.setSelection(1, 2);
    expect(field.selectionBeginIndex).toBe(1);
    expect(field.selectionEndIndex).toBe(2);
    expect(input.focusCount).toBe(1);
    expect(input.selection).toEqual([1, 2]);

    timeline.render();
    expect(input.focusCount).toBe(1);
    expect(input.selection).toEqual([1, 2]);
  });

  it('clamps model indices to text and native ranges to the editable value', () => {
    const { field, timeline, hud } = mountEditableField({ multiline: false });
    field.setSelection(-10, 99);
    expect(field.selectionBeginIndex).toBe(0);
    expect(field.selectionEndIndex).toBe(6);
    timeline.render();
    const input = hud.children.find((child) => child.tagName === 'INPUT');
    expect(input.focusCount).toBe(1);
    expect(input.selection).toEqual([0, 3]);

    field.setSelection(5, 2);
    expect(field.selectionBeginIndex).toBe(2);
    expect(field.selectionEndIndex).toBe(5);
    expect(field.caretIndex).toBe(2);
    expect(input.selection).toEqual([2, 3]);
    expect(input.selectionDirection).toBe('backward');
    expect(input.focusCount).toBe(2);
  });

  it.each([['input', false], ['textarea', true]])('tracks native %s ranges and caret movement', (tagName, multiline) => {
    const { field, timeline, hud } = mountEditableField({ multiline, initialText: 'abcdef' });
    const selection = () => [field.selectionBeginIndex, field.selectionEndIndex, field.caretIndex];
    timeline.render();
    const input = hud.children.find((child) => child.tagName === tagName.toUpperCase());
    document.activeElement = input;
    input.setSelectionRange(1, 4, 'forward');
    input.dispatchEvent({ type: 'selectionchange' });
    expect(selection()).toEqual([1, 4, 4]);

    input.setSelectionRange(1, 4, 'backward');
    input.dispatchEvent({ type: 'select' });
    expect(selection()).toEqual([1, 4, 1]);
    timeline.render();
    expect(input.selectionDirection).toBe('backward');

    input.setSelectionRange(5, 5);
    input.dispatchEvent({ type: 'keyup' });
    expect(selection()).toEqual([5, 5, 5]);

    input.setSelectionRange(2, 2);
    input.dispatchEvent({ type: 'pointerup' });
    expect(selection()).toEqual([2, 2, 2]);
    document.activeElement = null;
    input.setSelectionRange(6, 6);
    input.dispatchEvent({ type: 'selectionchange' });
    expect(selection()).toEqual([2, 2, 2]);
  });

  it.each([['input', false], ['textarea', true]])('syncs %s typing into the AS3 TextField and dispatches text events', (tagName, multiline) => {
    const { field, timeline, hud } = mountEditableField({ multiline });
    const events = [];
    field.addEventListener('textInput', (event) => events.push(['textInput', event.text, field.caretIndex]));
    field.addEventListener('change', () => events.push(['change', field.text, field.caretIndex]));
    timeline.render();
    const input = hud.children.find((child) => child.tagName === tagName.toUpperCase());
    input.setSelectionRange(2, 2);
    input.dispatchEvent({ type: 'beforeinput', data: 'x' });
    input.value = 'typed value';
    input.setSelectionRange(11, 11);
    input.dispatchEvent({ type: 'input' });
    expect(field.text).toBe('typed value');
    expect(events).toEqual([['textInput', 'x', 2], ['change', 'typed value', 11]]);
  });

  it('honors cancellation of TextEvent.TEXT_INPUT before browser text insertion', () => {
    const { field, timeline, hud } = mountEditableField({ multiline: false });
    field.addEventListener('textInput', (event) => event.preventDefault());
    timeline.render();
    const input = hud.children.find((child) => child.tagName === 'INPUT');
    const nativeEvent = { type: 'beforeinput', data: 'x', prevented: false,
      preventDefault() { this.prevented = true; } };
    input.dispatchEvent(nativeEvent);
    expect(nativeEvent.prevented).toBe(true);
    expect(field.text).toBe('abcdef');
  });

  it('writes root and global variable paths and initializes the overlay from their values', () => {
    const { field, timeline, hud } = mountEditableField({
      multiline: false, variableName: '_root.user.name',
      rootValues: { user: { name: 'root value' } },
    });
    timeline.render();
    const input = hud.children.find((child) => child.tagName === 'INPUT');
    expect(input.value).toBe('root value');
    input.value = 'updated root';
    input.dispatchEvent({ type: 'input' });
    expect(window.__swoof.root.user.name).toBe('updated root');
    expect(field.text).toBe('updated root');
    field.text = 'AS3 set';
    timeline.render();
    expect(input.value).toBe('AS3 set');
    expect(window.__swoof.root.user.name).toBe('AS3 set');
    window.__swoof.root.user.name = 'script root update';
    timeline.render();
    expect(input.value).toBe('script root update');
    expect(field.text).toBe('script root update');

    const globals = { playerName: 'global value' };
    const globalField = mountEditableField({ multiline: false, variableName: '_global.playerName', globals });
    globalField.timeline.render();
    const globalInput = globalField.hud.children.find((child) => child.tagName === 'INPUT');
    expect(globalInput.value).toBe('global value');
    globalInput.value = 'updated global';
    globalInput.dispatchEvent({ type: 'input' });
    expect(globals.playerName).toBe('updated global');
  });

  it('recovers paste with no beforeinput data and applies an authored limit until a script overrides it', () => {
    const { field, timeline, hud } = mountEditableField({ multiline: false, maxLength: 3 });
    field.restrict = 'a-z';
    timeline.render();
    const input = hud.children.find(child => child.tagName === 'INPUT');
    input.setSelectionRange(0, 3);
    input.dispatchEvent({ type: 'beforeinput', inputType: 'insertFromPaste' });
    input.value = 'AB9GQ';
    input.setSelectionRange(5, 5);
    input.dispatchEvent({ type: 'input', inputType: 'insertFromPaste' });
    expect(input.value).toBe('abg');
    expect(field.maxChars).toBe(3);
    expect(field.text).toBe('abg');
    expect(input.selectionStart).toBe(3);

    field.maxChars = 0;
    input.value = 'abgMORE';
    input.setSelectionRange(7, 7);
    input.dispatchEvent({ type: 'input', inputType: 'insertFromPaste' });
    expect(field.text).toBe('abgmore');
    expect(input.selectionStart).toBe(7);
    field.text = 'UNCENSORED#!';
    timeline.render();
    expect(input.value).toBe('UNCENSORED#!');
  });

  it('syncs programmatic model changes on redraw but defers them while the user is editing', () => {
    const { field, timeline, hud } = mountEditableField({ multiline: false, fieldText: 'start' });
    timeline.render();
    const input = hud.children.find((child) => child.tagName === 'INPUT');
    input.value = 'live edit';
    input.dispatchEvent({ type: 'input' });
    field.text = 'script update';
    document.activeElement = input;
    timeline.render();
    expect(input.value).toBe('live edit');
    document.activeElement = null;
    input.dispatchEvent({ type: 'blur' });
    expect(input.value).toBe('script update');
    timeline.render();
    expect(input.value).toBe('script update');
  });
});

describe('AVM1 Selection native overlay binding', () => {
  it('runs the authored Pacman name-entry action and tracks native focus and caret', async () => {
    const diagnostics = new DiagnosticsCollector();
    const source = new Uint8Array(readFileSync(new URL('../../archive/flasharchive/Pacman.swf', import.meta.url)));
    const { doc } = await parse(source, diagnostics);
    const { tags } = decode(doc, diagnostics);
    let authoredFrame = 0;
    const nameEntry = tags.find(tag => {
      if (tag.type === 'ShowFrame') authoredFrame++;
      return authoredFrame === 8 && tag.type === 'DoAction' && Buffer.from(tag.bytecode).includes('setSelection');
    });
    const script = transpileActionScript([nameEntry], diagnostics, { sharedAvm1Runtime: true });
    expect(script.fullJs).toContain('_callMethod(Selection');

    const canvas = makeCanvas();
    const hud = makeElement('div');
    globalThis.window = { __swoof: {} };
    globalThis.document = {
      activeElement: null,
      getElementById(id) { return id === 'stage' ? canvas : id === 'stage-hud' ? hud : null; },
      createElement(tag) {
        if (tag === 'canvas') return makeCanvas();
        const el = makeElement(tag);
        el.focus = function () {
          if (document.activeElement === this) return;
          document.activeElement?.blur();
          document.activeElement = this;
          this.dispatchEvent({ type: 'focus' });
        };
        el.blur = function () {
          if (document.activeElement !== this) return;
          document.activeElement = null;
          this.dispatchEvent({ type: 'blur' });
        };
        return el;
      },
    };
    new Function(SWFLIB_SOURCE)();
    globalThis.__swoof_swflib.createAvm1Runtime = new Function(`return ${AVM1_RUNTIME_FACTORY_SOURCE};`)();
    globalThis.__swoof_swflib.timelineHelpers = new Function(`return ${timelineHelpersSource()};`)();
    globalThis.__swoof_swflib.createTimelineEngine = new Function(`return ${timelineEngineFactorySource()};`)();
    const engine = generateTimelineEngine({
      frames: [
        { places: [{ depth: 1, characterId: 1, name: 'name_txt' }] },
        { removes: [1] },
      ],
      characters: {
        1: { type: 'text', editable: true, text: 'default', fontSize: 16, bounds: { x: 0, y: 0, w: 100, h: 20 } },
      },
    }, { stageW: 320, stageH: 240, frameRate: 24, frameCount: 2, sharedFactory: true });
    const { root, timeline, selection } = new Function('ctx', 'requestAnimationFrame', `
      var STAGE_WIDTH = 320, STAGE_HEIGHT = 240, FRAME_RATE = 24, BACKGROUND = '#000';
      var ASSETS = [], SYMBOL_CLASSES = [], EXPORT_ASSETS = [], loaded = [];
      var root = { stop() {}, game_so: { data: { playerName: 'PACMAN' } } };
      var __swoof_root = root;
      ${engine}
      ${script.fullJs}
      timeline.enter();
      return { root, timeline, selection: Selection };
    `)(canvas.context, () => 1);
    const input = hud.children.find(el => el.tagName === 'INPUT');
    expect(root.name_txt.text).toBe('PACMAN');
    expect(root.name_txt.getLineText(0)).toBe('PACMAN');
    expect(root.name_txt.defaultTextFormat.size).toBe(16);
    expect(root.name_txt.width).toBe(100);
    expect(input.value).toBe('PACMAN');
    expect(document.activeElement).toBe(input);
    expect(input.selection).toEqual([6, 6]);
    expect(selection.getFocus()).toBe('_level0.name_txt');

    const changes = [];
    root.name_txt.onChanged = field => changes.push(field.text);
    input.value = 'NEW NAME';
    input.setSelectionRange(2, 5, 'backward');
    input.dispatchEvent({ type: 'input' });
    expect(root.name_txt.text).toBe('NEW NAME');
    expect([selection.getBeginIndex(), selection.getEndIndex(), selection.getCaretIndex()]).toEqual([2, 5, 2]);
    expect(changes).toEqual(['NEW NAME']);
    expect(selection.setFocus('missing')).toBe(false);

    const focusEvents = [];
    const listener = { onSetFocus: (oldField, newField) => focusEvents.push([oldField?.name, newField?.name]) };
    selection.addListener(listener);
    expect(selection.setFocus(null)).toBe(true);
    expect(document.activeElement).toBeNull();
    expect(selection.getFocus()).toBeNull();
    expect([selection.getBeginIndex(), selection.getEndIndex(), selection.getCaretIndex()]).toEqual([-1, -1, -1]);
    expect(selection.setFocus('_root.name_txt')).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(focusEvents).toEqual([['name_txt', undefined], [undefined, 'name_txt']]);
    expect(selection.removeListener(listener)).toBe(true);
    timeline.gotoAndStop(2);
    expect(selection.getFocus()).toBeNull();
    expect(input.isConnected).toBe(false);
  });
});
