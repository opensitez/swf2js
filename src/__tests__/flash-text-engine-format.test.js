import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { AVM2_RUNTIME_STUB, transpileAvm2 } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function formatAbc() {
  const names = ['flash.text.engine', '', 'FontDescription', 'ElementFormat', 'FontWeight', 'BOLD',
    'Kerning', 'OFF', 'kerning', 'recordFormat', 'Fixture Face'];
  const bytes = [16, 0, 46, 0, 0, 0, 0, names.length + 1];
  for (const name of names) bytes.push(name.length, ...Buffer.from(name));
  bytes.push(3, 0x16, 1, 0x16, 2, 0);
  const qnames = [[1, 3], [1, 4], [1, 5], [2, 6], [1, 7], [2, 8], [2, 9], [2, 10]];
  bytes.push(qnames.length + 1);
  for (const [namespace, name] of qnames) bytes.push(7, namespace, name);
  bytes.push(1, 0, 0, 0, 0, 0, 0, 1, 0, 0); // initializer, no metadata/classes, one script, no traits
  const code = [
    0x60, 1, 0x2c, 11, 0x60, 3, 0x66, 4, 0x42, 2, 0xd5, // new FontDescription('Fixture Face', FontWeight.BOLD)
    0x60, 2, 0xd1, 0x24, 18, 0x42, 2, 0xd6,             // new ElementFormat(description, 18)
    0xd2, 0x60, 5, 0x66, 6, 0x61, 7,                   // format.kerning = Kerning.OFF
    0x5d, 8, 0xd2, 0x4f, 8, 1, 0x47,                   // recordFormat(format)
  ];
  bytes.push(1, 0, 3, 3, 0, 0, code.length, ...code, 0, 0);
  return Uint8Array.from(bytes);
}

function mount() {
  const context = createContext({});
  const runtime = runInContext(`${SWFLIB_SOURCE}\n__swoof_swflib;`, context);
  return { context, runtime, engine: runtime.packages.text.engine };
}

it('makes the FTE values and enum classes available to compiled AVM2 by qualified name', () => {
  const { context, runtime, engine } = mount();
  const diagnostics = new DiagnosticsCollector();
  const compiled = transpileAvm2(formatAbc(), diagnostics);
  expect(diagnostics.all()).toEqual([]);
  let format;
  context.recordFormat = value => { format = value; };
  runInContext(`${AVM2_RUNTIME_STUB}\n${compiled}\n_runAvm2Initializers();`, context);
  expect(format).toBeInstanceOf(engine.ElementFormat);
  expect(format.fontDescription).toBeInstanceOf(engine.FontDescription);
  expect([format.fontDescription.fontName, format.fontDescription.fontWeight, format.fontSize, format.kerning])
    .toEqual(['Fixture Face', 'bold', 18, 'off']);
  expect(runtime.builtins.getDefinitionByName('flash.text.engine::ElementFormat')).toBe(engine.ElementFormat);
  expect(runtime.builtins.getQualifiedClassName(format.fontDescription)).toBe('flash.text.engine::FontDescription');
  expect(runtime.builtins.getQualifiedClassName(engine.Kerning)).toBe('flash.text.engine::Kerning');
  expect(Object.getOwnPropertyDescriptor(engine.FontLookup, 'EMBEDDED_CFF')).toMatchObject({
    value: 'embeddedCFF', writable: false, configurable: false,
  });
});

it('uses Flash defaults and preserves explicit value fields through an unlocked clone', () => {
  const { engine } = mount();
  const defaults = new engine.ElementFormat();
  expect(defaults).toMatchObject({
    fontSize: 12, color: 0, alpha: 1, textRotation: 'auto', dominantBaseline: 'roman', alignmentBaseline: 'useDominantBaseline',
    baselineShift: 0, kerning: 'on', trackingRight: 0, trackingLeft: 0, locale: 'en', breakOpportunity: 'auto',
    digitCase: 'default', digitWidth: 'default', ligatureLevel: 'common', typographicCase: 'default', locked: false,
  });
  expect(defaults.fontDescription).toMatchObject({
    fontName: '_serif', fontWeight: 'normal', fontPosture: 'normal', fontLookup: 'device',
    renderingMode: 'cff', cffHinting: 'horizontalStem', locked: true,
  });
  const font = new engine.FontDescription('Café, _sans', 'bold', 'italic', 'embeddedCFF', 'normal', 'none');
  const format = new engine.ElementFormat(font, 20, 0x112233, 0.75, 'rotate90', 'ascent', 'ideographicTop',
    2, 'auto', 3, 4, 'fr', 'any', 'oldStyle', 'tabular', 'exotic', 'capsAndSmallCaps');
  format.locked = true;
  expect(font.locked).toBe(true);
  expect(() => { format.locked = false; }).toThrow(/locked/);
  expect(() => { format.locale = 'en'; }).toThrow(/locked/);
  const next = format.clone();
  expect(next).toMatchObject({ fontSize: 20, alpha: 0.75, locale: 'fr', trackingRight: 3, trackingLeft: 4,
    digitWidth: 'tabular', ligatureLevel: 'exotic', typographicCase: 'capsAndSmallCaps', locked: false });
  expect(next.fontDescription).toBe(font);
  const copiedFont = font.clone();
  expect(copiedFont).toMatchObject({ fontName: 'Café, _sans', fontLookup: 'embeddedCFF', cffHinting: 'none', locked: false });
  copiedFont.fontName = 'Replacement';
  next.fontDescription = copiedFont;
  next.fontSize = 24;
  expect(copiedFont.locked).toBe(true);
  expect(format.fontDescription.fontName).toBe('Café, _sans');
  expect(format.fontSize).toBe(20);
});

it('rejects invalid enum and font values and keeps a locked description immutable', () => {
  const { engine } = mount();
  expect(() => new engine.FontDescription('Fixture', 'regular')).toThrow(/Invalid FontWeight/);
  expect(() => new engine.ElementFormat(null, -1)).toThrow(/non-negative/);
  const format = new engine.ElementFormat();
  expect(() => { format.digitCase = 'liningGlyphs'; }).toThrow(/Invalid DigitCase/);
  expect(() => { format.fontDescription = {}; }).toThrow(/must be a FontDescription/);
  expect(() => { format.fontDescription.fontName = 'other'; }).toThrow(/locked/);
  expect(format.digitCase).toBe(engine.DigitCase.DEFAULT);
});
