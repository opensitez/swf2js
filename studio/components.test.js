import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '../swf2js/parser/swf-parser.js';
import { decode, decodeTag } from '../swf2js/decoder/tag-decoder.js';
import { DiagnosticsCollector } from '../swf2js/util/diagnostics.js';
import { componentKind, decodeComponentParameters, encodeComponentParameters, readComponent } from './src/components.js';
import { convertSwf } from './server/swf-import.js';
import { buildProjectMovie } from './server/project-movie.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';

const archive = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../archive/flasharchive');
const GAMES = ['Minesweeper', 'Interactive Buddy', 'Motherload', 'Super Smash Flash'];
let counter = 0;
const storeMedia = async (data, { name, type }) => {
  const hash = String(++counter).padStart(64, '0');
  return { name, type, kind: type.startsWith('audio/') ? 'audio' : 'image', hash, bytes: data.length, src: `assets/${hash}.bin` };
};
const importGame = async name => {
  const { project } = await convertSwf(new Uint8Array(await readFile(path.join(archive, `${name}.swf`))), { name, storeMedia, idPrefix: 't' });
  return parseProjectJson(serializeProject(parseProjectJson(JSON.stringify(project))));
};
/** Parameter handlers (initialize, construct) of placed components in a SWF. */
async function componentHandlers(name) {
  const diagnostics = new DiagnosticsCollector();
  const { doc } = await parse(new Uint8Array(await readFile(path.join(archive, `${name}.swf`))), diagnostics);
  const { tags } = decode(doc, diagnostics);
  const kinds = new Map();
  for (const tag of tags) if (tag.type === 'ExportAssets') for (const { id, name: linkage } of tag.assets) if (componentKind(linkage)) kinds.set(id, linkage);
  const handlers = [];
  const visit = place => {
    if (!place?.clipActions || !kinds.has(place.characterId)) return;
    for (const action of place.clipActions) if (action.eventFlags === 0x200 || action.eventFlags === 0x40000) handlers.push(action.bytecode);
  };
  for (const tag of tags) {
    visit(tag);
    if (tag.type === 'Sprite') for (const raw of tag.tags) visit(raw.decoded ?? (raw.code === 26 || raw.code === 70 ? decodeTag(raw) : null));
  }
  return handlers;
}

describe('component parameters', () => {
  it('recognizes Flash MX and version 2 linkage names', () => {
    assert.deepEqual(componentKind('FRadioButtonSymbol'), { kind: 'RadioButton', generation: 'mx' });
    assert.deepEqual(componentKind('FListBoxSymbol'), { kind: 'List', generation: 'mx' });
    assert.deepEqual(componentKind('ComboBox'), { kind: 'ComboBox', generation: 'v2' });
    assert.deepEqual(componentKind('UIScrollBar'), { kind: 'ScrollBar', generation: 'v2' });
    for (const other of ['__Packages.mx.controls.ComboBox', 'SimpleButton', 'Ghost', 'FBoundingBoxSymbol', '']) assert.equal(componentKind(other), null);
  });

  it('round-trips text, numbers, true/false, empty and lists', () => {
    const parameters = { label: 'Größe "x"', minimum: -3, stepSize: 0.25, big: 2 ** 40, selected: true, icon: null, labels: ['A', 'B'], data: [1, 2.5, 'c'] };
    assert.deepEqual(decodeComponentParameters(encodeComponentParameters(parameters)), parameters);
  });

  it('leaves handlers with other code to scripts', () => {
    // trace("x") and a register push are not parameter assignments.
    assert.equal(decodeComponentParameters(new Uint8Array([0x96, 3, 0, 0, 0x78, 0, 0x26, 0])), null);
    assert.equal(decodeComponentParameters(new Uint8Array([0x96, 2, 0, 4, 1, 0x1d, 0])), null);
  });

  it('rejects invalid component data', () => {
    assert.throws(() => readComponent({ kind: 'Spinner', event: 'construct', parameters: {} }, 'e'), /supported control/);
    assert.throws(() => readComponent({ kind: 'CheckBox', event: 'load', parameters: {} }, 'e'), /initialize or construct/);
    assert.throws(() => readComponent({ kind: 'CheckBox', event: 'construct', parameters: { label: { a: 1 } } }, 'e'), /must be text/);
    assert.throws(() => readComponent({ kind: 'CheckBox', event: 'construct', parameters: { 'bad name': 1 } }, 'e'), /valid parameter name/);
  });
});

describe('Flash components in the archive', { skip: !existsSync(archive) && 'archive/flasharchive is not present' }, () => {
  it('decodes every parameter handler and regenerates the same assignments', async () => {
    for (const game of GAMES) {
      const handlers = await componentHandlers(game);
      assert.ok(handlers.length > 0, game);
      for (const bytecode of handlers) {
        const parameters = decodeComponentParameters(bytecode);
        assert.ok(parameters, `${game}: a handler did not decode`);
        assert.deepEqual(decodeComponentParameters(encodeComponentParameters(parameters)), parameters);
      }
    }
  });

  it('imports components as data and keeps the rest of their handlers as scripts', async () => {
    const project = await importGame('Interactive Buddy');
    const placed = [...project.scenes, ...project.symbols].flatMap(timeline => timeline.elements).filter(element => element.component);
    const kinds = new Set(placed.map(element => element.component.kind));
    for (const kind of ['Button', 'CheckBox', 'ComboBox', 'List', 'NumericStepper', 'TextInput', 'TextArea', 'Label', 'ScrollBar', 'Window']) assert.ok(kinds.has(kind), kind);
    const combo = placed.find(element => element.name === 'qualCombo');
    assert.deepEqual(combo.component.parameters.labels, ['Minimum', 'Half', 'Full']);
    assert.equal(combo.component.event, 'construct');
    assert.ok(project.symbols.some(symbol => symbol.component?.kind === 'ComboBox' && symbol.component.generation === 'v2'));

    const motherload = await importGame('Motherload');
    const cb = [...motherload.scenes, ...motherload.symbols].flatMap(t => t.elements).find(element => element.name === 'cb' && element.component);
    assert.deepEqual(cb.scriptEvents.map(event => event.on), [['construct'], ['load']]);
  });

  it('Preview uses edited parameters', async () => {
    const project = await importGame('Minesweeper');
    const easy = project.scenes[0].elements.find(element => element.name === 'level_eazy');
    assert.deepEqual(easy.component, {
      kind: 'RadioButton', event: 'initialize',
      parameters: { label: ' Easy (40 mines)', initialState: false, groupName: 'diff_level', data: 40, labelPlacement: 'right', changeHandler: 'switchLevel' },
    });
    easy.component.parameters.label = 'Beginner';
    const movie = await buildProjectMovie(parseProjectJson(serializeProject(project)), { readAsset: async () => null });
    const place = movie.tags.find(tag => tag.type === 'PlaceObject2' && tag.name === 'level_eazy');
    const handler = place.clipActions.find(action => action.eventFlags === 0x200);
    assert.equal(decodeComponentParameters(handler.bytecode).label, 'Beginner');
    assert.equal(place.clipActions.indexOf(handler), 0);
  });
});
