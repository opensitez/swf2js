/**
 * Prepare independently compiled child movies from DefineBinaryData and
 * locally referenced and explicitly declared SWF files.
 */

import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { tokenizer } from 'acorn';
import { decode } from '../decoder/tag-decoder.js';
import { SymbolTable } from '../decoder/symbol-table.js';
import { parse } from '../parser/swf-parser.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { OP } from '../transpiler/avm1/avm1-opcodes.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function hasSwfSignature(bytes) {
  if (!bytes || bytes.length < 8) return false;
  const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
  return signature === 'FWS' || signature === 'CWS' || signature === 'ZWS';
}

async function compileChild(bytes, childDiagnostics, diagnostics, ancestry) {
  const { doc } = await parse(bytes, childDiagnostics);
  if (childDiagnostics.hasErrors()) return null;
  const { tags, symbolTable } = decode(doc, childDiagnostics);
  const actionScript = transpileActionScript(tags, childDiagnostics,
    { deferAvm2Initializers: true, sharedAvm1Runtime: true, sharedAvm2Runtime: true, swfVersion: doc.header.version });
  if (childDiagnostics.hasErrors()) return null;
  const embeddedSwfs = await precompileEmbeddedSwfs(symbolTable, diagnostics, ancestry);
  return { bytes, header: doc.header, tags, symbolTable, actionScript, embeddedSwfs };
}

/**
 * Parse and compile embedded movies through the same pipeline as the outer SWF.
 * Linked and unlinked payloads both qualify, since LoadBytes matches bytes.
 * Diagnostics on an optional payload must not abort the containing movie.
 */
export async function precompileEmbeddedSwfs(symbolTable, diagnostics, ancestry = []) {
  const embeddedSwfs = [];

  for (const characterId of symbolTable.ids()) {
    const character = symbolTable.get(characterId);
    if (character?.type !== 'DefineBinaryData' || !hasSwfSignature(character.rawData)) continue;

    const bytes = character.rawData;
    const characterPath = [...ancestry, characterId];
    const childDiagnostics = new DiagnosticsCollector();
    try {
      const movie = await compileChild(bytes, childDiagnostics, diagnostics, characterPath);
      if (movie) embeddedSwfs.push({ ...movie, characterId });
    } catch (err) {
      childDiagnostics.error(err.message, 'emit');
    } finally {
      for (const issue of childDiagnostics.all()) {
        diagnostics.warn(`Embedded SWF ${characterPath.join('/')}: ${issue.message}`,
          issue.stage, { ...issue.context, embeddedCharacterPath: characterPath });
      }
    }
  }

  return embeddedSwfs;
}

function companionPath(url) {
  if (!url || url.startsWith('/') || /[?#]/.test(url)) {
    throw new Error(`Companion SWF must be a package-relative .swf path: ${url}`);
  }
  const parts = url.replace(/^\.\//, '').split('/').map(part => decodeURIComponent(part));
  if (parts.some(part => !part || part === '.' || part === '..' || /[/\\:\x00-\x1f\x7f]/.test(part)) ||
      !/\.swf$/i.test(parts.at(-1))) {
    throw new Error(`Companion SWF must be a package-relative .swf path: ${url}`);
  }
  return parts;
}

export function companionSwfKey(url) {
  if (/^https?:\/\//i.test(url)) {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').map(part => encodeURIComponent(decodeURIComponent(part)));
    if (parsed.username || parsed.password || !/\.swf$/i.test(segments.at(-1))) {
      throw new Error('Companion URL must address a SWF: ' + url);
    }
    return parsed.origin + segments.join('/');
  }
  return companionPath(url).map(encodeURIComponent).join('/');
}

function referencedSiblings({ tags, actionScript }) {
  const urls = new Set();
  function add(reference) {
    const path = reference.split(/[?#]/, 1)[0];
    if (!/\.swf$/i.test(path)) return;
    try {
      const parts = companionPath(path);
      if (parts.length === 1) urls.add(encodeURIComponent(parts[0]));
    } catch (_) { /* Leave unresolvable or non-local URLs alone. */ }
  }
  for (const tag of tags) {
    if (tag.type === 'ImportAssets' || tag.type === 'ImportAssets2') add(tag.url);
  }
  const fragments = [...actionScript.jsFragments, ...[...actionScript.legacyButtonScripts.values()].flat()];
  for (const source of fragments) {
    if (!/\.swf/i.test(source)) continue;
    for (const token of tokenizer(source, { ecmaVersion: 'latest' })) {
      if (token.type.label === 'string') add(token.value);
    }
  }
  return urls;
}

function blankCompanion(companionUrl, diagnostics) {
  const tags = [
    { type: 'ShowFrame' },
    { type: 'DoAction', bytecode: Uint8Array.of(OP.Stop, OP.End) },
    { type: 'ShowFrame' },
  ];
  const header = {
    version: 8, frameRate: 24, frameCount: 2,
    frameSize: { xMin: 0, yMin: 0, xMax: 20, yMax: 20 },
  };
  return {
    companionUrl, header, tags, symbolTable: new SymbolTable(), embeddedSwfs: [],
    actionScript: transpileActionScript(tags, diagnostics, { sharedAvm1Runtime: true, swfVersion: header.version }),
  };
}

/** Resolve URL aliases to local files and follow static references to siblings. */
export async function precompileCompanionSwfs(source, urls, diagnostics, rootMovie, blankUrls = []) {
  const root = await realpath(dirname(resolve(source)));
  const companions = new Map();
  const queue = [];
  for (const declaration of urls) {
    const equals = declaration.indexOf('=');
    const mapped = equals >= 0 && /\.swf$/i.test(declaration.slice(0, equals));
    const requestedUrl = mapped ? declaration.slice(0, equals) : declaration;
    const parts = mapped ? null : companionPath(requestedUrl);
    const url = mapped ? companionSwfKey(requestedUrl) : parts.map(encodeURIComponent).join('/');
    const input = mapped ? declaration.slice(equals + 1) : null;
    if (mapped && !input) throw new Error('Missing local file for companion SWF ' + requestedUrl);
    const file = mapped ? resolve(input) : resolve(root, ...parts);
    queue.push({ url, requestedUrl, file, mapped });
  }
  for (const reference of blankUrls) {
    const url = companionSwfKey(reference);
    if (queue.some(entry => entry.url === url)) {
      throw new Error('Companion SWF has both a local file and a blank replacement: ' + reference);
    }
    if (!companions.has(url)) companions.set(url, blankCompanion(url, diagnostics));
  }
  const manifest = resolve(root, basename(source).replace(/\.swf$/i, '') + '.companions.json');
  const manifestSource = await readFile(manifest, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (manifestSource !== null) {
    const mappings = JSON.parse(manifestSource);
    if (!mappings || typeof mappings !== 'object' || Array.isArray(mappings)) {
      throw new Error('Expected a JSON object mapping SWF URLs to local paths in ' + manifest);
    }
    for (const [requestedUrl, path] of Object.entries(mappings)) {
      const url = companionSwfKey(requestedUrl);
      if (companions.has(url) || queue.some(entry => entry.url === url)) continue;
      if (typeof path !== 'string' || !path || isAbsolute(path)) {
        throw new Error('Expected an archive-relative path for ' + requestedUrl + ' in ' + manifest);
      }
      queue.push({ url, requestedUrl, file: resolve(root, path), mapped: true, packageLocal: true });
    }
  }
  function includeSiblings(movie) {
    for (const url of referencedSiblings(movie)) {
      queue.push({ url, requestedUrl: url, file: resolve(root, decodeURIComponent(url)), automatic: true });
    }
    for (const child of movie.embeddedSwfs || []) includeSiblings(child);
  }
  if (rootMovie) includeSiblings(rootMovie);
  const sourceFile = rootMovie && await realpath(source);
  const attempted = new Set();
  for (const { url, requestedUrl, file: candidate, automatic, mapped, packageLocal } of queue) {
    if (companions.has(url)) continue;
    if (automatic && attempted.has(url)) continue;
    attempted.add(url);
    try {
      const file = await realpath(candidate);
      const localPath = relative(root, file);
      if ((!mapped || packageLocal) && (isAbsolute(localPath) || localPath === '..' || localPath.startsWith('..' + sep))) {
        throw new Error(`Companion SWF is outside the source directory: ${requestedUrl}`);
      }
      if (automatic && (file === sourceFile || dirname(file) !== root)) continue;
      if (!(await stat(file)).isFile()) throw new Error(`Companion SWF is not a file: ${requestedUrl}`);
      if (mapped && /\.js$/i.test(candidate)) {
        const factorySource = await readFile(file, 'utf8');
        companions.set(url, { companionUrl: url, factorySource });
        continue;
      }
      const bytes = new Uint8Array(await readFile(file));
      if (!hasSwfSignature(bytes)) throw new Error(`Companion is not a SWF: ${requestedUrl}`);
      const childDiagnostics = new DiagnosticsCollector();
      const movie = await compileChild(bytes, childDiagnostics, diagnostics, [url]);
      if (!movie) throw new Error(`Unable to compile companion SWF ${requestedUrl}: ${childDiagnostics.errors().map(issue => issue.message).join(', ')}`);
      for (const issue of childDiagnostics.warnings()) {
        diagnostics.warn(`Companion SWF ${url}: ${issue.message}`, issue.stage, issue.context);
      }
      companions.set(url, { ...movie, companionUrl: url });
      if (dirname(file) === root && !url.includes('/')) includeSiblings(movie);
    } catch (error) {
      if (!automatic) throw error;
      if (error.code !== 'ENOENT') diagnostics.warn(error.message, 'emit');
    }
  }
  return [...companions.values()];
}

/** Emit the movie data and scripts with their local runtime bindings. */
export function embeddedSwfFactorySource(movie) {
  const { stageW, stageH, frameRate, swfVersion, sourceBytes, assetManifest, timelineJs,
    symbolClasses, linkedBinaryData, exportAssets, actionScriptJs } = movie;
  const metadata = { stageW, stageH, frameRate, swfVersion, sourceBytes, assets: assetManifest,
    symbolClasses, linkedBinaryData, exportAssets };
  return `function (environment, loadMovieAssets, getBinaryPayload) {
    return __swoof_swflib.createEmbeddedMovieRuntime(__swoof_swflib, globalThis,
      environment, ${JSON.stringify(metadata)}, loadMovieAssets, getBinaryPayload, function (_embedded, _metadata) {
        var globalThis = _embedded.global, window = globalThis, __swoof_swflib = _embedded.runtime;
        var STAGE_WIDTH = _metadata.stageW, STAGE_HEIGHT = _metadata.stageH, FRAME_RATE = _metadata.frameRate;
        var BACKGROUND = 'transparent';
        var SWF_VERSION = _metadata.swfVersion;
        var SYMBOL_CLASSES = _metadata.symbolClasses, EXPORT_ASSETS = _metadata.exportAssets, ASSETS = _metadata.assets;
        var loaded = _embedded.loaded, ctx = _embedded.ctx;

        ${timelineJs}

        var _embeddedTimeline = _embedded.bindTimeline(timeline, displayList, CHARACTERS, FRAMES, FRAME_COUNT);
        var root = _embeddedTimeline.root;
        var __swoof_root = root;
        var bindConstructingDocument = _embeddedTimeline.bindConstructingDocument;

        function resolveLinkedClass(name) {
          return typeof _getDefinition === 'function' ? _getDefinition(name) : null;
        }

        ${actionScriptJs}

        return _embeddedTimeline.boot(typeof _classes === 'undefined' ? null : _classes, resolveLinkedClass,
          typeof _runAvm2Initializers === 'function' ? _runAvm2Initializers : null);
      });
  }`;
}
