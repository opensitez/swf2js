import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '../swf2js/parser/swf-parser.js';
import { decode } from '../swf2js/decoder/tag-decoder.js';
import { TAG } from '../swf2js/decoder/tag-types.js';
import { decodeButton } from '../swf2js/decoder/button-decoder.js';
import { buildDisplayList } from '../swf2js/transpiler/timeline/display-list.js';
import { DiagnosticsCollector } from '../swf2js/util/diagnostics.js';
import { createStudioServer } from './server.js';
import { convertSwf } from './server/swf-import.js';
import { exportProjectSwf } from './server/swf-export.js';
import { buildProjectMovie } from './server/project-movie.js';
import { parseProjectJson } from './src/project-io.js';
import { CONTROL_KINDS } from '../swooflib/control-definitions.js';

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
  it('retains a late symbol start, a tail action and an unsplit long scene on re-import', async () => {
    const original = { stage: { width: 320, height: 240, frameRate: 12 },
      symbols: [{ id: 'long', name: 'Long', durationFrames: 900, elements: [],
        labels: [{ name: 'tail', frame: 900 }], events: [{ trigger: 'frameEnter', frame: 900, actions: [{ type: 'stop' }] }] }],
      scenes: [{ durationFrames: 801, elements: [{ id: 'clip', type: 'symbol', symbolId: 'long', firstFrame: 900 }] }] };
    const project = parseProjectJson(JSON.stringify(original));
    assert.equal(project.scenes[0].elements[0].firstFrame, 900);
    const { bytes } = await exportProjectSwf(project);
    const imported = await convertSwf(bytes, { name: 'Long' });
    assert.deepEqual(imported.report.entries, []);
    assert.deepEqual(imported.project.scenes.map(scene => scene.durationFrames), [801]);
    const tail = imported.project.symbols.find(item => item.labels?.some(label => label.name === 'tail'));
    assert.equal(tail.durationFrames, 900);
    assert.deepEqual(tail.labels, [{ name: 'tail', frame: 900 }]);
    assert.deepEqual(tail.events.at(-1).actions, [{ type: 'stop' }]);
    assert.equal(tail.events.at(-1).frame, 900);
    await assert.rejects(() => exportProjectSwf({ ...original, scenes: [
      { durationFrames: 65535, elements: [] }, { durationFrames: 1, elements: [] },
    ] }), /65535 frames across all scenes/);
  });

  it('writes a Studio movie that decodes to the frames Preview plays', async () => {
    const result = await roundTrip(path.join(root, 'demos/neon-grid.swf'));
    assert.deepEqual(result.mismatches, []);
    assert.deepEqual(result.warnings, []);
    // No scripts: SWF 8, so caps, joins and FileAttributes are available.
    assert.equal(result.version, 8);
    assert.equal(result.tags[0].type, 'FileAttributes');
  });

  for (const swfVersion of [5, 6, 8]) {
    it(`writes registered AVM1 controls and owning-timeline events for SWF ${swfVersion} scripts`, async () => {
      const elements = CONTROL_KINDS.map(control => ({ type: 'control', control, name: 'field' + control, id: control }));
      const project = { stage: { width: 800, height: 450, frameRate: 12 },
        scenes: [{ elements, events: [{ trigger: 'click', source: 'CheckBox', actions: [{ type: 'script', script: 'click' }] }] }],
        scripts: [{ id: 'click', language: 'actionscript', swfVersion, code: '_root.clicked = true;' }] };
      const { bytes, version, report } = await exportProjectSwf(project);
      assert.equal(version, Math.max(6, swfVersion));
      if (swfVersion < 6) assert.ok(report.entries.some(entry => entry.feature === 'Scripts from SWF 5 run as SWF 6'));
      assert.ok(!report.entries.some(entry => entry.severity === 'dropped'), JSON.stringify(report));
      const diagnostics = new DiagnosticsCollector();
      const { tags } = decode((await parse(bytes, diagnostics)).doc, diagnostics);
      const exports = tags.filter(tag => tag.type === 'ExportAssets').flatMap(tag => tag.assets);
      const initializers = tags.filter(tag => tag.type === 'DoInitAction');
      assert.equal(exports.length, CONTROL_KINDS.length);
      assert.deepEqual(initializers.map(tag => tag.spriteId), exports.map(item => item.id));
      assert.ok(initializers.every(tag => tag.bytecode.length > 100));
      assert.ok(tags.some(tag => tag.type === 'DoAction' && tag.bytecode[0] === 0x9b),
        'owning timeline has the compiled control event callback');
    });
  }

  it('reports authored AVM1 controls when publishing a native AS3 movie', async () => {
    const project = { stage: { width: 320, height: 240, frameRate: 12 }, scenes: [{
      avm2: [{ frame: 1, classes: [{ document: true, name: 'app.Main' }] }],
      elements: [{ id: 'check', name: 'New checkbox', type: 'control', control: 'CheckBox' }],
    }] };
    const { bytes, report } = await exportProjectSwf(project);
    assert.ok(report.entries.some(entry => entry.severity === 'dropped' && entry.where.includes('New checkbox')));
    const { tags } = decode((await parse(bytes)).doc);
    assert.equal(tags.find(tag => tag.type === 'FileAttributes').flags & 8, 8);
    assert.ok(!tags.some(tag => tag.type === 'DoInitAction'));
  });

  it('publishes editable text field settings and each keyframe’s HTML source', async () => {
    const project = { stage: { width: 320, height: 240, frameRate: 12 },
      scenes: [{ id: 'main', durationFrames: 2, elements: [{ id: 'text', name: 'nameField', type: 'text', text: 'Name',
        field: { variable: 'user', html: true, htmlText: '<b>Name</b>', editable: true, selectable: false,
          multiline: false, wordWrap: false, password: true, border: true, maxLength: 12 },
        keyframes: [{ frame: 1 }, { frame: 2, text: '<i>Other</i>' }] }] }] };
    const { bytes } = await exportProjectSwf(project);
    const { doc, diagnostics } = await parse(bytes);
    const { tags } = decode(doc, diagnostics);
    const fields = tags.filter(tag => tag.type === 'EditText');
    assert.deepEqual(fields.map(field => field.initialText), ['<b>Name</b>', '<i>Other</i>']);
    for (const field of fields) {
      assert.deepEqual([field.variableName, field.html, field.readOnly, field.noSelect, field.multiline,
        field.wordWrap, field.password, field.border, field.maxLength], ['user', true, false, true, false, false, true, true, 12]);
    }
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

  it('publishes every Age of War stream packet on its original sprite frame, including empty MP3 blocks', async () => {
    const file = path.join(archive, 'Age of War.swf');
    const { project, media } = await importWithMedia(file);
    const native = await exportProjectSwf(project, { readStoredAsset: hash => media.get(hash) });
    const streams = async bytes => decode((await parse(bytes)).doc).tags.filter(tag => tag.type === 'Sprite').flatMap(sprite => {
      let frame = 0;
      const packets = [];
      for (const tag of sprite.tags) {
        if (tag.code === TAG.ShowFrame) frame++;
        if ([TAG.SoundStreamHead, TAG.SoundStreamHead2, TAG.SoundStreamBlock].includes(tag.code))
          packets.push([frame, tag.code, Buffer.from(tag.data)]);
      }
      return packets.some(packet => packet[1] === TAG.SoundStreamBlock) ? [packets] : [];
    });
    const original = await streams(await readFile(file));
    assert.equal(original.length, 1);
    assert.equal(original[0].length, 153);
    assert.deepEqual(await streams(native.bytes), original);
    assert.ok(!native.report.entries.some(entry => /Streaming|streams/.test(entry.feature)));
  });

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

  it('Minesweeper writes its bitmap, button actions and native shapes for rewinding revealed cells', async () => {
    const { project, media } = await importWithMedia(path.join(archive, 'Minesweeper.swf'));
    const movie = await buildProjectMovie(parseProjectJson(JSON.stringify(project)), { readAsset: async asset => ({ bytes: media.get(asset.hash), mimeType: asset.type, ext: 'bin' }) });
    const result = await roundTrip(path.join(archive, 'Minesweeper.swf'));
    const bitmap = result.tags.find(tag => tag.type === 'Bitmap');
    assert.deepEqual([bitmap.format, bitmap.width, bitmap.height], ['lossless2', 194, 215]);
    const withActions = result.tags.filter(tag => tag.type === 'Button' && decodeButton(tag.rawData, tag.version).actions.length);
    const expected = Object.values(movie.displayList.characters).filter(character => character.type === 'button' && character.actions?.length);
    assert.ok(expected.length > 0);
    assert.equal(withActions.length, expected.length);
    const cell = Object.values(movie.displayList.characters).find(c => c.frames?.some(f => f.label === 'HotBomb'));
    for (const frame of [cell.frames[0], cell.frames.find(f => f.label === 'Unknown')]) {
      const tile = frame.places.find(p => p.characterId);
      assert.equal(movie.displayList.characters[tile.characterId].type, 'shape');
      assert.equal(result.tags.find(tag => tag.characterId === tile.characterId)?.type, 'Shape');
    }
  });
});
