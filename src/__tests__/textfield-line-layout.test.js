import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from '../parser/swf-parser.js';
import { decode } from '../decoder/tag-decoder.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { transpileActionScript } from '../transpiler/actionscript.js';

function context() {
  const draws = [];
  return {
    draws, globalAlpha: 1,
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, transform() {}, setTransform() {},
    beginPath() {}, rect() {}, clip() {}, fillRect() {}, strokeRect() {},
    measureText(text) {
      const size = Number(/([0-9]+)px/.exec(this.font)?.[1]);
      return {
        width: Array.from(text).length * size / 2,
        fontBoundingBoxAscent: size * 0.8,
        fontBoundingBoxDescent: size * 0.2,
      };
    },
    fillText(text, x, y) { draws.push({ text, x, y }); },
  };
}

function textField() {
  vi.stubGlobal('OffscreenCanvas', class { getContext() { return context(); } });
  const runtime = new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
  const field = new runtime.builtins.TextField();
  field.defaultTextFormat.size = 10;
  field.width = 50;
  field.height = 100;
  return { runtime, field };
}

afterEach(() => vi.unstubAllGlobals());

describe('TextField line layout', () => {
  it('fits the plain LEFT autosize field created by the original Strike Force Heroes 2 DebugTracker', async () => {
    const { doc, diagnostics } = await parse(readFileSync('archive/Swf/strike-force-heroes-2.swf'));
    const { tags } = decode(doc, diagnostics);
    const { fullJs } = transpileActionScript(tags.filter(tag => tag.type === 'DoABC'), diagnostics,
      { sharedAvm2Runtime: true, deferAvm2Initializers: true });
    const { field, runtime } = runInNewContext(`${SWFLIB_SOURCE}\n${fullJs}
      const tracker = new DebugTracker(new __swoof_swflib.builtins.Sprite(), false);
      tracker.track({ damage: 123.45 }, 'damage');
      ({ field: tracker.__avm2ns_5_abc_788d76dd_0_ns_83__list[0].text, runtime: __swoof_swflib });
    `, { OffscreenCanvas: class { getContext() { return context(); } } });
    expect(field.autoSize).toBe('left');
    const draw = context();
    const rectangles = [];
    draw.rect = (...args) => rectangles.push(args);
    field.text = 'damage: 123.45 points';
    expect(field.width).toBeGreaterThan(100);
    expect(field.width).toBe(field.textWidth);
    expect(field.height).toBe(field.textHeight);
    runtime.renderDisplayTree(draw, field);
    expect(rectangles).toEqual([[0, 0, field.width, field.height]]);

    field.text = '7';
    expect(field.width).toBeLessThan(100);
    field.autoSize = 'none';
    expect(field.width).toBe(100);
    expect(field.height).toBe(20);
  });

  it('indexes source UTF-16 characters, preserves delimiters, and exposes empty lines before paint', () => {
    const { field } = textField();
    field.text = 'X😀\r\n\rZ\n';
    const values = Array.from({ length: field.numLines }, (_, i) => [
      field.getLineOffset(i), field.getLineLength(i), field.getLineText(i),
    ]);
    expect(values).toEqual([[0, 5, 'X😀\r\n'], [5, 1, '\r'], [6, 2, 'Z\n'], [8, 0, '']]);
    expect(Array.from({ length: field.length }, (_, i) => field.getLineIndexOfChar(i)))
      .toEqual([0, 0, 0, 0, 0, 1, 2, 2]);
    expect(field.getLineIndexOfChar(-1)).toBe(-1);
    expect(field.getLineIndexOfChar(field.length)).toBe(-1);
    for (const method of ['getLineLength', 'getLineText', 'getLineOffset', 'getLineMetrics']) {
      expect(() => field[method](-1)).toThrow(RangeError);
      expect(() => field[method](4)).toThrow(RangeError);
    }
  });

  it('wraps words across style runs and splits an overlong word without breaking UTF-16 pairs', () => {
    const { field, runtime } = textField();
    field.wordWrap = true;
    field.width = 20;
    field.htmlText = 'a <b>bb</b>cc 😀😀😀😀😀';
    expect(Array.from({ length: field.numLines }, (_, i) => field.getLineText(i)))
      .toEqual(['a ', 'bbcc ', '😀😀😀😀', '😀']);
    expect(Array.from({ length: field.numLines }, (_, i) => field.getLineOffset(i))).toEqual([0, 2, 7, 15]);
    expect(field.textWidth).toBe(20);
    expect(field.textHeight).toBe(40);

    const draw = context();
    runtime.renderDisplayTree(draw, field);
    expect(draw.draws).toEqual([
      { text: 'a', x: 0, y: 0 },
      { text: 'bb', x: 0, y: 10 }, { text: 'cc', x: 10, y: 10 },
      { text: '😀😀😀😀', x: 0, y: 20 },
      { text: '😀', x: 0, y: 30 },
    ]);
    field.width = 40;
    expect(field.numLines).toBe(2);
    expect(field.getLineText(0)).toBe('a bbcc ');
  });

  it('shares character bounds, line offsets and paragraph ranges through wrapping and scroll', () => {
    const { field, runtime } = textField();
    field.width = 15;
    field.height = 10;
    field.wordWrap = true;
    field.text = 'A😀B C\nDE';
    expect(field.getLineText(0)).toBe('A😀B ');
    expect(field.getLineText(1)).toBe('C\n');
    expect(field.getFirstCharInParagraph(5)).toBe(0);
    expect(field.getParagraphLength(5)).toBe(7);
    expect(field.getFirstCharInParagraph(7)).toBe(7);
    expect(field.getParagraphLength(7)).toBe(2);
    expect(() => field.getParagraphLength(10)).toThrow(RangeError);

    const expected = { x: 5, y: 0, width: 5, height: 10 };
    expect(field.getCharBoundaries(1)).toBeInstanceOf(runtime.builtins.Rectangle);
    expect(field.getCharBoundaries(1)).toMatchObject(expected);
    expect(field.getCharBoundaries(2)).toMatchObject(expected);
    expect(field.getCharIndexAtPoint(7, 3)).toBe(1);
    expect(field.getCharBoundaries(5)).toBeNull();

    field.scrollV = 2;
    expect(field.getCharBoundaries(1)).toBeNull();
    expect(field.getCharBoundaries(5)).toMatchObject({ x: 0, y: 0, width: 5, height: 10 });
    expect(field.getCharIndexAtPoint(3, 3)).toBe(5);
    expect(field.getCharIndexAtPoint(14, 3)).toBe(-1);

    field.wordWrap = false;
    field.scrollV = 1;
    field.scrollH = 5;
    expect(field.getLineMetrics(0).x).toBe(-5);
    expect(field.getCharIndexAtPoint(2, 3)).toBe(1);
  });

  it('uses the same measured extents for formatted metrics, rendered placement, and scrolled hit lookup', () => {
    const { field, runtime } = textField();
    field.height = 25;
    field.defaultTextFormat.align = 'center';
    field.defaultTextFormat.leading = 2;
    field.htmlText = '<div>A<font size="20">BC</font></div>DE<br>F';
    expect(field.text).toBe('ABC\nDE\nF');
    expect(field.getLineMetrics(0)).toBeInstanceOf(runtime.packages.text.TextLineMetrics);
    expect(field.getLineMetrics(0)).toMatchObject({
      x: 12.5, width: 25, ascent: 16, descent: 4, leading: 2, height: 22,
    });
    expect(field.getLineMetrics(1)).toMatchObject({ x: 20, width: 10, height: 12 });
    expect(field.maxScrollV).toBe(2);
    expect(field.bottomScrollV).toBe(2);
    expect(field.getLineIndexAtPoint(40, 22)).toBe(1);
    expect(field.getLineIndexAtPoint(50, 22)).toBe(-1);
    expect(field.getLineIndexAtPoint(0, 25)).toBe(-1);

    const draw = context();
    runtime.renderDisplayTree(draw, field);
    expect(draw.draws).toEqual([
      { text: 'A', x: 12.5, y: 8 }, { text: 'BC', x: 17.5, y: 0 },
      { text: 'DE', x: 20, y: 22 },
    ]);
    field.scrollV = 2;
    expect(field.getLineIndexAtPoint(0, 0)).toBe(1);
    expect(field.getLineIndexAtPoint(0, 12)).toBe(2);
    expect(field.bottomScrollV).toBe(3);
  });

  it('aligns HTML paragraphs and their wrapped rows within the field margins', () => {
    const { field, runtime } = textField();
    field.defaultTextFormat.align = 'right';
    field.defaultTextFormat.leftMargin = 5;
    field.defaultTextFormat.rightMargin = 5;
    field.wordWrap = true;
    field.htmlText = '<p ALIGN="RIGHT">one two three<br>x</p><p align="center">AB</p>' +
      '<p align="left"><a href="event:select">CD</a></p><p align="invalid">EF</p>';

    expect(field.text).toBe('one two three\nx\nAB\nCD\nEF');
    expect(Array.from({ length: field.numLines }, (_, i) => field.getLineMetrics(i).x))
      .toEqual([10, 20, 40, 20, 5, 35]);
    expect(field.getCharBoundaries(8)).toMatchObject({ x: 20, y: 10 });
    expect(field.getCharIndexAtPoint(22, 11)).toBe(8);

    const draw = context();
    runtime.renderDisplayTree(draw, field);
    expect(draw.draws).toContainEqual({ text: 'AB', x: 20, y: 30 });
    expect(draw.draws).toContainEqual({ text: 'CD', x: 5, y: 40 });
    expect(runtime.topmostTextLinkAt(field, 6, 42)?.region.href).toBe('event:select');
    expect(runtime.topmostTextLinkAt(field, 36, 42)).toBeNull();
  });

  it('lays out masked password glyphs while preserving source text and indices', () => {
    const { field, runtime } = textField();
    field.width = 15;
    field.wordWrap = true;
    field.displayAsPassword = true;
    field.htmlText = '<a href="event:secret"> a😀 </a>';

    expect(field.text).toBe(' a😀 ');
    expect(field.getLineText(0)).toBe(' a😀');
    expect(field.getLineText(1)).toBe(' ');
    expect(field.getLineOffset(1)).toBe(4);
    expect(field.getCharBoundaries(2)).toMatchObject({ x: 10, width: 5 });
    expect(field.getCharBoundaries(3)).toMatchObject({ x: 10, width: 5 });
    expect(field.getCharIndexAtPoint(2, 11)).toBe(4);

    const draw = context();
    runtime.renderDisplayTree(draw, field);
    expect(draw.draws).toEqual([{ text: '***', x: 0, y: 0 }, { text: '*', x: 0, y: 10 }]);
    expect(runtime.topmostTextLinkAt(field, 1, 1)).toBeNull();
  });

  it('applies nested HTML textformat margins, indentation, and leading in twips', () => {
    const { field, runtime } = textField();
    field.wordWrap = true;
    field.defaultTextFormat.leftMargin = 1;
    field.defaultTextFormat.rightMargin = 2;
    field.defaultTextFormat.leading = 1;
    field.htmlText = '<textformat leftmargin="100" rightmargin="120" indent="80" blockindent="40" leading="60">' +
      '<p>one two three<br>x</p><p align="right">YZ</p>' +
      '<textformat leftmargin="160" leading="-20"><p>N</p></textformat><p>P</p></textformat>End';

    expect(field.text).toBe('one two three\nx\nYZ\nN\nP\nEnd');
    expect(Array.from({ length: field.numLines }, (_, i) => field.getLineText(i)))
      .toEqual(['one ', 'two ', 'three\n', 'x\n', 'YZ\n', 'N\n', 'P\n', 'End']);
    expect(Array.from({ length: field.numLines }, (_, i) => {
      const { x, height, leading } = field.getLineMetrics(i);
      return [x, height, leading];
    })).toEqual([[11, 13, 3], [7, 13, 3], [7, 13, 3], [7, 13, 3], [34, 13, 3],
      [14, 9, -1], [11, 13, 3], [1, 11, 1]]);

    const draw = context();
    runtime.renderDisplayTree(draw, field);
    expect(draw.draws).toContainEqual({ text: 'YZ', x: 34, y: 52 });
    expect(draw.draws).toContainEqual({ text: 'N', x: 14, y: 65 });
    expect(draw.draws).toContainEqual({ text: 'End', x: 1, y: 87 });
  });

  it('uses HTML tab stops for text measurement, paint, and wrapped rows', () => {
    const { field, runtime } = textField();
    field.width = 60;
    field.htmlText = '<textformat leftmargin="100" tabstops="640, 300,300,bad">' +
      '<p>A<tab>B<tab>C</p><p><tab>D</p></textformat><p>Q<tab>Z</p>';

    expect(field.text).toBe('A\tB\tC\n\tD\nQ\tZ');
    expect(field.getCharBoundaries(1)).toMatchObject({ x: 10, width: 10 });
    expect(field.getCharIndexAtPoint(15, 4)).toBe(1);
    expect(field.getLineMetrics(0).width).toBe(37);
    const draw = context();
    runtime.renderDisplayTree(draw, field);
    expect(draw.draws).toEqual([
      { text: 'A', x: 5, y: 0 }, { text: 'B', x: 20, y: 0 }, { text: 'C', x: 37, y: 0 },
      { text: 'D', x: 20, y: 10 }, { text: 'Q', x: 0, y: 20 }, { text: 'Z', x: 20, y: 20 },
    ]);

    field.width = 41;
    field.wordWrap = true;
    expect(field.getLineText(0)).toBe('A\tB\t');
    expect(field.getLineText(1)).toBe('C\n');
    expect(field.getCharBoundaries(4)).toMatchObject({ x: 5, y: 10 });
  });

  it('uses signed letter spacing in mixed runs, character metrics, and Canvas paint', () => {
    const { field, runtime } = textField();
    field.defaultTextFormat.letterSpacing = 1;
    field.htmlText = 'A<font letterSpacing="2.5">😀B</font><font letterSpacing="-1">C</font>D';
    expect(field.text).toBe('A😀BCD');
    expect(field.textWidth).toBe(31);
    expect(field.getCharBoundaries(1)).toMatchObject({ x: 6, width: 7.5 });
    expect(field.getCharBoundaries(2)).toMatchObject({ x: 6, width: 7.5 });
    expect(field.getCharBoundaries(4)).toMatchObject({ x: 21, width: 4 });
    expect(field.getCharIndexAtPoint(22, 5)).toBe(4);

    const draw = context();
    runtime.renderDisplayTree(draw, field);
    expect(draw.draws.map(({ text, x }) => [text, x])).toEqual([
      ['A', 0], ['😀', 6], ['B', 13.5], ['C', 21], ['D', 25],
    ]);
    field.defaultTextFormat.letterSpacing = 0;
    expect(field.textWidth).toBe(29);
  });

  it('paints one HTML list marker per item and hangs wrapped text beneath the first word', () => {
    const { field, runtime } = textField();
    field.width = 30;
    field.wordWrap = true;
    field.htmlText = '<li>one two<br>Y</li><li>ab</li>End';

    expect(field.text).toBe('one two\nY\nab\nEnd');
    expect(Array.from({ length: field.numLines }, (_, i) => field.getLineText(i)))
      .toEqual(['one ', 'two\n', 'Y\n', 'ab\n', 'End']);
    expect(field.getCharBoundaries(0)).toMatchObject({ x: 10, y: 0 });
    expect(field.getCharBoundaries(4)).toMatchObject({ x: 10, y: 10 });
    expect(field.getCharIndexAtPoint(2, 2)).toBe(-1);

    const draw = context();
    runtime.renderDisplayTree(draw, field);
    expect(draw.draws).toEqual([
      { text: '•', x: 0, y: 0 }, { text: 'one', x: 10, y: 0 }, { text: 'two', x: 10, y: 10 },
      { text: 'Y', x: 10, y: 20 }, { text: '•', x: 0, y: 30 }, { text: 'ab', x: 10, y: 30 },
      { text: 'End', x: 0, y: 40 },
    ]);
  });

  it('justifies wrapped rows and keeps final lines, explicit breaks, and character metrics', () => {
    const { field, runtime } = textField();
    field.width = 56;
    field.defaultTextFormat.align = 'justify';
    field.defaultTextFormat.leftMargin = 3;
    field.defaultTextFormat.rightMargin = 3;
    field.wordWrap = true;
    field.htmlText = 'aaa <b>bb</b> cc zzz<br>dd ee';

    expect(field.getLineText(0)).toBe('aaa bb cc ');
    expect(field.getLineText(1)).toBe('zzz\n');
    expect(field.getLineMetrics(0)).toMatchObject({ x: 3, width: 50 });
    expect(field.getLineMetrics(1)).toMatchObject({ x: 3, width: 15 });
    expect(field.getLineMetrics(2)).toMatchObject({ x: 3, width: 25 });
    expect(field.getCharBoundaries(3)).toMatchObject({ x: 18, width: 7.5 });
    expect(field.getCharIndexAtPoint(24, 4)).toBe(3);

    const draw = context();
    runtime.renderDisplayTree(draw, field);
    expect(draw.draws).toContainEqual({ text: 'bb', x: 25.5, y: 0 });
    expect(draw.draws).toContainEqual({ text: 'cc', x: 43, y: 0 });
    expect(draw.draws).toContainEqual({ text: 'zzz', x: 3, y: 10 });

    const authoredDraw = context();
    const info = { bounds: { x: 0, y: 0, w: 56, h: 100 }, fontSize: 10, align: 'justify',
      wordWrap: true, leftMargin: 3, rightMargin: 3 };
    const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    runtime.paintAuthoredText(authoredDraw, info, matrix, null, field.htmlText, true);
    expect(authoredDraw.draws).toEqual(draw.draws);
  });
});
