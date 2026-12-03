import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '../swf2js/parser/swf-parser.js';
import { decode } from '../swf2js/decoder/tag-decoder.js';
import { decodeButton } from '../swf2js/decoder/button-decoder.js';
import { buildDisplayList } from '../swf2js/transpiler/timeline/display-list.js';
import { DiagnosticsCollector } from '../swf2js/util/diagnostics.js';
import { createStudioServer } from './server.js';
import { convertSwf } from './server/swf-import.js';
import { exportProjectSwf } from './server/swf-export.js';
import { buildProjectMovie } from './server/project-movie.js';
import { parseProjectJson } from './src/project-io.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const archive = path.join(root, 'archive/flasharchive');

async function importWithMedia(file) {
  const media = new Map();
  const storeMedia = async (data, { name, type }) => {
    const hash = String(media.size + 1).padStart(64, '0');
    media.set(hash, Buffer.from(data));
    return { name, type, kind: type.startsWith('audio/') ? 'audio' : 'image', hash, bytes: data.length, src: `assets/${hash}.bin` };
  };
  const { project } = await convertSwf(new Uint8Array(await readFile(file)), { name: path.basename(file), storeMedia, idPrefix: 't' });
  return { project: JSON.parse(JSON.stringify(project)), media };
}

/** A placement as both sides should agree on it: twips, 1/100 scale steps. */
const placeKey = place => place.remove ? `remove ${place.depth}` : JSON.stringify([
  place.depth, !!place.move, place.characterId ?? null,
  place.matrix && ['a', 'b', 'c', 'd'].map(key => Math.round(place.matrix[key] * 100)).concat([Math.round(place.matrix.tx), Math.round(place.matrix.ty)]),
  place.name ?? null, place.clipDepth ?? null, place.colorTransform ? Object.values(place.colorTransform).map(Math.round) : null,
]);
const frameKey = frame => [...(frame?.removes ?? []).map(depth => `remove ${depth}`), ...(frame?.places ?? []).map(placeKey)].sort().join('|');

/** Export `file`, decode the SWF, and compare every frame with the display list Preview plays. */
async function roundTrip(file) {
  const { project, media } = await importWithMedia(file);
  const { bytes, version, report } = await exportProjectSwf(project, { readStoredAsset: async hash => media.get(hash) });
  const diagnostics = new DiagnosticsCollector();
  const { doc } = await parse(bytes, diagnostics);
  const { tags, symbolTable } = decode(doc, diagnostics);
  const back = buildDisplayList(tags, symbolTable, diagnostics, { swfVersion: doc.header.version });
  const movie = await buildProjectMovie(parseProjectJson(JSON.stringify(project)), { readAsset: async asset => ({ bytes: media.get(asset.hash), mimeType: asset.type, ext: 'bin' }) });
  const mismatches = [];
  const compare = (want, got, where) => want.forEach((frame, index) => {
    if (frameKey(frame) !== frameKey(got?.[index])) mismatches.push(`${where} frame ${index + 1}`);
  });
  compare(movie.displayList.frames, back.frames, 'root');
  for (const [id, character] of Object.entries(movie.displayList.characters)) {
    assert.equal(back.characters[id]?.type, character.type, `character ${id}`);
    if (character.type === 'sprite') compare(character.frames, back.characters[id].frames, `sprite ${id}`);
  }
  return { doc, tags, version, report, mismatches, warnings: diagnostics._items.filter(item => item.level !== 'info') };
}

describe('SWF export', () => {
  it('writes a Studio movie that decodes to the frames Preview plays', async () => {
    const result = await roundTrip(path.join(root, 'demos/neon-grid.swf'));
    assert.deepEqual(result.mismatches, []);
    assert.deepEqual(result.warnings, []);
    // No scripts: SWF 8, so caps, joins and FileAttributes are available.
    assert.equal(result.version, 8);
    assert.equal(result.tags[0].type, 'FileAttributes');
  });

  it('is served at POST /api/export/swf with its report', async () => {
    const { project } = await importWithMedia(path.join(root, 'demos/neon-grid.swf'));
    const server = createStudioServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/export/swf`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, name: 'Neon: Grid' }),
      });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.name, 'Neon- Grid.swf');
      assert.equal(Buffer.from(body.swf, 'base64').subarray(0, 3).toString(), 'CWS');
      assert.equal(body.report.summary, 'Exported as SWF 8.');
    } finally {
      server.close();
    }
  });
});

describe('SWF export of Flash games', { skip: !existsSync(archive) && 'archive/flasharchive is not present' }, () => {
  for (const game of ['Minesweeper', 'Pacman', 'Snake']) {
    it(`${game} keeps its frames, scripts and SWF version`, async () => {
      const result = await roundTrip(path.join(archive, `${game}.swf`));
      assert.deepEqual(result.mismatches, []);
      assert.deepEqual(result.warnings, []);
      // Scripts keep their own version: SWF 6 names are case-insensitive.
      assert.equal(result.version, 6);
      const original = new DiagnosticsCollector();
      const { tags } = decode((await parse(new Uint8Array(await readFile(path.join(archive, `${game}.swf`))), original)).doc, original);
      const actions = list => list.filter(tag => tag.type === 'DoAction' || tag.type === 'DoInitAction').length;
      assert.ok(actions(result.tags) > 0 && actions(result.tags) >= actions(tags.filter(tag => tag.type !== 'Sprite')) - 1);
    });
  }

  it('Pacman writes its sounds, where they start, and their linkage names', async () => {
    const result = await roundTrip(path.join(archive, 'Pacman.swf'));
    assert.ok(!result.report.entries.some(entry => /Sound/.test(entry.feature)), JSON.stringify(result.report.entries));
    const original = new DiagnosticsCollector();
    const { tags } = decode((await parse(new Uint8Array(await readFile(path.join(archive, 'Pacman.swf'))), original)).doc, original);
    const sounds = list => list.filter(tag => tag.type === 'Sound').sort((a, b) => a.sampleCount - b.sampleCount);
    const [written, authored] = [sounds(result.tags), sounds(tags)];
    assert.deepEqual(written.map(tag => [tag.codecId, tag.sampleRate, tag.isStereo]), authored.map(tag => [tag.codecId, tag.sampleRate, tag.isStereo]));
    // Lengths are counted from MP3 frames, so they include the encoder's padding (Flash stores the exact count).
    written.forEach((tag, index) => assert.ok(tag.sampleCount >= authored[index].sampleCount && tag.sampleCount - authored[index].sampleCount < 8 * 576));
    const soundIds = new Set(result.tags.filter(tag => tag.type === 'Sound').map(tag => tag.characterId));
    const starts = result.tags.filter(tag => tag.type === 'Sprite')
      .flatMap(sprite => sprite.tags.filter(raw => raw.code === 15).map(raw => raw.data[0] | raw.data[1] << 8)); // StartSound
    assert.ok(starts.length > 0 && starts.every(id => soundIds.has(id)));
    const names = result.tags.filter(tag => tag.type === 'ExportAssets').flatMap(tag => tag.assets)
      .filter(asset => soundIds.has(asset.id)).map(asset => asset.name).sort();
    assert.deepEqual(names, ['BG1', 'BG2', 'BG3', 'BGEyes', 'BGGhost', 'ExLife', 'NewLev']);
  });

  it('Minesweeper writes its bitmap and its button actions', async () => {
    const { project, media } = await importWithMedia(path.join(archive, 'Minesweeper.swf'));
    const movie = await buildProjectMovie(parseProjectJson(JSON.stringify(project)), { readAsset: async asset => ({ bytes: media.get(asset.hash), mimeType: asset.type, ext: 'bin' }) });
    const result = await roundTrip(path.join(archive, 'Minesweeper.swf'));
    const bitmap = result.tags.find(tag => tag.type === 'Bitmap');
    assert.deepEqual([bitmap.format, bitmap.width, bitmap.height], ['lossless2', 194, 215]);
    const withActions = result.tags.filter(tag => tag.type === 'Button' && decodeButton(tag.rawData, tag.version).actions.length);
    const expected = Object.values(movie.displayList.characters).filter(character => character.type === 'button' && character.actions?.length);
    assert.ok(expected.length > 0);
    assert.equal(withActions.length, expected.length);
  });
});
