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
    Path2D: class { moveTo() {} lineTo() {} quadraticCurveTo() {} closePath() {} rect() {} } };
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
    ({ root, timeline, selection: ${avm1 ? 'Selection' : 'null'},
      member: ${avm1 ? '_member' : 'null'}, getProperty: ${avm1 ? '_getProperty' : 'null'} });
  `, sandbox);
  return { ...movie, runtime, document, canvas, ctx, hud, draws, textColors, dispatchCanvas, pressTab,
    controls: () => hud.children.filter(el => el.isConnected) };
}

describe('programmatic editable text overlays', () => {
  it('keeps the AVM1 new-text style separate until the next plain assignment', () => {
    const { root, runtime, timeline, document, controls } = mountMovie(true);
    root.createTextField('editor', 1, 10, 10, 120, 32);
    const field = root.editor;
    field.type = 'input';
    field.text = 'Current label';
    timeline.enter();
    const [editor] = controls();
    editor.focus();
    const oldStyle = { fontSize: editor.style.fontSize, color: editor.style.color };
    const next = new runtime.builtins.TextFormat('Arial', 24, 0xd83221);
    field.setNewTextFormat(next);
    next.size = 36;
    timeline.render();
    expect(editor.style).toMatchObject(oldStyle);
    expect(editor.value).toBe('Current label');
    expect(document.activeElement).toBe(editor);

    editor.blur();
    field.text = 'New label';
    timeline.render();
    expect(controls()[0]).toBe(editor);
    expect(editor.value).toBe('New label');
    expect(editor.style).toMatchObject({ fontSize: '24px', color: '#d83221' });
  });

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
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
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

  it('exposes the original Line Rider HTML mode to AVM1 text components', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/linerider1.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const plainId = 62, htmlId = 229;
    for (const id of [plainId, htmlId]) {
      const field = symbolTable.get(id);
      selected.set(id, field);
      if (field.fontId != null) selected.set(field.fontId, symbolTable.get(field.fontId));
    }
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, member } = mountMovie(true, { characters, frames: [{ places: [
      { characterId: htmlId, depth: 1, name: 'promptField' },
      { characterId: plainId, depth: 2, name: 'saveField' },
    ] }] });
    timeline.enter();
    expect(member(root.promptField, 'html')).toBe(true);
    expect(root.promptField.htmlText).toContain('<font');
    expect(root.promptField.text).toContain('Are you sure you want to delete the track?');
    expect(member(root.saveField, 'html')).toBe(false);
    expect(member(root.createTextField('created', 6, 0, 0, 50, 20), 'html')).toBe(false);
    root.saveField.html = true;
    root.saveField.htmlText = '<b>Track name</b>';
    expect(member(root.saveField, 'html')).toBe(true);
    expect(root.saveField.text).toBe('Track name');
    root.saveField.html = false;
    expect(member(root.saveField, 'html')).toBe(false);
  });

  it('keeps Motherload’s authored AVM1 password mode in sync across native input and Canvas', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Motherload.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const id = 176, dialog = 202;
    const selected = new SymbolTable();
    for (const characterId of [id, dialog, symbolTable.get(id).fontId]) {
      selected.set(characterId, symbolTable.get(characterId));
    }
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const placement = characters[dialog].frames[0].places.find(place => place.characterId === id);
    const { root, timeline, controls, member, draws } = mountMovie(true, {
      characters, frames: [{ places: [placement] }],
    });
    timeline.enter();
    root._x = -120;
    root._y = -160;
    timeline.render();
    const field = root.passInput;
    expect(member(field, 'password')).toBe(true);
    expect(controls()[0].type).toBe('password');
    field.text = 'Sample';
    field.password = false;
    timeline.render();
    expect(field.displayAsPassword).toBe(false);
    expect(controls()[0].type).toBe('text');

    field.type = 'dynamic';
    field.embedFonts = false;
    timeline.render();
    expect(draws.splice(0)).toContain('Sample');
    field.password = true;
    timeline.render();
    expect(field.displayAsPassword).toBe(true);
    expect(draws).toContain('******');
    expect(field.text).toBe('Sample');
    expect(member(root.createTextField('created', 20, 0, 0, 40, 20), 'password')).toBe(false);
  });

  it('paints the Nv2 level-name editor background in the native control and its Canvas fallback', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 1162;
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, document, ctx } = mountMovie(false, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 2, name: 'textfield_levelname' }] }],
    });
    timeline.enter();
    const [editor] = controls();
    const field = root.textfield_levelname;
    expect(editor.style.background).toBe('transparent');
    editor.focus();
    editor.setSelectionRange(1, 5, 'backward');

    // The original Editor constructor enables this field’s background.
    field.background = true;
    timeline.render();
    expect(editor.style.background).toBe('#ffffff');
    field.backgroundColor = 0x445566;
    timeline.render();
    expect(editor.style.background).toBe('#445566');
    field.background = false;
    timeline.render();
    expect(editor.style.background).toBe('transparent');
    expect(controls()[0] === editor).toBe(true);
    expect(document.activeElement === editor).toBe(true);
    expect([editor.selectionStart, editor.selectionEnd, editor.selectionDirection]).toEqual([1, 5, 'backward']);

    const fills = [];
    ctx.fillRect = (...bounds) => fills.push([ctx.fillStyle, ...bounds]);
    Object.assign(field, { mouseEnabled: false, background: true, width: 120, height: 33 });
    timeline.render();
    expect(field.type).toBe('input');
    expect(controls()).toHaveLength(0);
    expect(fills.splice(0)).toContainEqual(['#445566', 0, 0, 120, 33]);
    field.background = false;
    timeline.render();
    expect(fills).not.toContainEqual(['#445566', 0, 0, 120, 33]);
  });

  it.each([true, false])('routes authored AS3 editor movement through the stage with pointer events=%s', async pointerEvents => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const id = 1162;
    const selected = new SymbolTable();
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, dispatchCanvas, runtime, document } = mountMovie(false, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 2, name: 'textfield_levelname',
        matrix: { a: 1, b: 0.1, c: 0.2, d: 1, tx: 300, ty: 600 } }] }],
    }, { pointerEvents });
    timeline.enter();
    const [editor] = controls();
    const field = root.textfield_levelname;
    const { Point, Mouse, MouseEvent, Multitouch } = runtime.builtins;
    const move = pointerEvents ? 'pointermove' : 'mousemove';
    const down = pointerEvents ? 'pointerdown' : 'mousedown';
    const point = (x, y) => field.localToGlobal(new Point(x, y));
    const options = position => ({ clientX: position.x, clientY: position.y });
    dispatchCanvas(move, options(point(3, 3)));
    editor.focus();
    editor.setSelectionRange(1, 5, 'backward');

    const moves = [];
    let presses = 0;
    runtime.stage.addEventListener(MouseEvent.MOUSE_MOVE, event => moves.push(event));
    runtime.stage.addEventListener(MouseEvent.MOUSE_DOWN, () => { presses++; });
    editor.dispatch(move, options(point(8, 8)));
    const updated = point(13, 12);
    editor.dispatch(move, { ...options(updated), buttons: 1, shiftKey: true });
    expect(field.mouseX).toBeCloseTo(13, 8);
    expect(field.mouseY).toBeCloseTo(12, 8);
    expect(runtime.stage.mouseX).toBeCloseTo(updated.x, 8);
    expect(runtime.stage.mouseY).toBeCloseTo(updated.y, 8);
    expect(moves).toHaveLength(2);
    expect(moves[1].target).toBe(field);
    expect(moves[1].bubbles).toBe(true);
    expect(moves[1].localX).toBeCloseTo(13, 8);
    expect(moves[1].localY).toBeCloseTo(12, 8);
    expect(moves[1].stageX).toBeCloseTo(updated.x, 8);
    expect(moves[1].stageY).toBeCloseTo(updated.y, 8);
    expect(moves[1].buttonDown).toBe(true);
    expect(moves[1].shiftKey).toBe(true);

    editor.dispatch(move, { ...options(point(21, 10)), isPrimary: false });
    Multitouch.mapTouchToMouse = false;
    editor.dispatch(move, { ...options(point(21, 10)), isPrimary: true, pointerType: 'touch' });
    expect(field.mouseX).toBeCloseTo(13, 8);
    const press = editor.dispatch(down, { ...options(point(15, 14)), button: 0, buttons: 1 });
    expect(field.mouseX).toBeCloseTo(15, 8);
    expect(field.mouseY).toBeCloseTo(14, 8);
    expect(press.defaultPrevented).toBe(false);
    expect(Mouse._isDown).toBe(false);
    expect(moves).toHaveLength(2);
    expect(presses).toBe(0);
    expect(document.activeElement).toBe(editor);
    expect([editor.selectionStart, editor.selectionEnd, editor.selectionDirection]).toEqual([1, 5, 'backward']);
  });

  it.each([true, false])('resizes the authored Nv2 text viewport in place and on Canvas with AVM1=%s', async avm1 => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 1162;
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, document, ctx, draws, dispatchCanvas } = mountMovie(avm1, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 2, name: 'textfield_levelname' }] }],
    }, { pointerEvents: true });
    timeline.enter();
    const [editor] = controls();
    const field = root.textfield_levelname;
    expect([editor.style.width, editor.style.height]).toEqual(['360.95px', '15px']);
    const transform = editor.style.transform;
    editor.focus();
    editor.setSelectionRange(1, 5, 'backward');
    field.width = 120;
    field.height = 33;
    timeline.render();
    expect([editor.style.width, editor.style.height, editor.style.transform]).toEqual(['120px', '33px', transform]);
    expect(controls()[0] === editor).toBe(true);
    expect(document.activeElement === editor).toBe(true);
    expect([editor.selectionStart, editor.selectionEnd, editor.selectionDirection]).toEqual([1, 5, 'backward']);

    const paintRects = [];
    ctx.rect = (...values) => paintRects.push(values);
    Object.assign(field, { type: 'dynamic', multiline: true, text: 'one\ntwo\nthree\nfour\nfive' });
    timeline.render();
    expect(paintRects).toContainEqual([0, 0, 120, 33]);
    expect(controls()).toHaveLength(0);
    if (avm1) {
      expect(timeline.pickAvm1CanvasText(100, 25) === field).toBe(true);
      expect(timeline.pickAvm1CanvasText(130, 5)).toBeNull();
    } else {
      dispatchCanvas('pointerdown', { clientX: 100, clientY: 25 });
      expect(dispatchCanvas('wheel', { clientX: 100, clientY: 25, deltaY: 1, deltaMode: 1 }).defaultPrevented).toBe(true);
      expect(field.scrollV).toBe(2);
      dispatchCanvas('pointerdown', { clientX: 130, clientY: 5 });
      expect(dispatchCanvas('wheel', { clientX: 130, clientY: 5, deltaY: 1, deltaMode: 1 }).defaultPrevented).toBe(false);
    }

    field.width = 0;
    draws.length = 0;
    timeline.render();
    expect(draws).toEqual([]);
    field.type = 'input';
    timeline.render();
    expect(controls()).toHaveLength(0);
    field.width = 40;
    timeline.render();
    const [restored] = controls();
    expect([restored.style.width, restored.style.height, restored.style.transform]).toEqual(['40px', '33px', transform]);
  });

  it.each([true, false])('uses live alignment on the authored Nv2 text field with AVM1=%s', async avm1 => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 1162;
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, document, ctx } = mountMovie(avm1, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 2, name: 'textfield_levelname' }] }],
    });
    timeline.enter();
    const field = root.textfield_levelname;
    Object.assign(field, { text: 'ABC', width: 120, height: 40 });
    timeline.render();
    const [editor] = controls();
    expect(editor.style.textAlign).toBe('left');
    editor.focus();
    const applyAlign = align => field.setTextFormat(Object.assign(field.getTextFormat(), { align }));
    applyAlign('center');
    timeline.render();
    expect(editor.style.textAlign).toBe('center');
    expect(document.activeElement === editor).toBe(true);

    const draws = [];
    ctx.fillText = (text, x) => draws.push([text, x]);
    field.type = 'dynamic';
    timeline.render();
    expect(draws.splice(0)).toEqual([['ABC', 51]]);
    field.htmlText = '<p align="right">ABC</p>';
    timeline.render();
    expect(draws.splice(0)).toEqual([['ABC', 102]]);
    field.defaultTextFormat = Object.assign(field.getTextFormat(), { align: null });
    field.text = 'ABC';
    timeline.render();
    expect(draws).toEqual([['ABC', 0]]);
  });

  it.each([true, false])('applies live Nv2 paragraph spacing while retaining measured scrolling with AVM1=%s', async avm1 => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 1162;
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, document, ctx } = mountMovie(avm1, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 2, name: 'textfield_levelname' }] }],
    });
    timeline.enter();
    const field = root.textfield_levelname;
    Object.assign(field, { width: 120, height: 52 });
    const [editor] = controls();
    Object.assign(editor, { clientWidth: 118, scrollWidth: 154 });
    editor.focus();
    editor.setSelectionRange(1, 5, 'backward');
    const scroll = avm1 ? 'hscroll' : 'scrollH';
    const setSpacing = (leftMargin, rightMargin, indent) => {
      field.setTextFormat(Object.assign(field.getTextFormat(), { leftMargin, rightMargin, indent }));
    };
    field[scroll] = 26;
    timeline.render();
    expect([field.maxScrollH, editor.scrollLeft]).toEqual([36, 26]);

    setSpacing(12, 15, 7);
    editor.scrollWidth = 181;
    timeline.render();
    expect([editor.style.paddingLeft, editor.style.paddingRight, editor.style.textIndent]).toEqual(['13px', '16px', '7px']);
    expect([field.maxScrollH, field[scroll], editor.scrollLeft]).toEqual([63, 26, 26]);
    field[scroll] = 1000;
    timeline.render();
    expect(editor.scrollLeft).toBe(63);

    setSpacing(0, 0, 0);
    editor.scrollWidth = 154;
    timeline.render();
    expect([editor.style.paddingLeft, editor.style.paddingRight, editor.style.textIndent]).toEqual(['1px', '1px', '0px']);
    expect([field.maxScrollH, field[scroll], editor.scrollLeft]).toEqual([36, 36, 36]);
    expect(controls()[0] === editor).toBe(true);
    expect(document.activeElement === editor).toBe(true);
    expect([editor.selectionStart, editor.selectionEnd, editor.selectionDirection]).toEqual([1, 5, 'backward']);

    const draws = [];
    ctx.fillText = (text, x) => draws.push([text, x]);
    Object.assign(field, { type: 'dynamic', wordWrap: true, text: 'ABCDEFGHIJKLMNO' });
    setSpacing(12, 15, 7);
    timeline.render();
    expect(draws).toEqual([['ABCDEFGHIJKLMN', 19], ['O', 12]]);
  });

  it.each([true, false])('uses the authored Nv2 border and live border color with AVM1=%s', async avm1 => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 1162;
    selected.set(id, symbolTable.get(id));
    expect(selected.get(id).border).toBe(true);
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, document, ctx } = mountMovie(avm1, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 2, name: 'textfield_levelname' }] }],
    });
    timeline.enter();
    const field = root.textfield_levelname;
    const [editor] = controls();
    expect([field.border, field.borderColor, editor.style.border]).toEqual([true, 0, '1px solid #000000']);
    editor.focus();
    editor.setSelectionRange(1, 5, 'backward');
    field.setTextFormat(Object.assign(field.getTextFormat(), { leftMargin: 5, rightMargin: 7 }));
    timeline.render();
    expect([editor.style.paddingLeft, editor.style.paddingRight]).toEqual(['6px', '8px']);

    Object.assign(field, { border: false, borderColor: 0x445566 });
    timeline.render();
    expect([editor.style.border, editor.style.paddingLeft, editor.style.paddingRight]).toEqual(['none', '5px', '7px']);
    field.border = true;
    timeline.render();
    expect([editor.style.border, editor.style.paddingLeft, editor.style.paddingRight]).toEqual(['1px solid #445566', '6px', '8px']);
    expect(controls()[0] === editor).toBe(true);
    expect(document.activeElement === editor).toBe(true);
    expect([editor.selectionStart, editor.selectionEnd, editor.selectionDirection]).toEqual([1, 5, 'backward']);

    const strokes = [];
    editor.blur();
    ctx.strokeRect = () => strokes.push(ctx.strokeStyle);
    field.type = 'dynamic';
    timeline.render();
    expect(strokes.splice(0)).toEqual(['#445566']);
    field.border = false;
    timeline.render();
    expect(strokes).toEqual([]);
  });

  it.each([true, false])('keeps live device fonts when an authored Nv2 field moves to Canvas with AVM1=%s', async avm1 => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 1162;
    const edit = symbolTable.get(id);
    const font = symbolTable.get(edit.fontId);
    selected.set(id, edit);
    selected.set(edit.fontId, font);
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, ctx } = mountMovie(avm1, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 2, name: 'textfield_levelname' }] }],
    });
    timeline.enter();
    const field = root.textfield_levelname;
    const applyFont = family => field.setTextFormat(Object.assign(field.getTextFormat(), { font: family }));
    Object.assign(field, { embedFonts: false, text: 'ABC' });
    applyFont('Courier New');
    timeline.render();
    expect(controls()[0].style.fontFamily).toBe('"Courier New", Arial, sans-serif');

    const device = [], outlines = [];
    ctx.fillText = text => device.push([text, ctx.font]);
    ctx.fill = outline => outlines.push(outline);
    field.type = 'dynamic';
    timeline.render();
    expect(device.splice(0)).toEqual([['ABC', '16px "Courier New"']]);

    field.htmlText = '<font face="Georgia">ABC</font>';
    timeline.render();
    expect(device.splice(0)).toEqual([['ABC', '16px "Georgia"']]);
    expect(outlines).toHaveLength(0);

    field.text = 'ABC';
    field.defaultTextFormat = Object.assign(field.getTextFormat(), { font: null });
    timeline.render();
    expect(device.splice(0)).toEqual([['ABC', `16px "${font.name}"`]]);
    field.embedFonts = true;
    timeline.render();
    expect(device).toEqual([]);
    expect(outlines).toHaveLength(3);
  });

  it('maps the original N editor device font to monospace in native and Canvas text', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/N.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    for (const id of [591, 593]) {
      const edit = symbolTable.get(id);
      const font = symbolTable.get(edit.fontId);
      expect(edit.useOutlines).toBe(false);
      expect(font.name).toBe('_typewriter');
      selected.set(id, edit);
      selected.set(edit.fontId, font);
    }
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, ctx } = mountMovie(true, {
      characters,
      frames: [{ places: [
        { characterId: 591, depth: 1, name: 'editor' },
        { characterId: 593, depth: 2, name: 'label' },
      ] }],
    });
    timeline.enter();
    const painted = [];
    ctx.fillText = text => painted.push([text, ctx.font]);
    timeline.render();
    const [editor] = controls();
    expect(root.editor.defaultTextFormat.font).toBe('_typewriter');
    expect(editor.style.fontFamily).toBe('monospace');
    expect(painted.splice(0)).toContainEqual([' demo data', '8px monospace']);

    root.editor.defaultTextFormat.font = '_serif';
    root.label.defaultTextFormat.font = '_sans';
    timeline.render();
    expect(controls()[0]).toBe(editor);
    expect(editor.style.fontFamily).toBe('serif');
    expect(painted).toContainEqual([' demo data', '8px sans-serif']);
  });

  it('preserves the original Boxhead 2Play username spacing in the native input', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/boxhead_2play.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const textId = 373;
    const edit = symbolTable.get(textId);
    expect(edit).toMatchObject({ readOnly: false, html: true });
    expect(edit.initialText).toContain('letterSpacing="-2.000000"');
    const selected = new SymbolTable();
    for (const id of [textId, edit.fontId]) selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, document, controls } = mountMovie(true, {
      characters,
      frames: [{ places: [{ characterId: textId, depth: 2, name: 'mUsername' }] }],
    });
    timeline.enter();
    timeline.render();
    const field = root.mUsername;
    const [editor] = controls();
    expect(editor.value).toBe('<ENTER NAME>');
    expect(editor.style.letterSpacing).toBe('-2px');
    editor.focus();
    editor.setSelectionRange(1, 6, 'backward');

    field.defaultTextFormat.letterSpacing = -3;
    timeline.render();
    expect(editor.style.letterSpacing).toBe('-2px');
    field.htmlText = '<font letterSpacing="-2">&lt;ENTER</font> NAME&gt;';
    timeline.render();
    expect(editor.style.letterSpacing).toBe('-3px');
    field.text = field.text;
    timeline.render();
    expect(editor.style.letterSpacing).toBe('-3px');
    field.defaultTextFormat.letterSpacing = null;
    timeline.render();
    expect(editor.style.letterSpacing).toBe('');
    expect(controls()[0]).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect([editor.selectionStart, editor.selectionEnd, editor.selectionDirection]).toEqual([1, 6, 'backward']);
  });

  it.each([
    ['archive/Swf/boxhead_2play.swf', 373, true, '<ENTER NAME>'],
    ['archive/flasharchive/Avalanche.swf', 95, false, 'Press Space to Continue'],
  ])('applies authored kerning in the native and device Canvas paths for %s EditText %i', async (file, textId, kerning, label) => {
    const { doc, diagnostics } = await parse(readFileSync(file));
    const { symbolTable } = decode(doc, diagnostics);
    const edit = symbolTable.get(textId);
    expect(edit).toMatchObject({ readOnly: false, html: true });
    expect(edit.initialText).toContain(`kerning="${kerning ? 1 : 0}"`);
    const font = symbolTable.get(edit.fontId);
    if (kerning) expect(font.layout.kerning).toContainEqual([78, 65, -280]);
    const selected = new SymbolTable();
    selected.set(textId, edit);
    selected.set(edit.fontId, font);
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, ctx } = mountMovie(true, {
      characters,
      frames: [{ places: [{ characterId: textId, depth: 2, name: 'field' }] }],
    });
    timeline.enter();
    timeline.render();
    const field = root.field;
    const [editor] = controls();
    const authored = kerning ? 'normal' : 'none';
    const replacement = kerning ? 'none' : 'normal';
    expect(editor.value).toBe(label);
    expect(editor.style.fontKerning).toBe(authored);

    field.defaultTextFormat.kerning = !kerning;
    timeline.render();
    expect(editor.style.fontKerning).toBe(authored);
    field.htmlText = `<font kerning="${kerning ? 1 : 0}">first</font> second`;
    timeline.render();
    expect(editor.style.fontKerning).toBe(replacement);
    field.htmlText = edit.initialText;
    field.type = 'dynamic';
    field.embedFonts = false;

    ctx.fontKerning = 'auto';
    ctx.letterSpacing = '0px';
    const measured = [], painted = [];
    ctx.measureText = text => {
      if (text === label) measured.push(ctx.fontKerning);
      return { width: text.length * 6 };
    };
    ctx.fillText = text => painted.push([text, ctx.fontKerning]);
    function expectCanvasMode(mode) {
      measured.length = painted.length = 0;
      timeline.render();
      expect(measured).toContain(mode);
      expect(painted).toContainEqual([label, mode]);
    }
    expectCanvasMode(authored);
    field.text = field.text;
    expectCanvasMode(replacement);
    field.defaultTextFormat.kerning = null;
    expectCanvasMode('auto');
    field.type = 'input';
    timeline.render();
    expect(controls()[0].style.fontKerning).toBe('');
  });

  it.each([
    ['archive/Swf/plazma-burst-2.swf', 1107, false, 1, 'pixel', -104, 400],
    ['archive/Swf/raze-3.swf', 3091, false, 2, 'subpixel', -200, 400],
    ['archive/Swf/boxhead_2play.swf', 373, true, 2, 'subpixel', 0, 0],
  ])('exposes authored CSMTextSettings from %s EditText %i before paint', async (file, textId, avm1, gridFit, gridFitType, thickness, sharpness) => {
    const { doc, diagnostics } = await parse(readFileSync(file));
    const { symbolTable } = decode(doc, diagnostics);
    const edit = symbolTable.get(textId);
    expect(edit.csmTextSettings).toEqual({ useFlashType: 1, gridFit, thickness, sharpness });
    const selected = new SymbolTable();
    selected.set(textId, edit);
    selected.set(edit.fontId, symbolTable.get(edit.fontId));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, runtime } = mountMovie(avm1, {
      characters,
      frames: [{ places: [{ characterId: textId, depth: 2, name: 'field' }] }],
    });
    timeline.enter();
    const field = root.field;
    const { AntiAliasType, GridFitType } = runtime.packages.text;
    expect(typeof AntiAliasType).toBe('function');
    expect(typeof GridFitType).toBe('function');
    expect([AntiAliasType.NORMAL, AntiAliasType.ADVANCED]).toEqual(['normal', 'advanced']);
    expect([GridFitType.NONE, GridFitType.PIXEL, GridFitType.SUBPIXEL]).toEqual(['none', 'pixel', 'subpixel']);
    expect(field).toMatchObject({ antiAliasType: AntiAliasType.ADVANCED, gridFitType, thickness, sharpness });
    expect(new runtime.builtins.TextField()).toMatchObject({
      antiAliasType: AntiAliasType.NORMAL, gridFitType: GridFitType.PIXEL, thickness: 0, sharpness: 0,
    });

    const edits = { antiAliasType: AntiAliasType.NORMAL, gridFitType: GridFitType.NONE, thickness: 10, sharpness: -20 };
    Object.assign(field, edits);
    timeline.render();
    expect(field).toMatchObject(edits);
    expect(edit.csmTextSettings).toEqual({ useFlashType: 1, gridFit, thickness, sharpness });
  });

  it.each([true, false])('fits the authored Nv2 news ticker from its left edge with AVM1=%s', async avm1 => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 899;
    const edit = symbolTable.get(id);
    expect(edit).toMatchObject({ autoSize: false, wordWrap: false, readOnly: true });
    selected.set(id, edit);
    selected.set(edit.fontId, symbolTable.get(edit.fontId));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, runtime, ctx } = mountMovie(avm1, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 1, name: 'textfield' }] }],
    });
    timeline.enter();
    const field = root.textfield;
    const clips = [];
    ctx.rect = (...bounds) => clips.push(bounds);
    expect([field.width, field.height]).toEqual([10, 36]);

    // NewsTicker applies LEFT before assigning the item description.
    Object.assign(field, { autoSize: runtime.builtins.TextFieldAutoSize.LEFT, text: 'New levels are available', selectable: false });
    const longWidth = field.width;
    expect(longWidth).toBeGreaterThan(10);
    expect(longWidth).toBe(field.textWidth);
    expect(field.height).toBe(field.textHeight);
    timeline.render();
    expect(clips.splice(0)).toContainEqual([0, 0, longWidth, field.height]);
    expect(field.x).toBe(0);

    field.text = 'Next';
    const shortWidth = field.width;
    expect(shortWidth).toBeLessThan(longWidth);
    expect(shortWidth).toBe(field.textWidth);
    timeline.render();
    expect(clips.splice(0)).toContainEqual([0, 0, shortWidth, field.height]);

    field.autoSize = runtime.builtins.TextFieldAutoSize.NONE;
    expect([field.width, field.height]).toEqual([10, 36]);
    timeline.render();
    expect(clips).toContainEqual([0, 0, 10, 36]);
  });

  it('grows the authored Raze 3 changelog height while keeping its wrapping width', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/raze-3.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 3597;
    const edit = symbolTable.get(id);
    expect(edit).toMatchObject({ autoSize: false, wordWrap: true, readOnly: true });
    selected.set(id, edit);
    selected.set(edit.fontId, symbolTable.get(edit.fontId));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, runtime, ctx } = mountMovie(false, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 1, name: 'txt_versiontext' }] }],
    });
    timeline.enter();
    const field = root.txt_versiontext;
    const original = [field.width, field.height];
    const { LEFT, NONE } = runtime.builtins.TextFieldAutoSize;
    expect(field.autoSize).toBe(NONE);
    expect(original).toEqual([687.95, 51.2]);

    // The title enables LEFT before it assigns the version history.
    field.autoSize = LEFT;
    field.text = 'v1.0\n- Game is released!\n\nv1.1\n- Lower default graphics\n- Added premium content status';
    const fittedHeight = field.height;
    expect(field.width).toBe(original[0]);
    expect(fittedHeight).toBeGreaterThan(original[1]);
    expect(fittedHeight).toBe(field.textHeight);
    expect(field.maxScrollV).toBe(1);

    const clips = [];
    ctx.rect = (...bounds) => clips.push(bounds);
    timeline.render();
    expect(clips.splice(0)).toContainEqual([0, 0, original[0], fittedHeight]);
    field.width = 100;
    expect(field.height).toBeGreaterThan(fittedHeight);
    const narrowerHeight = field.height;
    timeline.render();
    expect(clips.splice(0)).toContainEqual([0, 0, 100, narrowerHeight]);

    field.text = 'v1.0';
    expect(field.height).toBeLessThan(narrowerHeight);
    timeline.render();
    expect(clips.splice(0)).toContainEqual([0, 0, 100, field.height]);

    field.autoSize = NONE;
    expect([field.width, field.height]).toEqual([100, original[1]]);
    timeline.render();
    expect(clips).toContainEqual([0, 0, 100, original[1]]);
  });

  it('sizes the authored Nv2 DynamicPrompt around its original center', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const edit = symbolTable.get(490);
    expect(edit).toMatchObject({ autoSize: false, wordWrap: false, readOnly: true });
    for (const id of [492, 491, 490, edit.fontId]) selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, runtime, ctx, pressTab } = mountMovie(false, {
      characters,
      frames: [{ places: [{ depth: 1, characterId: 492, name: 'prompt' }] }],
    }, { keyboardEvents: true });
    timeline.enter();
    const field = root.prompt.message.field;
    const clips = [];
    ctx.rect = (x, y, width, height) => {
      const transform = ctx.getTransform();
      clips.push({ width, height, left: transform.e, top: transform.f, center: transform.e + width * transform.a / 2 });
    };
    timeline.render();
    const originalClip = clips.pop();
    const original = [field.width, field.height, field.x];
    expect(original[0]).toBe(10.2);

    // DynamicPromptMediator sets CENTER, writes the message, and reads its width to size the backdrop.
    field.autoSize = runtime.builtins.TextFieldAutoSize.CENTER;
    field.text = 'publishing level';
    const longWidth = field.width;
    expect(longWidth).toBeGreaterThan(original[0]);
    expect(longWidth).toBe(field.textWidth);
    timeline.render();
    const expanded = clips.pop();
    expect(expanded.width).toBe(longWidth);
    expect(expanded.left).toBeLessThan(originalClip.left);
    expect(expanded.center).toBeCloseTo(originalClip.center);
    expect(field.x).toBe(original[2]);

    const paintedOrigin = field.globalToLocal({ x: expanded.left, y: expanded.top });
    const local = field.getBounds(field);
    expect(local.x).toBeCloseTo(paintedOrigin.x);
    expect(local.y).toBeCloseTo(paintedOrigin.y);
    expect(local.width).toBeCloseTo(expanded.width);
    expect(local.height).toBeCloseTo(expanded.height);
    const firstCharacter = field.getCharBoundaries(0);
    expect(firstCharacter.x).toBeCloseTo(local.x);
    expect(field.getCharIndexAtPoint(firstCharacter.x + firstCharacter.width / 2,
      firstCharacter.y + firstCharacter.height / 2)).toBe(0);
    const { stage } = runtime;
    const stageRect = field.getRect(stage);
    expect(stageRect.x).toBeCloseTo(expanded.left);
    expect(stageRect.y).toBeCloseTo(expanded.top);
    expect(stageRect.width).toBeCloseTo(expanded.width);
    expect(stageRect.height).toBeCloseTo(expanded.height);
    expect(field.hitTestPoint(expanded.left + 1, expanded.top + 1)).toBe(true);
    expect(field.hitTestPoint(expanded.left - 1, expanded.top + 1)).toBe(false);

    const nearby = root.addChild(new runtime.builtins.TextField());
    Object.assign(nearby, { x: expanded.left - 10, y: expanded.top, width: 5, height: 5, tabEnabled: true });
    field.tabEnabled = true;
    expect(field.hitTestObject(nearby)).toBe(false);
    expect(pressTab()).toBe(true);
    expect(stage.focus === nearby).toBe(true);
    expect(pressTab()).toBe(true);
    expect(stage.focus === field).toBe(true);
    root.removeChild(nearby);

    field.text = 'saved';
    expect(field.width).toBeLessThan(longWidth);
    timeline.render();
    const shrunk = clips.pop();
    expect(shrunk.width).toBe(field.width);
    expect(shrunk.left).toBeGreaterThan(expanded.left);
    expect(shrunk.center).toBeCloseTo(originalClip.center);

    field.autoSize = runtime.builtins.TextFieldAutoSize.NONE;
    expect([field.width, field.height, field.x]).toEqual(original);
    timeline.render();
    expect(clips.pop()).toEqual(originalClip);
  });

  it('uses the offset of the original N v2 credits field for local character queries', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const textId = 71;
    const edit = symbolTable.get(textId);
    const selected = new SymbolTable();
    for (const id of [textId, edit.fontId]) selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 400, ty: 300 };
    const { root, timeline, ctx } = mountMovie(false, {
      characters,
      frames: [{ places: [{ depth: 1, name: 'credits', characterId: textId, matrix }] }],
    });
    timeline.enter();
    const field = root.credits;
    const paintedGlyphs = [];
    ctx.fill = () => {
      const { e, f } = ctx.getTransform();
      paintedGlyphs.push(field.globalToLocal({ x: e, y: f }));
    };
    timeline.render();

    const bounds = field.getBounds(field);
    expect(bounds.x).toBe(59.9);
    expect(bounds.y).toBe(-2);
    const line = field.getLineMetrics(0);
    const glyph = field.getCharBoundaries(0);
    const firstPaint = paintedGlyphs[0];
    expect(line.x).toBeCloseTo(firstPaint.x);
    expect(glyph.x).toBeCloseTo(firstPaint.x);
    expect(glyph.y).toBeCloseTo(firstPaint.y - line.ascent);
    expect(field.getCharIndexAtPoint(firstPaint.x + glyph.width / 2,
      firstPaint.y - line.ascent + glyph.height / 2)).toBe(0);
    expect(field.getLineIndexAtPoint(bounds.x + 1, bounds.y + 0.5)).toBe(0);
    expect(field.getLineIndexAtPoint(bounds.x - 1, bounds.y + 0.5)).toBe(-1);
  });

  it('keeps authored hero-list formatting when Plazma Burst 2 applies a size-only TextFormat', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/plazma-burst-2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    for (const id of [1100, 1085, 1086, symbolTable.get(1085).fontId]) selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, runtime } = mountMovie(false, {
      characters,
      frames: [{ places: [{ depth: 1, characterId: 1100, name: 'hero' }] }],
    });
    timeline.enter();
    const { f1, f2 } = root.hero;
    const { TextFormat } = runtime.builtins;
    const sizeOnly = new TextFormat();
    sizeOnly.size = 10;
    expect(f1.getTextFormat()).toMatchObject({ font: 'DejaVu Sans Mono', align: 'left', leading: 2 });
    expect(f2.getTextFormat()).toMatchObject({ font: 'DejaVu Sans Mono', align: 'center', leading: 2 });

    // The original hero list clears the labels and reuses one size-only TextFormat.
    f1.text = f2.text = '';
    f1.setTextFormat(sizeOnly);
    f2.setTextFormat(sizeOnly);
    expect(f1.getTextFormat()).toMatchObject({ size: 10, font: 'DejaVu Sans Mono', align: 'left', leading: 2 });
    expect(f2.getTextFormat()).toMatchObject({ size: 10, font: 'DejaVu Sans Mono', align: 'center', leading: 2 });
    expect(sizeOnly).toMatchObject({ size: 10, font: null, align: null, leading: null });

    const initial = new TextFormat();
    Object.assign(initial, { bold: true, color: 0xffffff });
    f1.setTextFormat(initial);
    const override = new TextFormat();
    Object.assign(override, { align: 'right', leading: 0, bold: false, color: 0 });
    f1.setTextFormat(override);
    expect(f1.getTextFormat()).toMatchObject({ size: 10, font: 'DejaVu Sans Mono', align: 'right', leading: 0, bold: false, color: 0 });
    expect(f2.getTextFormat()).toMatchObject({ align: 'center', leading: 2, bold: null, color: null });

    f1.defaultTextFormat = new TextFormat();
    expect(f1.getTextFormat()).toMatchObject({ size: null, font: null, align: null, leading: null });
  });

  it('switches the focused Nv2 password field to a masked input using its live mode', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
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

  it('shows both original Avalanche instruction lines and keeps single-line input rules', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Avalanche.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const id = 96;
    const edit = symbolTable.get(id);
    expect(edit).toMatchObject({ readOnly: false, multiline: false, wordWrap: false });
    const first = 'Move: Left/Right';
    const second = 'Jump/Wall Jump: Up';
    expect(edit.initialText).toBe(first + '\r' + second);
    const selected = new SymbolTable();
    selected.set(id, edit);
    selected.set(edit.fontId, symbolTable.get(edit.fontId));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, document, controls } = mountMovie(true, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 1, name: 'instructions' }] }],
    });
    timeline.enter();
    const model = root.instructions;
    const [editor] = controls();
    const instructions = first + '\n' + second;
    expect(model.multiline).toBe(false);
    expect(editor.tag).toBe('textarea');
    expect(editor.wrap).toBe('off');
    expect(editor.style.whiteSpace).toBe('pre');
    expect(editor.value).toBe(instructions);

    const transform = () => editor.style.transform.slice(7, -1).split(',').map(Number);
    const [a, b, c, d, x, y] = transform();
    root._x = 30;
    root._y = 15;
    root._xscale = 150;
    root._yscale = 200;
    timeline.render();
    expect(controls()[0]).toBe(editor);
    expect(transform()).toEqual([a * 1.5, b * 2, c * 1.5, d * 2, x * 1.5 + 30, y * 2 + 15]);

    editor.focus();
    editor.setSelectionRange(instructions.length, instructions.length);
    expect(editor.dispatch('beforeinput', { inputType: 'insertLineBreak' }).defaultPrevented).toBe(true);
    expect(model.text).toBe(instructions);
    const paste = editor.dispatch('beforeinput', { inputType: 'insertFromPaste', data: '!\r\nOK' });
    expect(paste.defaultPrevented).toBe(true);
    timeline.render();
    expect(controls()[0]).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect(model.text).toBe(instructions + '!OK');
    expect(editor.value).toBe(model.text);
    expect(editor.selectionStart).toBe(model.text.length);
  });

  it.each([true, false])('samples the original Avalanche text field through its AVM1 camera with pointer events=%s', async pointerEvents => {
    const { doc, diagnostics } = await parse(readFileSync('archive/flasharchive/Avalanche.swf'));
    const { symbolTable, tags } = decode(doc, diagnostics);
    const id = 96;
    const selected = new SymbolTable();
    for (const characterId of [id, symbolTable.get(id).fontId, 107, 112]) {
      selected.set(characterId, symbolTable.get(characterId));
    }
    const { frames, characters } = buildDisplayList(tags, selected, diagnostics, { swfVersion: doc.header.version });
    const camera = frames[6].places.find(place => place.characterId === 112);
    const { root, timeline, controls, dispatchCanvas, document, runtime, member, getProperty } = mountMovie(true, {
      characters, frames: [{ places: [camera] }],
    }, { pointerEvents });
    timeline.enter();
    root._x = 20;
    root._y = 70;
    root._xscale = 90;
    root._yscale = 115;
    timeline.render();

    const editor = controls().find(control => control.value.includes('Jump/Wall Jump'));
    const field = editor._swoofTextField;
    expect(field._swoofCharacterId).toBe(id);
    expect(field.parent._swoofCharacterId).toBe(107);
    expect(field.parent.parent).toBe(root.vcam);
    const [a, b, c, d, tx, ty] = editor.style.transform.slice(7, -1).split(',').map(Number);
    const { x, y } = characters[id].bounds;
    const { Point, Matrix } = runtime.builtins;
    const local = new Point(x + 5, y + 5);
    const stage = new Point((a + c) * 5 + tx, (b + d) * 5 + ty);
    function expectPoint(actual, expected) {
      expect(actual).toBeInstanceOf(Point);
      expect(actual.x).toBeCloseTo(expected.x, 8);
      expect(actual.y).toBeCloseTo(expected.y, 8);
    }
    const moveEvent = pointerEvents ? 'pointermove' : 'mousemove';
    dispatchCanvas(moveEvent, { clientX: stage.x, clientY: stage.y });
    expectPoint(field.localToGlobal(local), stage);
    expectPoint(field.globalToLocal(stage), local);
    expect(member(field, '_xmouse')).toBeCloseTo(local.x, 8);
    expect(member(field, '_ymouse')).toBeCloseTo(local.y, 8);
    expect(getProperty(field, 20)).toBeCloseTo(local.x, 8);
    expect(getProperty(field, 21)).toBeCloseTo(local.y, 8);

    editor.focus();
    editor.setSelectionRange(0, 3);
    let broadcasts = 0;
    root.onMouseMove = () => { broadcasts++; };
    root.onMouseDown = () => { broadcasts++; };
    const editorPoint = new Point(stage.x + a * 10 + c * 5, stage.y + b * 10 + d * 5);
    editor.dispatch(moveEvent, { clientX: editorPoint.x, clientY: editorPoint.y });
    expect(member(field, '_xmouse')).toBeCloseTo(local.x + 10, 8);
    expect(member(field, '_ymouse')).toBeCloseTo(local.y + 5, 8);
    const rootPoint = root.globalToLocal({ x: editorPoint.x, y: editorPoint.y });
    expect(member(root, '_xmouse')).toBeCloseTo(rootPoint.x, 8);
    expect(member(root, '_ymouse')).toBeCloseTo(rootPoint.y, 8);

    editor.dispatch(moveEvent, { isPrimary: false, clientX: stage.x, clientY: stage.y });
    expect(member(field, '_xmouse')).toBeCloseTo(local.x + 10, 8);
    const down = editor.dispatch(pointerEvents ? 'pointerdown' : 'mousedown', {
      button: 0, clientX: stage.x, clientY: stage.y,
    });
    expect(down.defaultPrevented).toBe(false);
    expect(member(field, '_xmouse')).toBeCloseTo(local.x, 8);
    expect(member(field, '_ymouse')).toBeCloseTo(local.y, 8);
    expect(broadcasts).toBe(0);
    expect(document.activeElement).toBe(editor);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([0, 3]);

    const created = root.vcam.createTextField('created', 100, 2, 3, 20, 20);
    const skew = new Matrix(1, 0.3, 0.4, 1.2, 2, 3);
    created.transform.matrix = skew;
    const expected = root.vcam.localToGlobal(skew.transformPoint(local));
    expectPoint(created.localToGlobal(local), expected);
    expectPoint(created.globalToLocal(expected), local);
    expectPoint(local, new Point(x + 5, y + 5));
  });

  it.each([true, false])('accepts line breaks after switching a Plazma Burst 2 input to multiline with AVM1=%s', async avm1 => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/plazma-burst-2.swf'));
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
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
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
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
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
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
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
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/Nv2.swf'));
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
    ['archive/Swf/raze-3.swf', 3668, -2, 15.25],
    ['archive/flasharchive/N.swf', 591, 2, 11.2],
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

  it.each([true, false])('applies live Raze 3 text leading to native and Canvas rows with AVM1=%s', async avm1 => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/raze-3.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 3668;
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, document, ctx } = mountMovie(avm1, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 1, name: 'txt_inputname' }] }],
    });
    timeline.enter();
    const field = root.txt_inputname;
    Object.assign(field, { text: 'one\ntwo\nthree', width: 120, height: 25 });
    timeline.render();
    const [textarea] = controls();
    expect(textarea.style.lineHeight).toBe('15.25px');
    textarea.focus();
    textarea.setSelectionRange(1, 5, 'backward');
    const applyLeading = leading => field.setTextFormat(Object.assign(field.getTextFormat(), { leading }));

    applyLeading(8);
    Object.assign(textarea, { clientHeight: 25, scrollHeight: 76 });
    timeline.render();
    expect(textarea.style.lineHeight).toBe('25.25px');
    const scroll = avm1 ? 'scroll' : 'scrollV';
    field[scroll] = 2;
    timeline.render();
    expect(textarea.scrollTop).toBe(25.25);

    applyLeading(0);
    textarea.scrollHeight = 52;
    timeline.render();
    expect(textarea.style.lineHeight).toBe('17.25px');
    expect([field[scroll], textarea.scrollTop]).toEqual([2, 17.25]);
    expect(controls()[0] === textarea).toBe(true);
    expect(document.activeElement === textarea).toBe(true);
    expect([textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection]).toEqual([1, 5, 'backward']);

    const rows = [];
    ctx.fillText = (text, x, y) => rows.push([text, y]);
    Object.assign(field, { type: 'dynamic', height: 100 });
    applyLeading(8);
    timeline.render();
    expect(rows.splice(0)).toEqual([['one', 0], ['two', 26], ['three', 52]]);
    applyLeading(0);
    timeline.render();
    expect(rows).toEqual([['one', 0], ['two', 18], ['three', 36]]);
  });

  it.each([true, false])('keeps live textColor on the authored Plazma Burst 2 nickname field with AVM1=%s', async avm1 => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/plazma-burst-2.swf'));
    const { symbolTable } = decode(doc, diagnostics);
    const selected = new SymbolTable();
    const id = 1151;
    selected.set(id, symbolTable.get(id));
    const { characters } = buildDisplayList([], selected, diagnostics, { swfVersion: doc.header.version });
    const { root, timeline, controls, document, ctx } = mountMovie(avm1, {
      characters,
      frames: [{ places: [{ characterId: id, depth: 1, name: 'nickname' }] }],
    });
    timeline.enter();
    const field = root.nickname;
    field.text = 'Coder';
    timeline.render();
    const [editor] = controls();
    expect(editor.style.color).toBe('rgba(255,255,255,1)');
    editor.focus();
    editor.setSelectionRange(1, 4, 'backward');
    field.textColor = 0;
    timeline.render();
    expect(editor.style.color).toBe('#000000');
    field.textColor = 0x445566;
    timeline.render();
    expect(editor.style.color).toBe('#445566');
    expect(controls()[0] === editor).toBe(true);
    expect(document.activeElement === editor).toBe(true);
    expect([editor.selectionStart, editor.selectionEnd, editor.selectionDirection]).toEqual([1, 4, 'backward']);

    const paints = [];
    ctx.fillText = text => paints.push([text, ctx.fillStyle]);
    field.type = 'dynamic';
    timeline.render();
    expect(paints).toEqual([['Coder', '#445566']]);
  });

  it('applies authored horizontal margins within a Plazma Burst 2 native input’s bounds', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/plazma-burst-2.swf'));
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
    const source = readFileSync(new URL('../../archive/flasharchive/Super Smash Flash.swf', import.meta.url));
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
    const source = readFileSync(new URL('../../archive/Swf/plazma-burst-2.swf', import.meta.url));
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
