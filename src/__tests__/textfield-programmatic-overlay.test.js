import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { SWFLIB_SOURCE, AVM1_RUNTIME_FACTORY_SOURCE, AVM1_RUNTIME_BOOTSTRAP } from '../runtime/index.js';
import { buildDisplayList } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine, timelineEngineFactorySource, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

function mountMovie(avm1 = false, authored = { frames: [{ places: [] }], characters: {} }, { pointerEvents = false, keyboardEvents = false } = {}) {
  const width = 200, height = 100;
  const draws = [];
  const textColors = [];
  const rect = () => ({ left: 0, top: 0, width, height });
  const canvasListeners = new Map();
  const canvas = { width, height, style: {}, getBoundingClientRect: rect, focus() {},
    addEventListener(type, listener) {
      const listeners = canvasListeners.get(type) ?? [];
      listeners.push(listener);
      canvasListeners.set(type, listeners);
    },
  };
  function dispatchCanvas(type, options) {
    const event = { target: canvas, clientX: 20, clientY: 20, button: 0, pointerId: 1,
      isPrimary: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...options };
    for (const listener of canvasListeners.get(type) ?? []) listener(event);
    return event;
  }
  let transform = [1, 0, 0, 1, 0, 0];
  const states = [];
  const ctx = {
    canvas, globalAlpha: 1,
    setTransform(...next) { transform = next; },
    getTransform() {
      const [a, b, c, d, e, f] = transform;
      return { a, b, c, d, e, f };
    },
    transform(a, b, c, d, e, f) {
      const [u, v, w, x, y, z] = transform;
      transform = [u * a + w * b, v * a + x * b, u * c + w * d, v * c + x * d, u * e + w * f + y, v * e + x * f + z];
    },
    translate(x, y) { this.transform(1, 0, 0, 1, x, y); },
    rotate(angle) { this.transform(Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0); },
    scale(x, y) { this.transform(x, 0, 0, y, 0, 0); },
    save() { states.push([transform, this.globalAlpha]); },
    restore() { [transform, this.globalAlpha] = states.pop(); },
    beginPath() {}, rect() {}, clip() {}, fillRect() {}, strokeRect() {}, fill() {}, stroke() {},
    measureText: text => ({ width: text.length * 6 }),
    fillText(text) { draws.push(text); textColors.push(this.fillStyle); },
  };
  const hud = { style: {}, isConnected: true, children: [], appendChild(el) { this.children.push(el); } };
  const document = {
    activeElement: null,
    getElementById: id => id === 'stage' ? canvas : id === 'stage-hud' ? hud : null,
    createElement(tag) {
      if (tag === 'canvas') return { getContext: () => null };
      const listeners = {};
      return {
        tag, style: {}, dataset: {}, value: '', isConnected: true, tabIndex: tag === 'div' ? -1 : 0,
        selectionStart: 0, selectionEnd: 0, selectionDirection: 'none', scrollLeft: 0, scrollTop: 0,
        addEventListener(type, listener) { (listeners[type] ||= []).push(listener); },
        dispatch(type, payload = {}) {
          const event = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...payload };
          for (const listener of listeners[type] || []) listener.call(this, event);
          return event;
        },
        focus() {
          if (document.activeElement === this) return;
          document.activeElement?.blur();
          document.activeElement = this;
          this.dispatch('focus');
        },
        blur() {
          if (document.activeElement !== this) return;
          document.activeElement = null;
          this.dispatch('blur');
        },
        remove() { this.blur(); this.isConnected = false; },
        removeAttribute(name) { if (name === 'maxlength') delete this.maxLength; },
        setSelectionRange(start, end, direction = 'none') {
          this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction;
        },
      };
    },
  };
  const sandbox = { console, ctx, document, requestAnimationFrame: () => 1,
    PointerEvent: pointerEvents ? class {} : undefined,
    Path2D: class { moveTo() {} lineTo() {} closePath() {} rect() {} } };
  const keydownListeners = [];
  if (keyboardEvents) sandbox.addEventListener = (type, listener) => {
    if (type === 'keydown') keydownListeners.push(listener);
  };
  const pressTab = () => {
    const event = { key: 'Tab', target: document.activeElement || canvas, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; } };
    for (const listener of keydownListeners) listener(event);
    return event.defaultPrevented;
  };
  sandbox.window = sandbox;
  runInNewContext(SWFLIB_SOURCE, sandbox);
  const runtime = sandbox.__swoof_swflib;
  const engine = generateTimelineEngine(authored, {
    frameCount: 1, sharedFactory: true,
  });
  const movie = runInNewContext(`
    __swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
    __swoof_swflib.createTimelineEngine = ${timelineEngineFactorySource()};
    __swoof_swflib.createAvm1Runtime = ${AVM1_RUNTIME_FACTORY_SOURCE};
    var STAGE_WIDTH = ${width}, STAGE_HEIGHT = ${height}, FRAME_RATE = 30, BACKGROUND = '#fff';
    var loaded = ${JSON.stringify(authored.loaded || [])}, ASSETS = [], SYMBOL_CLASSES = [], EXPORT_ASSETS = [];
    var root = ${avm1 ? '{}' : 'new __swoof_swflib.builtins.MovieClip()'};
    var __swoof_root = root;
    window.__swoof = { root };
    ${engine}
    ${avm1 ? AVM1_RUNTIME_BOOTSTRAP : ''}
    if (!${avm1}) __swoof_swflib.stage.addChild(root);
    ({ root, timeline, selection: ${avm1 ? 'Selection' : 'null'} });
  `, sandbox);
  return { ...movie, runtime, document, canvas, hud, draws, textColors, dispatchCanvas, pressTab,
    controls: () => hud.children.filter(el => el.isConnected) };
}

describe('programmatic editable text overlays', () => {
  it('paints styled input fields on Canvas and removes their editable controls', () => {
    const { root, runtime, timeline, controls, draws } = mountMovie();
    const field = root.addChild(new runtime.builtins.TextField());
    field.type = 'input';
    timeline.enter();
    expect(controls()).toHaveLength(1);

    const sheet = new runtime.builtins.StyleSheet();
    sheet.parseCSS('.message { color: #aa3300; }');
    field.styleSheet = sheet;
    field.htmlText = '<span class="message">Styled</span>';
    timeline.render();
    expect(controls()).toEqual([]);
    expect(draws).toContain('Styled');
  });

  it('aligns the editable layer with resized and cropped stage canvases', () => {
    const { root, runtime, timeline, canvas, hud, controls } = mountMovie();
    const field = root.addChild(new runtime.builtins.TextField());
    Object.assign(field, { type: 'input', x: 20, y: 30, width: 80, height: 15 });
    Object.assign(canvas, {
      width: 360, height: 150,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 360, height: 150 }),
    });
    timeline.enter();
    const [input] = controls();
    expect(hud.style).toMatchObject({ width: '360px', height: '150px', transform: 'scale(1,1)' });
    expect(input.style.transform).toBe('matrix(1,0,0,1,20,30)');

    Object.assign(canvas, {
      width: 200, height: 100, style: { marginLeft: '-60px', marginTop: '0px' },
      getBoundingClientRect: () => ({ left: -60, top: 0, width: 400, height: 200 }),
    });
    timeline.render();
    expect(hud.style).toMatchObject({
      width: '200px', height: '100px', left: '-60px', top: '0px', transform: 'scale(2,2)',
    });
    expect(controls()).toEqual([input]);
  });

  it('hydrates Nv2 authored AS3 HTML inputs from plain text while preserving literal user edits', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const ids = [184, 299, 1162];
    const selected = new SymbolTable();
    for (const id of ids) selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics);
    const { root, timeline, controls } = mountMovie(false, {
      characters,
      frames: [{ places: ids.map((id, index) => ({
        characterId: id, depth: index + 1, name: 'field' + id,
        matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: index * 560 },
      })) }],
    });
    timeline.enter();
    timeline.render();
    const [search, login, editor] = controls();
    expect([search.value, login.value, editor.value]).toEqual(['', '', 'some really long level name here...']);
    expect(root.field299.htmlText).toBe('<p align="left"></p>');

    login.value = '<b>literal</b>';
    login.dispatch('input');
    timeline.render();
    expect(root.field299.text).toBe('<b>literal</b>');
    expect(login.value).toBe('<b>literal</b>');
  });

  it('switches the focused Nv2 password field to a masked input using its live mode', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    selected.set(299, symbolTable.get(299));
    const { characters } = buildDisplayList([], selected, diagnostics);
    const { root, timeline, controls, document, runtime } = mountMovie(false, {
      characters,
      frames: [{ places: [
        { characterId: 299, depth: 1, name: 'accountName' },
        { characterId: 299, depth: 2, name: 'password', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 560 } },
      ] }],
    });
    timeline.enter();
    const [name, oldPassword] = controls();
    const field = root.password;
    expect([name.tag, oldPassword.tag]).toEqual(['textarea', 'textarea']);
    oldPassword.focus();
    oldPassword.value = 'sample';
    oldPassword.dispatch('input');
    oldPassword.setSelectionRange(1, 4, 'backward');
    oldPassword.dispatch('select');
    field.scrollH = 7;
    timeline.render();

    // The movie's InputPasswordMediator sets both properties on registration.
    field.displayAsPassword = true;
    field.multiline = false;
    timeline.render();

    const [nameAfter, password] = controls();
    expect(nameAfter).toBe(name);
    expect(oldPassword.isConnected).toBe(false);
    expect(password).toMatchObject({ tag: 'input', type: 'password', value: 'sample', scrollLeft: 7 });
    expect(document.activeElement).toBe(password);
    expect(runtime.stage.focus).toBe(field);
    expect([password.selectionStart, password.selectionEnd, password.selectionDirection]).toEqual([1, 4, 'backward']);
    expect([field.selectionBeginIndex, field.selectionEndIndex, field.caretIndex]).toEqual([1, 4, 1]);
    const pastedBreak = password.dispatch('beforeinput', { inputType: 'insertFromPaste', data: '\r\n' });
    expect(pastedBreak.defaultPrevented).toBe(true);
    expect(field.text).toBe('sample');
  });

  it.each([true, false])('accepts line breaks after switching a Plazma Burst 2 input to multiline with AVM1=%s', async avm1 => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/plazma-burst-2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 1151;
    selected.set(id, symbolTable.get(id));
    expect(selected.get(id)).toMatchObject({ readOnly: false, multiline: false });
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, document } = mountMovie(avm1, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 1, name: 'editor' }] }],
    });
    timeline.enter();
    const [input] = controls();
    expect(input.tag).toBe('input');
    input.focus();
    root.editor.multiline = true;
    timeline.render();
    const [textarea] = controls();
    expect(textarea.tag).toBe('textarea');
    expect(document.activeElement).toBe(textarea);

    const enter = textarea.dispatch('beforeinput', { inputType: 'insertLineBreak' });
    expect(enter.defaultPrevented).toBe(false);
    textarea.value = '\n';
    textarea.setSelectionRange(1, 1);
    textarea.dispatch('input', { inputType: 'insertLineBreak' });
    expect(root.editor.text).toBe('\n');
  });

  it.each([true, false])('lets ActionScript veto native mouse focus in N v2 with pointer events=%s', async pointerEvents => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 299;
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, runtime, timeline, controls, document } = mountMovie(false, {
      characters,
      frames: [{ places: [
        { characterId: id, depth: 1, name: 'first' },
        { characterId: id, depth: 2, name: 'second', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 560 } },
      ] }],
    }, { pointerEvents });
    timeline.enter();
    const [first, second] = controls();
    const focusEvent = runtime.builtins.FocusEvent.MOUSE_FOCUS_CHANGE;
    const requests = [];
    const record = event => requests.push([event.target === root.first, event.relatedObject === root.second,
      event.bubbles, event.cancelable, event.keyCode]);
    root.addEventListener(focusEvent, record);
    const veto = event => event.preventDefault();
    root.first.addEventListener(focusEvent, veto);
    first.focus();

    const press = (element, options) => element.dispatch(pointerEvents ? 'pointerdown' : 'mousedown', {
      button: 0, isPrimary: true, ...options,
    });
    expect(press(second, { button: 2 }).defaultPrevented).toBe(false);
    expect(press(second, { isPrimary: false }).defaultPrevented).toBe(false);
    expect(press(first).defaultPrevented).toBe(false);
    expect(requests).toEqual([]);

    expect(press(second).defaultPrevented).toBe(true);
    expect(requests).toEqual([[true, true, true, true, 0]]);
    expect(document.activeElement).toBe(first);
    expect(runtime.stage.focus).toBe(root.first);

    runtime.stage.focus = root.second;
    expect(document.activeElement).toBe(second);
    runtime.stage.focus = root.first;
    expect(requests).toHaveLength(1);
    root.first.removeEventListener(focusEvent, veto);
    expect(press(second).defaultPrevented).toBe(false);
    if (pointerEvents) second.dispatch('mousedown', { button: 0 });
    second.focus();
    expect(requests).toEqual([[true, true, true, true, 0], [true, true, true, true, 0]]);
    expect(document.activeElement).toBe(second);
    expect(runtime.stage.focus).toBe(root.second);
  });

  it.each([true, false])('keeps native text editors in Flash tab order with AVM1=%s', async avm1 => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 299;
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, document, pressTab } = mountMovie(avm1, {
      characters,
      frames: [{ places: [
        { characterId: id, depth: 1, name: 'first' },
        { characterId: id, depth: 2, name: 'second', matrix: { a: 1, b: 0, c: 0, tx: 0, d: 1, ty: 560 } },
      ] }],
    }, { keyboardEvents: true });
    timeline.enter();
    const [first, second] = controls();
    root.first.tabEnabled = root.second.tabEnabled = false;
    timeline.render();
    expect(pressTab()).toBe(false);
    expect([first.tabIndex, second.tabIndex]).toEqual([-1, -1]);
    expect(document.activeElement).toBeNull();

    root.second.tabEnabled = true;
    expect(pressTab()).toBe(true);
    expect(document.activeElement).toBe(second);
    second.blur();
    root.tabChildren = false;
    expect(pressTab()).toBe(false);
    expect(second.tabIndex).toBe(-1);

    first.focus();
    expect(document.activeElement).toBe(first);
  });

  it('skips a mouse-disabled AS3 editor when choosing the next native input', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 299;
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, runtime, timeline, controls, document, pressTab } = mountMovie(false, {
      characters,
      frames: [{ places: [
        { characterId: id, depth: 1, name: 'first' },
        { characterId: id, depth: 2, name: 'second', matrix: { a: 1, b: 0, c: 0, tx: 0, ty: 560 } },
      ] }],
    }, { keyboardEvents: true });
    timeline.enter();
    const [first, second] = controls();
    root.first.tabIndex = 1;
    root.first.mouseEnabled = false;
    root.mouseEnabled = false;
    root.tabEnabled = true;
    timeline.render();

    expect(first.isConnected).toBe(false);
    expect(second.isConnected).toBe(true);
    expect(pressTab()).toBe(true);
    expect(runtime.stage.focus === root.second).toBe(true);
    expect(document.activeElement === second).toBe(true);

    runtime.stage.focus = null;
    root.first.mouseEnabled = true;
    timeline.render();
    expect(pressTab()).toBe(true);
    expect(runtime.stage.focus === root.first).toBe(true);
    expect(document.activeElement === root.first._swoofOverlayElement).toBe(true);
  });

  it('keeps the authored Nv2 field on Canvas while its own or its parent’s input is disabled', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 299;
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, runtime, timeline, controls, document, draws } = mountMovie(false, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 1, name: 'editor' }] }],
    });
    timeline.enter();
    const field = root.editor;
    field.text = 'Focus me';
    timeline.render();
    const [initial] = controls();
    initial.focus();
    expect(runtime.stage.focus).toBe(field);

    root.mouseEnabled = false;
    timeline.render();
    expect(initial.isConnected).toBe(true);

    field.mouseEnabled = false;
    draws.length = 0;
    timeline.render();
    expect(controls()).toHaveLength(0);
    expect(document.activeElement).toBeNull();
    expect(runtime.stage.focus).toBeNull();
    expect(draws.join('')).toBe('Focus me');

    field.mouseEnabled = true;
    timeline.render();
    const [restored] = controls();
    expect(restored.value).toBe('Focus me');
    restored.focus();
    root.mouseChildren = false;
    timeline.render();
    expect(controls()).toHaveLength(0);
    expect(runtime.stage.focus).toBeNull();

    root.mouseChildren = true;
    timeline.render();
    expect(controls()[0].value).toBe('Focus me');
    expect(field.type).toBe('input');
  });

  it.each(['AVM1', 'AS3'])('applies live %s native font size and recalculates authored leading in place', mode => {
    const avm1 = mode === 'AVM1';
    const { root, runtime, timeline, controls, document } = mountMovie(avm1, {
      frames: [{ places: [{ depth: 1, characterId: 1, name: 'entry' }] }],
      characters: {
        1: { type: 'text', kind: 'edit', editable: true, text: 'Long text beyond the native viewport',
          font: 'Linked Native', outlineFontId: 2, fontSize: 12, multiline: true, leading: -2,
          bounds: { x: 0, y: 0, w: 42, h: 30 } },
        2: { type: 'font', name: 'Linked Native', codes: [116], layout: { advances: [640], ascent: 896, descent: 128 } },
      },
      loaded: { 2: { family: 'swoof-linked-native' } },
    });
    timeline.enter();
    const field = root.entry;
    const [input] = controls();
    input.focus();
    input.setSelectionRange(1, 4, 'backward');
    input.dispatch('select');
    expect(input.style.fontSize).toBe('12px');
    expect(parseFloat(input.style.lineHeight)).toBeCloseTo(11.8);

    field.scrollH = 12;
    timeline.render();
    expect(input.scrollLeft).toBe(12);
    input.scrollLeft = 7;
    input.dispatch('scroll');

    field.setTextFormat({ font: 'Linked Native', size: 18 });
    timeline.render();
    expect(input.style.fontSize).toBe('18px');
    expect(parseFloat(input.style.lineHeight)).toBeCloseTo(18.7);
    expect(input.style.fontFamily).toBe('"swoof-linked-native", "Linked Native", Arial, sans-serif');
    expect([input.style.width, input.style.height]).toEqual(['42px', '30px']);
    expect([field.scrollH, input.scrollLeft]).toEqual([7, 7]);
    expect(controls()).toEqual([input]);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([1, 4, 'backward']);

    field.setTextFormat({ font: 'Linked Native', size: Infinity });
    const programmatic = avm1 ? root.createTextField('other', 2, 0, 40, 42, 30) : root.addChild(new runtime.builtins.TextField());
    Object.assign(programmatic, { type: 'input', y: 40, width: 42, height: 30, multiline: true });
    programmatic.setTextFormat({ size: 18.5, leading: 3 });
    timeline.render();
    const other = controls().find(control => control !== input);
    expect(input.style.fontSize).toBe('12px');
    expect(parseFloat(input.style.lineHeight)).toBeCloseTo(11.8);
    expect(other.style.fontSize).toBe('18.5px');
    expect(parseFloat(other.style.lineHeight)).toBeCloseTo(25.2);
  });

  it.each([
    ['Swf/raze-3.swf', 3668, -2, 15.25],
    ['flasharchive/N.swf', 591, 2, 11.2],
  ])('applies signed native multiline leading in %s EditText %i', async (file, id, leading, height) => {
    const { doc, diagnostics } = await parse(readFileSync(file));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics);
    const info = characters[id];
    expect(info).toMatchObject({ editable: true, multiline: true, leading });
    characters[1] = { ...info, multiline: false };
    const { timeline, controls } = mountMovie(false, {
      characters,
      frames: [{ places: [
        { depth: 1, characterId: id, name: 'multiline' },
        { depth: 2, characterId: 1, name: 'singleLine' },
      ] }],
    });
    timeline.enter();

    const multiline = controls().find(control => control.tag === 'textarea');
    const singleLine = controls().find(control => control.tag === 'input');
    expect(multiline.style.lineHeight).toBe(height + 'px');
    expect(singleLine.style.lineHeight || '').toBe('');
    expect(multiline.style.height).toBe(info.bounds.h + 'px');
  });

  it('applies authored horizontal margins within a Plazma Burst 2 native input’s bounds', async () => {
    const { doc, diagnostics } = await parse(readFileSync('Swf/plazma-burst-2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const inputId = 1151;
    const edit = symbolTable.get(inputId);
    selected.set(inputId, edit);
    if (edit.fontId) selected.set(edit.fontId, symbolTable.get(edit.fontId));
    expect([edit.leftMargin, edit.rightMargin]).toEqual([100, 100]);
    const { characters } = buildDisplayList([], selected, diagnostics);
    const info = characters[inputId];
    characters[2] = { ...info, border: true, leftMargin: 0, rightMargin: 0, bounds: { ...info.bounds, w: 80 } };
    characters[3] = { ...info, border: true, leftMargin: 10, rightMargin: 20, bounds: { ...info.bounds, w: 10 } };
    const matrixAt = y => ({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: y * 20 });
    const { root, runtime, timeline, controls } = mountMovie(false, {
      characters,
      frames: [{ places: [
        { depth: 1, characterId: inputId, name: 'authored', matrix: matrixAt(4) },
        { depth: 2, characterId: 2, name: 'zero', matrix: matrixAt(26) },
        { depth: 3, characterId: 3, name: 'narrow', matrix: matrixAt(48) },
      ] }],
    });
    const field = root.addChild(new runtime.builtins.TextField());
    field.type = 'input';
    field.width = 120;
    field.height = 18;
    field.y = 70;
    field.border = true;
    field.defaultTextFormat.leftMargin = 6;
    field.defaultTextFormat.rightMargin = 2;
    timeline.enter();

    const controlWithWidth = width => controls().find(control => control.style.width === width + 'px');
    const authored = controlWithWidth(info.bounds.w);
    const narrow = controlWithWidth(10);
    const programmatic = controlWithWidth(120);
    expect([authored.style.paddingLeft, authored.style.paddingRight]).toEqual(['5px', '5px']);
    expect(controlWithWidth(80).style.padding).toBe('1px');
    expect([narrow.style.paddingLeft, narrow.style.paddingRight]).toEqual(['3px', '5px']);
    expect([programmatic.style.paddingLeft, programmatic.style.paddingRight]).toEqual(['6px', '2px']);
  });

  it('binds authored AVM1 fields to parent-relative and root-absolute target paths through rebinding', () => {
    const { root, timeline, controls, draws } = mountMovie(true, {
      frames: [{ places: [{ depth: 1, characterId: 1, name: 'panel' }] }],
      characters: {
        1: { type: 'sprite', frameCount: 1, frames: [{ places: [
          { depth: 1, characterId: 2, name: 'relative' },
          { depth: 2, characterId: 3, name: 'absolute', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 440 } },
          { depth: 3, characterId: 4, name: 'label', matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 880 } },
        ] }] },
        2: { type: 'text', kind: 'edit', editable: true, text: 'fallback A', variableName: '../:counter',
          bounds: { x: 0, y: 0, w: 100, h: 20 } },
        3: { type: 'text', kind: 'edit', editable: true, text: 'fallback B', variableName: '/panel:counter',
          bounds: { x: 0, y: 0, w: 100, h: 20 } },
        4: { type: 'text', kind: 'edit', editable: false, text: 'fallback label', variableName: '/panel:counter',
          bounds: { x: 0, y: 0, w: 100, h: 20 } },
      },
    });
    root.counter = 'root value';
    timeline.enter();
    root.panel.counter = 'panel value';
    timeline.render();
    const [relative, absolute] = controls();
    expect([relative.value, absolute.value]).toEqual(['root value', 'panel value']);
    expect(draws.at(-1)).toBe('panel value');

    relative.value = 'typed parent';
    relative.dispatch('input');
    absolute.value = 'typed absolute';
    absolute.dispatch('input');
    expect([root.counter, root.panel.counter]).toEqual(['typed parent', 'typed absolute']);
    expect(root.panel[':counter']).toBeUndefined();
    expect(root.panel['panel:counter']).toBeUndefined();

    root.alt = 'alternate root';
    root.panel.absolute.variable = root.panel.label.variable = '../:alt';
    timeline.render();
    expect(absolute.value).toBe('alternate root');
    expect(draws.at(-1)).toBe('alternate root');
    absolute.value = 'edited alternate';
    absolute.dispatch('input');
    expect([root.panel.counter, root.alt]).toEqual(['typed absolute', 'edited alternate']);

    root.panel.absolute.variable = root.panel.label.variable = '';
    timeline.render();
    expect(draws.at(-1)).toBe('fallback label');
    absolute.value = 'unbound edit';
    absolute.dispatch('input');
    expect(root.panel.absolute.text).toBe('unbound edit');
    expect([root.panel.counter, root.alt]).toEqual(['typed absolute', 'edited alternate']);
  });

  it('synchronizes the native horizontal viewport without resetting selection or a newer script write', () => {
    const { root, timeline, controls, document } = mountMovie(true);
    const field = root.createTextField('entry', 1, 0, 0, 20, 20);
    field.type = 'input';
    field.text = 'This input is wider than its viewport';
    timeline.render();
    const [input] = controls();
    input.focus();
    input.setSelectionRange(1, 4, 'backward');
    input.scrollTop = 5;
    const notifications = [];
    field.onScroller = function (source) {
      expect(this).toBe(field);
      expect(source).toBe(field);
      notifications.push(['field', source.hscroll]);
    };
    const scrollbar = {
      onScroller(source) {
        expect(this).toBe(scrollbar);
        expect(source).toBe(field);
        notifications.push(['scrollbar', source.hscroll]);
      },
    };
    expect(field.addListener(scrollbar)).toBe(true);
    expect(field.addListener(scrollbar)).toBe(false);

    field.hscroll = 12;
    timeline.render();
    expect(input.scrollLeft).toBe(12);

    input.scrollLeft = 7;
    input.dispatch('select');
    timeline.render();
    expect(input.scrollLeft).toBe(7);
    input.dispatch('scroll');
    expect(field.hscroll).toBe(7);
    expect(notifications).toEqual([['field', 12], ['scrollbar', 12], ['field', 7], ['scrollbar', 7]]);

    expect(field.removeListener(scrollbar)).toBe(true);
    expect(field.removeListener(scrollbar)).toBe(false);

    field.hscroll = 18;
    input.scrollLeft = 8;
    input.dispatch('scroll');
    timeline.render();
    expect([field.hscroll, input.scrollLeft]).toEqual([18, 18]);

    input.dir = 'rtl';
    input.scrollLeft = -3;
    input.dispatch('scroll');
    timeline.render();
    expect([field.hscroll, input.scrollLeft]).toEqual([18, -3]);
    expect(notifications.at(-1)).toEqual(['field', 18]);
    expect(notifications).toHaveLength(5);
    expect(input.scrollTop).toBe(5);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([1, 4, 'backward']);
  });

  it.each([true, false])('reports native horizontal and diagonal scrolling once per viewport change with AVM1=%s', avm1 => {
    const { root, runtime, timeline, controls } = mountMovie(avm1);
    const field = avm1 ? root.createTextField('entry', 1, 0, 0, 20, 20) : root.addChild(new runtime.builtins.TextField());
    Object.assign(field, { type: 'input', width: 20, height: 20, multiline: true,
      text: 'one long line\nsecond line\nthird line\nfourth line' });
    timeline.enter();
    const [textarea] = controls();
    Object.assign(textarea, { clientHeight: 20, scrollHeight: 58 });
    timeline.render();
    textarea.focus();
    const changes = [];
    const horizontal = avm1 ? 'hscroll' : 'scrollH';
    const vertical = avm1 ? 'scroll' : 'scrollV';
    const recordScroll = source => {
      expect(source).toBe(field);
      changes.push([source[horizontal], source[vertical]]);
    };
    if (avm1) {
      field.onScroller = recordScroll;
    } else {
      field.addEventListener(runtime.builtins.Event.SCROLL, event => {
        expect(event.bubbles).toBe(false);
        recordScroll(event.target);
      });
    }

    field[horizontal] = 9;
    field[vertical] = 2;
    expect(changes.splice(0)).toEqual(avm1 ? [[9, 1], [9, 2]] : []);
    timeline.render();
    textarea.dispatch('scroll');
    expect(changes).toEqual([]);
    textarea.scrollLeft = 6;
    textarea.dispatch('scroll');
    expect(changes).toEqual([[6, 2]]);
    Object.assign(textarea, { scrollLeft: 3, scrollTop: 29 });
    textarea.dispatch('scroll');
    textarea.dispatch('scroll');
    expect(changes).toEqual([[6, 2], [3, 3]]);
  });

  it.each([true, false])('clamps attached LTR horizontal scroll to the native range with AVM1=%s', avm1 => {
    const { root, runtime, timeline, controls, document } = mountMovie(avm1);
    const field = avm1 ? root.createTextField('entry', 1, 0, 0, 20, 30) : root.addChild(new runtime.builtins.TextField());
    Object.assign(field, { type: 'input', width: 20, height: 30, multiline: true, text: 'a long unwrapped line' });
    timeline.enter();
    const [textarea] = controls();
    Object.assign(textarea, { scrollWidth: 58, clientWidth: 20 });
    let nativeLeft = 0;
    Object.defineProperty(textarea, 'scrollLeft', {
      get() { return nativeLeft = Math.min(nativeLeft, this.scrollWidth - this.clientWidth); },
      set(value) { nativeLeft = Math.max(0, Math.min(value, this.scrollWidth - this.clientWidth)); },
    });
    timeline.render();
    textarea.focus();
    textarea.setSelectionRange(1, 4, 'backward');
    const offset = avm1 ? 'hscroll' : 'scrollH';
    const maximum = avm1 ? 'maxhscroll' : 'maxScrollH';
    const changes = [];
    if (avm1) field.onScroller = source => changes.push(source[offset]);
    else field.addEventListener(runtime.builtins.Event.SCROLL, () => changes.push(field[offset]));

    field[offset] = 1000;
    expect([field[offset], field[maximum]]).toEqual([38, 38]);
    timeline.render();
    textarea.dispatch('scroll');
    expect([field[offset], textarea.scrollLeft]).toEqual([38, 38]);

    textarea.scrollWidth = 32;
    timeline.render();
    textarea.dispatch('scroll');
    expect([field[offset], field[maximum], textarea.scrollLeft]).toEqual([12, 12, 12]);

    textarea.scrollWidth = 58;
    timeline.render();
    expect([field[offset], field[maximum], textarea.scrollLeft]).toEqual([12, 38, 12]);
    textarea.scrollLeft = 6;
    textarea.dispatch('scroll');
    expect([field[offset], textarea.scrollLeft]).toEqual([6, 6]);

    field[offset] = 11;
    textarea.scrollLeft = 8;
    textarea.dispatch('scroll');
    expect(field[offset]).toBe(11);
    timeline.render();
    textarea.dispatch('scroll');
    expect([field[offset], textarea.scrollLeft]).toEqual([11, 11]);
    expect(changes).toEqual(avm1 ? [38, 12, 6, 11] : [6]);
    expect(document.activeElement).toBe(textarea);
    expect([textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection]).toEqual([1, 4, 'backward']);
  });

  it.each([true, false])('synchronizes native scrolling and wheel input for wrapped Super Smash Flash text with AVM1=%s', async avm1 => {
    const source = readFileSync(new URL('../../flasharchive/Super Smash Flash.swf', import.meta.url));
    const { doc, diagnostics } = await parse(source);
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    selected.set(3559, symbolTable.get(3559));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, document, runtime, draws } = mountMovie(avm1, {
      frames: [{ places: [{ depth: 1, characterId: 3559, name: 'notes' }] }], characters,
    });
    timeline.enter();
    const field = root.notes;
    field.text = 'Use down arrow to duck. '.repeat(12);
    timeline.render();
    const [textarea] = controls();
    expect(textarea.tag).toBe('textarea');
    expect(textarea.style.whiteSpace).toBe('pre-wrap');
    expect(parseFloat(textarea.style.lineHeight)).toBeCloseTo(27.3);
    Object.assign(textarea, { clientHeight: 25, scrollHeight: 164 });
    timeline.render();
    expect(field.maxScrollV).toBe(6);
    textarea.focus();
    textarea.setSelectionRange(2, 8, 'backward');

    const position = () => avm1 ? field.scroll : field.scrollV;
    const setPosition = line => { field[avm1 ? 'scroll' : 'scrollV'] = line; };
    const changes = [];
    if (avm1) field.onScroller = source => changes.push(source.scroll);
    else field.addEventListener(runtime.builtins.Event.SCROLL, event => changes.push([event.target, event.bubbles]));

    setPosition(3);
    timeline.render();
    expect(textarea.scrollTop).toBeCloseTo(54.6);

    textarea.scrollTop = 111.2;
    timeline.render();
    expect(textarea.scrollTop).toBeCloseTo(111.2);
    textarea.dispatch('scroll');
    textarea.dispatch('scroll');
    expect(position()).toBe(5);

    setPosition(4);
    textarea.scrollTop = 0;
    textarea.dispatch('scroll');
    expect(position()).toBe(4);
    timeline.render();
    expect(textarea.scrollTop).toBeCloseTo(81.9);
    setPosition(99);
    timeline.render();
    expect(position()).toBe(6);
    expect(textarea.scrollTop).toBeCloseTo(136.5);

    Object.assign(textarea, { scrollHeight: 250, scrollTop: 192.1 });
    textarea.dispatch('scroll');
    expect(position()).toBe(8);
    Object.assign(textarea, { scrollHeight: 300, scrollTop: 247.9 });
    timeline.render();
    expect(textarea.scrollTop).toBeCloseTo(247.9);
    textarea.dispatch('scroll');
    expect(position()).toBe(10);
    Object.assign(textarea, { scrollHeight: 27, scrollTop: 0 });
    timeline.render();
    textarea.dispatch('scroll');
    expect(position()).toBe(1);
    expect(changes).toEqual(avm1 ? [3, 5, 4, 6, 8, 10, 1] : [
      [field, false], [field, false], [field, false], [field, false],
    ]);

    textarea.scrollHeight = 164;
    let pixelOffset = textarea.scrollTop;
    Object.defineProperty(textarea, 'scrollTop', {
      get: () => pixelOffset,
      set: value => { pixelOffset = Math.floor(value); },
    });
    timeline.render();
    changes.length = 0;
    const wheel = (deltaY, deltaMode = 1) => textarea.dispatch('wheel', { deltaY, deltaMode }).defaultPrevented;
    textarea.blur();
    expect(wheel(2)).toBe(false);
    textarea.focus();
    field.mouseWheelEnabled = false;
    expect(wheel(2)).toBe(false);
    field.mouseWheelEnabled = true;
    field.selectable = false;
    expect(wheel(2)).toBe(false);
    field.selectable = true;
    textarea.disabled = true;
    expect(wheel(2)).toBe(false);
    textarea.disabled = false;
    expect(wheel(0)).toBe(false);
    expect(position()).toBe(1);

    expect(wheel(80, 0)).toBe(true);
    expect([position(), textarea.scrollTop]).toEqual([3, 54]);
    textarea.dispatch('scroll');
    expect(wheel(-1)).toBe(true);
    expect([position(), textarea.scrollTop]).toEqual([2, 27]);
    expect(wheel(99)).toBe(true);
    expect([position(), textarea.scrollTop]).toEqual([6, 136]);
    textarea.scrollTop = 139;
    textarea.dispatch('scroll');
    expect(avm1 ? field.bottomScroll : field.bottomScrollV).toBe(6);
    expect(wheel(1)).toBe(false);
    expect(changes).toEqual(avm1 ? [3, 2, 6] : [[field, false], [field, false], [field, false]]);

    setPosition(4);
    expect(wheel(-1)).toBe(false);
    timeline.render();
    expect([position(), textarea.scrollTop]).toEqual([4, 81]);

    field.wordWrap = false;
    Object.assign(textarea, { clientWidth: 80, scrollWidth: 120 });
    timeline.render();
    expect(textarea.style.whiteSpace).toBe('pre');
    const horizontal = avm1 ? 'hscroll' : 'scrollH';
    const maximum = avm1 ? 'maxhscroll' : 'maxScrollH';
    field[horizontal] = 20;
    timeline.render();
    expect([field[horizontal], field[maximum], textarea.scrollLeft]).toEqual([20, 40, 20]);
    field.wordWrap = true;
    Object.assign(textarea, { scrollWidth: 80, scrollLeft: 0 });
    timeline.render();
    expect(textarea.style.whiteSpace).toBe('pre-wrap');
    expect(field[maximum]).toBe(0);
    expect(controls()).toEqual([textarea]);
    expect(document.activeElement).toBe(textarea);
    expect([textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection]).toEqual([2, 8, 'backward']);

    field.text = 'Duck';
    field.type = 'dynamic';
    timeline.render();
    expect(controls()).toHaveLength(0);
    expect(document.activeElement).toBeNull();
    expect(runtime.stage.focus).toBeNull();
    expect(draws.at(-1)).toBe('Duck');

    const firstWord = 'A'.repeat(28);
    const longLine = firstWord + ' ' + 'B'.repeat(16);
    field.text = longLine;
    setPosition(1);
    draws.length = 0;
    timeline.render();
    expect(draws).toEqual([firstWord]);

    field.wordWrap = false;
    draws.length = 0;
    timeline.render();
    expect(draws).toEqual([longLine]);

    field.text = 'Duck';
    field.wordWrap = true;
    field.type = 'input';
    timeline.render();
    const [newTextarea] = controls();
    expect(newTextarea).not.toBe(textarea);
    expect(newTextarea).toMatchObject({ tag: 'textarea', value: 'Duck' });
  });

  it.each([true, false])('scrolls a programmatic multiline textarea with default leading and AVM1=%s', avm1 => {
    const { root, runtime, timeline, controls, document } = mountMovie(avm1);
    const field = avm1 ? root.createTextField('notes', 1, 0, 0, 100, 20) : root.addChild(new runtime.builtins.TextField());
    Object.assign(field, { type: 'input', width: 100, height: 20, multiline: true, wordWrap: true,
      text: 'one\ntwo\nthree\nfour\nfive' });
    timeline.enter();
    const [textarea] = controls();
    expect(textarea.tag).toBe('textarea');
    expect(field.defaultTextFormat.leading).toBeNull();
    expect(parseFloat(textarea.style.lineHeight)).toBeCloseTo(14.4);
    Object.assign(textarea, { clientHeight: 20, scrollHeight: 72 });
    timeline.render();
    textarea.focus();
    textarea.setSelectionRange(1, 5, 'backward');

    const scroll = avm1 ? 'scroll' : 'scrollV';
    const bottomScroll = avm1 ? 'bottomScroll' : 'bottomScrollV';
    const changes = [];
    if (avm1) field.onScroller = source => changes.push(source.scroll);
    else field.addEventListener(runtime.builtins.Event.SCROLL, () => changes.push(field.scrollV));
    expect(field[bottomScroll]).toBe(2);
    textarea.scrollTop = 13.8;
    textarea.dispatch('scroll');
    expect(field[scroll]).toBe(1);
    expect(field[bottomScroll]).toBe(3);
    field[scroll] = 3;
    expect(field[bottomScroll]).toBe(4);
    timeline.render();
    expect(textarea.scrollTop).toBeCloseTo(28.8);
    textarea.scrollTop = 44;
    textarea.dispatch('scroll');
    expect(field[scroll]).toBe(4);
    expect(textarea.dispatch('wheel', { deltaY: -2, deltaMode: 1 }).defaultPrevented).toBe(true);
    expect(field[scroll]).toBe(2);
    expect(textarea.scrollTop).toBeCloseTo(14.4);
    expect(changes).toEqual(avm1 ? [3, 4, 2] : [4, 2]);

    field.defaultTextFormat.size = 24;
    textarea.scrollHeight = 144;
    timeline.render();
    expect(field[scroll]).toBe(2);
    expect(textarea.scrollTop).toBeCloseTo(28.8);
    expect(changes).toEqual(avm1 ? [3, 4, 2] : [4, 2]);

    field.defaultTextFormat.size = 30;
    Object.assign(textarea, { scrollHeight: 180, scrollTop: 91 });
    timeline.render();
    expect(textarea.scrollTop).toBe(91);
    textarea.dispatch('scroll');
    expect(field[scroll]).toBe(3);
    expect(changes).toEqual(avm1 ? [3, 4, 2, 3] : [4, 2, 3]);
    expect(document.activeElement).toBe(textarea);
    expect([textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection]).toEqual([1, 5, 'backward']);
  });

  it('wheel-scrolls the authored Plazma Burst 2 read-only Canvas field after a primary press', async () => {
    const source = readFileSync(new URL('../../Swf/plazma-burst-2.swf', import.meta.url));
    const { doc, diagnostics } = await parse(source);
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    selected.set(1213, symbolTable.get(1213));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, draws, dispatchCanvas, runtime } = mountMovie(false, {
      frames: [{ places: [{ depth: 1, characterId: 1213, name: 'notice' }] }], characters,
    }, { pointerEvents: true });
    timeline.enter();
    const field = root.notice;
    field.embedFonts = false;
    field.text = Array.from({ length: 24 }, (_, index) => 'row' + (index + 1)).join('\n');
    const changes = [];
    field.addEventListener(runtime.builtins.Event.SCROLL, event => changes.push([event.target, field.scrollV]));

    field.scrollV = 3;
    draws.length = 0;
    timeline.render();
    expect(draws[0]).toBe('row3');
    expect(changes).toEqual([]);
    field.scrollV = 1;
    timeline.render();

    const wheel = (deltaY = 2) => dispatchCanvas('wheel', { deltaY, deltaMode: 1 }).defaultPrevented;
    expect(wheel()).toBe(false);
    dispatchCanvas('pointerdown');
    field.mouseWheelEnabled = false;
    expect(wheel()).toBe(false);
    field.mouseWheelEnabled = true;
    draws.length = 0;
    expect(wheel()).toBe(true);
    expect(field.scrollV).toBe(3);
    expect(draws[0]).toBe('row3');
    expect(changes).toEqual([[field, 3]]);
    dispatchCanvas('pointerdown', { clientY: 0, clientX: 205 });
    expect(wheel()).toBe(false);
  });

  it('wheel-scrolls a script-created AS3 Canvas text field through the mouse fallback', () => {
    const { root, timeline, dispatchCanvas, draws, runtime } = mountMovie();
    const field = root.addChild(new runtime.builtins.TextField());
    Object.assign(field, { width: 80, height: 15, multiline: true, text: 'one\ntwo\nthree\nfour' });
    timeline.enter();
    dispatchCanvas('mousedown', { clientY: 8 });
    draws.length = 0;
    expect(dispatchCanvas('wheel', { clientY: 8, deltaY: 1, deltaMode: 1 }).defaultPrevented).toBe(true);
    expect(field.scrollV).toBe(2);
    expect(draws[0]).toBe('two');
  });

  it('keeps an authored button above a read-only Canvas text field in the wheel hit order', () => {
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    const record = { characterId: 3, depth: 1, matrix };
    const bounds = { x: 0, y: 0, w: 80, h: 22 };
    const { root, timeline, dispatchCanvas } = mountMovie(false, {
      frames: [{ places: [
        { depth: 1, characterId: 1, name: 'text', matrix },
        { depth: 2, characterId: 2, name: 'button', matrix },
      ] }],
      characters: {
        1: { type: 'text', kind: 'edit', readOnly: true, multiline: true, bounds, text: 'one\ntwo\nthree\nfour' },
        2: { type: 'button', buttonStates: { up: [record] }, buttonHitStates: [record] },
        3: { type: 'shape', bounds, draws: [{ fill: { type: 'solid', color: '#f00' },
          path: [['M', 0, 0], ['L', 80, 0], ['L', 80, 22], ['L', 0, 22], ['Z']] }] },
      },
    }, { pointerEvents: true });
    timeline.enter();
    const click = () => {
      const press = dispatchCanvas('pointerdown', { clientY: 8 });
      dispatchCanvas('pointerup', { clientY: 8 });
      return press.defaultPrevented;
    };
    const wheel = () => dispatchCanvas('wheel', { clientY: 8, deltaY: 1, deltaMode: 1 }).defaultPrevented;
    expect(click()).toBe(true);
    expect(wheel()).toBe(false);
    expect(root.text.scrollV).toBe(1);

    root.button.visible = false;
    timeline.render();
    expect(wheel()).toBe(false);
    click();
    expect(wheel()).toBe(true);
    expect(root.text.scrollV).toBe(2);
    root.button.visible = true;
    timeline.render();
    expect(wheel()).toBe(false);
    expect(root.text.scrollV).toBe(2);
  });

  it('updates an authored input’s family in place and restores its linked embedded face', () => {
    const { root, timeline, controls, document } = mountMovie(true, {
      frames: [{ places: [{ depth: 1, characterId: 1, name: 'entry' }] }],
      characters: {
        1: { type: 'text', kind: 'edit', editable: true, text: 'typed', font: 'Linked Native', outlineFontId: 2,
          fontSize: 12, bounds: { x: 0, y: 0, w: 130, h: 30 } },
        2: { type: 'font', name: 'Linked Native', codes: [116], layout: { advances: [640], ascent: 896, descent: 128 } },
      },
      loaded: { 2: { family: 'swoof-linked-native' } },
    });
    timeline.enter();
    const [input] = controls();
    const linkedFamily = '"swoof-linked-native", "Linked Native", Arial, sans-serif';
    expect(input.style.fontFamily).toBe(linkedFamily);
    input.focus();
    input.setSelectionRange(1, 4, 'backward');

    root.entry.setTextFormat({ font: 'Courier New' });
    timeline.render();
    expect(input.style.fontFamily).toBe('"Courier New", Arial, sans-serif');

    root.entry.setTextFormat({ font: 'Linked Native' });
    timeline.render();
    expect(input.style.fontFamily).toBe(linkedFamily);

    root.entry.embedFonts = false;
    timeline.render();
    expect(input.style.fontFamily).toBe('"Linked Native", Arial, sans-serif');
    expect(controls()).toEqual([input]);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([1, 4, 'backward']);
  });

  it('transforms an authored input’s local field bounds with its placement', () => {
    const { root, timeline, controls } = mountMovie(true, {
      frames: [{ places: [{ depth: 1, characterId: 1, name: 'field', matrix: { a: 0, b: 2, c: -3, d: 0, tx: 400, ty: 600 } }] }],
      characters: {
        1: { type: 'text', kind: 'edit', editable: true, text: 'typed', fontSize: 6.5, bounds: { x: 4, y: -2, w: 7, h: 5 } },
      },
    });
    timeline.enter();
    const [input] = controls();
    expect(input.value).toBe('typed');
    expect(input.style).toMatchObject({ left: '0px', top: '0px', width: '7px', height: '5px', fontSize: '6.5px',
      transform: 'matrix(0,2,-3,0,26,38)', opacity: '1' });
    root.field.alpha = 0;
    timeline.render();
    expect(controls()).toHaveLength(0);
  });

  it('clips an authored input to its exposed area under later Button artwork and clears stale focus', () => {
    const rect = (width, height) => ({
      type: 'shape',
      draws: [{ fill: { type: 'solid', color: '#fff' },
        path: [['M', 0, 0], ['L', width, 0], ['L', width, height], ['L', 0, height], ['Z']] }],
    });
    const { root, timeline, controls, document, selection } = mountMovie(true, {
      frames: [{ places: [
        { depth: 1, characterId: 1 },
        { depth: 2, characterId: 2, name: 'field' },
        { depth: 3, characterId: 3, name: 'button' },
      ] }],
      characters: {
        1: rect(100, 20),
        2: { type: 'text', kind: 'edit', editable: true, text: 'shown', bounds: { x: 4, y: 0, w: 70, h: 20 } },
        3: { type: 'button', buttonUp: { characterId: 4 }, buttonHitStates: [{ characterId: 1 }] },
        4: rect(40, 20),
      },
    });
    timeline.enter();
    const [input] = controls();
    expect(input.style.clipPath).toBe('path("M36 0H70V20H36Z")');
    input.focus();
    expect(selection.getFocus()).toBe('_level0.field');

    const cover = root.createEmptyMovieClip('cover', 4);
    cover.beginFill(0x000000, 100);
    cover.drawRect(0, 0, 100, 20);
    timeline.render();
    expect(controls()).toHaveLength(0);
    expect(document.activeElement).toBeNull();
    expect(selection.getFocus()).toBeNull();

    cover.alpha = 50;
    root.button.visible = false;
    timeline.render();
    const [uncovered] = controls();
    expect(uncovered.style.clipPath).toBe('');
    expect(uncovered.value).toBe('shown');
  });

  it('clips stage-created input under a later programmatic button but keeps it under translucent artwork', () => {
    const { root, runtime, timeline, controls } = mountMovie();
    const { TextField, SimpleButton, Shape } = runtime.builtins;
    const field = root.addChild(new TextField());
    field.type = 'input'; field.width = 50; field.height = 10;
    const art = new Shape();
    art.graphics.beginFill(0x000000);
    art.graphics.drawRect(10, 0, 20, 10);
    const button = root.addChild(new SimpleButton());
    button.upState = art;
    timeline.render();
    const [input] = controls();
    expect(input.style.clipPath).toBe('path("M0 0H10V10H0Z M30 0H50V10H30Z")');

    button.alpha = 0.5;
    timeline.render();
    expect(controls()).toEqual([input]);
    expect(input.style.clipPath).toBe('');
  });

  it('paints read-only AVM1 fields with their authored content and live bindings on Canvas', () => {
    const bounds = { x: 0, y: 0, w: 130, h: 22 };
    const { root, timeline, controls, draws, textColors } = mountMovie(true, {
      frames: [{ places: [{ depth: 1, characterId: 1 }, { depth: 2, characterId: 2, name: 'caption' }] }],
      characters: {
        1: { type: 'text', kind: 'edit', editable: false, text: 'Title', color: '#ac1500', bounds },
        2: { type: 'text', kind: 'edit', editable: false, html: true, text: '<b>Caption</b>', color: '#5040ac', bounds, variableName: 'label' },
      },
    });
    timeline.enter();
    expect(draws).toContain('Title');
    expect(draws).toContain('Caption');
    expect(textColors[draws.indexOf('Title')]).toBe('#ac1500');
    expect(textColors[draws.indexOf('Caption')]).toBe('#5040ac');
    expect(controls()).toHaveLength(0);
    expect(root.caption.text).toBe('Caption');
    root.caption.text = 'Updated';
    timeline.render();
    expect(draws).toContain('Updated');
    root.label = '<i>Variable</i>';
    timeline.render();
    expect(draws).toContain('Variable');
  });

  it('mounts AS3 input, applies pending focus and selection, and keeps the overlay through reordering', () => {
    const { runtime, root, timeline, document, controls, draws } = mountMovie();
    const { Sprite, TextField, TextEvent } = runtime.builtins;
    const parent = root.addChild(new Sprite());
    parent.x = 20;
    parent.scaleX = 2;
    const field = parent.addChild(new TextField());
    field.type = 'input';
    field.x = 4; field.y = 5; field.width = 60; field.height = 20;
    field.text = 'name';
    field.maxChars = 8;
    field.setSelection(1, 3);
    runtime.stage.focus = field;
    timeline.render();

    const [input] = controls();
    expect(input.style.transform).toBe('matrix(2,0,0,1,28,5)');
    expect(input.value).toBe('name');
    expect(field.maxChars).toBe(8);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
    expect(draws).not.toContain('name');

    const cancelTyping = event => event.preventDefault();
    field.addEventListener(TextEvent.TEXT_INPUT, cancelTyping);
    expect(input.dispatch('beforeinput', { data: 'x' }).defaultPrevented).toBe(true);
    field.removeEventListener(TextEvent.TEXT_INPUT, cancelTyping);
    input.value = 'saved';
    input.setSelectionRange(5, 5);
    input.dispatch('input');
    expect(field.text).toBe('saved');
    expect(field.caretIndex).toBe(5);

    const extra = new TextField();
    extra.type = 'input';
    expect([extra.width, extra.height]).toEqual([100, 100]);
    parent.addChildAt(extra, 0);
    timeline.render();
    expect(field._swoofOverlayElement).toBe(input);
    expect(document.activeElement).toBe(input);

    field.multiline = true;
    timeline.render();
    const textarea = field._swoofOverlayElement;
    expect(textarea.tag).toBe('textarea');
    expect(textarea.selectionStart).toBe(5);
    expect(document.activeElement).toBe(textarea);
    expect(runtime.stage.focus).toBe(field);

    field.type = 'dynamic';
    timeline.render();
    expect(controls()).not.toContain(textarea);
    expect(document.activeElement).toBeNull();
    expect(runtime.stage.focus).toBeNull();
    expect(draws).toContain('saved');
  });

  it('filters paste before insertion and counts UTF-16 length without splitting characters', () => {
    const { runtime, root, timeline, controls } = mountMovie();
    const { TextField, TextEvent, Event } = runtime.builtins;
    const field = root.addChild(new TextField());
    field.type = 'input';
    field.restrict = 'A-Z0-9^4-6';
    field.maxChars = 4;
    const events = [];
    field.addEventListener(TextEvent.TEXT_INPUT, event => events.push(['input', event.text]));
    field.addEventListener(Event.CHANGE, () => events.push(['change', field.text]));
    timeline.render();
    const [input] = controls();
    const paste = input.dispatch('beforeinput', {
      inputType: 'insertFromPaste',
      dataTransfer: { getData: () => 'ab4🚀9c' },
    });
    expect(paste.defaultPrevented).toBe(true);
    expect(field.text).toBe('AB9C');
    expect(input.selectionStart).toBe(4);
    expect(events).toEqual([['input', 'ab4🚀9c'], ['change', 'AB9C']]);

    field.restrict = '😀-🙏';
    field.maxChars = 3;
    field.text = 'SCRIPT TOO LONG!';
    timeline.render();
    expect(input.value).toBe('SCRIPT TOO LONG!');
    input.setSelectionRange(0, input.value.length);
    input.dispatch('beforeinput', { data: '😀😎', inputType: 'insertText' });
    expect(input.value).toBe('😀');
    expect(field.length).toBe(2);
    expect(input.selectionStart).toBe(2);

    field.restrict = '';
    input.setSelectionRange(0, 2);
    input.dispatch('beforeinput', { data: 'z', inputType: 'insertText' });
    expect(input.value).toBe('😀');
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 2]);
    expect(events.at(-1)).toEqual(['input', 'z']);

    field.restrict = '0-9';
    field.maxChars = 4;
    field.text = 'X€Y';
    timeline.render();
    input.setSelectionRange(1, 2);
    input.dispatch('beforeinput', { data: '314', inputType: 'insertText' });
    expect(field.text).toBe('X31Y');
    expect(input.selectionStart).toBe(3);
  });

  it('handles escaped restriction operators and accepts unrestricted deletion', () => {
    const { runtime, root, timeline, controls } = mountMovie();
    const field = root.addChild(new runtime.builtins.TextField());
    field.type = 'input';
    field.restrict = String.raw`\^\-\\é`;
    timeline.render();
    const [input] = controls();
    input.dispatch('beforeinput', { data: 'a^-\\é😀', inputType: 'insertText' });
    expect(field.text).toBe('^-\\é');
    field.text = 'script text';
    field.maxChars = 1;
    timeline.render();
    input.value = 'script tex';
    input.setSelectionRange(10, 10);
    input.dispatch('input', { inputType: 'deleteContentBackward' });
    expect(field.text).toBe('script tex');
  });

  it('rolls back a canceled edit when beforeinput cannot be canceled natively', () => {
    const { runtime, root, timeline, controls } = mountMovie();
    const { TextField, TextEvent, Event } = runtime.builtins;
    const field = root.addChild(new TextField());
    field.type = 'input';
    field.text = 'safe';
    timeline.render();
    const [input] = controls();
    input.setSelectionRange(1, 3, 'backward');
    field.addEventListener(TextEvent.TEXT_INPUT, event => event.preventDefault());
    const changes = [];
    field.addEventListener(Event.CHANGE, () => changes.push(field.text));
    input.dispatch('beforeinput', { data: 'z', inputType: 'insertReplacementText', cancelable: false });
    input.value = 'sze';
    input.setSelectionRange(2, 2);
    input.dispatch('input', { inputType: 'insertReplacementText' });
    expect(input.value).toBe('safe');
    expect(field.text).toBe('safe');
    expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([1, 3, 'backward']);
    expect(changes).toEqual([]);
  });

  it('keeps filtered, hidden, and detached fields out of the native overlay', () => {
    const { runtime, root, timeline, controls, draws } = mountMovie();
    const { TextField, BlurFilter } = runtime.builtins;
    const field = root.addChild(new TextField());
    field.type = 'input';
    field.text = 'fallback';
    field.filters = [new BlurFilter(4, 4)];
    timeline.render();
    expect(controls()).toHaveLength(0);
    expect(draws).toContain('fallback');

    field.filters = [];
    timeline.render();
    const [input] = controls();
    expect(input.value).toBe('fallback');
    field.visible = false;
    timeline.render();
    expect(controls()).toHaveLength(0);

    field.visible = true;
    timeline.render();
    const [visibleInput] = controls();
    visibleInput.focus();
    root.removeChild(field);
    timeline.render();
    expect(controls()).toHaveLength(0);
    expect(runtime.stage.focus).toBeNull();
  });

  it('renders an AVM1-created field in its owned depth and bridges Selection and relative variables', () => {
    const { root, timeline, selection, controls, document, draws } = mountMovie(true);
    const owner = root.createEmptyMovieClip('panel', 2);
    owner.x = 7;
    owner.scaleX = 200;
    const field = owner.createTextField('entry', 3, 5, 3, 80, 24);
    expect(owner.entry).toBe(field);
    expect(field.getDepth()).toBe(3);
    expect(field.type).toBe('dynamic');
    field.text = 'canvas';
    timeline.render();
    expect(draws).toContain('canvas');
    expect(controls()).toHaveLength(0);

    field.type = 'input';
    field.variable = 'stored';
    owner.stored = 'preset';
    expect(selection.setFocus('_root.panel.entry')).toBe(true);
    timeline.render();
    const [input] = controls();
    expect(input.style.transform).toBe('matrix(2,0,0,1,17,3)');
    expect(input.value).toBe('preset');
    expect(field.text).toBe('preset');
    timeline.render();
    expect(owner.stored).toBe('preset');
    expect(document.activeElement).toBe(input);

    input.value = 'typed';
    input.setSelectionRange(1, 4, 'backward');
    input.dispatch('input');
    expect(owner.stored).toBe('typed');
    expect(field.text).toBe('typed');
    expect(selection.getCaretIndex()).toBe(1);
    selection.setSelection(0, 2);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 2]);

    field.restrict = '^0-9';
    field.maxChars = 7;
    const composed = [];
    field.onChanged = model => composed.push(['field', model.text]);
    field.addListener({ onChanged: model => composed.push(['listener', model.text]) });
    input.setSelectionRange(5, 5);
    input.dispatch('compositionstart');
    input.value = 'typed9あ';
    input.setSelectionRange(7, 7);
    input.dispatch('input', { inputType: 'insertCompositionText', isComposing: true });
    expect(field.text).toBe('typed');
    expect(owner.stored).toBe('typed');
    input.value = 'typed9あé';
    input.setSelectionRange(8, 8);
    input.dispatch('compositionend', { data: '9あé' });
    input.dispatch('input', { inputType: 'insertFromComposition' });
    expect(input.value).toBe('typedあé');
    expect(owner.stored).toBe('typedあé');
    expect(composed).toEqual([['field', 'typedあé'], ['listener', 'typedあé']]);

    const replacement = owner.createTextField('other', 3, 0, 0, 80, 24);
    timeline.render();
    expect(field.parent).toBeNull();
    expect(document.activeElement).toBeNull();
    expect(controls()).toHaveLength(0);
    expect(selection.getFocus()).toBeNull();
    expect(owner.other).toBe(replacement);
    replacement.removeTextField();
    expect(replacement.parent).toBeNull();
  });
});
