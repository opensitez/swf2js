/**
 * @fileoverview Bundle_Emitter — writes index.html + bundle.js + asset files
 * for a transpiled SWF.
 */

import { chooseMovieNetwork, externalResourcesMode } from './external-resources.js';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { basename, dirname, join, extname } from 'path';
import { fileURLToPath } from 'url';
import { createHash } from 'node:crypto';
import esbuild from 'esbuild';
import { encodeBitmap, encodeSound, encodeSoundStreamSegments, transcodeWavToMp3 } from './asset-encoder.js';
import { encodeBrowserFont } from './font-encoder.js';
import { encodeMovieDataScript, openPackedMovieData } from './movie-data-codec.js';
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
 * @param {{ usedNames?: Set<string>, externalTimelineData?: boolean, timelineDataMode?: 'plain'|'auto'|'packed', omitEmbeddedSwfBytes?: boolean, minify?: boolean, compactAudio?: boolean, beforePlayerScripts?: string[], title?: string, inlineClassicScripts?: boolean }} [opts]
 * @returns {{ bundleDir: string, assetCount: number, htmlPath: string, jsPath: string, swflibPath: string, movieDataPath: string|null, binaryDataPath: string|null, packedTimelineData: boolean }}
 */
export function emit(input, swfPath, outputDir, diagnostics, opts = {}) {
  const { header, tags, symbolTable, actionScript } = input;
  const backgroundColor = input.backgroundColor ?? backgroundFromTags(tags) ?? '#000000';

  const bundleDir = resolveBundleDir(swfPath, outputDir, opts.usedNames);
  // Fresh assets folder each emit so deleted characters do not linger
  rmSync(join(bundleDir, 'assets'), { recursive: true, force: true });
  const assetsDir = join(bundleDir, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  const stageW = Math.max(1, Math.round((header.frameSize.xMax - header.frameSize.xMin) / 20));
  const stageH = Math.max(1, Math.round((header.frameSize.yMax - header.frameSize.yMin) / 20));
  const frameRate = header.frameRate || 24;
  const frameCount = header.frameCount || 1;

  // Swoof Studio's preview passes a display list built from a project, with its assets
  // already written (studio/server/project-movie.js); SWF input is converted here.
  const displayList = input.displayList ?? buildDisplayList(tags, symbolTable, diagnostics, {
    sharedAvm1Runtime: true, swfVersion: header.version, legacyButtonScripts: actionScript.legacyButtonScripts,
  });
  const assetManifest = input.assetManifest ?? writeMovieAssets(tags, symbolTable, displayList, assetsDir, 'assets', diagnostics, !!opts.compactAudio);
  const assetUrl = opts.inlineClassicScripts ? (name, mime) => dataFileUrl(join(bundleDir, name), mime) : name => name;
  if (input.libraryDisplay) {
    const nativeAssets = writeMovieAssets(tags.filter(tag => tag.type !== 'ShowFrame'), symbolTable, input.libraryDisplay,
      assetsDir, 'assets', diagnostics, false, displayList.characters);
    setAssetUrls(nativeAssets, assetUrl);
    assetManifest.push(...nativeAssets);
  }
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
    symbolClasses, assetsDir, 'assets', diagnostics, indexBinaryPayload, { minify: !!opts.minify, compactAudio: !!opts.compactAudio, assetUrl });
  bindImportedSounds(tags, symbolTable, symbolClasses, assetManifest, displayList, childMovies.companionSounds);
  const retainFontLayout = !!(actionScript.needsSwflib || actionScript.avm2Blocks?.length);
  const timelineData = serializeTimelineData(displayList, { frameCount, retainFontLayout, geometry: opts.compactGeometry !== false });
  if (opts.omitEmbeddedSwfBytes) {
    for (const [index] of childMovies.registrations) {
      if (index !== null) binaryPayloads[index] = null;
    }
    if (binaryPayloads.every(payload => payload == null)) binaryPayloads.length = 0;
  }
  const externalBinaryData = externalTimelineData && binaryPayloads.length > 0;

  const movie = movieDescriptor({
    stageW, stageH, frameRate, swfVersion: header.version, swfBytesTotal: header.fileLength, backgroundColor,
    assetManifest, symbolClasses, linkedBinaryData, binaryPayloads, embeddedRegistrations: childMovies.registrations,
    externalBinaryData, exportAssets,
  });
  // CLI bundles keep all movie data in movie-data.js; bundle.js then holds only code.
  const timelineDataScript = externalTimelineData ? encodeMovieDataScript(movie, timelineData, opts.timelineDataMode) : null;

  const title = opts.title ?? basename(swfPath).replace(/\.swf$/i, '');
  const swoof = opts.swoof === 'split' ? 'split' : 'file';
  // A shared player lives once in the output folder, beside the movie folders, so every movie
  // converted there runs the same copy. Standalone movies carry their own copy.
  const sharedPlayer = !!opts.sharedPlayer;
  const bundleJs = buildBundleJs({
    movie,
    swfVersion: header.version,
    actionScriptJs: bundledActionScript(actionScript),
    timelineData,
    buttonActions: emitButtonActionTable(displayList.characters),
    externalTimelineData,
  });

  const htmlPath = join(bundleDir, 'index.html');
  const jsPath = join(bundleDir, 'bundle.js');
  const movieDataPath = externalTimelineData ? join(bundleDir, 'movie-data.js') : null;
  const binaryDataPath = externalBinaryData ? join(bundleDir, 'binary-data.js') : null;
  writeFileSync(jsPath, finish(bundleJs, !!opts.minify), 'utf8');
  rmSync(join(bundleDir, 'swflib.js'), { force: true });
  const swflibPath = swoof === 'split'
    ? writeSplitPlayer(bundleDir, { externalTimelineData, externalBinaryData, packedTimelineData: !!timelineDataScript?.packed }, sharedPlayer)
    : writeBundledPlayer(bundleDir, !!opts.minify, sharedPlayer);
  if (movieDataPath) writeFileSync(movieDataPath, timelineDataScript.source, 'utf8');

  if (binaryDataPath) {
    writeFileSync(binaryDataPath, `globalThis.__swoofBinaryData = ${JSON.stringify(binaryPayloads)};\n`, 'utf8');
  } else {
    rmSync(join(bundleDir, 'binary-data.js'), { force: true });
  }
  const movieSaveId = opts.movieSaveId ?? createHash('sha256').update(title).update(bundleJs).digest('hex');
  writeFileSync(htmlPath, buildHtml({ movieSaveId, externalResources: opts.externalResources, standalone: opts.inlineClassicScripts, title, stageW, stageH, backgroundColor, externalTimelineData, externalBinaryData,
    packedTimelineData: !!timelineDataScript?.packed, swoof, sharedPlayer, beforePlayerScripts: opts.beforePlayerScripts, scriptUrl: assetUrl }), 'utf8');

  return {
    bundleDir,
    assetCount: assetManifest.filter(a => a.path).length + childMovies.assetCount,
    htmlPath,
    jsPath,
    swflibPath,
    movieDataPath,
    binaryDataPath,
    packedTimelineData: !!timelineDataScript?.packed,
  };
}

const playerModuleDir = join(dirname(fileURLToPath(import.meta.url)), '../../swooflib');

function playerBindings(includeAvm2) {
  const avm2 = includeAvm2
    ? `globalThis.__swoof_swflib.createAvm2Runtime = ${createAvm2Runtime.toString()};\n`
    : '';
  return `${avm2}globalThis.__swoof_swflib.createAvm1Runtime = ${AVM1_RUNTIME_FACTORY_SOURCE};
globalThis.__swoof_swflib.timelineHelpers = ${timelineHelpersSource()};
globalThis.__swoof_swflib.createTimelineEngine = ${timelineEngineFactorySource()};
globalThis.__swoof_swflib.createEmbeddedMovieRuntime = ${createEmbeddedMovieRuntime.toString()};
globalThis.__swoof_swflib.openPackedMovieData = ${openPackedMovieData.toString()};
(${installMovieRuntime.toString()})(globalThis.__swoof_swflib, globalThis);
`;
}

function sharedPlayerSource() {
  return `${SWFLIB_SOURCE}\n${playerBindings(false)}`;
}

/**
 * Identifies the player build. swoof.js records it and every movie descriptor carries it, so a
 * movie warns when the shared player beside it comes from a different swf2js build.
 */
export const PLAYER_ID = createHash('sha256').update(sharedPlayerSource()).update(playerBindings(true)).digest('hex').slice(0, 16);
const playerStamp = `globalThis.__swoof_swflib.playerId = ${JSON.stringify(PLAYER_ID)};\n`;

// The minified player is the same for every movie, so it is built once per process.
let minifiedPlayer = null;

function writeBundledPlayer(bundleDir, minify = false, shared = false) {
  const playerDir = shared ? dirname(bundleDir) : bundleDir;
  removePlayerCopies(bundleDir, shared ? ['swoof.js', 'swoof', 'boot.js'] : ['swoof', 'boot.js']);
  const path = join(playerDir, 'swoof.js');
  const source = minify ? (minifiedPlayer ??= minifyScript(sharedPlayerSource())) : sharedPlayerSource();
  writeFileSync(path, source + playerStamp, 'utf8');
  return path;
}

/**
 * Write the player as ES modules. Standalone: `swoof/` modules plus `swoof/boot.js` in the movie
 * folder. Shared: `swoof/` modules beside the movie folders and the movie's own `boot.js`.
 */
function writeSplitPlayer(bundleDir, movie, shared = false) {
  const outDir = join(shared ? dirname(bundleDir) : bundleDir, 'swoof');
  removePlayerCopies(bundleDir, shared ? ['swoof.js', 'swoof', 'boot.js'] : ['swoof.js', 'boot.js']);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  for (const name of readdirSync(playerModuleDir)) {
    if (!name.endsWith('.js') || name === 'assemble.js') continue;
    cpSync(join(playerModuleDir, name), join(outDir, name));
  }
  const movieDir = shared ? './' : '../';
  const loads = [];
  if (movie.externalBinaryData) loads.push(movieDir + 'binary-data.js');
  if (movie.externalTimelineData) loads.push(movieDir + 'movie-data.js');
  if (!movie.packedTimelineData) loads.push(movieDir + 'bundle.js');
  const builtins = shared ? '../swoof/builtins.js' : './builtins.js';
  const boot = `import '${builtins}';\n${playerBindings(true)}${playerStamp}${loads.map(path => `await import(${JSON.stringify(path)});`).join('\n')}\n`;
  const path = join(shared ? bundleDir : outDir, 'boot.js');
  writeFileSync(path, boot, 'utf8');
  return path;
}

/** Remove player files a previous conversion left in the movie folder. */
function removePlayerCopies(bundleDir, names) {
  for (const name of names) rmSync(join(bundleDir, name), { recursive: true, force: true });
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

/**
 * Minify generated JavaScript. Locals are renamed and whitespace removed; `keepNames` keeps
 * every function and class `.name`, which Flash APIs such as getQualifiedClassName observe.
 * esbuild leaves scopes that use `eval` or `with` unrenamed.
 */
export function minifyScript(source) {
  return esbuild.transformSync(source, {
    minify: true, keepNames: true, target: 'es2020', legalComments: 'none', charset: 'utf8',
  }).code;
}

const finish = (source, minify) => (minify ? minifyScript(source) : source);

function dataFileUrl(file, mime) {
  const type = extname(file) === '.js' ? 'text/javascript' : mime;
  return `data:${type};base64,${readFileSync(file).toString('base64')}`;
}

function setAssetUrls(assets, resolve) {
  for (const asset of assets) {
    if (asset.path) asset.path = resolve(asset.path, asset.mimeType);
    if (asset.alphaPath) asset.alphaPath = resolve(asset.alphaPath, 'image/png');
  }
}

function emitEmbeddedMovies(movies, parentSymbolClasses, parentAssetsDir, parentAssetPrefix, diagnostics, indexBinaryPayload, output = {}) {
  const { minify = false, compactAudio = false, assetUrl } = output;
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
      writeFileSync(join(assetsDir, fileName), finish(movie.factorySource, minify), 'utf8');
      registrations.push([null, assetUrl(script), 0, 0, movie.companionUrl]);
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
    const assetManifest = writeMovieAssets(tags, symbolTable, displayList, assetsDir, assetPrefix, diagnostics, compactAudio);
    setAssetUrls(assetManifest, assetUrl);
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
    const children = emitEmbeddedMovies(movie.embeddedSwfs, symbolClasses, assetsDir, assetPrefix, diagnostics, indexBinaryPayload, output);
    assetCount += children.assetCount;
    registrations.push(...children.registrations);
    const factory = embeddedSwfFactorySource({
      stageW, stageH, frameRate, frameCount, assetManifest, symbolClasses,
      swfVersion: header.version,
      sourceBytes: header.fileLength || movie.bytes?.length || 0,
      linkedBinaryData: linkedBinaryDataFor(symbolClasses, symbolTable, indexBinaryPayload),
      exportAssets,
      timelineJs: generateTimelineEngine(displayList, { frameRate, frameCount, stageW, stageH, embedded: true, sharedFactory: true, geometry: true }),
      actionScriptJs: bundledActionScript(actionScript),
    });
    writeFileSync(join(assetsDir, fileName), finish(`document.currentScript._swoofMovieFactory = ${factory};\n`, minify), 'utf8');
    const registration = [
      movie.bytes ? indexBinaryPayload(Buffer.from(movie.bytes).toString('base64')) : null,
      assetUrl(script), movie.bytes?.length ?? 0, header.version,
    ];
    if (movie.companionUrl) registration.push(movie.companionUrl);
    registrations.push(registration);
  }
  return { registrations, assetCount, companionSounds };
}

/**
 * Write an encoded sound. With `compactAudio`, ADPCM sounds stay compressed in a classic
 * script (about 4× smaller than WAV) that the runtime decodes while loading, and sounds from
 * lossy voice codecs are re-encoded as MP3 (about 8× smaller than WAV).
 * @returns {{ fileName: string, encoding?: string, mimeType?: string }}
 */
function writeSoundFile(assetsDir, baseName, encoded, compactAudio) {
  if (compactAudio && encoded.voiceCodec) {
    const mp3 = transcodeWavToMp3(encoded.data);
    if (mp3) {
      const fileName = `${baseName}.mp3`;
      writeFileSync(join(assetsDir, fileName), mp3);
      return { fileName, mimeType: 'audio/mpeg' };
    }
  }
  if (compactAudio && encoded.adpcm) {
    const { blocks, ...settings } = encoded.adpcm;
    const audio = { ...settings, blocks: blocks.map(block => Buffer.from(block).toString('base64')) };
    const fileName = `${baseName}.js`;
    writeFileSync(join(assetsDir, fileName), `document.currentScript._swoofAudio = ${JSON.stringify(audio)};\n`, 'utf8');
    return { fileName, encoding: 'adpcm' };
  }
  const fileName = `${baseName}.${encoded.ext}`;
  writeFileSync(join(assetsDir, fileName), encoded.data);
  return { fileName };
}

function writeMovieAssets(tags, symbolTable, displayList, assetsDir, assetPrefix, diagnostics, compactAudio = false, textCharacters = displayList.characters) {
  mkdirSync(assetsDir, { recursive: true });
  const jpegTablesTag = tags.find(t => t.type === 'JPEGTables');
  const jpegTables = jpegTablesTag ? jpegTablesTag.data : null;

  const outlineFonts = new Set(Object.values(textCharacters)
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
        const { fileName, encoding, mimeType } = writeSoundFile(assetsDir, `sound_${id}`, encoded, compactAudio);
        const relPath = `${assetPrefix}/${fileName}`;
        assetManifest.push({
          id,
          type: 'audio',
          mimeType: mimeType ?? encoded.mimeType,
          path: relPath,
          ...(encoding ? { encoding } : {}),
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
      const { fileName, encoding, mimeType } = writeSoundFile(assetsDir, `${prefix}${index ? '_' + index : ''}`, encoded, compactAudio);
      assetManifest.push({
        id: index ? nextSegmentId-- : baseId,
        type: 'audio', mimeType: mimeType ?? encoded.mimeType, path: `${assetPrefix}/${fileName}`,
        ...(encoding ? { encoding } : {}),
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
 * @param {{ title: string, stageW: number, stageH: number, backgroundColor: string, swoof?: 'file'|'split', externalTimelineData?: boolean, externalBinaryData?: boolean, packedTimelineData?: boolean, beforePlayerScripts?: string[] }} opts
 * @returns {string}
 */
function buildHtml(opts) {
  const { title, stageW, stageH, backgroundColor,
    externalTimelineData, externalBinaryData, packedTimelineData, swoof, sharedPlayer } = opts;
  const scriptFiles = swoof === 'split'
    ? [{ src: sharedPlayer ? 'boot.js' : 'swoof/boot.js', module: true }]
    : [sharedPlayer ? '../swoof.js' : 'swoof.js',
      ...(externalBinaryData ? ['binary-data.js'] : []),
      ...(externalTimelineData ? ['movie-data.js'] : []),
      ...(packedTimelineData ? [] : ['bundle.js'])].map(src => ({ src, module: false }));
  scriptFiles.unshift(...(opts.beforePlayerScripts ?? []).map(src => ({ src })));
  const mode = externalResourcesMode(opts.externalResources);
  const prompt = mode === 'prompt';
  const bootstrap = prompt ? '(' + chooseMovieNetwork.toString() + ')();' : '';
  const hash = prompt ? " 'sha256-" + createHash('sha256').update(bootstrap).digest('base64') + "'" : '';
  const resources = "'self' data: blob:";
  const localPolicy = external => [
    "default-src 'none'", "base-uri 'none'", "object-src 'none'",
    `script-src ${opts.standalone ? 'data:' : "'self'"}${hash}`, "style-src 'unsafe-inline'",
    `img-src ${resources}${external}`, `media-src ${resources}${external}`, `font-src ${resources}`,
    `connect-src 'self' data: blob:${external}`, `form-action 'self'${external}`,
  ].join('; ');
  const policy = localPolicy(mode === 'disallow' ? '' : ' http: https:');
  let scripts = scriptFiles.map(file => `  <script${file.module ? ' type="module"' : ''} src="${escapeHtml(opts.scriptUrl(file.src))}"></script>`).join('\n');
  if (prompt) scripts = `<dialog class="movie-permission" id="external-prompt" aria-labelledby="external-title">
    <h2 id="external-title">Allow networking for this playback?</h2>
    <p>The movie can contact other websites to send data or load files. Local assets work offline.</p>
    <button type="button" value="disallow" autofocus>Play offline</button>
    <button type="button" value="allow">Allow networking</button>
  </dialog>
  <template id="movie-scripts" data-local-policy="${escapeHtml(localPolicy(''))}">${scripts}</template>
  <script>${bootstrap}</script>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${escapeHtml(policy)}">
  <meta name="referrer" content="no-referrer">
  <meta name="swoof-save-id" content="${escapeHtml(opts.movieSaveId)}">
  <meta name="swoof-external-resources" content="${mode}">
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
    .movie-permission { margin: auto; padding: 1.4rem; max-width: 26rem; border: 0; border-radius: .5rem; font: 1rem/1.5 system-ui, sans-serif; }
    .movie-permission p { margin: .6rem 0 1rem; }
    .movie-permission bdi { display: block; max-height: 5rem; overflow: auto; overflow-wrap: anywhere; font-weight: 600; }
    .movie-permission button { padding: .5rem .75rem; cursor: pointer; }
    .movie-permission::backdrop { background: #000b; }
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
  <dialog class="movie-permission" id="movie-link-prompt" aria-labelledby="movie-link-title" aria-describedby="movie-link-description movie-link-destination">
    <h2 id="movie-link-title">Allow this movie to open external links?</h2>
    <p id="movie-link-description">Your choice applies to all websites for this playback. The first link opens in a new tab.</p>
    <p><bdi id="movie-link-destination" dir="ltr"></bdi></p>
    <button type="button" value="block" autofocus>Block links</button>
    <button type="button" value="allow">Allow links</button>
  </dialog>
${scripts}
</body>
</html>
`;
}

/**
 * @param {object} opts
 * @returns {string}
 */
function movieDescriptor(opts) {
  const {
    stageW, stageH, frameRate, swfVersion, swfBytesTotal, backgroundColor, assetManifest,
    symbolClasses = [], linkedBinaryData = [], binaryPayloads = [], embeddedRegistrations = [],
    externalBinaryData = false, exportAssets = [],
  } = opts;
  return {
    stageWidth: stageW, stageHeight: stageH, frameRate, background: backgroundColor,
    swfVersion: swfVersion || 0, swfBytesTotal: swfBytesTotal || 0,
    assets: assetManifest, symbolClasses, exportAssets, linkedBinaryData,
    embeddedMovies: embeddedRegistrations,
    binaryPayloads: externalBinaryData ? null : binaryPayloads,
    player: PLAYER_ID,
  };
}

function buildBundleJs(opts) {
  const { movie, swfVersion, actionScriptJs, timelineData, buttonActions, externalTimelineData = false } = opts;
  const data = externalTimelineData ? 'null' :
    `{ frames: ${timelineData.frames}, characters: ${timelineData.characters}, frameCount: ${timelineData.frameCount}, scenes: ${timelineData.scenes}${timelineData.geometry ? `, geometry: ${timelineData.geometry}` : ''} }`;
  const bindings = `${timelineFactoryBindings}, root, loaded, ctx, canvas,
    bindConstructingDocument, resolveLinkedClass, STAGE_WIDTH, STAGE_HEIGHT, FRAME_RATE, BACKGROUND,
    ASSETS, SYMBOL_CLASSES, EXPORT_ASSETS`;
  // With external data, mountMovie reads the descriptor and timeline from movie-data.js.
  const mounted = externalTimelineData ? 'null' : `{
  ...${JSON.stringify(movie, null, 2)},
  timelineData: ${data},
}`;
  return `/* swoof generated movie */
globalThis.__swoof_swflib.mountMovie(${mounted}, function (connect) {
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
