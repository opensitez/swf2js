// Preview builds: the editor posts its current project (unsaved edits included); the server
// converts it with project-movie.js, transpiles its ActionScript, and emits a swf2js movie
// into a temporary folder that the editor shows in a frame.
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SymbolTable } from '../../swf2js/decoder/symbol-table.js';
import { transpileActionScript } from '../../swf2js/transpiler/actionscript.js';
import { emit } from '../../swf2js/emitter/bundle-emitter.js';
import { DiagnosticsCollector } from '../../swf2js/util/diagnostics.js';
import { parseProjectJson } from '../src/project-io.js';
import { badRequest, HttpError } from './http.js';
import { buildProjectMovie } from './project-movie.js';

const KEEP = 8;
const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' };

/** Convert and emit `document`. Returns the folder that holds index.html. */
export async function buildPreview(document, { readStoredAsset, outDir }) {
  let project;
  try {
    project = parseProjectJson(JSON.stringify(document));
  } catch (error) {
    throw badRequest(error.message);
  }
  const readAsset = async asset => {
    let bytes;
    if (typeof asset.data === 'string' && asset.data.startsWith('data:')) {
      bytes = Buffer.from(asset.data.slice(asset.data.indexOf(',') + 1), 'base64');
    } else if (asset.hash && readStoredAsset) {
      bytes = await readStoredAsset(asset.hash);
    }
    if (!bytes) return null;
    return { bytes, mimeType: asset.type, ext: EXTENSIONS[asset.type] ?? 'bin' };
  };
  const movie = await buildProjectMovie(project, { readAsset });
  const diagnostics = new DiagnosticsCollector();
  const actionScript = transpileActionScript(movie.tags, diagnostics, {
    sharedAvm1Runtime: true, sharedAvm2Runtime: true, swfVersion: movie.header.version,
  });
  const result = emit({
    header: movie.header, tags: movie.tags, symbolTable: new SymbolTable(), actionScript,
    displayList: movie.displayList, assetManifest: movie.assetManifest,
    embeddedSwfs: [], companionSwfs: [], backgroundColor: movie.backgroundColor,
  }, path.join(outDir, 'movie.swf'), outDir, diagnostics, { usedNames: new Set(), externalTimelineData: true });
  const assets = path.join(result.bundleDir, 'assets');
  await mkdir(assets, { recursive: true });
  for (const file of movie.files) await writeFile(path.join(assets, file.name), file.bytes);
  return { folder: result.bundleDir, notes: movie.report };
}

const STALE_MS = 60 * 60 * 1000;

/** Remove preview folders left by earlier server runs (older than an hour, so another running server keeps its own). */
async function sweepStalePreviews() {
  const root = tmpdir();
  const names = await readdir(root).catch(() => []);
  for (const name of names) {
    if (!name.startsWith('swoof-preview-')) continue;
    const folder = path.join(root, name);
    const info = await stat(folder).catch(() => null);
    if (info?.isDirectory() && Date.now() - info.mtimeMs > STALE_MS) await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

/** Keeps the last few preview builds and serves them by token. */
export function createPreviewStore() {
  sweepStalePreviews();
  const builds = new Map(); // token → folder
  return {
    async create(document, readStoredAsset) {
      const outDir = await mkdtemp(path.join(tmpdir(), 'swoof-preview-'));
      try {
        const { folder, notes } = await buildPreview(document, { readStoredAsset, outDir });
        const token = randomBytes(9).toString('hex');
        builds.set(token, { folder, root: outDir });
        while (builds.size > KEEP) {
          const [oldest, entry] = builds.entries().next().value;
          builds.delete(oldest);
          await rm(entry.root, { recursive: true, force: true });
        }
        return { token, notes };
      } catch (error) {
        await rm(outDir, { recursive: true, force: true });
        if (error instanceof HttpError) throw error;
        throw new HttpError(422, 'preview_failed', `Preview could not be built: ${error.message}`);
      }
    },
    folder(token) {
      return builds.get(token)?.folder ?? null;
    },
  };
}

