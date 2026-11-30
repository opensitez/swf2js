/**
 * @fileoverview Bundle_Emitter — writes index.html + bundle.js + asset files
 * for a transpiled SWF.
 */

import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { createHash } from 'node:crypto';
import { encodeBitmap, encodeSound, encodeSoundStreamSegments } from './asset-encoder.js';
import { encodeBrowserFont } from './font-encoder.js';
import { encodeTimelineDataScript, openPackedTimeline } from './timeline-data-codec.js';
import { companionSwfKey, embeddedSwfFactorySource } from './embedded-swf.js';
import { AVM1_RUNTIME_BOOTSTRAP, AVM1_RUNTIME_FACTORY_SOURCE, AVM1_RUNTIME_STUB, SWFLIB_SOURCE } from '../runtime/index.js';
import { AVM2_RUNTIME_BOOTSTRAP, AVM2_RUNTIME_STUB, createAvm2Runtime } from '../runtime/avm2-runtime.js';
import { createEmbeddedMovieRuntime } from '../runtime/embedded-movie-runtime.js';
import { installMovieRuntime } from '../runtime/movie-runtime.js';
import { decodeTag } from '../decoder/tag-decoder.js';
import { TAG } from '../decoder/tag-types.js';
import { buildDisplayList, buildSymbolClasses, buildExportAssets } from '../transpiler/timeline/display-list.js';
import { emitButtonActionTable, generateTimelineEngine, serializeTimelineData, timelineBridgeSource, timelineEngineFactorySource, timelineFactoryBindings, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';

/** @import { DiagnosticsCollector } from '../util/diagnostics.js' */
/** @import { SymbolTable } from '../decoder/symbol-table.js' */

/**
 * @typedef {Object} EmitInput
 * @property {import('../model/swf-document.js').SwfHeader} header
 * @property {object[]} tags - decoded tags
 * @property {SymbolTable} symbolTable
 * @property {import('../transpiler/actionscript.js').CompiledActionScript} actionScript
 * @property {object[]} [embeddedSwfs] - precompiled DefineBinaryData movies
 * @property {object[]} [companionSwfs] - precompiled package-relative movies
 * @property {string|null} [backgroundColor] - CSS hex, e.g. "#000000"
 */

/**
 * Resolve a unique output folder for `<name>.swf` under `outputDir`.
 * Re-runs overwrite the same folder. Within one CLI invocation, duplicate
 * basenames become name_2, name_3, … (pass `usedNames` to track them).
 *
 * @param {string} swfPath
 * @param {string} outputDir
 * @param {Set<string>} [usedNames]
 * @returns {string} path to the bundle folder
 */
export function resolveBundleDir(swfPath, outputDir, usedNames) {
  const base = basename(swfPath).replace(/\.swf$/i, '') || 'bundle';
  let name = base;
  if (usedNames) {
    if (usedNames.has(name)) {
      let n = 2;
      while (usedNames.has(`${base}_${n}`)) n++;
      name = `${base}_${n}`;
    }
    usedNames.add(name);
  }
  return join(outputDir, name);
}

/**
 * Collect SetBackgroundColor as a CSS hex string.
 * @param {object[]} tags
 * @returns {string|null}
 */
export function backgroundFromTags(tags) {
  const bg = tags.find(t => t.type === 'SetBackgroundColor');
  if (!bg || !bg.color) return null;
  const { r, g, b } = bg.color;
  return `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Emit a runnable bundle folder.
 *
 * @param {EmitInput} input
 * @param {string} swfPath
 * @param {string} outputDir - parent directory (bundle goes in a basename subfolder)
 * @param {DiagnosticsCollector} diagnostics
 * @param {{ usedNames?: Set<string>, externalTimelineData?: boolean, timelineDataMode?: 'plain'|'auto'|'packed', omitEmbeddedSwfBytes?: boolean }} [opts]
 * @returns {{ bundleDir: string, assetCount: number, htmlPath: string, jsPath: string, swflibPath: string, timelineDataPath: string|null, binaryDataPath: string|null, packedTimelineData: boolean }}
 */
export function emit(input, swfPath, outputDir, diagnostics, opts = {}) {
  const { header, tags, symbolTable, actionScript } = input;
  const backgroundColor = input.backgroundColor ?? backgroundFromTags(tags) ?? '#000000';

  const bundleDir = resolveBundleDir(swfPath, outputDir, opts.usedNames);
  // Fresh assets folder each emit so deleted characters do not linger
  rmSync(join(bundleDir, 'assets'), { recursive: true, force: true });
  const assetsDir = join(bundleDir, 'assets');
  const stageW = Math.max(1, Math.round((header.frameSize.xMax - header.frameSize.xMin) / 20));
  const stageH = Math.max(1, Math.round((header.frameSize.yMax - header.frameSize.yMin) / 20));
  const frameRate = header.frameRate || 24;
  const frameCount = header.frameCount || 1;

  const displayList = buildDisplayList(tags, symbolTable, diagnostics, {
    sharedAvm1Runtime: true, swfVersion: header.version, legacyButtonScripts: actionScript.legacyButtonScripts,
  });
  const assetManifest = writeMovieAssets(tags, symbolTable, displayList, assetsDir, 'assets', diagnostics);
  const symbolClasses = buildSymbolClasses(tags);
  const binaryPayloads = [];
  const binaryIndices = new Map();
  function indexBinaryPayload(bytes) {
    if (binaryIndices.has(bytes)) return binaryIndices.get(bytes);
    const index = binaryPayloads.length;
    binaryPayloads.push(bytes);
    binaryIndices.set(bytes, index);
    return index;
  }
  const linkedBinaryData = linkedBinaryDataFor(symbolClasses, symbolTable, indexBinaryPayload);
  const exportAssets = buildExportAssets(tags);
  const externalTimelineData = !!opts.externalTimelineData;
  const childMovies = emitEmbeddedMovies([...(input.embeddedSwfs || []), ...(input.companionSwfs || [])],
    symbolClasses, assetsDir, 'assets', diagnostics, indexBinaryPayload);
  bindImportedSounds(tags, symbolTable, symbolClasses, assetManifest, displayList, childMovies.companionSounds);
  const retainFontLayout = !!(actionScript.needsSwflib || actionScript.avm2Blocks?.length);
  const timelineData = serializeTimelineData(displayList, { frameCount, retainFontLayout });
  const timelineDataScript = externalTimelineData ? encodeTimelineDataScript(timelineData, opts.timelineDataMode) : null;
  if (opts.omitEmbeddedSwfBytes) {
    for (const [index] of childMovies.registrations) {
      if (index !== null) binaryPayloads[index] = null;
    }
    if (binaryPayloads.every(payload => payload == null)) binaryPayloads.length = 0;
  }
  const externalBinaryData = externalTimelineData && binaryPayloads.length > 0;

  const title = basename(swfPath).replace(/\.swf$/i, '');
  const swoof = opts.swoof === 'split' ? 'split' : 'file';
  const html = buildHtml({ title, stageW, stageH, backgroundColor, externalTimelineData, externalBinaryData,
    packedTimelineData: !!timelineDataScript?.packed, swoof });
  const bundleJs = buildBundleJs({
    stageW,
    stageH,
    frameRate,
    swfVersion: header.version,
    swfBytesTotal: header.fileLength,
    backgroundColor,
    assetManifest,
    actionScriptJs: bundledActionScript(actionScript),
    timelineData,
    buttonActions: emitButtonActionTable(displayList.characters),
    symbolClasses,
    linkedBinaryData,
    binaryPayloads,
    embeddedRegistrations: childMovies.registrations,
    externalTimelineData,
    externalBinaryData,
    exportAssets,
  });

  const htmlPath = join(bundleDir, 'index.html');
  const jsPath = join(bundleDir, 'bundle.js');
  const timelineDataPath = externalTimelineData ? join(bundleDir, 'timeline-data.js') : null;
  const binaryDataPath = externalBinaryData ? join(bundleDir, 'binary-data.js') : null;
  writeFileSync(htmlPath, html, 'utf8');
  writeFileSync(jsPath, bundleJs, 'utf8');
  rmSync(join(bundleDir, 'swflib.js'), { force: true });
  const swflibPath = swoof === 'split'
    ? writeSplitPlayer(bundleDir, { externalTimelineData, externalBinaryData, packedTimelineData: !!timelineDataScript?.packed })
    : writeBundledPlayer(bundleDir);
  if (timelineDataPath) writeFileSync(timelineDataPath, timelineDataScript.source, 'utf8');

  if (binaryDataPath) {
    writeFileSync(binaryDataPath, `globalThis.__swoofBinaryData = ${JSON.stringify(binaryPayloads)};\n`, 'utf8');
  } else {
    rmSync(join(bundleDir, 'binary-data.js'), { force: true });
  }

  return {
    bundleDir,
    assetCount: assetManifest.filter(a => a.path).length + childMovies.assetCount,
    htmlPath,
    jsPath,
    swflibPath,
    timelineDataPath,
    binaryDataPath,
    packedTimelineData: !!timelineDataScript?.packed,
  };
}

const playerModuleDir = join(dirname(fileURLToPath(import.meta.url)), '../runtime/swflib');

function playerBindings(includeAvm2) {
  const avm2 = includeAvm2
    ? `globalThis.__swoof_swflib.createAvm2Runtime = ${createAvm2Runtime.toString()};\n`
    : '';
  return `${avm2}globalThis.__swoof_swflib.createAvm1Runtime = ${AVM1_RUNTIME_FACTORY_SOURCE};
globalThis.__swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
globalThis.__swoof_swflib.createTimelineEngine = ${timelineEngineFactorySource()};
globalThis.__swoof_swflib.createEmbeddedMovieRuntime = ${createEmbeddedMovieRuntime.toString()};
globalThis.__swoof_swflib.openPackedTimeline = ${openPackedTimeline.toString()};
(${installMovieRuntime.toString()})(globalThis.__swoof_swflib, globalThis);
`;
}

function sharedPlayerSource() {
  return `${SWFLIB_SOURCE}\n${playerBindings(false)}`;
}

function writeBundledPlayer(bundleDir) {
  rmSync(join(bundleDir, 'swoof'), { recursive: true, force: true });
  const path = join(bundleDir, 'swoof.js');
  writeFileSync(path, sharedPlayerSource(), 'utf8');
  return path;
}

function writeSplitPlayer(bundleDir, movie) {
  rmSync(join(bundleDir, 'swoof.js'), { force: true });
  const outDir = join(bundleDir, 'swoof');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  for (const name of readdirSync(playerModuleDir)) {
    if (!name.endsWith('.js') || name === 'assemble.js') continue;
    cpSync(join(playerModuleDir, name), join(outDir, name));
  }
  const loads = [];
  if (movie.externalBinaryData) loads.push('../binary-data.js');
  if (movie.externalTimelineData) loads.push('../timeline-data.js');
  if (!movie.packedTimelineData) loads.push('../bundle.js');
  const boot = `import './builtins.js';\n${playerBindings(true)}${loads.map(path => `await import(${JSON.stringify(path)});`).join('\n')}\n`;
  const path = join(outDir, 'boot.js');
  writeFileSync(path, boot, 'utf8');
  return path;
}

function bundledActionScript(actionScript) {
  const source = (actionScript.fullJs || '').replace(AVM1_RUNTIME_STUB, () => AVM1_RUNTIME_BOOTSTRAP);
  return actionScript.avm2Blocks?.length ? source.replace(AVM2_RUNTIME_STUB, () => AVM2_RUNTIME_BOOTSTRAP) : source;
}

function linkedBinaryDataFor(symbolClasses, symbolTable, indexBinaryPayload) {
  const result = [];
  for (const { id, name } of symbolClasses) {
    const character = symbolTable.get(id);
    if (character?.type === 'DefineBinaryData') {
      result.push([name, indexBinaryPayload(Buffer.from(character.rawData).toString('base64'))]);
    }
  }
  return result;
}

function embeddedMovieSlug(linkage) {
  if (!linkage) return '';
  const name = linkage.split('.').pop()
    .replace(/(?:_SWF)?_dataClass$/i, '')
    .replace(/^(?:ressources|resources|embedder)_/i, '')
    .replace(/^Embedder(?=[A-Z])/, '')
    .replace(/^([^_]+)_\1$/i, '$1');
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 72);
}

function bindImportedSounds(tags, symbolTable, symbolClasses, assetManifest, displayList, companionSounds) {
  const soundClasses = new Map();
  const occupied = new Set(symbolTable.ids());
  const localClasses = new Set(symbolClasses.map(({ name }) => name.replace('::', '.')));
  for (const tag of tags) {
    if (tag?.type !== 'ImportAssets' && tag?.type !== 'ImportAssets2') continue;
    let key;
    try { key = companionSwfKey(tag.url); } catch (_) { continue; }
    const library = companionSounds.get(key);
    if (!library) continue;
    for (const { id, name } of tag.assets) {
      const className = name.replace('::', '.');
      const asset = library.get(className);
      if (!asset || occupied.has(id)) continue;
      occupied.add(id);
      assetManifest.push({ ...asset, id });
      if (!localClasses.has(className) && !soundClasses.has(className)) soundClasses.set(className, id);
    }
  }
  if (!soundClasses.size) return;
  function bindFrameSounds(frames) {
    for (const frame of frames || []) {
      for (const cue of frame.sounds || []) {
        if (!cue.soundClassName) continue;
        const id = soundClasses.get(cue.soundClassName.replace('::', '.'));
        if (id !== undefined) cue.soundId = id;
      }
    }
  }
  bindFrameSounds(displayList.frames);
  for (const character of Object.values(displayList.characters)) bindFrameSounds(character.frames);
}

function emitEmbeddedMovies(movies, parentSymbolClasses, parentAssetsDir, parentAssetPrefix, diagnostics, indexBinaryPayload) {
  const registrations = [];
  const companionSounds = new Map();
  const usedFolders = new Set();
  const linkages = new Map(parentSymbolClasses.map(({ id, name }) => [id, name]));
  let assetCount = 0;
  for (const movie of movies) {
    const slug = movie.companionUrl
      ? `companion-${embeddedMovieSlug(decodeURIComponent(movie.companionUrl.split('/').at(-1)).replace(/\.swf$/i, '')) || 'movie'}`
      : embeddedMovieSlug(linkages.get(movie.characterId));
    const base = slug || `embedded_${movie.characterId}`;
    let folder = base;
    for (let suffix = 2; usedFolders.has(folder); suffix++) folder = `${base}-${suffix}`;
    usedFolders.add(folder);
    const fileName = slug ? `${folder}.js` : 'movie.js';
    const assetsDir = join(parentAssetsDir, folder);
    const assetPrefix = `${parentAssetPrefix}/${folder}`;
    const script = `${assetPrefix}/${fileName}`;
    if (movie.factorySource != null) {
      mkdirSync(assetsDir, { recursive: true });
      writeFileSync(join(assetsDir, fileName), movie.factorySource, 'utf8');
      registrations.push([null, script, 0, 0, movie.companionUrl]);
      continue;
    }
    const { header, tags, symbolTable, actionScript } = movie;
    const stageW = Math.max(1, Math.round((header.frameSize.xMax - header.frameSize.xMin) / 20));
    const stageH = Math.max(1, Math.round((header.frameSize.yMax - header.frameSize.yMin) / 20));
    const frameRate = header.frameRate || 24;
    const frameCount = header.frameCount || 1;
    const displayList = buildDisplayList(tags, symbolTable, diagnostics, {
      sharedAvm1Runtime: true, swfVersion: header.version, legacyButtonScripts: actionScript.legacyButtonScripts,
    });
    const assetManifest = writeMovieAssets(tags, symbolTable, displayList, assetsDir, assetPrefix, diagnostics);
    assetCount += assetManifest.filter(asset => asset.path).length;
    const symbolClasses = buildSymbolClasses(tags);
    const exportAssets = buildExportAssets(tags);
    if (movie.companionUrl) {
      const audio = new Map(assetManifest.filter(asset => asset.type === 'audio').map(asset => [asset.id, asset]));
      const sounds = new Map();
      for (const { id, name } of [...exportAssets, ...symbolClasses]) {
        if (audio.has(id)) sounds.set(name.replace('::', '.'), audio.get(id));
      }
      companionSounds.set(movie.companionUrl, sounds);
    }
    const children = emitEmbeddedMovies(movie.embeddedSwfs, symbolClasses, assetsDir, assetPrefix, diagnostics, indexBinaryPayload);
    assetCount += children.assetCount;
    registrations.push(...children.registrations);
    const factory = embeddedSwfFactorySource({
      stageW, stageH, frameRate, frameCount, assetManifest, symbolClasses,
      swfVersion: header.version,
      sourceBytes: header.fileLength || movie.bytes?.length || 0,
      linkedBinaryData: linkedBinaryDataFor(symbolClasses, symbolTable, indexBinaryPayload),
      exportAssets,
      timelineJs: generateTimelineEngine(displayList, { frameRate, frameCount, stageW, stageH, embedded: true, sharedFactory: true }),
      actionScriptJs: bundledActionScript(actionScript),
    });
    writeFileSync(join(assetsDir, fileName), `document.currentScript._swoofMovieFactory = ${factory};\n`, 'utf8');
    const registration = [
      movie.bytes ? indexBinaryPayload(Buffer.from(movie.bytes).toString('base64')) : null,
      script, movie.bytes?.length ?? 0, header.version,
    ];
    if (movie.companionUrl) registration.push(movie.companionUrl);
    registrations.push(registration);
  }
  return { registrations, assetCount, companionSounds };
}

function writeMovieAssets(tags, symbolTable, displayList, assetsDir, assetPrefix, diagnostics) {
  mkdirSync(assetsDir, { recursive: true });
  const jpegTablesTag = tags.find(t => t.type === 'JPEGTables');
  const jpegTables = jpegTablesTag ? jpegTablesTag.data : null;

  const outlineFonts = new Set(Object.values(displayList.characters)
    .filter(character => character.kind === 'edit' && character.outlineFontId != null)
    .map(character => character.outlineFontId));
  const bitmapLeaves = new Set();
  function addBitmapLeaves(placements) {
    for (const { characterId } of placements || []) {
      if (displayList.characters[characterId]?.type === 'bitmap') bitmapLeaves.add(characterId);
    }
  }
  for (const frame of displayList.frames) addBitmapLeaves(frame.places);
  for (const info of Object.values(displayList.characters)) {
    for (const frame of info.frames || []) addBitmapLeaves(frame.places);
    for (const records of Object.values(info.buttonStates || {})) addBitmapLeaves(records);
  }
  const fontFiles = new Map();
  const assetManifest = [];

  for (const id of symbolTable.ids()) {
    const char = symbolTable.get(id);
    if (!char) continue;

    try {
      if (char.type === 'Bitmap') {
        const encoded = encodeBitmap(char, jpegTables, bitmapLeaves.has(id));
        const fileName = `bitmap_${id}.${encoded.ext}`;
        const relPath = `${assetPrefix}/${fileName}`;
        writeFileSync(join(assetsDir, fileName), encoded.data);
        let alphaPath;
        if (encoded.alphaData) {
          const alphaName = `bitmap_${id}.alpha.${encoded.alphaExt || 'png'}`;
          alphaPath = `${assetPrefix}/${alphaName}`;
          writeFileSync(join(assetsDir, alphaName), encoded.alphaData);
        }
        assetManifest.push({
          id,
          type: 'bitmap',
          mimeType: encoded.mimeType,
          path: relPath,
          alphaPath,
          width: encoded.width || char.width,
          height: encoded.height || char.height,
          maskCoverage: encoded.maskCoverage,
        });
      } else if (char.type === 'Sound') {
        const encoded = encodeSound(char);
        if (encoded.warning) {
          diagnostics.warn(encoded.warning, 'emit', { characterId: id, codecId: char.codecId });
        }
        const fileName = `sound_${id}.${encoded.ext}`;
        const relPath = `${assetPrefix}/${fileName}`;
        writeFileSync(join(assetsDir, fileName), encoded.data);
        assetManifest.push({
          id,
          type: 'audio',
          mimeType: encoded.mimeType,
          path: relPath,
          sampleRate: encoded.sampleRate ?? (char.sampleRate || 44100),
          sampleCount: encoded.sampleCount ?? (char.sampleCount || 0),
        });
      } else if (char.type === 'Font' && (outlineFonts.has(id) || (char.version === 4 && char.fontData))) {
        const bytes = encodeBrowserFont(char);
        if (!bytes) continue;
        const family = 'swoof-' + createHash('sha256').update(bytes).digest('hex').slice(0, 24);
        let fileName = fontFiles.get(family);
        if (!fileName) {
          const name = embeddedMovieSlug(char.name);
          fileName = name ? `font-${name}-${id}.js` : `font-${id}.js`;
          const data = JSON.stringify(bytes.toString('base64'));
          // A classic script carries the bytes through file:// as well as HTTP.
          writeFileSync(join(assetsDir, fileName), `document.currentScript._swoofFontBytes = ${data};\n`, 'utf8');
          fontFiles.set(family, fileName);
        }
        assetManifest.push({ id, type: 'font', path: `${assetPrefix}/${fileName}`, family, fontName: char.name, fontVersion: char.version,
          bold: !!(char.flags & 0x01), italic: !!(char.flags & 0x02) });
      }
    } catch (err) {
      if (char.type === 'Font') {
        diagnostics.warn(`Failed to package font ${id}: ${err.message}`, 'emit', { characterId: id });
        continue;
      }
      diagnostics.error(
        `Failed to encode asset character ${id}: ${err.message}`,
        'emit',
        { characterId: id, type: char.type }
      );
      assetManifest.push({
        id,
        type: char.type === 'Sound' ? 'audio' : 'bitmap',
        mimeType: 'application/octet-stream',
        path: '',
      });
    }
  }

  let nextSegmentId = -2000000;
  function emitStreamSegments(segments, prefix, baseId, spriteId) {
    for (const [index, segment] of segments.entries()) {
      const { start, end, encoded } = segment;
      if (!encoded) continue;
      if (encoded.warning) diagnostics.warn(encoded.warning, 'emit', spriteId == null
        ? undefined : { characterId: spriteId, stream: true });
      if (!encoded.data.length) continue;
      const fileName = `${prefix}${index ? '_' + index : ''}.${encoded.ext}`;
      writeFileSync(join(assetsDir, fileName), encoded.data);
      assetManifest.push({
        id: index ? nextSegmentId-- : baseId,
        type: 'audio', mimeType: encoded.mimeType, path: `${assetPrefix}/${fileName}`,
        stream: true, ...(spriteId == null ? {} : { spriteStream: spriteId }),
        streamSync: encoded.streamSync,
        ...(segments.length > 1 ? { streamStart: start, streamEnd: end } : {}),
      });
    }
  }
  emitStreamSegments(encodeSoundStreamSegments(tags), 'sound_stream', -1);
  const streamTags = new Set([TAG.SoundStreamHead, TAG.SoundStreamHead2, TAG.SoundStreamBlock, TAG.ShowFrame]);
  for (const [id, info] of Object.entries(displayList.characters)) {
    if (info?.type !== 'sprite' || !info.hasStream) continue;
    const spriteId = Number(id) | 0;
    // Frame summaries retain the current header only. The raw tags retain
    // its exact position relative to the packet within a shared frame.
    const ordered = symbolTable.get(spriteId).tags.filter(tag => streamTags.has(tag.code))
      .map(tag => decodeTag(tag, null, diagnostics));
    emitStreamSegments(encodeSoundStreamSegments(ordered), `sound_stream_sprite_${id}`,
      -1000000 - spriteId, spriteId);
  }
  return assetManifest;
}

/**
 * @param {{ title: string, stageW: number, stageH: number, backgroundColor: string, swoof?: 'file'|'split', externalTimelineData?: boolean, externalBinaryData?: boolean, packedTimelineData?: boolean }} opts
 * @returns {string}
 */
function buildHtml(opts) {
  const { title, stageW, stageH, backgroundColor,
    externalTimelineData, externalBinaryData, packedTimelineData, swoof } = opts;
  const scriptFiles = swoof === 'split'
    ? [{ src: 'swoof/boot.js', module: true }]
    : ['swoof.js',
      ...(externalBinaryData ? ['binary-data.js'] : []),
      ...(externalTimelineData ? ['timeline-data.js'] : []),
      ...(packedTimelineData ? [] : ['bundle.js'])].map(src => ({ src, module: false }));
  const scripts = scriptFiles.map(file => `  <script${file.module ? ' type="module"' : ''} src="${file.src}"></script>`).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%; height: 100%;
      background: #111;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    #stage-wrap {
      position: relative;
      aspect-ratio: ${stageW} / ${stageH};
      width: min(100vw, ${stageW}px, calc(100vh * ${stageW} / ${stageH}));
      height: auto;
      max-height: 100vh;
      background: ${backgroundColor};
    }
    #stage {
      display: block;
      width: 100%;
      height: 100%;
    }
    /* HTML overlay in stage-pixel space, scaled to match the canvas CSS box */
    #stage-hud {
      position: absolute;
      left: 0; top: 0;
      width: ${stageW}px;
      height: ${stageH}px;
      transform-origin: 0 0;
      pointer-events: none;
      overflow: hidden;
    }
    #stage-hud .swoof-hud {
      position: absolute;
      pointer-events: auto;
      box-sizing: border-box;
      line-height: 1.15;
      white-space: pre-wrap;
      overflow: hidden;
      border: none;
      background: transparent;
      color: #f0f0f0;
      font-family: Arial, Helvetica, sans-serif;
      margin: 0;
      padding: 0;
      cursor: default;
    }
    #stage-hud button.swoof-hud {
      cursor: pointer;
      background: rgba(255,255,255,0.08);
      border: 1px solid rgba(255,255,255,0.35);
      color: #fff;
    }
    #stage-hud button.swoof-hud:hover {
      background: rgba(255,255,255,0.18);
    }
    #stage-hud input.swoof-hud, #stage-hud textarea.swoof-hud {
      background: rgba(0,0,0,0.35);
      border: 1px solid rgba(255,255,255,0.25);
      color: #fff;
      padding: 2px 4px;
    }
    #stage-hud textarea.swoof-hud {
      resize: none;
    }
  </style>
</head>
<body>
  <div id="stage-wrap">
    <canvas id="stage" width="${stageW}" height="${stageH}" aria-label="${escapeHtml(title)}"></canvas>
    <div id="stage-hud" aria-hidden="false"></div>
  </div>
${scripts}
</body>
</html>
`;
}

/**
 * @param {object} opts
 * @returns {string}
 */
function buildBundleJs(opts) {
  const {
    stageW, stageH, frameRate, swfVersion, swfBytesTotal, backgroundColor,
    assetManifest, actionScriptJs, timelineData, buttonActions,
    symbolClasses = [], linkedBinaryData = [], binaryPayloads = [], embeddedRegistrations = [],
    externalTimelineData = false, externalBinaryData = false, exportAssets = [],
  } = opts;
  const movie = {
    stageWidth: stageW, stageHeight: stageH, frameRate, background: backgroundColor,
    swfVersion: swfVersion || 0, swfBytesTotal: swfBytesTotal || 0,
    assets: assetManifest, symbolClasses, exportAssets, linkedBinaryData,
    embeddedMovies: embeddedRegistrations,
    binaryPayloads: externalBinaryData ? null : binaryPayloads,
  };
  const data = externalTimelineData ? 'null' :
    `{ frames: ${timelineData.frames}, characters: ${timelineData.characters}, frameCount: ${timelineData.frameCount}, scenes: ${timelineData.scenes} }`;
  const bindings = `${timelineFactoryBindings}, root, loaded, ctx, canvas,
    bindConstructingDocument, resolveLinkedClass, STAGE_WIDTH, STAGE_HEIGHT, FRAME_RATE, BACKGROUND,
    ASSETS, SYMBOL_CLASSES, EXPORT_ASSETS`;
  return `/* swoof generated movie */
globalThis.__swoof_swflib.mountMovie({
  ...${JSON.stringify(movie, null, 2)},
  timelineData: ${data},
}, function (connect) {
  'use strict';
  var { ${bindings} } = connect({
    ${timelineBridgeSource()},
    get getDefinition() { return typeof _getDefinition === 'function' ? _getDefinition : undefined; },
  }, ${buttonActions});
  var __swoof_root = root;
  var SWF_VERSION = ${Number(swfVersion) || 0};

${actionScriptJs}
});
`;
}

/**
 * @param {string} s
 * @returns {string}
 */
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
