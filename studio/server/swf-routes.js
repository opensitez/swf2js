// SWF open (new project) and library import (into an existing project).
import { packImportedTimelines } from '../src/imported-paths.js';
import { HttpError } from './http.js';
import { storeBytes } from './assets.js';
import { convertSwf, SwfImportError } from './swf-import.js';

const baseName = name => name.replace(/\.swf$/i, '').trim() || 'Imported movie';

async function convert(bytes, options) {
  try {
    return await convertSwf(bytes, options);
  } catch (error) {
    if (error instanceof SwfImportError) throw new HttpError(error.status, error.status === 413 ? 'too_complex' : 'invalid_swf', error.message);
    throw error;
  }
}

export async function openSwfProject(store, bytes, name, { decompressedLimit, maxObjects }) {
  let report;
  const created = await store.create({
    name: baseName(name).slice(0, 80),
    async prepare(id, dir) {
      const result = await convert(bytes, {
        name, decompressedLimit, maxObjects, storeMedia: (data, info) => storeBytes(dir, data, info),
      });
      report = result.report;
      packImportedTimelines([...result.project.scenes, ...(result.project.symbols ?? [])]);
      return result.project;
    },
  });
  await store.addReport(created.id, report);
  return { id: created.id, name: created.name, revision: created.revision, report };
}

export async function importSwfLibrary(store, id, bytes, name, { decompressedLimit, maxObjects }) {
  const result = await convert(bytes, {
    name, decompressedLimit, maxObjects, mode: 'library', storeMedia: (data, info) => store.storeMedia(id, data, info),
  });
  await store.addReport(id, result.report);
  packImportedTimelines(result.symbols);
  return { symbols: result.symbols, assets: result.assets, scripts: result.scripts, report: result.report };
}
