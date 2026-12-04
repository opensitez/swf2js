// Project folders: project.json is the commit point; scenes and symbols are immutable,
// content-hashed part files; edits between saves go to an append-only journal.
import { createHash, randomBytes } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseProjectJson, PROJECT_FORMAT, PROJECT_VERSION } from '../src/project-io.js';
import { collectAssets, findAsset, storeBytes, storeDataUrl, storeUpload } from './assets.js';
import { HttpError, notFound } from './http.js';

export const MANIFEST_FORMAT = 'swoof-studio-project';
export const MANIFEST_VERSION = 2;
const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const PART_KINDS = ['scenes', 'symbols', 'scripts'];
const DAY = 24 * 60 * 60 * 1000;

const sha256 = text => createHash('sha256').update(text).digest('hex');

async function writeAtomic(file, data) {
  await mkdir(path.dirname(file), { recursive: true }); // Older projects lack newer part folders.
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, data, { flag: 'wx' });
  try {
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

function slugify(name) {
  const slug = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return slug || 'project';
}

function readName(name) {
  if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'invalid_name', 'Give the project a name');
  if (name.trim().length > 80) throw new HttpError(400, 'invalid_name', 'Project names can have up to 80 characters');
  return name.trim();
}

function invalid(message) {
  return new HttpError(422, 'invalid_project', message);
}

/** Validate a whole Studio document with the editor's own schema. */
export function validateDocument(document) {
  try {
    parseProjectJson(JSON.stringify(document));
  } catch (error) {
    throw invalid(error.message);
  }
}

export function createProjectStore(root, { assetLimit = 50 * 1024 * 1024, assetGraceMs = DAY } = {}) {
  const base = path.resolve(root);
  const locks = new Map();

  function dirOf(id) {
    if (typeof id !== 'string' || !PROJECT_ID.test(id)) throw notFound('Project not found');
    return path.join(base, id);
  }

  // Serialize every mutation of one project so revision checks and commits cannot interleave.
  function locked(id, task) {
    const previous = locks.get(id) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => {});
    locks.set(id, tail);
    tail.then(() => { if (locks.get(id) === tail) locks.delete(id); });
    return run;
  }

  async function readManifest(id) {
    let text;
    try {
      text = await readFile(path.join(dirOf(id), 'project.json'), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') throw notFound('Project not found');
      throw error;
    }
    const manifest = JSON.parse(text);
    if (manifest.format !== MANIFEST_FORMAT || manifest.version !== MANIFEST_VERSION) {
      throw new HttpError(500, 'unsupported_manifest', `Project ${id} uses an unsupported storage format`);
    }
    return manifest;
  }

  async function readPart(id, kind, entry) {
    if (!HASH.test(entry.hash)) throw new HttpError(500, 'corrupt_project', `Project ${id} lists an invalid part`);
    const text = await readFile(path.join(dirOf(id), kind, `${entry.hash}.json`), 'utf8');
    if (sha256(text) !== entry.hash) throw new HttpError(500, 'corrupt_project', `A ${kind.slice(0, -1)} file in ${id} is damaged`);
    return JSON.parse(text);
  }

  async function assemble(id, manifest) {
    const document = { format: PROJECT_FORMAT, version: PROJECT_VERSION, stage: manifest.stage, scenes: [] };
    const parts = {};
    for (const kind of PART_KINDS) {
      const entries = manifest[kind] ?? [];
      parts[kind] = Object.fromEntries(entries.map(entry => [entry.id, entry.hash]));
      const values = await Promise.all(entries.map(entry => readPart(id, kind, entry)));
      if (kind === 'scenes' || values.length) document[kind] = values;
    }
    if (manifest.assets?.length) document.assets = manifest.assets;
    return { document, parts };
  }

  async function readJournal(id) {
    const text = await readFile(path.join(dirOf(id), 'journal.ndjson'), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const entries = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { entries.push(JSON.parse(line)); } catch { break; } // A torn final write ends the journal.
    }
    return entries;
  }

  async function readReports(id) {
    return JSON.parse(await readFile(path.join(dirOf(id), 'reports.json'), 'utf8').catch(() => '[]'));
  }

  function summary(id, manifest, bytes = 0) {
    return { id, name: manifest.name, revision: manifest.revision, modified: manifest.modified, bytes };
  }

  /**
   * Write a new revision. `parts` lists every scene and symbol in order; each entry carries
   * either `data` (changed) or `hash` (unchanged, already stored).
   */
  async function commit(id, previous, { name, stage, assets = [], scenes, symbols = [], scripts = [] }) {
    const dir = dirOf(id);
    const known = new Map();
    for (const kind of PART_KINDS) for (const entry of previous?.[kind] ?? []) known.set(`${kind}:${entry.hash}`, entry);
    const writes = [];
    const next = {};
    const document = { format: PROJECT_FORMAT, version: PROJECT_VERSION, stage, scenes: [] };
    for (const [kind, list] of [['scenes', scenes], ['symbols', symbols], ['scripts', scripts]]) {
      if (!Array.isArray(list)) throw new HttpError(400, 'bad_request', `${kind} must be an array`);
      next[kind] = [];
      for (const part of list) {
        if (!part || typeof part.id !== 'string') throw new HttpError(400, 'bad_request', `Each ${kind.slice(0, -1)} needs an id`);
        let value, hash;
        if (part.data !== undefined) {
          const text = JSON.stringify(part.data);
          hash = sha256(text);
          value = part.data;
          writes.push({ file: path.join(dir, kind, `${hash}.json`), text });
        } else if (typeof part.hash === 'string' && known.has(`${kind}:${part.hash}`)) {
          hash = part.hash;
          value = await readPart(id, kind, { hash });
        } else {
          throw invalid(`The saved copy of ${kind.slice(0, -1)} ${part.id} is unknown. Reload the project`);
        }
        if (value?.id !== part.id) throw invalid(`Part ${part.id} does not match its content`);
        next[kind].push({ id: part.id, hash });
        if (kind === 'scenes' || list.length) document[kind] = document[kind] ?? [];
        document[kind].push(value);
      }
    }
    if (!Array.isArray(assets)) throw new HttpError(400, 'bad_request', 'assets must be an array');
    for (const asset of assets) {
      if (asset?.data !== undefined) throw invalid('Upload media to the server before saving');
      if (!asset || !HASH.test(asset.hash) || !await findAsset(path.join(dir, 'assets'), asset.hash)) {
        throw invalid(`The media file for ${asset?.name ?? 'an asset'} is missing on the server`);
      }
    }
    if (assets.length) document.assets = assets;
    validateDocument(document);

    for (const write of writes) {
      const exists = await stat(write.file).then(() => true, () => false);
      if (!exists) await writeAtomic(write.file, write.text);
    }
    const now = new Date().toISOString();
    const manifest = {
      format: MANIFEST_FORMAT, version: MANIFEST_VERSION, revision: (previous?.revision ?? 0) + 1,
      name, created: previous?.created ?? now, modified: now, stage,
      scenes: next.scenes, symbols: next.symbols, scripts: next.scripts, assets,
    };
    await writeAtomic(path.join(dir, 'project.json'), JSON.stringify(manifest, null, 2)); // Commit point.
    await writeFile(path.join(dir, 'journal.ndjson'), '');
    for (const kind of PART_KINDS) {
      const keep = new Set(next[kind].map(entry => `${entry.hash}.json`));
      for (const file of await readdir(path.join(dir, kind)).catch(() => [])) {
        if (!keep.has(file)) await rm(path.join(dir, kind, file), { force: true });
      }
    }
    await collectAssets(path.join(dir, 'assets'), new Set(assets.map(asset => asset.hash)), assetGraceMs);
    return { manifest, parts: Object.fromEntries(PART_KINDS.map(kind =>
      [kind, Object.fromEntries(next[kind].map(entry => [entry.id, entry.hash]))])) };
  }

  async function reserve(name) {
    await mkdir(base, { recursive: true });
    const slug = slugify(name);
    for (let n = 1; n < 1000; n++) {
      const id = n === 1 ? slug : `${slug}-${n}`;
      try {
        await mkdir(path.join(base, id));
        for (const folder of [...PART_KINDS, 'assets']) await mkdir(path.join(base, id, folder));
        return id;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    throw new HttpError(409, 'name_taken', 'Choose a different project name');
  }

  function splitDocument(document) {
    const parts = kind => (document[kind] ?? []).map(data => ({ id: data?.id, data }));
    return { stage: document.stage, assets: document.assets ?? [], scenes: parts('scenes'), symbols: parts('symbols'), scripts: parts('scripts') };
  }

  return {
    root: base,

    async list() {
      const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
      const projects = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || !PROJECT_ID.test(entry.name)) continue;
        try {
          const manifest = await readManifest(entry.name);
          projects.push(summary(entry.name, manifest));
        } catch {
          // Skip folders that are not committed Studio projects.
        }
      }
      return projects.sort((a, b) => String(b.modified).localeCompare(String(a.modified)));
    },

    /** Create a project. With a document, its media must already use server asset entries. */
    async create({ name, document, prepare }) {
      name = readName(name);
      if (!prepare && document) {
        if (typeof document !== 'object' || Array.isArray(document)) throw new HttpError(400, 'bad_request', 'project must be an object');
        // Portable documents embed media; store it as content-addressed files first.
        prepare = async (id, dir) => {
          const assets = [];
          for (const asset of Array.isArray(document.assets) ? document.assets : []) {
            if (asset?.data === undefined) throw invalid('New projects must embed their media');
            const stored = await storeDataUrl(dir, asset.data, { name: String(asset.name ?? 'media'), limit: assetLimit });
            assets.push({ id: asset.id, ...stored, name: asset.name, kind: stored.kind, ...(asset.linkage !== undefined ? { linkage: asset.linkage } : {}) });
          }
          return { ...document, assets };
        };
      }
      const id = await reserve(name);
      try {
        return await locked(id, async () => {
          const doc = prepare ? await prepare(id, path.join(base, id, 'assets')) : document;
          if (!doc) throw new HttpError(400, 'bad_request', 'Provide a project document');
          const { manifest, parts } = await commit(id, null, { name, ...splitDocument(doc) });
          return { ...summary(id, manifest), parts, assets: manifest.assets };
        });
      } catch (error) {
        await rm(path.join(base, id), { recursive: true, force: true });
        throw error;
      }
    },

    async part(id, hash) {
      if (!HASH.test(hash)) throw notFound('Project part not found');
      const dir = dirOf(id);
      for (const kind of PART_KINDS) {
        try {
          const bytes = await readFile(path.join(dir, kind, hash + '.json'));
          if (sha256(bytes) !== hash) throw new HttpError(500, 'corrupt_project', `A part in ${id} is damaged`);
          return bytes;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      throw notFound('Project part not found');
    },

    async load(id, { manifestOnly = false } = {}) {
      return locked(id, async () => {
        const manifest = await readManifest(id);
        const journal = (await readJournal(id)).filter(entry => entry.base === manifest.revision);
        const info = { ...summary(id, manifest), journal, reports: await readReports(id) };
        if (manifestOnly) {
          const { stage, assets, scenes, symbols = [], scripts = [] } = manifest;
          return { ...info, manifest: { format: PROJECT_FORMAT, version: PROJECT_VERSION, stage, assets, scenes, symbols, scripts } };
        }
        const { document, parts } = await assemble(id, manifest);
        return { ...info, project: document, parts };
      });
    },

    async save(id, revision, body) {
      return locked(id, async () => {
        const previous = await readManifest(id);
        if (revision !== previous.revision) {
          throw new HttpError(409, 'conflict', 'This project was saved elsewhere. Reload it before saving', { revision: previous.revision });
        }
        const name = body?.name === undefined ? previous.name : readName(body.name);
        const { manifest, parts } = await commit(id, previous, { ...body, name });
        return { ...summary(id, manifest), parts };
      });
    },

    async appendJournal(id, entry) {
      return locked(id, async () => {
        const manifest = await readManifest(id);
        if (!entry || !Number.isInteger(entry.base) || !Number.isInteger(entry.seq) || !Array.isArray(entry.ops)) {
          throw new HttpError(400, 'bad_request', 'Journal entries need base, seq, and ops');
        }
        const entries = (await readJournal(id)).filter(item => item.base === manifest.revision);
        const expected = (entries.at(-1)?.seq ?? 0) + 1;
        if (entry.base !== manifest.revision || entry.seq !== expected) {
          throw new HttpError(409, 'journal_conflict', 'The journal moved on. Reload the project', { revision: manifest.revision, seq: expected - 1 });
        }
        const line = JSON.stringify({ base: entry.base, seq: entry.seq, time: new Date().toISOString(), ops: entry.ops });
        await appendFile(path.join(dirOf(id), 'journal.ndjson'), line + '\n');
        return { seq: entry.seq };
      });
    },

    async discardJournal(id) {
      return locked(id, async () => {
        await readManifest(id);
        await writeFile(path.join(dirOf(id), 'journal.ndjson'), '');
      });
    },

    async remove(id) {
      return locked(id, async () => {
        await readManifest(id);
        await rm(dirOf(id), { recursive: true, force: true });
      });
    },

    async upload(id, req, name) {
      await readManifest(id);
      return storeUpload(path.join(dirOf(id), 'assets'), req, { name, limit: assetLimit });
    },

    async storeMedia(id, data, info) {
      return storeBytes(path.join(dirOf(id), 'assets'), data, info);
    },

    async assetFile(id, hash) {
      return findAsset(path.join(dirOf(id), 'assets'), hash);
    },

    async addReport(id, report) {
      return locked(id, async () => {
        const reports = await readReports(id);
        reports.push(report);
        await writeAtomic(path.join(dirOf(id), 'reports.json'), JSON.stringify(reports.slice(-20), null, 2));
      });
    },

    assetsDir(id) {
      return path.join(dirOf(id), 'assets');
    },

    /** The project's folder, or a 404 when there is no such project. */
    async folder(id) {
      const dir = dirOf(id);
      if (!await stat(path.join(dir, 'project.json')).then(() => true, () => false)) throw notFound('Project not found');
      return dir;
    },
  };
}
