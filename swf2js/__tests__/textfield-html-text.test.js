import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { AVM1_RUNTIME_STUB } from '../transpiler/avm1/avm1-transpiler.js';
import { transpileActionScript } from '../transpiler/actionscript.js';

function makeRuntime() {
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

function makeContext() {
  const draws = [], underlines = [];
  return {
    draws, underlines, globalAlpha: 1,
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, transform() {}, setTransform() {},
    beginPath() {}, rect() {}, clip() {}, fillRect(x, y, w, h) { underlines.push([x, y, w, h]); }, strokeRect() {},
    measureText(text) { return { width: String(text).length * 8 }; },
    fillText(text, x, y) { draws.push({ text, x, y, font: this.font, fillStyle: this.fillStyle }); },
  };
}

describe('TextField.htmlText subset', () => {
  it('constructs the legacy TextField.StyleSheet used by AVM1 popups', () => {
    const { sheet, field, builtin } = runInNewContext(`${SWFLIB_SOURCE}\n${AVM1_RUNTIME_STUB}
      var sheet = _avm1NewMethod(globals.TextField, 'StyleSheet', []);
      var field = new globals.TextField();
      field.styleSheet = sheet;
      ({ sheet, field, builtin: __swoof_swflib.builtins.TextField });`);
    expect(field).toBeInstanceOf(builtin);
    expect(field.styleSheet).toBe(sheet);
    sheet.setStyle('.body', { color: '#000000' });
    expect(sheet.parseCSS('.title { font-family: Arial; }')).toBe(true);
    expect(sheet.getStyleNames()).toEqual(['.body', '.title']);
    expect(sheet.getStyle('.title')).toEqual({ fontFamily: 'Arial' });
    expect(sheet.parseCSS('unfinished {')).toBe(false);
    expect(builtin.StyleSheet).toBeUndefined();
  });

  it('resolves flash.text.StyleSheet and copies, merges, and transforms Flash CSS rules', () => {
    const { packages, builtins } = makeRuntime();
    const sheet = new packages.text.StyleSheet();
    expect(sheet).toBeInstanceOf(builtins.EventDispatcher);
    sheet.parseCSS('/* label defaults */ a { text-decoration: underline; } .uiLabel, .uiInfo { font-size: 12; margin-left: 2; }');
    sheet.parseCSS('.uiLabel { font-STYLE: italic; color: #102030; } div span { color: #ffffff; }');
    expect(sheet.styleNames).toEqual(['a', '.uiLabel', '.uiInfo']);
    const rule = sheet.getStyle('.uiLabel');
    expect(rule).toEqual({ fontSize: '12', marginLeft: '2', fontStyle: 'italic', color: '#102030' });
    expect(sheet.transform(rule)).toMatchObject({ size: 12, leftMargin: 2, italic: true, color: 0x102030 });
    rule.fontSize = '50';
    expect(sheet.getStyle('.uiLabel').fontSize).toBe('12');
    sheet.setStyle('.uiInfo', rule);
    rule.fontSize = '60';
    expect(sheet.getStyle('.uiInfo')).toMatchObject({ fontSize: '50' });
    sheet.setStyle('.uiInfo', null);
    expect(sheet.getStyle('.uiInfo')).toBeNull();
    sheet.clear();
    expect(sheet.styleNames).toEqual([]);
  });

  it('applies the Gun Game label selector to Canvas text, layout, and autosize', () => {
    const runtime = makeRuntime();
    const { StyleSheet, TextFieldAutoSize, TextField } = runtime.packages.text;
    const sheet = new StyleSheet();
    sheet.parseCSS('a{text-decoration: underline;} .uiAlertAction{color: #ffffff;text-align: center;font-family: Arial;font-size: 12;font-weight: bold;margin-left: 6;margin-right: 6;}');
    const field = new TextField();
    field.width = 100;
    field.styleSheet = sheet;
    field.text = '<span class="uiAlertAction"><a href="event:ok">OK</a></span>';
    expect(field.text).toBe('OK');
    const ctx = makeContext();
    runtime.renderDisplayTree(ctx, field);
    expect(ctx.draws).toEqual([expect.objectContaining({ text: 'OK', x: 42, font: 'bold 12px "Arial"' })]);
    expect(ctx.draws[0].fillStyle).toBe('#0000ee');
    expect(ctx.underlines).toHaveLength(1);
    expect(field._swoofLinkRegions[0].href).toBe('event:ok');

    field.autoSize = TextFieldAutoSize.LEFT;
    field.htmlText = '<span class="uiAlertAction">OK</span>';
    ctx.draws.length = 0;
    runtime.renderDisplayTree(ctx, field);
    expect(ctx.draws[0]).toMatchObject({ text: 'OK', x: 6, fillStyle: '#ffffff' });
    expect(field.width).toBe(28);
    sheet.parseCSS('.uiAlertAction{margin-right: 16}');
    expect(field.width).toBe(34);
  });

  it('paints b/i/u/font formatting and br/p line breaks while exposing plain text', () => {
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    field.width = 240;
    field.height = 100;
    field.htmlText = 'A <b>bold</b> <i>italic</i><br><u>under</u><font color="#ff0000" size="20" face="Verdana">red</font><p>next &amp; last</p>';
    const ctx = makeContext();

    runtime.renderDisplayTree(ctx, field);

    expect(field.text).toBe('A bold italic\nunderred\nnext & last');
    expect(ctx.draws.find((draw) => draw.text === 'bold').font).toMatch(/bold/);
    expect(ctx.draws.find((draw) => draw.text === 'italic').font).toMatch(/italic/);
    expect(ctx.draws.find((draw) => draw.text === 'red')).toMatchObject({ fillStyle: '#ff0000' });
    expect(ctx.draws.find((draw) => draw.text === 'red').font).toContain('20px "Verdana"');
    expect(ctx.underlines.length).toBeGreaterThan(0);
    expect(ctx.draws.find((draw) => draw.text === 'next & last').y)
      .toBeGreaterThan(ctx.draws.find((draw) => draw.text === 'under').y);
  });

  it('keeps ordinary text plain and switching to text clears HTML formatting mode', () => {
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    field.width = 200;
    field.height = 30;
    field.htmlText = '<b>formatted</b>';
    field.text = 'plain <b>literal</b>';
    const ctx = makeContext();

    runtime.renderDisplayTree(ctx, field);
    expect(ctx.draws).toHaveLength(1);
    expect(ctx.draws[0].text).toBe('plain <b>literal</b>');
    expect(ctx.draws[0].font).not.toMatch(/bold/);
    expect(field.htmlText).toBe(field.text);
  });

  it('paints overlapping plain-text color ranges without moving device glyphs', () => {
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    const format = new runtime.builtins.TextFormat();
    const ctx = makeContext();
    field.text = 'A😀B';
    runtime.renderDisplayTree(ctx, field);
    const metrics = field.getLineMetrics(0);
    ctx.draws.length = 0;

    format.color = 0xff0000;
    field.setTextFormat(format, 0, 3);
    format.color = 0;
    field.setTextFormat(format, 1, 3);
    format.color = 0x008000;
    field.setTextFormat(format, 3);
    format.color = 0xffffff;
    runtime.renderDisplayTree(ctx, field);

    expect(ctx.draws.map(({ text, x, fillStyle }) => [text, x, fillStyle])).toEqual([
      ['A', 0, '#ff0000'], ['😀', 8, '#000000'], ['B', 24, '#008000'],
    ]);
    expect(field.getLineMetrics(0)).toEqual(metrics);
  });

  it('condenses white space when HTML is assigned, preserving explicit breaks and spaces', () => {
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    field.multiline = true;
    const html = ' \n <b>A  </b>  <i> B\t C</i> &nbsp;&nbsp;D  <br>\n E <p> F </p> ';
    expect(field.condenseWhite).toBe(false);
    field.htmlText = html;
    const uncondensed = field.text;
    field.condenseWhite = true;
    expect(field.text).toBe(uncondensed);
    field.htmlText = html;
    expect(field.text).toBe('A B C \u00a0\u00a0D\nE\nF');
    expect(field.length).toBe(field.text.length);
    expect(field.numLines).toBe(3);
    expect(field.htmlText).toBe(html);

    field.condenseWhite = false;
    const info = { bounds: { x: 0, y: 0, w: 180, h: 80 }, fontSize: 10, multiline: true };
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    const ctx = makeContext();
    runtime.paintAuthoredText(ctx, info, matrix, field, field.htmlText, true);
    expect(ctx.draws.map(({ text }) => text)).toEqual(['A ', 'B C', ' \u00a0\u00a0D', 'E', 'F']);
    field.htmlText = html;
    expect(field.text).toBe(uncondensed);
    field.condenseWhite = true;
    field.text = ' A  \n B ';
    expect(field.text).toBe(' A  \n B ');
  });

  it('condenses formatted Stats XML on the original Age of War 2 text field', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/age-of-war-2.swf'));
    const { tags } = decode(doc, diagnostics);
    const { fullJs } = transpileActionScript(tags.filter(tag => tag.type === 'DoABC'), diagnostics,
      { sharedAvm2Runtime: true, deferAvm2Initializers: true });
    const { field, markup, runtime } = runInNewContext(`${SWFLIB_SOURCE}\n${fullJs}
      var stats = new Stats();
      var field = stats.__avm2ns_24_uri_f6d47f1d_text;
      var xml = stats.__avm2ns_24_uri_f6d47f1d_xml;
      // Retain the original XML content with indentation between its elements.
      var markup = String(xml).replaceAll('><', '>\\n  <');
      field.htmlText = markup;
      ({ field, markup, runtime: __swoof_swflib });
    `);
    expect(field.condenseWhite).toBe(true);
    expect(field.text).toBe('FPS: MS: MEM: MAX:');
    expect(field.htmlText).toBe(markup);
    expect(field.numLines).toBe(1);
    const ctx = makeContext();
    runtime.renderDisplayTree(ctx, field);
    expect(ctx.draws.map(({ text }) => text).join('')).toBe(field.text);
  });

  it('preserves paragraph alignment in an authored HTML EditText field', () => {
    const runtime = makeRuntime();
    const ctx = makeContext();
    const info = { bounds: { x: 0, y: 0, w: 80, h: 80 }, fontSize: 10, align: 'left' };
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    runtime.paintAuthoredText(ctx, info, matrix, null,
      '<p align="right">right</p><p align="center">center</p>left', true);
    expect(ctx.draws.map(({ text, x }) => [text, x])).toEqual([['right', 40], ['center', 16], ['left', 0]]);
  });

  it('includes interior empty paragraphs in rows, offsets, and Canvas spacing', () => {
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    field.multiline = true;
    field.defaultTextFormat.size = 10;
    field.htmlText = '<p></p><p>A</p><p><b></b></p><p></p><p>B</p><p></p>';
    const ctx = makeContext();
    runtime.renderDisplayTree(ctx, field);

    expect(field.text).toBe('A\n\n\nB');
    expect(field.numLines).toBe(4);
    expect(field.getLineText(1)).toBe('\n');
    expect(field.getLineOffset(3)).toBe(4);
    expect(ctx.draws.map(({ text, y }) => [text, y])).toEqual([['A', 0], ['B', 36]]);

    field.multiline = false;
    field.htmlText = '<p align="center"></p><p>0</p><p align="left"></p>';
    expect(field.text).toBe('0');
    expect(field.numLines).toBe(1);
    field.htmlText = '<p align="center"></p>';
    expect(field.text).toBe('');
    expect(field.numLines).toBe(1);
    field.htmlText = '<p>A</p><p></p><br>';
    expect(field.text).toBe('A\n\n');
    expect(field.numLines).toBe(3);
  });

  it.each([
    ['archive/Swf/bubble-tanks-2.swf', 765, [1, 6]],
    ['archive/Swf/strike-force-heroes-2.swf', 1572, [1]],
  ])('retains authored blank paragraphs in %s EditText %i', async (file, id, blankOffsets) => {
    const { doc, diagnostics } = await parse(readFileSync(file));
    const { symbolTable } = decode(doc, diagnostics);
    const edit = symbolTable.get(id);
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    field.multiline = edit.multiline;
    field.htmlText = edit.initialText;

    const paragraphs = field.text.split('\n');
    expect(paragraphs.flatMap((value, index) => value ? [] : [index])).toEqual(blankOffsets);
  });

  it('applies signed font sizes relative to the enclosing HTML style', () => {
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    const ctx = makeContext();
    field.defaultTextFormat.size = 10;
    field.htmlText = '<font size="+4">A<b>B</b><font size="-3">C</font>D</font>E' +
      '<font size="16">F<font size="+2">G</font></font>';
    runtime.renderDisplayTree(ctx, field);
    expect(field.text).toBe('ABCDEFG');
    expect(ctx.draws.map(({ text, font }) => [text, font])).toEqual([
      ['A', '14px "Arial"'], ['B', 'bold 14px "Arial"'], ['C', '11px "Arial"'],
      ['D', '14px "Arial"'], ['E', '10px "Arial"'], ['F', '16px "Arial"'], ['G', '18px "Arial"'],
    ]);
  });

  it('masks authored password fields when they are painted on Canvas', () => {
    const runtime = makeRuntime();
    const ctx = makeContext();
    const info = { bounds: { x: 0, y: 0, w: 80, h: 80 }, password: true };
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    runtime.paintAuthoredText(ctx, info, matrix, null, 'secret', false);
    runtime.paintAuthoredText(ctx, info, matrix, { displayAsPassword: false }, 'secret', false);
    expect(ctx.draws.map(({ text }) => text)).toEqual(['******', 'secret']);
  });

  it('preserves authored soft breaks inside a centered link with word wrap disabled', () => {
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    const ctx = makeContext();
    field.width = 100;
    field.multiline = true;
    field.wordWrap = false;
    field.htmlText = '<p align="center"><a href="event:play">Click here<SBR />to play</a></p>';

    runtime.renderDisplayTree(ctx, field);

    expect(field.text).toBe('Click here\nto play');
    expect(ctx.draws.map(({ text, x }) => [text, x])).toEqual([['Click here', 10], ['to play', 22]]);
    expect(field._swoofLinkRegions.map(({ x, href }) => [x, href])).toEqual([[10, 'event:play'], [22, 'event:play']]);
  });

  it('paints anchor formatting, hit-tests transformed link text, and dispatches TextEvent.LINK', () => {
    const runtime = makeRuntime();
    const field = new runtime.builtins.TextField();
    field.width = 200;
    field.height = 40;
    field.x = 10;
    field.y = 20;
    field.htmlText = 'go <a href="event:selectCard" target="_self"><b>here</b></a> now';
    const links = [];
    field.addEventListener(runtime.builtins.TextEvent.LINK, (event) => links.push(event.text));
    const ctx = makeContext();
    runtime.renderDisplayTree(ctx, field);

    const here = ctx.draws.find((draw) => draw.text === 'here');
    expect(here.fillStyle).toBe('#0000ee');
    expect(field._swoofLinkRegions).toHaveLength(1);
    const hit = runtime.topmostTextLinkAt(field, 10 + here.x + 4, 20 + here.y + 4);
    expect(hit.region).toMatchObject({ href: 'event:selectCard', target: '_self' });
    expect(runtime.activateTextLink(hit)).toBe(true);
    expect(links).toEqual(['selectCard']);
  });

  it('navigates ordinary anchor URLs using their target', () => {
    const runtime = makeRuntime();
    const opened = vi.fn();
    vi.stubGlobal('window', { open: opened });
    try {
      const field = new runtime.builtins.TextField();
      field.width = 200;
      field.height = 30;
      field.htmlText = '<a href="https://example.test/help" target="docs">help</a>';
      runtime.renderDisplayTree(makeContext(), field);
      const hit = runtime.topmostTextLinkAt(field, 8, 4);
      expect(hit.region.href).toBe('https://example.test/help');
      runtime.activateTextLink(hit);
      expect(opened).toHaveBeenCalledWith('https://example.test/help', 'docs');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('routes a canvas pointer release on linked text to TextEvent.LINK', () => {
    const canvasListeners = Object.create(null), windowListeners = Object.create(null);
    const canvas = {
      width: 200, height: 80, style: {}, tabIndex: 0,
      addEventListener(type, listener) { canvasListeners[type] = listener; },
      setPointerCapture() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 80 }; },
    };
    vi.stubGlobal('document', { readyState: 'complete', getElementById: () => canvas });
    vi.stubGlobal('window', {
      PointerEvent: function PointerEvent() {},
      addEventListener(type, listener) { windowListeners[type] = listener; },
    });
    try {
      const runtime = makeRuntime();
      const field = new runtime.builtins.TextField();
      field.htmlText = '<a href="event:fromCanvas">open</a>';
      field.width = 160;
      field.height = 24;
      runtime.stage.addChild(field);
      const links = [];
      field.addEventListener(runtime.builtins.TextEvent.LINK, (event) => links.push(event.text));
      runtime.renderDisplayTree(makeContext(), runtime.stage);
      canvasListeners.pointerdown({ clientX: 12, clientY: 5, button: 0, buttons: 1, pointerId: 8, pointerType: 'mouse' });
      windowListeners.pointerup({ clientX: 12, clientY: 5, button: 0, buttons: 0, pointerId: 8, pointerType: 'mouse' });
      expect(links).toEqual(['fromCanvas']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
