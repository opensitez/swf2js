// Preview builds: the editor posts its current project (unsaved edits included); the server
// converts it with project-movie.js, transpiles its ActionScript, and emits a swf2js movie
// into a temporary folder that the editor shows in a frame.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SymbolTable } from '../../swf2js/decoder/symbol-table.js';
import { transpileActionScript } from '../../swf2js/transpiler/actionscript.js';
import { buildDisplayList } from '../../swf2js/transpiler/timeline/display-list.js';
import { precompileEmbeddedSwfs } from '../../swf2js/emitter/embedded-swf.js';
import { emit, resolveBundleDir } from '../../swf2js/emitter/bundle-emitter.js';
import { DiagnosticsCollector } from '../../swf2js/util/diagnostics.js';
import { parseProjectJson } from '../src/project-io.js';
import { badRequest, HttpError } from './http.js';
import { archivedCompanions } from './archive-companions.js';
import { buildProjectMovie } from './project-movie.js';

const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' };

/** Convert and emit `document`. Returns the folder that holds index.html. */
export async function buildPreview(document, { readStoredAsset, outDir, standalone = false, title, externalResources, projectId }) {
  let project, movieSaveId;
  try {
    const json = JSON.stringify(document);
    project = parseProjectJson(json);
    movieSaveId = createHash('sha256').update(projectId ? 'studio-project:' + projectId : 'studio-document:' + json).digest('hex');
  } catch (error) {
    throw badRequest(error.message);
  }
  const readAsset = async asset => {
    let bytes;
    let mimeType = asset.type;
    if (typeof asset.data === 'string' && asset.data.startsWith('data:')) {
      mimeType = asset.data.slice(5, asset.data.indexOf(';'));
      bytes = Buffer.from(asset.data.slice(asset.data.indexOf(',') + 1), 'base64');
    } else if (asset.hash && readStoredAsset) {
      bytes = await readStoredAsset(asset.hash);
    }
    if (!bytes) throw badRequest(`Preview could not load the media file “${asset.name}”`);
    return { bytes, mimeType, ext: EXTENSIONS[mimeType] ?? 'bin' };
  };
  const movie = await buildProjectMovie(project, { readAsset });
  const diagnostics = new DiagnosticsCollector();
  const tags = [...(movie.nativeLibrary?.tags ?? []), ...movie.tags];
  const actionScript = transpileActionScript(tags, diagnostics, {
    sharedAvm1Runtime: true, sharedAvm2Runtime: true, swfVersion: movie.header.version,
  });
  const hasControls = Object.values(movie.displayList.characters).some(character => character.studioControl);
  const moviePath = path.join(outDir, 'movie.swf');
  if (hasControls) {
    await build({ entryPoints: [fileURLToPath(new URL('../src/scripted-controls.js', import.meta.url))],
      outfile: path.join(resolveBundleDir(moviePath, outDir), 'controls.js'), bundle: true, format: 'iife', globalName: 'swoofStudioControls' });
  }
  if (standalone) {
    const files = new Map(movie.files.map(file => [`assets/${file.name}`, file.bytes]));
    for (const asset of movie.assetManifest) {
      asset.path = `data:${asset.mimeType};base64,${Buffer.from(files.get(asset.path)).toString('base64')}`;
    }
  }
  const symbolTable = movie.nativeLibrary?.symbolTable ?? new SymbolTable();
  const libraryDisplay = movie.nativeLibrary && buildDisplayList(tags, symbolTable, diagnostics,
    { sharedAvm1Runtime: true, swfVersion: movie.header.version, legacyButtonScripts: actionScript.legacyButtonScripts });
  if (libraryDisplay) movie.displayList.characters = { ...libraryDisplay.characters, ...movie.displayList.characters };
  for (const tag of movie.tags) {
    if (tag.type === 'DefineBinaryData') symbolTable.set(tag.characterId, tag);
  }
  const result = emit({
    header: movie.header, tags, symbolTable, actionScript, libraryDisplay,
    displayList: movie.displayList, assetManifest: movie.assetManifest,
    embeddedSwfs: await precompileEmbeddedSwfs(symbolTable, diagnostics),
    companionSwfs: await archivedCompanions(movie.nativeLibrary?.sourceHash, diagnostics), backgroundColor: movie.backgroundColor,
  }, moviePath, outDir, diagnostics, { title, externalResources, movieSaveId, inlineClassicScripts: standalone, externalTimelineData: true,
    beforePlayerScripts: hasControls ? ['controls.js'] : [] });
  if (!standalone) {
    const assets = path.join(result.bundleDir, 'assets');
    for (const file of movie.files) await writeFile(path.join(assets, file.name), file.bytes);
  }
  return { folder: result.bundleDir, notes: movie.report };
}

/** Publish the current project, including its runtime and media, in one HTML file. */
export async function exportProjectHtml(document, { readStoredAsset, name, externalResources, projectId }) {
  const outDir = await mkdtemp(path.join(tmpdir(), 'swoof-html-'));
  try {
    const { folder, notes } = await buildPreview(document, { readStoredAsset, outDir, standalone: true, title: name, externalResources, projectId });
    return { bytes: await readFile(path.join(folder, 'index.html')), notes };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

const STALE_MS = 24 * 60 * 60 * 1000;
const TOKEN = /^[0-9a-f]{32}$/;

// The URL identifies a published directory on disk. A restarted server can still serve
// a movie whose JavaScript is already running and whose sounds load later.
export function createPreviewStore(scope) {
  const namespace = createHash('sha256').update(path.resolve(scope)).digest('hex').slice(0, 24);
  const cache = path.join(tmpdir(), `swoof-movies-${namespace}`);
  let lastSweep = 0;

  async function sweep() {
    if (Date.now() - lastSweep < 60 * 60 * 1000) return;
    lastSweep = Date.now();
    for (const name of await readdir(cache)) {
      if (!TOKEN.test(name) && !name.startsWith('building-')) continue;
      const dir = path.join(cache, name);
      const info = await stat(dir).catch(() => null);
      if (info?.isDirectory() && Date.now() - info.mtimeMs > STALE_MS) await rm(dir, { recursive: true, force: true });
    }
  }

  return {
    async create(document, readStoredAsset, externalResources) {
      await mkdir(cache, { recursive: true, mode: 0o700 });
      await sweep();
      const outDir = await mkdtemp(path.join(cache, 'building-'));
      try {
        const { folder, notes } = await buildPreview(document, { readStoredAsset, outDir, externalResources });
        const token = randomBytes(16).toString('hex');
        await rename(folder, path.join(cache, token));
        return { token, notes };
      } catch (error) {
        if (error instanceof HttpError || error?.name === 'ScriptCompileError') throw error;
        throw new HttpError(422, 'preview_failed', `Preview could not be built: ${error.message}`);
      } finally {
        await rm(outDir, { recursive: true, force: true });
      }
    },
    async folder(token) {
      if (!TOKEN.test(token)) return null;
      const dir = path.join(cache, token);
      const now = new Date();
      try {
        await utimes(dir, now, now);
        return dir;
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
  };
}
