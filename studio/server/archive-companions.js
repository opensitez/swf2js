import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { precompileCompanionSwfs } from '../../swf2js/emitter/embedded-swf.js';

const installedArchive = fileURLToPath(new URL('../../archive/Swf/', import.meta.url));

// An uploaded file has no neighboring files. Match its original bytes to installed
// archive packages so the CLI and Studio can share their local companion movies.
export async function archivedCompanions(hash, diagnostics, archive = installedArchive) {
  if (!hash) return [];
  const entries = await readdir(archive).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const suffix = '.companions.json';
  for (const manifest of entries.filter(entry => entry.endsWith(suffix))) {
    const filename = manifest.slice(0, -suffix.length) + '.swf';
    if (!entries.includes(filename)) continue;
    const source = path.join(archive, filename);
    if (createHash('sha256').update(await readFile(source)).digest('hex') === hash) {
      return precompileCompanionSwfs(source, [], diagnostics);
    }
  }
  return [];
}
