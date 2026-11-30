import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { SymbolTable } from '../decoder/symbol-table.js';
import { decode } from '../decoder/tag-decoder.js';
import { emit } from '../emitter/bundle-emitter.js';
import { parse } from '../parser/swf-parser.js';
import { AVM2_RUNTIME_BOOTSTRAP } from '../runtime/avm2-runtime.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { OP } from '../transpiler/avm1/avm1-opcodes.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

async function mountRootMovie(version, tags, actionScript, extraSymbols = []) {
  const output = mkdtempSync(join(tmpdir(), 'swoof-root-textfield-'));
  try {
    const symbols = new SymbolTable();
    symbols.set(1, { characterId: 1, type: 'Font', name: 'Root Face', version: 2, codes: [65, 66],
      glyphs: [100, 101].map(x => ({ path: [['M', x, 0], ['L', x, -100], ['Z']] })),
      layout: { advances: [640, 640], ascent: 896, descent: 128, kerning: [] },
    });
    for (const symbol of extraSymbols) symbols.set(symbol.characterId, symbol);
    const bundle = emit({
      header: { version, frameSize: { xMin: 0, yMin: 0, xMax: 2000, yMax: 1200 }, frameRate: 24, frameCount: 1 },
      symbolTable: symbols,
      tags, actionScript,
    }, 'root-textfixture.swf', output, new DiagnosticsCollector(), { externalTimelineData: true });

    const outlines = [], device = [], clips = [], devicePositions = [];
    let x = 0;
    const ctx = new Proxy({
      globalAlpha: 1,
      translate(value) { x = value; },
      rect(...bounds) { clips.push(bounds); },
      fill(path) { outlines.push([path.x, x]); },
      fillText(value, x, y) { device.push(value); devicePositions.push([x, y]); },
      measureText(value) { return { width: value.length * 7 }; },
    }, { get: (target, key) => target[key] ?? (() => {}) });
    const canvas = { width: 100, height: 60, style: {}, addEventListener() {}, getContext: () => ctx };
    ctx.canvas = canvas;
    const sandbox = {
      atob, setTimeout, clearTimeout, requestAnimationFrame: () => 1, addEventListener() {},
      Path2D: class { moveTo(value) { this.x = value; } lineTo() {} quadraticCurveTo() {} closePath() {} },
      document: {
        readyState: 'complete',
        getElementById: id => id === 'stage' ? canvas : null,
        createElement: () => ({ getContext: () => ctx }),
      },
    };
    sandbox.window = sandbox;
    const realm = createContext(sandbox);
    runInContext(readFileSync(bundle.swflibPath, 'utf8'), realm);
    const rawClass = sandbox.TextField;
    runInContext(readFileSync(bundle.timelineDataPath, 'utf8'), realm);
    runInContext(readFileSync(bundle.jsPath, 'utf8'), realm);
    await new Promise(resolve => setImmediate(resolve));
    outlines.length = device.length = clips.length = devicePositions.length = 0;
    return { sandbox, rawClass, ctx, outlines, device, clips, devicePositions };
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

it('gives compiled AVM2 TextFields the root movie’s outlines while raw JavaScript keeps its constructor', async () => {
  const tags = [
    { type: 'SymbolClass', rawData: Uint8Array.of(1, 0, 0, 0, ...Buffer.from('fixture.RootText\0')) },
    { type: 'ShowFrame' },
  ];
  const { sandbox, rawClass, ctx, outlines, device } = await mountRootMovie(10, tags, {
    avm2Blocks: [{}],
    fullJs: `${AVM2_RUNTIME_BOOTSTRAP}
      class RootText extends _getlex('flash.display.MovieClip') {
        constructor() {
          super();
          const name = 'flash.text.TextField';
          const field = this.field = new (_findProp(name, this, [], true, false)[name] || _getlex(name))();
          field.embedFonts = true;
          field.defaultTextFormat.font = 'Root Face';
          field.defaultTextFormat.size = 16;
          field.htmlText = '<font face="Root Face" letterSpacing="2">AB</font>';
          this.widthBeforeAttach = field.textWidth;
          this.lexicalClass = _getlex('TextField');
          this.addChild(field);
        }
      }
      RootText.__swoofQualifiedName = 'fixture.RootText';
      _classes['fixture.RootText'] = RootText;
    `,
  });
  const { main } = sandbox.__swoof, runtime = sandbox.__swoof_swflib;
  expect(main.widthBeforeAttach).toBe(24);
  expect(main.field).toBeInstanceOf(rawClass);
  expect(main.lexicalClass).toBe(main.field.constructor);
  expect(sandbox.TextField).toBe(rawClass);
  expect(sandbox.swoof.text.TextField).toBe(rawClass);
  runtime.renderDisplayTree(ctx, main.field);
  expect(outlines).toEqual([[100, 0], [101, 12]]);
  expect(device).toEqual([]);

  const raw = new rawClass();
  raw.embedFonts = true;
  raw.defaultTextFormat.font = 'Root Face';
  raw.text = 'AB';
  expect(raw.textWidth).toBe(14);
  runtime.renderDisplayTree(ctx, raw);
  expect(device).toEqual(['AB']);
});

it('applies authored AS3 TextField defaults before first-frame ActionScript', async () => {
  const authored = [
    ['../../archive/flasharchive/Super Smash Flash.swf', 3559, 'tutorial'],
    ['../../archive/Swf/plazma-burst-2.swf', 1277, 'credits'],
  ];
  const symbols = (await Promise.all(authored.map(async ([path, id]) => {
    const source = readFileSync(new URL(path, import.meta.url));
    const { doc, diagnostics } = await parse(source);
    const { symbolTable } = decode(doc, diagnostics);
    const field = symbolTable.get(id);
    return [field, symbolTable.get(field.fontId)];
  }))).flat();
  const tags = [
    { type: 'SymbolClass', rawData: Uint8Array.of(1, 0, 0, 0, ...Buffer.from('fixture.FormatProbe\0')) },
    ...authored.map(([, characterId, name], index) => ({ type: 'PlaceObject2', characterId, name, depth: index + 1 })),
    { type: 'ShowFrame' },
  ];
  const { sandbox, rawClass } = await mountRootMovie(15, tags, {
    avm2Blocks: [{}],
    fullJs: `${AVM2_RUNTIME_BOOTSTRAP}
      class FormatProbe extends _getlex('flash.display.MovieClip') {
        constructor() {
          super();
          this.addFrameScript(0, function () {
            this.initial = [this.tutorial.getTextFormat(), this.credits.getTextFormat()];
            this.tutorialLeading = this.tutorial.getLineMetrics(0).leading;
          });
        }
      }
      FormatProbe.__swoofQualifiedName = 'fixture.FormatProbe';
      _classes['fixture.FormatProbe'] = FormatProbe;
    `,
  }, symbols);
  const { main, timeline } = sandbox.__swoof;
  expect(main.initial).toMatchObject([
    { font: 'LilyUPC', size: 22, align: 'left', leftMargin: 0, rightMargin: 0, indent: 0, leading: 2 },
    { font: 'DejaVu Sans Mono', size: 12, align: 'left', leftMargin: 5, rightMargin: 5, indent: 0, leading: 0.1 },
  ]);
  expect(main.tutorialLeading).toBe(2);
  expect(new rawClass().defaultTextFormat.size).toBeNull();

  const replacement = new sandbox.__swoof_swflib.builtins.TextFormat('Script Face', 25);
  main.tutorial.defaultTextFormat = replacement;
  timeline.render();
  expect(main.tutorial.defaultTextFormat).toBe(replacement);
  expect(main.tutorial.getTextFormat()).toMatchObject({ font: 'Script Face', size: 25 });
});

function push(...values) {
  const data = values.flatMap(value => {
    if (typeof value === 'string') return [0, ...Buffer.from(value), 0];
    if (typeof value === 'boolean') return [5, Number(value)];
    return [7, value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24];
  });
  return [OP.Push, data.length & 0xff, data.length >>> 8, ...data];
}

it.each([
  ['Root Face', []],
  ['LinkedFace', [{ id: 1, name: 'LinkedFace' }]],
])('paints a root AVM1 createTextField with outlines from script-only font %s', async (font, assets) => {
  const version = 8;
  const entry = [...push('entry'), OP.GetVariable];
  const format = [...entry, ...push('defaultTextFormat'), OP.GetMember];
  const tags = [
    { type: 'ExportAssets', assets },
    { type: 'DoAction', bytecode: Uint8Array.from([
      ...push(30, 100, 0, 0, 1, 'entry', 6, 'this'), OP.GetVariable, ...push('createTextField'), OP.CallMethod, OP.Pop,
      ...entry, ...push('embedFonts', true), OP.SetMember,
      ...format, ...push('font', font), OP.SetMember,
      ...format, ...push('size', 16), OP.SetMember,
      ...entry, ...push('htmlText', '<font letterSpacing="2">A<font face="' + font + '">B</font></font>'), OP.SetMember,
      OP.End,
    ]) },
    { type: 'ShowFrame' },
  ];
  const actionScript = transpileActionScript(tags, new DiagnosticsCollector(), { swfVersion: version, sharedAvm1Runtime: true });
  const { sandbox, rawClass, outlines, device } = await mountRootMovie(version, tags, actionScript);
  const { root, timeline } = sandbox.__swoof;
  expect(root.entry.constructor).toBe(rawClass);
  expect(root.entry.textWidth).toBe(24);
  timeline.render();
  expect(outlines).toEqual([[100, 0], [101, 12]]);
  expect(device).toEqual([]);

  root.entry.embedFonts = false;
  expect(root.entry.textWidth).toBe(18);
  outlines.length = 0;
  timeline.render();
  expect(outlines).toEqual([]);
  expect(device).toEqual(['A', 'B']);
});

it.each([true, 'left'])('fits an AVM1 dynamic Canvas TextField with autoSize=%s before painting', async autoSize => {
  const version = 8;
  const entry = [...push('entry'), OP.GetVariable];
  const tags = [
    { type: 'DoAction', bytecode: Uint8Array.from([
      ...push(20, 250, 0, 0, 1, 'entry', 6, 'this'), OP.GetVariable, ...push('createTextField'), OP.CallMethod, OP.Pop,
      ...entry, ...push('text', 'short'), OP.SetMember,
      ...entry, ...push('autoSize', autoSize), OP.SetMember,
      ...push('measuredWidth'), ...entry, ...push('_width'), OP.GetMember, OP.SetVariable,
      OP.End,
    ]) },
    { type: 'ShowFrame' },
  ];
  const actionScript = transpileActionScript(tags, new DiagnosticsCollector(), { swfVersion: version, sharedAvm1Runtime: true });
  const { sandbox, clips } = await mountRootMovie(version, tags, actionScript);
  const { root, timeline } = sandbox.__swoof;
  const field = root.entry;
  expect(root.measuredWidth).toBe(35);
  expect(field.width).toBe(field.textWidth);
  expect(field.height).toBe(field.textHeight);
  timeline.render();
  expect(clips).toContainEqual([0, 0, field.width, field.height]);

  field.text = 'more text';
  expect(field.width).toBe(63);
  field.autoSize = 'none';
  expect([field.width, field.height]).toEqual([250, 20]);

  field.wordWrap = true;
  field.width = 30;
  field.autoSize = autoSize;
  expect([field.width, field.height]).toEqual([30, 20]);
  expect(field.numLines).toBeGreaterThan(1);
});

it.each(['created', 'placed'])('scrolls a %s AVM1 Canvas TextField through its legacy properties', async kind => {
  const version = 8;
  const entry = [...push('entry'), OP.GetVariable];
  const text = 'ABCDE\nFGHIJ\nKLMNO';
  const placed = kind === 'placed';
  const tags = [
    ...(placed ? [{ type: 'PlaceObject2', characterId: 2, name: 'entry', depth: 1 }] : []),
    { type: 'DoAction', bytecode: Uint8Array.from([
      ...(placed ? [] : [
        ...push(12, 20, 0, 0, 1, 'entry', 6, 'this'), OP.GetVariable, ...push('createTextField'), OP.CallMethod, OP.Pop,
        ...entry, ...push('multiline', true), OP.SetMember,
        ...entry, ...push('text', text), OP.SetMember,
      ]),
      ...entry, ...push('scroll', 2), OP.SetMember,
      ...entry, ...push('hscroll', 3), OP.SetMember,
      ...['maxscroll', 'maxhscroll', 'bottomScroll'].flatMap(name => [
        ...push('read_' + name), ...entry, ...push(name), OP.GetMember, OP.SetVariable,
      ]),
      OP.End,
    ]) },
    { type: 'ShowFrame' },
  ];
  const symbols = placed ? [{ type: 'EditText', characterId: 2, multiline: true, readOnly: true, hasText: true,
    initialText: text, variableName: 'messageText', bounds: { xMin: 0, yMin: 0, xMax: 400, yMax: 240 } }] : [];
  const actionScript = transpileActionScript(tags, new DiagnosticsCollector(), { swfVersion: version, sharedAvm1Runtime: true });
  const { sandbox, rawClass, device, devicePositions } = await mountRootMovie(version, tags, actionScript, symbols);
  const { root, timeline } = sandbox.__swoof;
  expect([root.read_maxscroll, root.read_maxhscroll, root.read_bottomScroll]).toEqual([3, 15, 2]);
  timeline.render();
  expect(device).toEqual(['FGHIJ']);
  expect(devicePositions).toEqual([[-3, 0]]);

  const field = root.entry;
  field.scroll = 99;
  field.hscroll = 99;
  expect([field.scroll, field.hscroll, field.bottomScroll]).toEqual([3, 15, 3]);
  expect([field.width, field.height]).toEqual([20, 12]);
  expect('maxscroll' in new rawClass()).toBe(false);

  if (placed) {
    root.messageText = text;
    field.text = 'A';
    field.scroll = 2;
    field.hscroll = 3;
    device.length = devicePositions.length = 0;
    timeline.render();
    expect(device).toEqual(['FGHIJ']);
    expect(devicePositions).toEqual([[-3, 0]]);
  }
});
