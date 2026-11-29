import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { AVM2_RUNTIME_STUB, transpileAvm2 } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function contentAbc() {
  const names = ['flash.text.engine', '', '__AS3__.vec', 'TextElement', 'GroupElement', 'replaceText',
    'replaceElements', 'recordContent', 'ContentElement', 'Vector', 'hello', 'world', 'hi', 'push', 'TextBlock', 'createTextLine', 'GraphicElement'];
  const bytes = [16, 0, 46, 0, 0, 0, 0, names.length + 1];
  for (const name of names) bytes.push(name.length, ...Buffer.from(name));
  bytes.push(4, 0x16, 1, 0x16, 2, 0x16, 3, 0);
  const qnames = [[1, 4], [1, 5], [2, 6], [2, 7], [2, 8], [1, 9], [3, 10], [2, 14], [1, 15], [2, 16], [1, 17]];
  bytes.push(qnames.length + 2);
  for (const [namespace, name] of qnames) bytes.push(7, namespace, name);
  bytes.push(0x1d, 7, 1, 6); // Vector.<ContentElement>
  bytes.push(1, 0, 0, 0, 0, 0, 0, 1, 0, 0); // one script initializer
  const code = [
    0x60, 1, 0x2c, 11, 0x42, 1, 0xd5,     // first = new TextElement('hello')
    0x60, 1, 0x2c, 12, 0x42, 1, 0xd6,     // second = new TextElement('world')
    0x60, 7, 0x60, 6, 0x53, 1, 0x42, 0, 0xd7, // children = new Vector.<ContentElement>()
    0xd3, 0xd1, 0xd2, 0x60, 11, 0x42, 0, 0x4f, 8, 3, // children.push(first, second, new GraphicElement())
    0x60, 2, 0xd3, 0x42, 1, 0xd7,                // group = new GroupElement(children)
    0xd1, 0x24, 0, 0x24, 5, 0x2c, 13, 0x4f, 3, 3, // first.replaceText(0, 5, 'hi')
    0xd3, 0x24, 0, 0x24, 1, 0x20, 0x46, 4, 3, 0x63, 4, // removed = group.replaceElements(0, 1, null)
    0x5d, 5, 0xd3, 0x62, 4, 0x62, 4, 0xb2, 12, // recordContent(group, removed, removed is Vector.<ContentElement>, ...)
    0x60, 9, 0xd3, 0x42, 1, 0x46, 10, 0, 0x4f, 5, 4, // ..., new TextBlock(group).createTextLine())
    0x47,
  ];
  bytes.push(1, 0, 6, 5, 0, 0, code.length, ...code, 0, 0);
  return Uint8Array.from(bytes);
}

function mount() {
  const context = createContext({});
  const runtime = runInContext(`${SWFLIB_SOURCE}\n__swoof_swflib;`, context);
  return { context, runtime, engine: runtime.packages.text.engine };
}

it('constructs and mutates named FTE content through compiled AVM2 and returns typed removed elements', () => {
  const { context, runtime, engine } = mount();
  const diagnostics = new DiagnosticsCollector();
  const compiled = transpileAvm2(contentAbc(), diagnostics);
  expect(diagnostics.all()).toEqual([]);
  let recorded;
  context.recordContent = (...args) => { recorded = args; };
  runInContext(`${AVM2_RUNTIME_STUB}\n${compiled}\n_runAvm2Initializers();`, context);
  const [group, removed, typed, line] = recorded;
  expect(runtime.builtins.getDefinitionByName('flash.text.engine::GroupElement')).toBe(engine.GroupElement);
  expect(group).toBeInstanceOf(engine.ContentElement);
  expect(group).toMatchObject({ text: 'world', rawText: 'world\ufdef', elementCount: 2, textBlock: line.textBlock, textBlockBeginIndex: 0 });
  expect(line).toBeInstanceOf(engine.TextLine);
  expect(line).toMatchObject({ textBlockBeginIndex: 0, rawTextLength: 6, atomCount: 6, validity: 'valid' });
  expect(group.getElementAtCharIndex(5)).toBeInstanceOf(engine.GraphicElement);
  expect(group.getElementAt(0).groupElement).toBe(group);
  expect(removed).toHaveLength(1);
  expect(removed[0]).toMatchObject({ text: 'hi', groupElement: null });
  expect(typed).toBe(true);
});

it('moves ownership through group, ungroup, split and merge while tracking UTF-16 character ranges', () => {
  const { engine, runtime } = mount();
  const mirror = new runtime.builtins.EventDispatcher();
  const format = new engine.ElementFormat();
  const first = new engine.TextElement('A😀B', format, mirror);
  const second = new engine.TextElement('C');
  const group = new engine.GroupElement([first, second]);
  expect(format.locked).toBe(true);
  expect(first.userData).toBeNull();
  expect(first.textBlockBeginIndex).toBe(-1);
  expect(group.getElementAtCharIndex(3)).toBe(first);
  expect(group.getElementAtCharIndex(4)).toBe(second);
  expect(() => group.getElementAtCharIndex(5)).toThrow(/out of bounds/);
  const later = group.splitTextElement(0, 3);
  expect(first.text).toBe('A😀');
  expect(later).toMatchObject({ text: 'B', elementFormat: format, eventMirror: mirror, groupElement: group });
  later.replaceText(0, 1, null);
  later.replaceText(0, 0, 'x');
  expect(group.text).toBe('A😀xC');
  const subgroup = group.groupElements(0, 2);
  expect(group.getElementAtCharIndex(2)).toBe(subgroup);
  expect(subgroup.getElementIndex(later)).toBe(1);
  expect(later.groupElement).toBe(subgroup);
  group.ungroupElements(0);
  expect(subgroup).toMatchObject({ elementCount: 0, groupElement: null });
  expect(later.groupElement).toBe(group);
  expect(group.mergeTextElements(0, 3)).toBe(first);
  expect(first.text).toBe('A😀xC');
  expect(first.elementFormat).toBe(format);
  expect(later.groupElement).toBeNull();
  expect(second.groupElement).toBeNull();
  expect(group.getElementIndex(first)).toBe(0);
});

it('rejects invalid ownership and nested rotations before mutating the group', () => {
  const { engine } = mount();
  const element = new engine.TextElement('leaf');
  const group = new engine.GroupElement([element]);
  const rotated = new engine.TextElement('other', null, null, 'rotate90');
  expect(() => new engine.ContentElement()).toThrow(/abstract/);
  expect(() => new engine.GroupElement([element])).toThrow(/unowned/);
  expect(() => new engine.GroupElement([rotated], {})).toThrow(/ElementFormat/);
  expect(rotated.groupElement).toBeNull();
  expect(() => group.replaceElements(0, 1, [rotated, rotated])).toThrow(/distinct/);
  expect(() => group.setElements([group])).toThrow(/ancestor/);
  group.textRotation = 'rotate180';
  expect(() => { element.textRotation = 'rotate90'; }).toThrow(/cannot be nested/);
  expect(() => { group.textRotation = 'auto'; }).toThrow(/automatic/);
  expect(() => group.replaceElements(0, 1, [rotated])).toThrow(/cannot be nested/);
  expect(() => group.mergeTextElements(1, 0)).toThrow(/out of bounds/);
  expect(() => element.replaceText(0, 5, 'x')).toThrow(/out of bounds/);
  expect(group.getElementAt(0)).toBe(element);
  expect(element.groupElement).toBe(group);
  expect(group.text).toBe('leaf');
});
