import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { decode } from '../swf2js/decoder/tag-decoder.js';
import { buildSwf } from '../swf2js/encoder/swf-builder.js';
import { parse } from '../swf2js/parser/swf-parser.js';
import { buildSymbolClasses } from '../swf2js/transpiler/timeline/display-list.js';
import { DiagnosticsCollector } from '../swf2js/util/diagnostics.js';
import { archivedCompanions } from './server/archive-companions.js';
import { convertSwf } from './server/swf-import.js';
import { exportProjectSwf } from './server/swf-export.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';
import { hasScripts } from './src/scripts.js';

async function decoded(bytes) {
  const diagnostics = new DiagnosticsCollector();
  const { doc } = await parse(bytes, diagnostics);
  return { ...decode(doc, diagnostics), header: doc.header };
}

function abcRecords(movie) {
  let frame = 1;
  return movie.tags.flatMap(tag => {
    if (tag.type === 'ShowFrame') frame++;
    if (tag.type === 'DoABC') return [{ frame, name: tag.name, flags: tag.flags, legacy: Boolean(tag.legacy), bytes: Buffer.from(tag.abcData) }];
    if (tag.type === 'SymbolClass') return [{ frame, classes: buildSymbolClasses([tag]).map(({ id, name }) =>
      ({ id, name, target: movie.symbolTable.get(id)?.type ?? 'document' })) }];
    return [];
  });
}

async function roundTrip(bytes) {
  const media = new Map();
  const storeMedia = async (bytes, { name, type }) => {
    const hash = String(media.size + 1).padStart(64, '0');
    media.set(hash, bytes);
    return { name, type, kind: type.split('/')[0], hash, bytes: bytes.length, src: `assets/${hash}.bin` };
  };
  const source = await decoded(bytes);
  const { project, report } = await convertSwf(bytes, { name: 'Imported', storeMedia });
  const saved = parseProjectJson(serializeProject(parseProjectJson(JSON.stringify(project))));
  assert.ok(hasScripts(saved));
  assert.ok(!report.entries.some(entry => entry.feature === 'ActionScript 3 code'));
  const published = await exportProjectSwf(saved, { readStoredAsset: async hash => media.get(hash) });
  const output = await decoded(published.bytes);
  assert.equal(output.header.version, source.header.version);
  assert.equal(output.header.frameRate, source.header.frameRate);
  assert.equal(output.tags[0].flags & 8, 8);
  assert.deepEqual(abcRecords(output), abcRecords(source));
  return { saved, output };
}

test('keeps AS3 blocks, class bindings and a library-only binary on their original frames', async () => {
  const abc = Uint8Array.of(16, 0, 46, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  const frame = { places: [], removes: [] };
  const data = Uint8Array.of(1, 2, 3, 255);
  const { bytes } = buildSwf({ version: 10, frameSize: { xMin: 0, xMax: 8000, yMin: 0, yMax: 6000 },
    frameRate: 80.125, displayList: { frames: [frame, frame], characters: {} }, zlib: deflateSync,
    tags: [{ type: 'DefineBinaryData', characterId: 37, rawData: data },
      { type: 'DoABC', flags: 1, name: 'first', abcData: abc },
      { type: 'SymbolClass', classes: [{ id: 0, name: 'app.Main' }] }, { type: 'ShowFrame' },
      { type: 'DoABC', legacy: true, flags: 0, name: '', abcData: abc },
      { type: 'SymbolClass', classes: [{ id: 37, name: 'app.Payload' }] }, { type: 'ShowFrame' }] });
  const { saved, output } = await roundTrip(bytes);
  assert.equal(saved.scripts.filter(script => script.language === 'avm2').length, 2);
  assert.equal(saved.scenes[0].avm2[0].sourceHash, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(Uint8Array.from(output.symbolTable.get(37).rawData), data);
});

test('resolves installed companion movies only for the matching uploaded SWF', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'studio-companions-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const bytes = Buffer.from('source movie');
  const url = 'https://game.example/api.swf';
  const factory = 'document.currentScript._swoofMovieFactory = function () {};';
  await Promise.all([
    writeFile(path.join(folder, 'game.swf'), bytes),
    writeFile(path.join(folder, 'game.companions.json'), JSON.stringify({ [url]: 'offline.js' })),
    writeFile(path.join(folder, 'offline.js'), factory),
  ]);
  const diagnostics = new DiagnosticsCollector();
  const hash = createHash('sha256').update(bytes).digest('hex');
  assert.deepEqual(await archivedCompanions(hash, diagnostics, folder), [{ companionUrl: url, factorySource: factory }]);
  assert.deepEqual(await archivedCompanions('0'.repeat(64), diagnostics, folder), []);
});

const sfh3 = new URL('../archive/Swf/strike-force-heroes-3.swf', import.meta.url);
test('opens and republishes Strike Force Heroes 3 with its linked artwork under the editor object limit',
  { skip: !existsSync(sfh3) }, async () => {
    const { saved, output } = await roundTrip(await readFile(sfh3));
    assert.equal(saved.scripts.filter(script => script.language === 'avm2').length, 2);
    assert.equal(buildSymbolClasses(output.tags).length, 271);
    assert.ok(buildSymbolClasses(output.tags).some(binding => binding.id === 0 && binding.name === 'Main'));
    assert.ok(saved.symbols.length < 100);
  });

const capture = new URL('../archive/Kongregate-Archiver/capture.swf', import.meta.url);
test('keeps Capture’s programmatic stage, linked media and original 80 fps', { skip: !existsSync(capture) }, async () => {
  const { saved, output } = await roundTrip(await readFile(capture));
  assert.equal(saved.stage.frameRate, 80);
  assert.equal(saved.scenes[0].elements.length, 0);
  const bindings = buildSymbolClasses(output.tags);
  assert.equal(bindings.length, 3);
  assert.ok(bindings.some(item => item.id === 0 && item.name === 'Capture'));
});
