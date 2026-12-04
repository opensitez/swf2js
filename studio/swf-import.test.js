import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import jpegCodec from 'jpeg-js';
import { decodePng } from '../swf2js/decoder/png.js';
import { createStudioServer } from './server.js';
import { convertSwf } from './server/swf-import.js';
import { exportProjectSwf } from './server/swf-export.js';
import { buildProjectMovie } from './server/project-movie.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';
import { gradientPlacement } from './src/vector-style.js';
import { hasScripts, referencedScripts } from './src/scripts.js';

import { visibleAt } from './src/model.js';
import { parse } from '../swf2js/parser/swf-parser.js';
import { decode } from '../swf2js/decoder/tag-decoder.js';
import { TAG } from '../swf2js/decoder/tag-types.js';
import { decodeShape, decodeMorphShape } from '../swf2js/decoder/shape-decoder.js';
import { morphDrawsFor } from '../swf2js/transpiler/timeline/timeline-codegen.js';
import { createHistory } from './src/history.js';
import { packImportedTimelines } from './src/imported-paths.js';
import { buildSwf } from '../swf2js/encoder/swf-builder.js';
import { encodeTag, writeSwf } from '../swf2js/encoder/swf-writer.js';

const demos = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../demos');
const GAMES = ['lane-relay', 'neon-grid', 'relic-match', 'signal-sequence', 'target-circuit', 'vesper-patrol'];
let counter = 0;
const storeMedia = async (data, { name, type }) => ({
  name, type, kind: type.startsWith('audio/') ? 'audio' : 'image', hash: String(++counter).padStart(64, '0'), bytes: data.length,
});
const convert = async name => convertSwf(new Uint8Array(await readFile(path.join(demos, `${name}.swf`))), { name, storeMedia, idPrefix: 't' });

it('includes recoverable decoder errors and their locations in project and library import reports', async () => {
  const bytes = writeSwf({ version: 8, frameSize: { xMin: 0, xMax: 8000, yMin: 0, yMax: 6000 }, frameRate: 24, frameCount: 1,
    tags: [encodeTag(TAG.DefineShape3, Uint8Array.of(1, 0)), encodeTag(TAG.ShowFrame)] });
  for (const mode of ['project', 'library']) {
    const { report } = await convertSwf(bytes, { name: 'Damaged artwork', mode, storeMedia });
    const entry = report.entries.find(entry => entry.feature === 'Parts of the file that could not be decoded');
    assert.equal(entry.count, 1);
    assert.match(entry.where[0], /tag code 32 at offset/);
  }
});

const raze2 = path.resolve(demos, '../archive/Swf/raze-2.swf');
it('retains Raze 2 gradient outlines, HTML runs and embedded field fonts in Preview and SWF', { skip: !existsSync(raze2) }, async () => {
  const { doc } = await parse(await readFile(raze2));
  const raw = doc.tags.filter(tag => [TAG.DefineShape4, TAG.DefineFont3, TAG.DefineEditText].includes(tag.code) &&
    [442, 443, 464].includes(tag.data[0] + tag.data[1] * 256));
  assert.equal(raw.length, 3);
  const tags = raw.map(tag => encodeTag(tag.code, tag.data));
  tags.push(encodeTag(TAG.SymbolClass, Uint8Array.from([1, 0, 0, 0, 77, 111, 118, 105, 101, 0])));
  for (const [depth, id] of [[1, 464], [2, 443]]) {
    tags.push(encodeTag(TAG.PlaceObject2, Uint8Array.of(2, depth, 0, id & 255, id >> 8)));
  }
  tags.push(encodeTag(TAG.ShowFrame));
  const { project, report } = await convertSwf(writeSwf({ ...doc.header, frameCount: 1, tags }), { name: 'Raze artwork', storeMedia });
  assert.ok(!report.entries.some(entry => /Gradient strokes/.test(entry.feature)));
  const editable = parseProjectJson(JSON.stringify(project));
  const fields = [...editable.scenes, ...editable.symbols].flatMap(timeline => timeline.elements);
  const stroke = fields.find(item => item.strokeGradient);
  assert.equal(stroke.strokeWidth, 1.5);
  assert.deepEqual(stroke.strokeGradient.stops.map(stop => [stop.color, stop.alpha]), [['#66cc99', 0.2], ['#66cc99', 0]]);
  const sourceField = fields.find(item => item.field?.fontId === 442);
  assert.match(sourceField.field.htmlText, /<b>\+50<\/b>/);
  const movie = await buildProjectMovie(editable, {});
  const preview = Object.values(movie.displayList.characters);
  assert.ok(preview.find(character => character.outlineFontId === 442 && character.text === sourceField.field.htmlText));
  const line = preview.flatMap(character => character.draws ?? []).find(draw => draw.stroke?.fill);
  assert.equal(line.stroke.fill.type, 'linear');
  const { bytes } = await exportProjectSwf(editable);
  const published = await parse(bytes);
  const result = decode(published.doc, published.diagnostics).tags;
  assert.ok(result.some(tag => tag.type === 'EditText' && tag.characterId !== 443 && tag.useOutlines && tag.fontId === 442 && tag.initialText === sourceField.field.htmlText));
  const nativeLine = result.filter(tag => tag.type === 'Shape' && tag.characterId !== 464)
    .flatMap(tag => decodeShape(tag.rawData, tag.version).draws).find(draw => draw.stroke?.fill);
  assert.deepEqual(nativeLine.stroke.fill.stops, line.stroke.fill.stops);
  for (const key of ['a', 'b', 'c', 'd', 'tx', 'ty']) {
    assert.ok(Math.abs(nativeLine.stroke.fill.matrix[key] - line.stroke.fill.matrix[key]) <= 0.026);
  }
  // A project can combine font libraries from scriptless movies using the same source IDs.
  const fontOnly = raw.filter(tag => tag.code !== TAG.DefineShape4).map(tag => encodeTag(tag.code, tag.data));
  fontOnly.push(encodeTag(TAG.PlaceObject2, Uint8Array.of(2, 1, 0, 443 & 255, 443 >> 8)), encodeTag(TAG.ShowFrame));
  const simple = writeSwf({ ...doc.header, frameCount: 1, tags: fontOnly });
  const [{ project: a }, { project: b }] = await Promise.all(['a', 'b'].map(idPrefix => convertSwf(simple, { name: 'Fields', idPrefix })));
  const merged = parseProjectJson(JSON.stringify({ ...a, scenes: [...a.scenes, ...b.scenes], scripts: [...a.scripts, ...b.scripts] }));
  assert.equal(hasScripts(merged), false);
  const output = await parse((await exportProjectSwf(merged)).bytes);
  const { tags: definitions, symbolTable } = decode(output.doc, output.diagnostics);
  const fontIds = new Set(definitions.filter(tag => tag.type === 'EditText' && tag.useOutlines).map(tag => tag.fontId));
  assert.equal(fontIds.size, 2);
  for (const id of fontIds) assert.equal(symbolTable.get(id).glyphs.length, 114);
});

it('keeps Raze 2’s 8666-frame repeating artwork editable through the last frame', { skip: !existsSync(raze2) }, async () => {
  const { doc } = await parse(await readFile(raze2));
  const raw = doc.tags.filter(tag => [TAG.DefineShape, TAG.DefineShape2, TAG.DefineShape3, TAG.DefineShape4, TAG.DefineSprite].includes(tag.code)
    && [1378, 1379, 1380, 1381].includes(tag.data[0] + tag.data[1] * 256));
  const tags = raw.map(tag => encodeTag(tag.code, tag.data));
  tags.push(encodeTag(TAG.PlaceObject2, Uint8Array.of(2, 1, 0, 1381 & 255, 1381 >> 8)));
  for (let i = 0; i < 802; i++) tags.push(encodeTag(TAG.ShowFrame));
  const imported = await convertSwf(writeSwf({ ...doc.header, frameCount: 802, tags }), { name: 'Long artwork', storeMedia });
  assert.deepEqual(imported.report.entries, []);
  const project = parseProjectJson(serializeProject(parseProjectJson(JSON.stringify(imported.project))));
  assert.deepEqual(project.scenes.map(scene => scene.durationFrames), [802]);
  const sprite = project.symbols.find(item => item.name === 'Sprite 1381');
  assert.equal(sprite.durationFrames, 8666);
  assert.equal(sprite.elements.length, 18, 'three artwork tracks at each of the six source depths');
  for (const [frame, shape] of [[1, 1378], [2, 1379], [601, 1378], [8665, 1378], [8666, 1380]]) {
    const visible = sprite.elements.filter(element => visibleAt(element, frame));
    assert.deepEqual(visible.map(element => element.depth).sort(), [1, 2, 3, 4, 5, 6]);
    assert.ok(visible.every(element => element.name === `Shape ${shape}`), `frame ${frame}: ${visible.map(item => item.name)}`);
  }
  const movie = await buildProjectMovie(project, {});
  const preview = Object.values(movie.displayList.characters).find(item => item.frames?.length === 8666);
  assert.equal(preview.frames.at(-1).places.filter(place => place.characterId).length, 6);
  const { bytes } = await exportProjectSwf(project);
  const published = await parse(bytes);
  assert.equal(published.doc.header.frameCount, 802);
  const output = decode(published.doc, published.diagnostics).tags.find(tag => tag.type === 'Sprite' && tag.frameCount === 8666);
  assert.equal(output.tags.filter(tag => tag.code === TAG.ShowFrame).length, 8666);
});

it('imports Raze 2 morph geometry at the authored ratio, including holds and reversals', { skip: !existsSync(raze2) }, async () => {
  const { doc } = await parse(await readFile(raze2));
  const shapes = doc.tags.filter(tag => [TAG.DefineMorphShape, TAG.DefineMorphShape2].includes(tag.code));
  for (const id of [1883, 1884, 1885, 2023, 2038]) {
    const placeholder = shapes.find(tag => tag.data[0] + tag.data[1] * 256 === id);
    const decoded = decodeMorphShape(placeholder.data, 1);
    assert.deepEqual([decoded.startDraws, decoded.endDraws], [[], []]);
  }
  const original = shapes.find(tag => tag.data[0] + tag.data[1] * 256 === 233);
  const morph = { morph: decodeMorphShape(original.data, 2) };
  const ratios = [0, 32768, 32768, 65535, 32768];
  const tags = [encodeTag(original.code, original.data)];
  for (const [i, ratio] of ratios.entries()) {
    if (!i || ratio !== ratios[i - 1]) {
      const flagsAndDepth = i === 0 ? [0x12, 1, 0, 233, 0] : [0x11, 1, 0];
      tags.push(encodeTag(TAG.PlaceObject2, Uint8Array.of(...flagsAndDepth, ratio & 255, ratio >> 8)));
    }
    tags.push(encodeTag(TAG.ShowFrame));
  }
  const bytes = writeSwf({ ...doc.header, frameCount: ratios.length, tags });
  const imported = await convertSwf(bytes, { name: 'Raze 2 morph', storeMedia, idPrefix: 'r' });
  assert.deepEqual(imported.report.entries, []);
  const project = parseProjectJson(JSON.stringify(imported.project));
  assert.equal(project.symbols.length, 3, 'repeated ratios reuse the same artwork');
  for (const [i, ratio] of ratios.entries()) {
    const live = project.scenes[0].elements.filter(element => visibleAt(element, i + 1));
    assert.equal(live.length, 1);
    const symbol = project.symbols.find(item => item.id === live[0].symbolId);
    const part = symbol.elements.find(element => element.closed);
    const source = morphDrawsFor(morph, ratio)[0].path.filter(command => command[0] !== 'Z');
    for (const [index, point] of part.points.entries()) {
      const [x, y] = source[index].slice(-2);
      assert.ok(Math.abs(point.x + part.x + symbol.origin.x - x) <= 0.02);
      assert.ok(Math.abs(point.y + part.y + symbol.origin.y - y) <= 0.02);
    }
  }
  const native = await exportProjectSwf(project);
  assert.deepEqual(native.report.entries, []);
  const published = decode((await parse(native.bytes)).doc).tags;
  const nativeMorph = published.find(tag => tag.type === 'MorphShape');
  assert.ok(nativeMorph);
  assert.deepEqual(Buffer.from(nativeMorph.rawData.subarray(2)), Buffer.from(original.data.subarray(2)));
  assert.deepEqual(published.filter(tag => tag.type === 'PlaceObject2').map(tag => tag.ratio), [0, 32768, 65535, 32768]);
  const half = project.symbols.find(symbol => symbol.nativeMorph.ratio === 32768);
  half.elements[0].keyframes[0].x += 3;
  const edited = await exportProjectSwf(project);
  assert.ok(edited.report.entries.some(entry => entry.feature.includes('Edited morph')));
  const changedTags = decode((await parse(edited.bytes)).doc).tags;
  assert.ok(!changedTags.some(tag => tag.type === 'PlaceObject2' && tag.ratio === 32768));

});

describe('SWF import keeps ActionScript', () => {
  const counts = { 'lane-relay': 114, 'neon-grid': 125, 'relic-match': 157, 'signal-sequence': 179, 'target-circuit': 76, 'vesper-patrol': 218 };
  for (const name of GAMES) {
    it(`${name}: frame scripts are kept at their frame and nothing is dropped`, async () => {
      const { project, report, objectCount } = await convert(name);
      assert.equal(objectCount, counts[name]);
      assert.deepEqual(report.entries.filter(entry => entry.severity === 'dropped'), []);
      const parsed = parseProjectJson(JSON.stringify(project));
      assert.ok(hasScripts(parsed));
      const actions = parsed.scenes[0].events.find(event => event.frame === 1).actions;
      assert.ok(actions.length >= 1 && actions.every(action => action.type === 'script'));
      for (const script of parsed.scripts) {
        assert.equal(script.language, 'avm1');
        assert.ok(Buffer.from(script.bytecode, 'base64').length > 0);
        assert.ok(script.source.length > 0);
      }
      // Objects the scripts drive keep their instance names.
      assert.ok(parsed.scenes[0].elements.some(element => /\d$/.test(element.name)));
    });
  }

  it('Neon Grid keeps its scripted objects and multi-frame clips', async () => {
    const { project } = await convert('neon-grid');
    const names = project.scenes[0].elements.map(element => element.name);
    for (const name of ['cell0', 'cell8', 'winBeam']) assert.ok(names.includes(name), name);
    assert.ok(project.symbols.some(symbol => symbol.durationFrames === 6));
    assert.match(project.scripts[0].source, /winBeam/);
  });

  it('timeline-only movies keep typed navigation and no scripts', async () => {
    const bytes = writeSwf({ version: 8, frameSize: { xMin: 0, yMin: 0, xMax: 3200, yMax: 2400 }, frameRate: 12, frameCount: 2,
      tags: [encodeTag(TAG.ShowFrame), encodeTag(TAG.DoAction, [0x07, 0]), encodeTag(TAG.ShowFrame)] });
    const { project } = await convertSwf(bytes, { name: 'Typed navigation', storeMedia });
    assert.equal(project.scripts, undefined);
    assert.deepEqual(project.scenes[0].events, [{ trigger: 'frameEnter', frame: 2, actions: [{ type: 'stop' }] }]);
  });

  it('round-trips scripts and drops ones nothing refers to', async () => {
    const { project } = await convert('neon-grid');
    const parsed = parseProjectJson(JSON.stringify(project));
    const again = JSON.parse(serializeProject(parsed));
    assert.deepEqual(again.scripts, project.scripts);
    parsed.scenes[0].events = parsed.scenes[0].events.filter(event => event.frame !== 1);
    const pruned = JSON.parse(serializeProject(parsed));
    assert.equal(pruned.scripts, undefined);
    assert.equal(referencedScripts(parseProjectJson(JSON.stringify(pruned))).size, 0);
  });

  it('rejects a script action whose script is missing', async () => {
    const { project } = await convert('neon-grid');
    delete project.scripts;
    assert.throws(() => parseProjectJson(JSON.stringify(project)), /script/i);
  });

  it('validates clip and button script events', async () => {
    const { project } = await convert('neon-grid');
    const element = project.scenes[0].elements.find(item => item.type === 'symbol');
    element.scriptEvents = [{ on: ['enterFrame'], script: project.scripts[0].id }];
    assert.deepEqual(parseProjectJson(JSON.stringify(project)).scenes[0].elements.find(item => item.id === element.id).scriptEvents,
      element.scriptEvents);
    element.scriptEvents = [{ on: ['teleport'], script: project.scripts[0].id }];
    assert.throws(() => parseProjectJson(JSON.stringify(project)), /unsupported clip event/);
    element.scriptEvents = [{ on: ['enterFrame'], script: 'nope' }];
    assert.throws(() => parseProjectJson(JSON.stringify(project)), /Missing script/);
  });
});

it('imports JPEG3 and JPEG4 alpha into editable PNGs and retains it in published SWFs without ffmpeg', async t => {
  const savedPath = process.env.PATH;
  process.env.PATH = '';
  t.after(() => { process.env.PATH = savedPath; });
  const jpeg = jpegCodec.encode({ width: 2, height: 2, data: Buffer.from([
    250, 12, 65, 255, 127, 10, 239, 255, 10, 240, 82, 255, 60, 10, 90, 255,
  ]) }, 95).data;
  const alpha = Uint8Array.of(0, 64, 128, 255);
  const pixels = jpegCodec.decode(jpeg).data;
  for (const [index, value] of alpha.entries()) pixels[index * 4 + 3] = value;
  for (const code of [TAG.DefineBitsJPEG3, TAG.DefineBitsJPEG4]) {
    const header = Buffer.alloc(code === TAG.DefineBitsJPEG3 ? 6 : 8);
    header.writeUInt16LE(1);
    header.writeUInt32LE(jpeg.length, 2);
    const bytes = writeSwf({ version: 10, frameSize: { xMin: 0, yMin: 0, xMax: 3200, yMax: 2400 }, frameRate: 12, frameCount: 1,
      tags: [encodeTag(code, Buffer.concat([header, jpeg, deflateSync(alpha)])), encodeTag(TAG.PlaceObject2, [2,1,0,1,0]), encodeTag(TAG.ShowFrame)] });
    let png;
    const imported = await convertSwf(bytes, { name: 'Alpha', storeMedia: async (data, meta) => {
      assert.equal(meta.type, 'image/png');
      png = data;
      const asset = await storeMedia(data, meta);
      return { ...asset, src: `assets/${asset.hash}.png` };
    } });
    assert.deepEqual(imported.report.entries, []);
    assert.deepEqual(Buffer.from(decodePng(png).pixels), pixels);
    const published = await exportProjectSwf(imported.project, { readStoredAsset: async () => png });
    const bitmap = decode((await parse(published.bytes)).doc).tags.find(tag => tag.type === 'Bitmap');
    assert.deepEqual(bitmap.rawData.filter((_, i) => i % 4 === 3), alpha);
  }
});

describe('SWF projects on the server', () => {
  let dir, server, base;
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'studio-swf-'));
    server = createStudioServer({ projectsDir: dir });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('opens a game SWF and stores its scripts as parts', async () => {
    const bytes = await readFile(path.join(demos, 'neon-grid.swf'));
    const opened = await fetch(`${base}/api/swf/open`, { method: 'POST', body: bytes, headers: { 'X-File-Name': 'neon-grid.swf' } });
    assert.equal(opened.status, 201);
    const { id, report } = await opened.json();
    assert.ok(!report.entries.some(entry => entry.severity === 'dropped'));
    const loaded = await (await fetch(`${base}/api/projects/${id}`)).json();
    const artwork = [...loaded.project.scenes, ...loaded.project.symbols].flatMap(timeline => timeline.elements)
      .find(item => item.type === 'path');
    assert.ok(artwork.pointStream.length);
    assert.equal(artwork.points, undefined);
    assert.equal(loaded.project.scripts.length, 2);
    assert.deepEqual(Object.keys(loaded.parts.scripts).sort(), loaded.project.scripts.map(script => script.id).sort());
    assert.equal((await readdir(path.join(dir, id, 'scripts'))).length, 2);
    assert.ok(hasScripts(parseProjectJson(JSON.stringify(loaded.project))));
  });

  const breakdown = path.resolve(demos, '../archive/flasharchive/PC Breakdown.swf');
  it('opens PC Breakdown and preserves the gradient on its subpixel artwork', { skip: !existsSync(breakdown) }, async () => {
    const opened = await fetch(`${base}/api/swf/open`, { method: 'POST', body: await readFile(breakdown),
      headers: { 'X-File-Name': 'PC Breakdown.swf' } });
    const result = await opened.json();
    assert.equal(opened.status, 201, result.error?.message);
    const loaded = await (await fetch(`${base}/api/projects/${result.id}`)).json();
    const project = parseProjectJson(JSON.stringify(loaded.project));
    // The 0.05 × 0.35 px contour has an identity SWF gradient, offset from its center.
    const part = project.symbols.find(symbol => symbol.name === 'Shape 234').elements[26];
    assert.deepEqual([part.width, part.height], [1, 1]);
    assert.deepEqual(gradientPlacement(part), { a: 1, b: 0, c: 0, d: 1, tx: -32.375, ty: -3.625 });
  });
});

it('round-trips sound trims, stereo envelopes, exact repeat counts, stop cues, class links, and button sounds', async () => {
  const envelope = [{ position: 0, leftLevel: 32768, rightLevel: 0 }, { position: 4410, leftLevel: 0, rightLevel: 32768 }];
  const info = { inPoint: 11, outPoint: 300, syncNoMultiple: true, syncStop: false, loopCount: 3, envelope };
  const payload = Buffer.from([31, 11,0,0,0, 44,1,0,0, 3,0, 2, 0,0,0,0, 0,128,0,0, 58,17,0,0, 0,0,0,128]);
  const name = Buffer.from('game::Ping\0');
  const sound = Buffer.alloc(7 + 600);
  sound.writeUInt16LE(1); sound[2] = 0x3e; sound.writeUInt32LE(300, 3);
  const bytes = writeSwf({ version: 9, frameSize: { xMin: 0, yMin: 0, xMax: 3200, yMax: 2400 }, frameRate: 12, frameCount: 2,
    tags: [encodeTag(TAG.DefineSound, sound), encodeTag(TAG.DefineButton2, [2,0,0,0,0,0]),
      encodeTag(TAG.DefineButtonSound, Buffer.concat([Buffer.from([2,0,0,0,1,0]), payload, Buffer.alloc(4)])),
      encodeTag(TAG.PlaceObject2, [2,1,0,2,0]),
      encodeTag(TAG.SymbolClass, Buffer.concat([Buffer.from([1,0,1,0]), name])),
      encodeTag(TAG.StartSound2, Buffer.concat([name, payload])), encodeTag(TAG.ShowFrame),
      encodeTag(TAG.StartSound, [1,0,32]), encodeTag(TAG.ShowFrame)] });
  const files = new Map();
  const imported = await convertSwf(bytes, { name: 'Sound cues', storeMedia: async (data, { name, type }) => {
    const hash = String(files.size + 1).padStart(64, '0');
    files.set(hash, data);
    return { name, type, kind: 'audio', bytes: data.length, hash, src: `assets/${hash}.wav` };
  } });
  assert.deepEqual(imported.report.entries, []);
  const project = parseProjectJson(serializeProject(imported.project));
  const [start, stop] = project.scenes[0].audioClips;
  assert.equal(start.soundClassName, 'game::Ping');
  assert.deepEqual(start.soundInfo, info);
  assert.equal(stop.start, 2);
  assert.ok(stop.soundInfo.syncStop);
  assert.deepEqual(project.symbols.find(item => item.button).buttonSounds.idleToOverUp.soundInfo, info);
  const movie = await buildProjectMovie(project, { readAsset: async asset => ({ bytes: files.get(asset.hash), ext: 'wav', mimeType: 'audio/wav' }) });
  assert.deepEqual(movie.displayList.frames[0].sounds, [{ soundClassName: 'game::Ping', soundInfo: info }]);
  assert.equal(movie.displayList.frames[1].sounds.length, 1, 'no extra stop inferred for a naturally ending imported cue');
  const result = await exportProjectSwf(project, { readStoredAsset: async hash => files.get(hash) });
  const decoded = decode((await parse(result.bytes)).doc).tags;
  assert.deepEqual(decoded.find(tag => tag.type === 'StartSound2'), { type: 'StartSound2', soundClassName: 'game::Ping', soundInfo: info });
  assert.ok(decoded.some(tag => tag.type === 'StartSound' && tag.soundInfo.syncStop));
  assert.deepEqual(decoded.find(tag => tag.type === 'ButtonSound').sounds.idleToOverUp.soundInfo, info);
});

it('preserves bitmap lines, native widths and artwork placement handlers through Preview and SWF', async () => {
  const bitmapId = 4;
  const matrix = { a: 2, b: 0, c: 0, d: 2, tx: 16, ty: 9 };
  const places = [{ depth: 1, characterId: 1, name: 'ink' }, { depth: 2, characterId: 1, name: 'plain' }];
  const source = buildSwf({ version: 8, frameSize: { xMin: 0, yMin: 0, xMax: 6400, yMax: 4800 }, frameRate: 24,
    bitmaps: new Map([[bitmapId, { width: 1, height: 1, pixels: Uint8Array.of(17, 34, 51, 255) }]]),
    displayList: { characters: { 1: { type: 'shape', draws: [{ path: [['M', 10, 10], ['L', 110, 20]],
      stroke: { width: 320.05, fill: { type: 'bitmap', bitmapId, matrix, repeat: true, smoothed: false } } }] } }, frames: [{ places }] },
    tags: [{ type: 'PlaceObject2', depth: 1, clipActions: [{ eventFlags: 0x80, bytecode: Uint8Array.of(7, 0) }] }],
    zlib: deflateSync });
  const { project, report } = await convertSwf(source.bytes, { name: 'Wide ink', storeMedia: async (bytes, { name, type }) =>
    ({ name, type, kind: 'image', data: 'data:image/png;base64,' + bytes.toString('base64') }) });
  assert.deepEqual(report.entries, []);
  const parsed = parseProjectJson(JSON.stringify(project));
  const [clip, inline] = ['ink', 'plain'].map(name => parsed.scenes[0].elements.find(item => item.name === name));
  assert.equal(clip.type, 'symbol');
  assert.ok(clip.scriptEvents[0].script);
  assert.equal(inline.type, 'path');
  assert.equal(inline.bitmapStroke.assetId, parsed.assets[0].id);
  assert.equal(inline.strokeWidth, 320.05);
  const movie = await buildProjectMovie(parsed, { readAsset: async asset =>
    ({ bytes: Buffer.from(asset.data.split(',')[1], 'base64'), mimeType: 'image/png', ext: 'png' }) });
  const line = Object.values(movie.displayList.characters).flatMap(item => item.draws ?? []).find(draw => draw.stroke).stroke;
  assert.equal(line.width, 320.05);
  assert.deepEqual(line.fill.matrix, { ...matrix, tx: -44, ty: -6 });
  assert.equal(line.fill.type, 'bitmap');
  assert.equal(line.fill.repeat, true);
  assert.equal(line.fill.smoothed, false);
  const { bytes } = await exportProjectSwf(parsed);
  const doc = await parse(bytes);
  const tags = decode(doc.doc, doc.diagnostics).tags;
  const shapes = tags.filter(t => t.type === 'Shape').flatMap(t => decodeShape(t.rawData, t.version).draws);
  assert.deepEqual(shapes.find(draw => draw.stroke)?.stroke.fill, line.fill);
  assert.equal(shapes.find(draw => draw.stroke)?.stroke.width, 320.05);
  assert.ok(tags.some(tag => tag.clipActions?.some(action => action.eventFlags === 0x80)));
});

it('enforces the object cap exactly and keeps compact imported curves editable after saving', async () => {
  const bytes = await readFile(path.join(demos, 'neon-grid.swf'));
  const options = { name: 'Neon Grid', storeMedia, maxObjects: 125 };
  const { project, objectCount } = await convertSwf(bytes, options);
  assert.equal(objectCount, options.maxObjects);
  await assert.rejects(convertSwf(bytes, { ...options, maxObjects: 124 }), e => e.status === 413 && /124 objects/.test(e.message));
  const point = (x, y) => ({ x, y, handleIn: { x: 0, y: 0 }, handleOut: { x: 0, y: 0 } });
  const hole = [point(0, 0), point(1, 0), point(0, 1)];
  const artwork = { type: 'path', closed: true, points: [point(0, -0.025), point(10, 2), point(2, 10)],
    subpaths: [hole], keyframes: [{ frame: 1, points: hole, subpaths: [] }] };
  artwork.points[0].handleOut.x = 0.3333;
  artwork.points[1].handleIn.y = -0.00081;
  project.scenes[0].elements.push(artwork);
  const expanded = parseProjectJson(JSON.stringify(project));
  const before = JSON.stringify(project).length;
  packImportedTimelines([...project.scenes, ...project.symbols]);
  assert.ok(JSON.stringify(project).length < before);
  const parsed = parseProjectJson(JSON.stringify(project));
  const edited = parsed.scenes[0].elements.at(-1);
  const original = expanded.scenes[0].elements.at(-1);
  const unopened = Object.getOwnPropertyDescriptor(edited, 'points').get;
  assert.equal(typeof unopened, 'function');
  serializeProject(parsed);
  const history = createHistory();
  history.record(parsed, { playhead: 1 });
  parsed.scenes[0].name = 'Changed title';
  history.record(parsed, { playhead: 1 });
  const restored = history.move(-1).project.scenes[0].elements.at(-1);
  assert.equal(typeof Object.getOwnPropertyDescriptor(restored, 'points').get, 'function');
  assert.deepEqual(restored.points, original.points);
  assert.equal(Object.getOwnPropertyDescriptor(edited, 'points').get, unopened);
  assert.deepEqual([edited.points, edited.subpaths, edited.keyframes], [original.points, original.subpaths, original.keyframes]);
  edited.points[1].x += 7;
  const saved = JSON.parse(serializeProject(parsed));
  assert.ok(saved.scenes[0].elements.at(-1).pointStream);
  assert.deepEqual(parseProjectJson(JSON.stringify(saved)).scenes[0].elements.at(-1).points, edited.points);
  saved.scenes[0].elements.at(-1).pointStream = [3, 1, 2, 0];
  assert.throws(() => parseProjectJson(JSON.stringify(saved)), /Invalid path coordinates/);
});

it('publishes a synchronized PCM root stream from saved media, including older projects and edited clip bounds', async () => {
  const header = Buffer.from([14, 62, 2, 0]), a = Buffer.from([5, 6, 7, 8]), b = Buffer.from([9, 10, 11, 12]);
  const source = writeSwf({ version: 8, frameSize: { xMin: 0, yMin: 0, xMax: 3200, yMax: 2400 }, frameCount: 4, frameRate: 24,
    tags: [encodeTag(TAG.SoundStreamHead2, header), encodeTag(TAG.ShowFrame), encodeTag(TAG.SoundStreamBlock, a),
      encodeTag(TAG.ShowFrame), encodeTag(TAG.SoundStreamBlock), encodeTag(TAG.ShowFrame), encodeTag(TAG.SoundStreamBlock, b), encodeTag(TAG.ShowFrame)] });
  let media;
  const imported = await convertSwf(source, { name: 'PCM', storeMedia: async (data, { name, type }) => {
    media = data;
    const hash = '0'.repeat(64);
    return { name, type, kind: 'audio', hash, bytes: data.length, src: `assets/${hash}.wav` };
  } });
  const project = parseProjectJson(serializeProject(imported.project));
  async function packets() {
    const { bytes } = await exportProjectSwf(project, { readStoredAsset: () => media });
    const { doc } = await parse(bytes);
    let frame = 0;
    const rows = [];
    for (const tag of doc.tags) {
      if (tag.code === TAG.ShowFrame) frame++;
      if (tag.code === TAG.SoundStreamBlock) rows.push([frame, Buffer.from(tag.data)]);
    }
    assert.ok(doc.tags.some(tag => tag.code === TAG.SoundStreamHead2));
    assert.ok(!doc.tags.some(tag => tag.code === TAG.StartSound || tag.code === TAG.DefineSound));
    return rows;
  }
  assert.deepEqual(await packets(), [[1, a], [2, Buffer.alloc(0)], [3, b]]);
  const clip = project.scenes[0].audioClips[0];
  clip.start = 3;
  assert.deepEqual(await packets(), [[2, a], [3, Buffer.alloc(0)]]);
  clip.start = 2;
  delete clip.nativeStream;
  assert.deepEqual(await packets(), [[1, a], [2, Buffer.alloc(0)], [3, b]]);
});

it('preserves authored nine-slice splitters and menu tracking on native button symbols', async () => {
  const grid = { x: 2.25, y: -.05, w: 75.75, h: 2.85 };
  const source = { stage: { width: 320, height: 240, frameRate: 24 }, scenes: [{ elements: [{ type: 'symbol', symbolId: 'btn' }] }],
    symbols: [{ id: 'btn', button: true, trackAsMenu: true, scalingGrid: grid, durationFrames: 4,
      elements: [{ type: 'rectangle', width: 80, height: 4 }] }] };
  const { bytes } = await exportProjectSwf(source);
  const { project, report } = await convertSwf(bytes, { name: 'Button grid' });
  assert.deepEqual(report.entries, []);
  const saved = serializeProject(parseProjectJson(JSON.stringify(project)));
  const editable = parseProjectJson(saved);
  assert.deepEqual(editable.symbols.find(s => s.button).scalingGrid, grid);
  const movie = await buildProjectMovie(editable, {});
  const button = Object.values(movie.displayList.characters).find(c => c.type === 'button');
  assert.deepEqual(button.scalingGrid, grid);
  assert.equal(button.trackAsMenu, true);
});
