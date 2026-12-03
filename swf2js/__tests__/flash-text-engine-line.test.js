import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

function mount(measureWidth = text => Array.from(text).length * 5) {
  const measure = { measureText: text => ({ width: measureWidth(text), fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2 }) };
  const context = createContext({ document: { getElementById: () => null, createElement: () => ({ getContext: () => measure }) } });
  const runtime = runInContext(`${SWFLIB_SOURCE}\n__swoof_swflib;`, context);
  return { runtime, engine: runtime.packages.text.engine };
}

it('breaks and paints formatted lines at a baseline with raw UTF-16 ranges', () => {
  const { runtime, engine } = mount();
  const format = new engine.ElementFormat(new engine.FontDescription('_sans'), 10, 0x112233, 0.5);
  const firstRun = new engine.TextElement('AB ', format);
  const secondRun = new engine.TextElement('C\nD😀');
  const content = new engine.GroupElement([firstRun, secondRun]);
  const block = new engine.TextBlock(content);
  const a = block.createTextLine(null, 10);
  const b = block.createTextLine(a, 10);
  const c = block.createTextLine(b, 10);
  expect(a).toMatchObject({ rawTextLength: 3, textWidth: 10, ascent: 8, descent: 2, textHeight: 10, atomCount: 3 });
  expect(b).toMatchObject({ textBlockBeginIndex: 3, rawTextLength: 2, textWidth: 5, atomCount: 1 });
  expect(c).toMatchObject({ textBlockBeginIndex: 5, rawTextLength: 3, atomCount: 2 });
  expect(c.getAtomIndexAtCharIndex(7)).toBe(1);
  expect(c.getAtomTextBlockBeginIndex(1)).toBe(6);
  expect(c.getAtomTextBlockEndIndex(1)).toBe(8);
  expect(c.getAtomBounds(1)).toMatchObject({ x: 5, y: -8, width: 5, height: 10 });
  expect(block.getTextLineAtCharIndex(7)).toBe(c);
  expect(() => block.getTextLineAtCharIndex(8)).toThrow(/out of bounds/);
  expect(block.createTextLine(c)).toBeNull();
  expect(block.textLineCreationResult).toBe('complete');
  expect(secondRun.textBlockBeginIndex).toBe(3);
  expect(secondRun.textBlock).toBe(block);

  const drawn = [];
  const canvas = new Proxy({ globalAlpha: 1, fillText(text, x, y) {
    drawn.push([text, x, y, this.font, this.fillStyle, this.globalAlpha]);
  } }, { get: (target, key) => key in target ? target[key] : () => {} });
  runtime.renderDisplayTree(canvas, a, 0);
  expect(drawn).toEqual([['A', 0, 0, '10px sans-serif', '#112233', 0.5], ['B', 5, 0, '10px sans-serif', '#112233', 0.5]]);
  expect(a.hitTestPoint(2, -4)).toBe(true);
  expect(a.hitTestPoint(2, 4)).toBe(false);
});

it('invalidates edited lines, reuses a display object, and releases a linked range', () => {
  const { runtime, engine } = mount();
  const content = new engine.TextElement('AB CD');
  const block = new engine.TextBlock(content);
  const a = block.createTextLine(null, 15), b = block.createTextLine(a, 15);
  const parent = new runtime.builtins.Sprite();
  const decoration = new runtime.builtins.Sprite();
  parent.addChild(a);
  a.addChild(decoration);
  a.x = 90;
  content.replaceText(0, 2, 'XY');
  expect(block.firstInvalidLine).toBe(a);
  expect(() => block.createTextLine(a)).toThrow(/valid and owned/);
  expect(block.recreateTextLine(a, null, 15)).toBe(a);
  expect(a.parent).toBe(parent);
  expect(decoration.parent).toBeNull();
  expect(a.x).toBe(0);
  expect(a.nextLine).toBe(b);
  expect(b.validity).toBe('invalid');
  expect(block.recreateTextLine(b, a, 15)).toBe(b);
  expect(block.firstInvalidLine).toBeNull();
  block.releaseLines(a, a);
  expect(a).toMatchObject({ validity: 'invalid', previousLine: null, nextLine: null, textBlock: null });
  expect(block.firstLine).toBe(b);
  expect(block.firstInvalidLine).toBe(b);
  block.releaseLineCreationData();
  expect(() => new engine.TextBlock(content)).toThrow(/unowned/);
  block.content = null;
  expect(content.textBlockBeginIndex).toBe(-1);
});

it('reports insufficient width and emergency fitting without splitting a UTF-16 surrogate pair', () => {
  const { engine } = mount();
  const block = new engine.TextBlock(new engine.TextElement('😀!'));
  expect(block.createTextLine(null, 1)).toBeNull();
  expect(block.textLineCreationResult).toBe('insufficientWidth');
  const line = block.createTextLine(null, 1, 0, true);
  expect(block.textLineCreationResult).toBe('emergency');
  expect(line.rawTextLength).toBe(2);
  expect(line.atomCount).toBe(1);
  line.validity = 'static';
  expect(line.textBlock).toBeNull();
  expect(() => line.getAtomBounds(0)).toThrow(/static/);
});

it('reserves and paints inline graphics at the baseline while keeping the real display child', () => {
  const { runtime, engine } = mount();
  const box = new runtime.builtins.Sprite();
  box.scaleX = 2;
  box.alpha = 0.5;
  box.graphics._paint = ctx => ctx.fillRect(0, 0, 4, 6);
  const format = new engine.ElementFormat();
  format.baselineShift = 3;
  format.alpha = 0.5;
  const picture = new engine.GraphicElement(box, 11, 14, format);
  const group = new engine.GroupElement([new engine.TextElement('A'), picture, new engine.TextElement('B')]);
  const block = new engine.TextBlock(group);
  const first = block.createTextLine(null, 5);
  expect(first.rawTextLength).toBe(1);
  expect(first.hasGraphicElement).toBe(false);
  expect(block.createTextLine(first, 10)).toBeNull();
  const line = block.createTextLine(first, 16);
  expect(line).toMatchObject({ rawTextLength: 2, textWidth: 16, ascent: 11, descent: 3 });
  expect(line.hasGraphicElement).toBe(true);
  expect(line.getAtomGraphic(0)).toBe(box);
  expect(line.getAtomGraphic(1)).toBeNull();
  expect(line.getAtomBounds(0)).toMatchObject({ x: 0, y: -11, width: 11, height: 14 });
  expect(box).toMatchObject({ x: 0, y: -11, scaleX: 2 });
  expect(box.parent).toBe(line);
  const fills = [];
  const laterText = [], alphaStack = [];
  const canvas = new Proxy({ globalAlpha: 1,
    save() { alphaStack.push(this.globalAlpha); }, restore() { this.globalAlpha = alphaStack.pop(); },
    fillRect(...args) { fills.push([args, this.globalAlpha]); },
    fillText() { laterText.push(this.globalAlpha); },
  },
    { get: (target, key) => key in target ? target[key] : () => {} });
  line.alpha = 0.5;
  runtime.renderDisplayTree(canvas, line, 0);
  expect(fills).toEqual([[[0, 0, 4, 6], 0.125]]);
  expect(laterText).toEqual([0.5]);
  expect(box.alpha).toBe(0.5);
  runtime.renderDisplayTree(canvas, box, 0);
  expect(fills.at(-1)).toEqual([[0, 0, 4, 6], 0.5]);

  const replacement = new runtime.builtins.Shape();
  picture.graphic = replacement;
  expect(box.parent).toBeNull();
  expect(replacement.parent).toBe(line);
  picture.elementWidth = 10;
  expect(line.validity).toBe('invalid');
  block.releaseLines(line, line);
  expect(replacement.parent).toBe(line); // releasing layout keeps displayed children
  expect(line.textBlock).toBeNull();
  expect(line.hasGraphicElement).toBe(true);
  const recycled = block.recreateTextLine(line, null, 15);
  expect(recycled).toBe(line);
  expect(recycled.getAtomGraphic(1)).toBe(replacement);
  expect(replacement.x).toBe(5);
});

it.each([
  ['start', 40, 50], ['center', 30, 40], ['end', 20, 30], ['decimal', 30, 40],
])('measures and paints %s tab columns with an offset', (alignment, fieldX, decimalX) => {
  const { runtime, engine } = mount();
  const block = new engine.TextBlock(new engine.TextElement('A\t12.3'), [new engine.TabStop(alignment, 50, '.')]);
  const line = block.createTextLine(null, 100, 10);
  expect(line.rawTextLength).toBe(6);
  expect(line.hasTabs).toBe(true);
  expect(line.atomCount).toBe(6);
  expect(line.textWidth).toBe(fieldX + 20);
  expect(line.getAtomBounds(1)).toMatchObject({ x: 5, width: fieldX - 5 });
  expect(line.getAtomTextBlockBeginIndex(1)).toBe(1);
  expect(line.getAtomTextBlockEndIndex(1)).toBe(2);
  expect(line.getAtomBounds(4).x).toBe(decimalX);
  const drawn = [];
  const canvas = new Proxy({ globalAlpha: 1, fillText(text, x) { drawn.push([text, x]); } },
    { get: (target, key) => key in target ? target[key] : () => {} });
  runtime.renderDisplayTree(canvas, line, 0);
  expect(drawn).toEqual([['A', 0], ['1', fieldX], ['2', fieldX + 5], ['.', decimalX], ['3', decimalX + 5]]);
});

it('keeps combining characters and emoji sequences in one UTF-16 atom each', () => {
  const { engine } = mount();
  const text = 'e\u0301👩🏽‍💻🇺🇸!';
  const block = new engine.TextBlock(new engine.TextElement(text));
  const line = block.createTextLine();
  expect(line).toMatchObject({ atomCount: 4, rawTextLength: text.length, hasTabs: false });
  expect(Array.from({ length: line.atomCount }, (_, i) => [line.getAtomTextBlockBeginIndex(i), line.getAtomTextBlockEndIndex(i)])).toEqual([
    [0, 2], [2, 9], [9, 13], [13, 14],
  ]);
  expect(line.getAtomIndexAtCharIndex(7)).toBe(1);
  line.validity = 'static';
  expect(() => line.atomCount).toThrow(/static/);
});

it('copies sorted tab stops, places default half-inch stops, and wraps before an oversized tab', () => {
  const { engine, runtime } = mount();
  const authored = new engine.TabStop(engine.TabAlignment.START, 20);
  expect(new engine.TabStop()).toMatchObject({ alignment: 'start', position: 0, decimalAlignmentToken: '' });
  expect(runtime.builtins.getDefinitionByName('flash.text.engine::TabStop')).toBe(engine.TabStop);
  const block = new engine.TextBlock(new engine.TextElement('A\tB\tC'), [authored]);
  const copy = block.tabStops;
  authored.position = 80;
  copy[0].position = 90;
  copy.push(new engine.TabStop('start', 100));
  const lines = block.createTextLine();
  expect(lines.getAtomBounds(2).x).toBe(20);
  expect(lines.getAtomBounds(4).x).toBe(56);
  expect(() => { block.tabStops = [new engine.TabStop('start', 50), new engine.TabStop('start', 30)]; }).toThrow(/increasing/);
  expect(lines.validity).toBe('valid');
  block.tabStops = null;
  expect(lines.validity).toBe('invalid');
  const first = block.recreateTextLine(lines, null, 30);
  expect(first.rawTextLength).toBe(1);
  expect(block.createTextLine(first, 30)).toBeNull();
  expect(block.textLineCreationResult).toBe('insufficientWidth');
  const next = block.createTextLine(first, 60);
  expect(next.getAtomBounds(0).width).toBe(36);
  expect(next.getAtomBounds(1).x).toBe(36);
});

it('keeps logical atom indexes while changing the visual order of mixed Hebrew and Latin', () => {
  const { runtime, engine } = mount();
  const block = new engine.TextBlock(new engine.TextElement('abcאבג'));
  const line = block.createTextLine();
  const atomX = () => Array.from({ length: line.atomCount }, (_, index) => line.getAtomBounds(index).x);
  expect(atomX()).toEqual([0, 5, 10, 25, 20, 15]);
  expect(line.getAtomBidiLevel(3)).toBe(1);
  block.bidiLevel = 1;
  expect(block.firstInvalidLine).toBe(line);
  block.recreateTextLine(line);
  expect(atomX()).toEqual([15, 20, 25, 10, 5, 0]);
  expect(line.getAtomIndexAtCharIndex(3)).toBe(3);
  expect(line.getAtomTextBlockBeginIndex(3)).toBe(3);
  expect(line.getAtomBidiLevel(0)).toBe(2);
  const drawn = [];
  const canvas = new Proxy({ globalAlpha: 1, fillText(text, x) { drawn.push([text, x, this.direction]); } },
    { get: (target, key) => key in target ? target[key] : () => {} });
  runtime.renderDisplayTree(canvas, line, 0);
  expect(drawn).toEqual([['אבג', 0, 'rtl'], ['a', 15, 'ltr'], ['b', 20, 'ltr'], ['c', 25, 'ltr']]);
  block.content.text = 'א12.3ב';
  block.recreateTextLine(line);
  expect(atomX()).toEqual([25, 5, 10, 15, 20, 0]);
  expect(line.getAtomBidiLevel(1)).toBe(2);
});

it('uses one Canvas measurement and draw for a compatible joining-script run', () => {
  const { runtime, engine } = mount(text => text === 'سلام' ? 12 : 5);
  const block = new engine.TextBlock(new engine.TextElement('سلام'), null, null, 'rotate0', 'roman', 1);
  const line = block.createTextLine(null, 12);
  expect(line).toMatchObject({ rawTextLength: 4, textWidth: 12, atomCount: 4 });
  const drawn = [];
  const canvas = new Proxy({ globalAlpha: 1, fillText(text, x) { drawn.push([text, x, this.direction]); } },
    { get: (target, key) => key in target ? target[key] : () => {} });
  runtime.renderDisplayTree(canvas, line, 0);
  expect(drawn).toEqual([['سلام', 0, 'rtl']]);
});

it('copies justifier settings and applies bounded word spacing before letter spacing', () => {
  const { runtime, engine } = mount();
  const { TextBlock, TextElement, TextJustifier, SpaceJustifier, EastAsianJustifier, LineJustification } = engine;
  expect(() => new TextJustifier('en', 'unjustified')).toThrow(/abstract/);
  expect(TextJustifier.getJustifierForLocale('en_US')).toBeInstanceOf(SpaceJustifier);
  expect(TextJustifier.getJustifierForLocale('zh-Hans')).toBeInstanceOf(EastAsianJustifier);
  expect(new TextBlock().textJustifier.locale).toBe('en');
  const justifier = new SpaceJustifier('en', LineJustification.ALL_BUT_LAST, true);
  expect(() => { justifier.maximumSpacing = 0.25; }).toThrow(/maximumSpacing/);
  const block = new TextBlock(new TextElement('AA BB CC'), null, justifier);
  justifier.lineJustification = LineJustification.UNJUSTIFIED;
  block.textJustifier.maximumSpacing = 3;
  expect(block.textJustifier.maximumSpacing).toBe(1.5);
  const first = block.createTextLine(null, 30);
  expect(first).toMatchObject({ textWidth: 30, unjustifiedTextWidth: 25, rawTextLength: 6 });
  expect(first.getAtomBounds(2)).toMatchObject({ width: 7.5 });
  expect(first.getAtomBounds(3).x).toBe(18.75);
  expect(first.getAtomCenter(3)).toBe(21.875);
  const last = block.createTextLine(first, 30);
  expect(last).toMatchObject({ textWidth: 10, unjustifiedTextWidth: 10 });
  const drawn = [];
  const canvas = new Proxy({ globalAlpha: 1, fillText(text, x) { drawn.push([text, x]); } },
    { get: (target, key) => key in target ? target[key] : () => {} });
  runtime.renderDisplayTree(canvas, first, 0);
  expect(drawn).toEqual([['A', 0], ['A', 6.25], ['B', 18.75], ['B', 25]]);
  expect(block.firstInvalidLine).toBeNull();
  block.textJustifier = justifier;
  expect(block.firstInvalidLine).toBe(first);
});

it('resolves stage coordinates to logical atom indexes on a transformed line', () => {
  const { runtime, engine } = mount();
  const { Point, Sprite } = runtime.builtins;
  const block = new engine.TextBlock(new engine.TextElement('Aאב'));
  const line = block.createTextLine();
  const sprite = new Sprite();
  sprite.x = 30;
  sprite.y = 40;
  sprite.scaleX = 2;
  sprite.rotation = 23;
  sprite.addChild(line);
  const second = line.localToGlobal(new Point(line.getAtomCenter(1), -4));
  expect(line.getAtomIndexAtPoint(second.x, second.y)).toBe(1);
  const outside = line.localToGlobal(new Point(line.getAtomCenter(1), 4));
  expect(line.getAtomIndexAtPoint(outside.x, outside.y)).toBe(-1);
  sprite.scaleX = 0;
  expect(line.getAtomIndexAtPoint(second.x, second.y)).toBe(-1);
  line.validity = 'static';
  expect(() => line.getAtomCenter(0)).toThrow(/static/);
  expect(() => line.getAtomIndexAtPoint(second.x, second.y)).toThrow(/static/);
});

it('honors mandatory breaks and justifies East Asian character gaps', () => {
  const { engine } = mount();
  const { TextBlock, TextElement, SpaceJustifier, EastAsianJustifier, LineJustification } = engine;
  const block = new TextBlock(new TextElement('AA BB\nCC DD'), null,
    new SpaceJustifier('en', LineJustification.ALL_BUT_MANDATORY_BREAK));
  expect(block.createTextLine(null, 40)).toMatchObject({ textWidth: 25, rawTextLength: 6 });
  block.textJustifier = new SpaceJustifier('en', LineJustification.ALL_INCLUDING_LAST);
  const first = block.createTextLine(null, 40);
  expect(first).toMatchObject({ textWidth: 40, unjustifiedTextWidth: 25 });
  expect(block.createTextLine(first, 40).textWidth).toBe(40);

  const japanese = new EastAsianJustifier('ja', LineJustification.ALL_INCLUDING_LAST);
  japanese.composeTrailingIdeographicSpaces = true;
  const cjk = new TextBlock(new TextElement('日本\u3000'), null, japanese).createTextLine(null, 25);
  expect(cjk).toMatchObject({ textWidth: 25, unjustifiedTextWidth: 10 });
  expect(cjk.getAtomBounds(1).x).toBe(15);
  expect(cjk.getAtomBounds(2)).toMatchObject({ x: 20, width: 5 });
});
