// Preview builds a swf2js movie from the Studio project itself (studiospec/actionscript.md §3).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '../swf2js/parser/swf-parser.js';
import { encodeSoundStreamSegments } from '../swf2js/emitter/asset-encoder.js';
import { decode, decodeTag } from '../swf2js/decoder/tag-decoder.js';
import { buildDisplayList } from '../swf2js/transpiler/timeline/display-list.js';
import { linkedActionSource } from '../swf2js/transpiler/actionscript.js';
import { DiagnosticsCollector } from '../swf2js/util/diagnostics.js';
import { isEncodablePath } from '../swooflib/path-stream.js';
import { createStudioServer } from './server.js';
import { convertSwf } from './server/swf-import.js';
import { buildProjectMovie } from './server/project-movie.js';
import { buildPreview } from './server/project-preview.js';
import { exportProjectSwf } from './server/swf-export.js';
import { parseProjectJson, serializeProject } from './src/project-io.js';

const demos = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../demos');
const GAMES = ['lane-relay', 'neon-grid', 'relic-match', 'signal-sequence', 'target-circuit', 'vesper-patrol'];
let counter = 0;
const storeMedia = async (data, { name, type }) => {
  const hash = String(++counter).padStart(64, '0');
  return { name, type, kind: type.startsWith('audio/') ? 'audio' : 'image', hash, bytes: data.length, src: `assets/${hash}.bin` };
};
const importDemo = async name => {
  const { project } = await convertSwf(new Uint8Array(await readFile(path.join(demos, `${name}.swf`))), { name, storeMedia, idPrefix: 't' });
  return parseProjectJson(JSON.stringify(project));
};
const original = async name => {
  const diagnostics = new DiagnosticsCollector();
  const { doc } = await parse(new Uint8Array(await readFile(path.join(demos, `${name}.swf`))), diagnostics);
  const { tags, symbolTable } = decode(doc, diagnostics);
  return buildDisplayList(tags, symbolTable, diagnostics, { swfVersion: doc.header.version });
};
const noAssets = { readAsset: async () => null };

const artThief = new URL('../archive/Kongregate-Archiver/art-thief.swf', import.meta.url);
it('keeps Art Thief’s long frame action entry and both original records in Preview and native SWF', { skip: !existsSync(artThief) }, async () => {
  const bytes = await readFile(artThief);
  const diagnostics = new DiagnosticsCollector();
  const decodeMovie = async data => decode((await parse(data, diagnostics)).doc, diagnostics);
  function longAction(tags) {
    const i = tags.findIndex((tag, index) => tag.type === 'DoAction' && tags[index - 1]?.code === 253 && tags[index - 1].data.length > 32767);
    assert.ok(i > 0);
    const action = linkedActionSource(tags[i].bytecode, tags[i - 1]);
    return { entryOffset: action.entryOffset, bytes: Buffer.from(action.bytecode) };
  }
  const original = longAction((await decodeMovie(bytes)).tags);
  assert.equal(original.entryOffset, 33569);
  const { project } = await convertSwf(bytes, { name: 'Art Thief', storeMedia });
  const saved = parseProjectJson(serializeProject(project));
  const preview = await buildProjectMovie(saved, noAssets);
  assert.deepEqual(longAction(preview.tags), original);
  const published = await exportProjectSwf(saved);
  assert.deepEqual(longAction((await decodeMovie(published.bytes)).tags), original);
});

/** Named instances, sprite frame counts, and text variables of a display list. */
function outline(displayList) {
  const names = new Set(), variables = new Set(), spriteFrames = [];
  const visit = frames => frames.forEach(frame => frame.places.forEach(place => place.name && names.add(place.name)));
  visit(displayList.frames);
  for (const character of Object.values(displayList.characters)) {
    if (character.type === 'sprite') { visit(character.frames); spriteFrames.push(character.frameCount); }
    if (character.type === 'text' && character.variableName) variables.add(character.variableName);
  }
  return { names: [...names].sort(), variables: [...variables].sort(), spriteFrames: spriteFrames.filter(count => count > 1).sort((a, b) => a - b) };
}

describe('project preview movie', () => {
  for (const name of GAMES) {
    it(`${name}: same instance names, clip timelines, and text variables as the SWF`, async () => {
      const project = await importDemo(name);
      const movie = await buildProjectMovie(project, noAssets);
      const built = outline(movie.displayList), source = outline(await original(name));
      assert.deepEqual(built.names, source.names);
      assert.deepEqual(built.variables, source.variables);
      assert.deepEqual(built.spriteFrames, source.spriteFrames);
      assert.ok(movie.tags.some(tag => tag.type === 'DoAction'), 'frame scripts');
    });
  }

  it('places objects where the SWF does, mirrored ones included', async () => {
    const project = await importDemo('lane-relay');
    const movie = await buildProjectMovie(project, noAssets);
    const source = await original('lane-relay');
    const named = frames => new Map(frames[0].places.filter(place => place.name).map(place => [place.name, place.matrix]));
    const built = named(movie.displayList.frames);
    for (const [name, matrix] of named(source.frames)) {
      const mine = built.get(name);
      assert.ok(Math.abs(mine.tx - matrix.tx) <= 20 && Math.abs(mine.ty - matrix.ty) <= 20, `${name} at ${mine.tx},${mine.ty} not ${matrix.tx},${matrix.ty}`);
    }
  });

  it('keeps the visible part of partly shown images, in the editor and in Preview', async () => {
    const project = await importDemo('swoof-intro');
    const cropped = project.scenes.flatMap(scene => scene.elements).find(element => element.name === 'Image 103' && element.crop);
    // Shape 103 shows 162.1 × 375 px of a 1536 px tall image scaled to 24.4%, from 44.2 px left of the image's edge.
    assert.deepEqual([cropped.width, cropped.height], [162.1, 375]);
    assert.ok(Math.abs(cropped.crop.x - 44.2 / 0.24412612915039061) < 0.01 && cropped.crop.y === 0);
    assert.ok(Math.abs(cropped.crop.height - 1536) < 0.01);
    assert.deepEqual(parseProjectJson(serializeProject(project)).scenes[0].elements.find(element => element.id === cropped.id).crop, cropped.crop);
    // The crop alone places the image, so any bytes stand in for it.
    const movie = await buildProjectMovie(project, { readAsset: async () => ({ bytes: Buffer.alloc(8), ext: 'png', mimeType: 'image/png' }) });
    assert.ok(Object.values(movie.displayList.characters).some(character => character.type === 'shape'
      && character.draws.some(draw => draw.fill?.type === 'bitmap' && Math.abs(draw.fill.matrix.tx - (-162.1 / 2 - cropped.crop.x * 162.1 / cropped.crop.width)) < 0.01)));
    assert.throws(() => parseProjectJson(JSON.stringify({ ...JSON.parse(serializeProject(project)), scenes: [{ ...project.scenes[0], elements: [{ ...cropped, crop: { x: 0, y: 0, width: 0, height: 1 } }] }] })), /crop\.width/);
  });

  it('hides objects Flash scales to almost nothing instead of showing a 1% speck', async () => {
    const project = await importDemo('swoof-intro');
    const keys = project.scenes.flatMap(scene => scene.elements).flatMap(element => element.keyframes)
      .filter(key => !key.blank && (key.scaleX === 0.01 || key.scaleY === 0.01));
    assert.ok(keys.length > 0);
    assert.ok(keys.every(key => key.opacity === 0));
  });

  it('keeps mirrored placements as mirror, not as a rotation', async () => {
    const project = await importDemo('swoof-intro');
    const mirrored = project.scenes.flatMap(scene => scene.elements).filter(element => element.keyframes.some(key => key.mirror));
    assert.ok(mirrored.length > 0);
    const again = parseProjectJson(serializeProject(project));
    assert.equal(again.scenes.flatMap(scene => scene.elements).filter(element => element.keyframes.some(key => key.mirror)).length, mirrored.length);
  });

  it('shows Studio edits: changed text and a moved object', async () => {
    const project = await importDemo('lane-relay');
    const text = project.scenes[0].elements.find(element => element.type === 'text' && /Steer through/.test(element.text));
    text.text = 'Edited in Studio';
    for (const key of text.keyframes) delete key.text;
    const clip = project.scenes[0].elements.find(element => element.type === 'symbol' && /^[A-Za-z_]\w*$/.test(element.name));
    const before = (await buildProjectMovie(project, noAssets)).displayList.frames[0].places.find(place => place.name === clip.name).matrix;
    for (const key of clip.keyframes) key.x += 10;
    const movie = await buildProjectMovie(project, noAssets);
    assert.ok(Object.values(movie.displayList.characters).some(character => character.type === 'text' && character.text === 'Edited in Studio'));
    assert.equal(movie.displayList.frames[0].places.find(place => place.name === clip.name).matrix.tx, before.tx + 200);
  });

  it('turns typed actions into ActionScript for projects that mix both', async () => {
    const project = await importDemo('neon-grid');
    project.scenes[0].events.push({ frame: 1, trigger: 'frameEnter', actions: [{ type: 'stop', target: null }] });
    const movie = await buildProjectMovie(project, noAssets);
    assert.ok(movie.tags.some(tag => tag.type === 'DoAction' && tag.bytecode[0] === 0x07));
  });

  it('emits a playable bundle', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'studio-preview-'));
    try {
      const { folder } = await buildPreview(JSON.parse(serializeProject(await importDemo('neon-grid'))), { outDir: dir });
      const data = await readFile(path.join(folder, 'movie-data.js'), 'utf8');
      assert.match(data, /__swoofMovieData/);
      assert.match(await readFile(path.join(folder, 'bundle.js'), 'utf8'), /winBeam/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

const archive = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../archive/flasharchive');
const importFile = async file => {
  const { project } = await convertSwf(new Uint8Array(await readFile(file)), { name: 'game', storeMedia, idPrefix: 't' });
  return parseProjectJson(JSON.stringify(project));
};
const sourceTags = async file => {
  const diagnostics = new DiagnosticsCollector();
  const { doc } = await parse(new Uint8Array(await readFile(file)), diagnostics);
  return { ...decode(doc, diagnostics), version: doc.header.version };
};
/** Button handlers and clip-event handlers in a display list and its tags. */
function events(displayList, tags) {
  const buttons = Object.values(displayList.characters).filter(character => character.type === 'button');
  let clipEvents = 0;
  const count = tag => { clipEvents += tag?.clipActions?.length ?? 0; };
  tags.forEach(count);
  for (const tag of tags) if (tag.type === 'Sprite') tag.tags.forEach(raw => count(raw.decoded));
  return { buttonActions: buttons.reduce((sum, button) => sum + (button.actions?.length ?? 0), 0), clipEvents };
}

describe('Flash games keep their events', { skip: !existsSync(archive) && 'archive/flasharchive is not present' }, () => {
  it('Snake keeps its keyboard-only buttons and every handler', async () => {
    const file = path.join(archive, 'Snake.swf');
    const movie = await buildProjectMovie(await importFile(file), noAssets);
    const { tags, symbolTable, version } = await sourceTags(file);
    const source = buildDisplayList(tags, symbolTable, new DiagnosticsCollector(), { swfVersion: version });
    assert.deepEqual(events(movie.displayList, movie.tags), events(source, []));
    const keyButtons = Object.values(movie.displayList.characters).filter(character => character.type === 'button' && character.actions.some(action => action.conditions.keyPress));
    assert.ok(keyButtons.length >= 2);
  });

  it('Minesweeper runs component init code base class first', async () => {
    const file = path.join(archive, 'Minesweeper.swf');
    const project = await importFile(file);
    const withInit = project.symbols.filter(symbol => symbol.initScript).map(symbol => symbol.linkage);
    assert.deepEqual(withInit, ['FUIComponentSymbol', 'FLabelSymbol', 'FRadioButtonSymbol']);
    const movie = await buildProjectMovie(project, noAssets);
    const exported = new Map(movie.tags.find(tag => tag.type === 'ExportAssets').assets.map(asset => [asset.id, asset.name]));
    const order = movie.tags.filter(tag => tag.type === 'DoInitAction').map(tag => exported.get(tag.spriteId));
    assert.deepEqual(order, ['FUIComponentSymbol', 'FLabelSymbol', 'FRadioButtonSymbol']);
  });

  it('Pacman keeps clip actions, linkage names, masks, and tints', async () => {
    const project = await importFile(path.join(archive, 'Pacman.swf'));
    assert.ok(project.symbols.some(symbol => symbol.linkage === 'Ghost'));
    const movie = await buildProjectMovie(project, noAssets);
    assert.ok(movie.tags.some(tag => tag.type === 'ExportAssets' && tag.assets.some(asset => asset.name === 'Ghost')));
    assert.equal(events(movie.displayList, movie.tags).clipEvents, 1);
    const places = [movie.displayList.frames, ...Object.values(movie.displayList.characters).filter(c => c.type === 'sprite').map(c => c.frames)]
      .flatMap(frames => frames.flatMap(frame => frame.places));
    // Pac-Man's mouth is a mask swapped every frame at the same depth: every swap is still a
    // mask, as in the SWF (one placement per mask shape there and here).
    const diagnostics = new DiagnosticsCollector();
    const { tags, symbolTable } = decode((await parse(new Uint8Array(await readFile(path.join(archive, 'Pacman.swf'))), diagnostics)).doc, diagnostics);
    const original = buildDisplayList(tags, symbolTable, diagnostics, { swfVersion: 6 });
    const masks = list => [list.frames, ...Object.values(list.characters).filter(c => c.type === 'sprite').map(c => c.frames)]
      .flatMap(frames => frames.flatMap(frame => frame.places)).filter(place => place.clipDepth).map(place => place.clipDepth).sort();
    assert.deepEqual(masks(movie.displayList), masks(original));
    assert.ok(places.some(place => place.colorTransform?.rAdd === 255 && place.colorTransform.rMult === 0));
  });

  it('Minecraft TD keeps the menu footer crop, placement filters and blend modes after saving', async () => {
    const file = path.join(archive, 'Minecraft TD.swf');
    const project = parseProjectJson(serializeProject(await importFile(file)));
    const { tags, symbolTable, version } = await sourceTags(file);
    const source = buildDisplayList(tags, symbolTable, new DiagnosticsCollector(), { swfVersion: version });
    const root = project.scenes[0];
    const footer = root.elements.find(element => element.name === 'Image 560');
    assert.deepEqual(footer.crop, { x: 0, y: 419, width: 640, height: 61 });
    const movie = await buildProjectMovie(project, { readAsset: async asset => ({ bytes: Buffer.alloc(8), mimeType: asset.type, ext: 'bin' }) });
    const effects = display => [display, ...Object.values(display.characters)].flatMap(timeline =>
      (timeline.frames ?? []).flatMap(frame => frame.places.filter(place => place.filters?.length || place.blendMode > 1)
        .map(place => inspect([place.depth, place.filters ?? [], place.blendMode ?? 1], { sorted: true, depth: null }))))
      .sort();
    assert.deepEqual(effects(movie.displayList), effects(source));
    assert.ok(effects(source).length > 300);
  });

  it('Age of War attaches its MP3 stream to the owning sprite and retains the sample seek map', async () => {
    const file = path.join(archive, 'Age of War.swf');
    const { tags } = await sourceTags(file);
    const original = tags.filter(tag => tag.type === 'Sprite').flatMap(sprite =>
      encodeSoundStreamSegments(sprite.tags.map(tag => decodeTag(tag, null, new DiagnosticsCollector())))
        .map(segment => segment.encoded?.streamSync).filter(Boolean));
    assert.equal(original.length, 1);
    const project = parseProjectJson(serializeProject(await importFile(file)));
    const movie = await buildProjectMovie(project, { readAsset: async asset => ({ bytes: Buffer.alloc(8), mimeType: asset.type, ext: 'bin' }) });
    const streams = movie.assetManifest.filter(asset => asset.stream);
    assert.equal(streams.length, 1);
    const [stream] = streams;
    assert.ok(movie.displayList.characters[stream.spriteStream].hasStream);
    assert.deepEqual(stream.streamSync, original[0]);
    assert.equal(stream.streamSync.seekMap.length, 51);
  });

  it('Pacman keeps its sounds: clips in symbols, linkage names, and Preview plays both', async () => {
    const stored = new Map();
    const keep = async (data, info) => { const entry = await storeMedia(data, info); stored.set(entry.hash, data); return entry; };
    const { project: raw, report } = await convertSwf(new Uint8Array(await readFile(path.join(archive, 'Pacman.swf'))), { name: 'game', storeMedia: keep, idPrefix: 't' });
    // Flash writes an empty stream header into most sprites: nothing to convert or report.
    assert.ok(!report.entries.some(entry => /Streaming sound/.test(entry.feature)));
    const project = parseProjectJson(JSON.stringify(raw));
    assert.equal(project.assets.filter(asset => asset.kind === 'audio').length, 13);
    const linkage = project.assets.filter(asset => asset.linkage).map(asset => asset.linkage).sort();
    assert.deepEqual(linkage, ['BG1', 'BG2', 'BG3', 'BGEyes', 'BGGhost', 'ExLife', 'NewLev']);
    assert.ok(project.symbols.filter(symbol => symbol.audioClips?.length).length >= 1);

    const readAsset = async asset => ({ bytes: stored.get(asset.hash), ext: asset.name.split('.').pop() || 'mp3', mimeType: asset.type });
    const movie = await buildProjectMovie(project, { readAsset });
    const audio = movie.assetManifest.filter(entry => entry.type === 'audio');
    assert.equal(audio.length, 13);
    assert.ok(audio.every(entry => entry.sampleRate > 0 && entry.sampleCount > 0 && movie.files.some(file => entry.path === `assets/${file.name}`)));
    const exported = movie.tags.filter(tag => tag.type === 'ExportAssets').flatMap(tag => tag.assets);
    for (const name of linkage) assert.ok(audio.some(entry => exported.some(asset => asset.id === entry.id && asset.name === name)), name);
    // A symbol's original StartSound plays once when the source supplied no loop count.
    const symbolCues = Object.values(movie.displayList.characters).filter(c => c.type === 'sprite')
      .flatMap(sprite => sprite.frames.flatMap(frame => frame.sounds ?? []));
    assert.ok(symbolCues.some(cue => audio.some(entry => entry.id === cue.soundId) && !cue.soundInfo.syncStop && cue.soundInfo.loopCount === null));
  });

  it('Motherload keeps clips scaled to almost nothing visible to its scripts', async () => {
    const project = await importFile(path.join(archive, 'Motherload.swf'));
    const tiny = type => [...project.scenes, ...project.symbols].flatMap(timeline => timeline.elements).filter(element => element.type === type)
      .flatMap(element => element.keyframes).filter(key => !key.blank && (key.scaleX === 0.01 || key.scaleY === 0.01));
    // A script may grow a clip from scale 0 without touching its opacity; shapes cannot be scripted.
    assert.ok(tiny('symbol').length > 0 && tiny('symbol').every(key => key.opacity > 0));
    assert.ok(tiny('path').length > 0 && tiny('path').every(key => key.opacity === 0));
  });

  it('Pacman shapes come back as whole-twip quadratic curves, as in the SWF', async () => {
    const project = await importFile(path.join(archive, 'Pacman.swf'));
    const movie = await buildProjectMovie(project, noAssets);
    const draws = Object.values(movie.displayList.characters).filter(c => c.type === 'shape').flatMap(c => c.draws);
    // Whole twips: swf2js stores every shape in its compact geometry encoding.
    assert.ok(draws.length > 0);
    assert.ok(draws.every(draw => isEncodablePath(draw.path)));
    // Imported curves are elevated quadratics: each converts back to one curve, not four, and
    // straight edges (drawn by Studio as cubics without handles) back to lines.
    const seen = new Set();
    let curved = 0;
    for (const element of [...project.scenes, ...project.symbols].flatMap(timeline => timeline.elements)) {
      if (element.type !== 'path') continue;
      for (const key of element.keyframes) {
        const contours = [key.points ?? element.points, ...(key.subpaths ?? element.subpaths ?? [])].filter(Boolean);
        const shape = JSON.stringify([contours, key.width ?? element.width, key.height ?? element.height]);
        if (seen.has(shape)) continue;
        seen.add(shape);
        for (const contour of contours) contour.forEach((point, index) => {
          const next = contour[(index + 1) % contour.length];
          if (point.handleOut.x || point.handleOut.y || next.handleIn.x || next.handleIn.y) curved++;
        });
      }
    }
    const curves = draws.flatMap(draw => draw.path).filter(command => command[0] === 'Q').length;
    assert.ok(curves <= curved * 1.1, `${curves} curves in Preview for ${curved} curved segments`);
  });
});

describe('Studio model features in playback', () => {
  it('draws compound paths even-odd and keeps them through save', async () => {
    const project = await importFile(path.join(archive, 'Snake.swf')).catch(() => null) ?? await importDemo('swoof-intro');
    const compound = [...project.scenes, ...(project.symbols ?? [])].flatMap(timeline => timeline.elements).find(element => element.subpaths?.length);
    assert.ok(compound, 'an imported shape with holes');
    const again = parseProjectJson(serializeProject(project));
    assert.equal([...again.scenes, ...(again.symbols ?? [])].flatMap(t => t.elements).find(e => e.id === compound.id).subpaths.length, compound.subpaths.length);
    const movie = await buildProjectMovie(project, noAssets);
    assert.ok(Object.values(movie.displayList.characters).some(c => c.type === 'shape' && c.draws.some(d => d.evenOdd)));
  });

  it('follows Studio layer order for new objects and plays instances as set', async () => {
    const project = await importDemo('neon-grid');
    const scene = project.scenes[0];
    const clip = scene.elements.find(element => element.type === 'symbol' && project.symbols.find(s => s.id === element.symbolId)?.durationFrames > 1);
    clip.symbolMode = 'single';
    clip.firstFrame = 2;
    const pose = { frame: 1, x: 0, y: 0, width: 50, height: 50, scaleX: 1, scaleY: 1, rotation: 0, skew: 0, opacity: 1, tween: 'hold' };
    const bottom = { id: 'new-shape', name: 'Backdrop', type: 'rectangle', layerId: scene.layers[0].id, fill: '#336699', ...pose, keyframes: [pose] };
    delete bottom.frame; delete bottom.tween;
    scene.elements.unshift(bottom);
    const parsed = parseProjectJson(serializeProject(project));
    const movie = await buildProjectMovie(parsed, noAssets);
    const first = movie.displayList.frames[0].places;
    const clipPlace = movie.tags.find(tag => tag.type === 'PlaceObject2' && tag.name === clip.name);
    assert.deepEqual(clipPlace.clipActions[0].bytecode.slice(0, 3), new Uint8Array([0x81, 2, 0]));
    assert.equal(clipPlace.clipActions[0].bytecode[3], 1); // gotoAndStop(2)
    const depths = first.filter(place => !place.remove).map(place => place.depth);
    assert.deepEqual(depths, [...depths].sort((a, b) => a - b));
  });

  it('turns embedded-font static text into outlines', async () => {
    const project = await importFile(path.join(archive, 'Snake.swf')).catch(() => null);
    if (!project) return;
    const texts = [...project.scenes, ...(project.symbols ?? [])].flatMap(t => t.elements).filter(e => e.type === 'text');
    const outlined = [...project.scenes, ...(project.symbols ?? [])].flatMap(t => t.elements).filter(e => e.type === 'path' && e.subpaths?.length > 3);
    assert.ok(outlined.length > 0);
    assert.ok(texts.every(text => text.field), 'remaining text is dynamic or input text');
  });

  it('applies color transforms in poses and tweens them', async () => {
    const { poseAt } = await import('./src/model.js');
    const element = { type: 'rectangle', x: 0, y: 0, width: 10, height: 10, scaleX: 1, scaleY: 1, rotation: 0, skew: 0, opacity: 1,
      keyframes: [{ frame: 1, x: 0, y: 0, width: 10, height: 10, scaleX: 1, scaleY: 1, rotation: 0, skew: 0, opacity: 1, tween: 'linear' },
        { frame: 3, x: 0, y: 0, width: 10, height: 10, scaleX: 1, scaleY: 1, rotation: 0, skew: 0, opacity: 1, tween: 'linear',
          colorTransform: { redMultiplier: 0, greenMultiplier: 0, blueMultiplier: 0, redOffset: 255, greenOffset: 0, blueOffset: 0 } }] };
    assert.equal(poseAt(element, 1).colorTransform, undefined);
    assert.deepEqual(poseAt(element, 2).colorTransform, { redMultiplier: 0.5, greenMultiplier: 0.5, blueMultiplier: 0.5, redOffset: 127.5, greenOffset: 0, blueOffset: 0 });
  });
});

describe('preview route', () => {
  let dir, server, base;
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'studio-preview-route-'));
    server = createStudioServer({ projectsDir: dir });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('builds the posted project and serves it', async () => {
    const project = JSON.parse(serializeProject(await importDemo('neon-grid')));
    const response = await fetch(`${base}/api/preview`, { method: 'POST', body: JSON.stringify({ project }), headers: { 'Content-Type': 'application/json' } });
    assert.equal(response.status, 201);
    const { url } = await response.json();
    const page = await fetch(base + url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<canvas|bundle\.js/);
    assert.equal((await fetch(`${base}/api/preview/abcdef/`)).status, 404);
  });

  it('keeps a preview audio URL readable after a server restart, including byte ranges', async () => {
    const project = JSON.parse(serializeProject(await importDemo('neon-grid')));
    const data = Buffer.from('ID3 audio transport test');
    project.assets = [{ id: 'tone', kind: 'audio', name: 'tone.mp3', data: 'data:audio/mpeg;base64,' + data.toString('base64') }];
    project.scenes[0].audioClips = [{ id: 'cue', assetId: 'tone', start: 1, end: 1 }];
    const options = { method: 'POST', body: JSON.stringify({ project }), headers: { 'Content-Type': 'application/json' } };
    const built = await fetch(base + '/api/preview', options);
    assert.equal(built.status, 201);
    const { url } = await built.json();
    const runtime = await buildProjectMovie(parseProjectJson(JSON.stringify(project)), {
      readAsset: async () => ({ bytes: data, mimeType: 'audio/mpeg', ext: 'mp3' }),
    });
    const soundUrl = url + runtime.assetManifest.find(asset => asset.type === 'audio').path;
    const getAudio = host => fetch(host + soundUrl, { headers: { Range: 'bytes=1-3' } });
    assert.equal((await getAudio(base)).status, 206);
    const restarted = createStudioServer({ projectsDir: dir });
    restarted.listen(0, '127.0.0.1');
    await once(restarted, 'listening');
    try {
      const response = await getAudio(`http://127.0.0.1:${restarted.address().port}`);
      assert.equal(response.status, 206);
      assert.equal(response.headers.get('content-type'), 'audio/mpeg');
      assert.equal(response.headers.get('content-range'), `bytes 1-3/${data.length}`);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), data.subarray(1, 4));
    } finally {
      restarted.close();
    }
  });

  it('rejects an invalid project', async () => {
    const response = await fetch(`${base}/api/preview`, { method: 'POST', body: JSON.stringify({ project: { scenes: 3 } }) });
    assert.equal(response.status, 400);
  });

  it('downloads HTML with unsaved edits and stored media embedded', async () => {
    const audio = 'data:audio/mpeg;base64,' + Buffer.from('ID3 audio transport test').toString('base64');
    const project = { stage: { width: 400, height: 300, frameRate: 12 },
      scenes: [{ id: 'main', durationFrames: 1, elements: [], audioClips: [{ id: 'clip', assetId: 'tone', start: 1, end: 1 }] }],
      assets: [{ id: 'tone', name: 'tone.mp3', kind: 'audio', data: audio }] };
    const post = (url, body) => fetch(base + url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
    const created = await post('/api/projects', { name: 'Demo', project });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const { project: edited } = await (await fetch(base + '/api/projects/' + id)).json();
    assert.ok(edited.assets[0].hash);
    edited.stage.width = 640;
    const response = await post('/api/export/html', { project: edited, projectId: id, name: 'Café: <Cut>' });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    assert.equal(decodeURIComponent(response.headers.get('content-disposition')), "attachment; filename*=UTF-8''Café- -Cut-.html");
    const html = await response.text();
    assert.match(html, /<title>Café: &lt;Cut&gt;<\/title>/);
    assert.match(html, /<canvas id="stage" width="640"/);
    const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(match => {
      assert.ok(match[1].startsWith('data:text/javascript;base64,'));
      return Buffer.from(match[1].split(',')[1], 'base64').toString();
    });
    assert.ok(scripts.some(script => script.includes(audio)));
  });
});
