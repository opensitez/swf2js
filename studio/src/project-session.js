// The open project's link to the Studio server: save state, part-level saves, the edit
// journal, media uploads, and SWF requests. DOM-free; index.js and projects-dialog.js drive it.
import { diffDocuments } from './json-patch.js';
import { setAssetResolver } from './media-assets.js';

const JOURNAL_INTERVAL = 2000;

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message ?? `The server responded with HTTP ${status}`);
    this.status = status;
    this.code = body?.error?.code;
    this.details = body?.error;
  }
}

async function request(method, url, { json, body, headers = {}, keepalive = false } = {}) {
  const init = { method, headers: { ...headers }, keepalive };
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers['Content-Type'] = 'application/json';
    // On pagehide the request must be dispatched before the document is suspended.
    if (!keepalive && typeof CompressionStream === 'function') {
      const compressed = new Blob([init.body]).stream().pipeThrough(new CompressionStream('gzip'));
      init.body = await new Response(compressed).blob();
      init.headers['Content-Encoding'] = 'gzip';
    }
  } else if (body !== undefined) {
    init.body = body;
  }
  let response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError(0, { error: { message: 'Studio could not reach its server' } });
  }
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* Non-JSON error page. */ }
  if (!response.ok) throw new ApiError(response.status, parsed);
  return parsed;
}

const projectUrl = id => `/api/projects/${encodeURIComponent(id)}`;

/** Fingerprint for unsaved-change detection. Embedded media contributes its size, not its bytes. */
export function documentSignature(document) {
  const assets = (document.assets ?? []).map(asset =>
    [asset.id, asset.name, asset.hash ?? `data:${asset.data?.length}`]);
  return JSON.stringify({ ...document, assets });
}

function readDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read media'));
    reader.readAsDataURL(blob);
  });
}

export function createProjectSession({ getDocument, liveAssets, onState = () => {}, report = () => {} }) {
  let id = null, name = 'Untitled', revision = 0;
  let savedTexts = new Map();   // "scenes:<id>" → JSON text of the saved part
  let savedHashes = new Map();  // "scenes:<id>" → server hash of that part
  let savedSignature = null;
  let journalDoc = null, journalSeq = 0, journalTimer = null, journalFailed = false, journalPending = null;
  let checkTimer = null, dirty = false, saving = false, checkedVersion;

  setAssetResolver(asset => `${projectUrl(id)}/assets/${asset.hash}`);

  function emit() {
    onState({ id, name, revision, dirty, saving, served: !!id, journalFailed });
  }

  // `stored` is the document as the server holds it; `baseline` is the same content as the
  // editor serializes it, which unsaved-change detection compares against.
  function remember(stored, parts, baseline = stored) {
    savedTexts = new Map();
    savedHashes = new Map();
    for (const kind of ['scenes', 'symbols', 'scripts']) {
      for (const part of stored[kind] ?? []) {
        savedTexts.set(`${kind}:${part.id}`, JSON.stringify(part));
        const hash = parts?.[kind]?.[part.id];
        if (hash) savedHashes.set(`${kind}:${part.id}`, hash);
      }
    }
    savedSignature = documentSignature(baseline);
  }

  function check() {
    clearTimeout(checkTimer);
    checkTimer = null;
    const document = getDocument();
    dirty = documentSignature(document) !== savedSignature;
    emit();
    if (id && !journalFailed && journalDoc && !journalTimer) {
      journalTimer = setTimeout(() => { journalTimer = null; flushJournal(); }, JOURNAL_INTERVAL);
    }
    return document;
  }

  async function flushJournal({ keepalive = false } = {}) {
    if (!id || journalFailed || !journalDoc) return;
    if (journalPending) return journalPending;
    const document = getDocument();
    const ops = diffDocuments(journalDoc, document);
    if (!ops.length) return;
    const entry = { base: revision, seq: journalSeq + 1, ops };
    const target = id;
    journalPending = request('POST', `${projectUrl(target)}/journal`, { json: entry, keepalive })
      .then(() => {
        if (target !== id || entry.base !== revision) return;
        journalSeq = entry.seq;
        journalDoc = document;
      })
      .catch(error => {
        if (target !== id) return;
        journalFailed = true;
        emit();
        report(error.status === 409
          ? 'Autosave stopped because this project changed elsewhere. Save as a new project to keep your work'
          : `Autosave failed: ${error.message}`, true);
      })
      .finally(() => { journalPending = null; });
    return journalPending;
  }

  /** Begin tracking a document that has not been saved to the server. */
  function detach(document) {
    id = null;
    name = 'Untitled';
    revision = 0;
    journalDoc = null;
    journalFailed = false;
    clearTimeout(journalTimer);
    journalTimer = null;
    remember(document, null);
    dirty = false;
    emit();
  }

  function attach(response, stored, { journal = [], baseline = stored, current = baseline } = {}) {
    id = response.id;
    name = response.name;
    revision = response.revision;
    setAssetResolver(asset => `${projectUrl(id)}/assets/${asset.hash}`);
    remember(stored, response.parts, baseline);
    journalFailed = false;
    journalSeq = journal.at(-1)?.seq ?? 0;
    journalDoc = current;
    clearTimeout(journalTimer);
    journalTimer = null;
    dirty = documentSignature(current) !== savedSignature;
    emit();
  }

  /** Upload embedded media so the document references server assets. Updates entries in place. */
  async function uploadEmbedded(assets) {
    for (const asset of assets) {
      if (asset.data === undefined) continue;
      const blob = await (await fetch(asset.data)).blob();
      const stored = await request('POST', `${projectUrl(id)}/assets`, {
        body: blob, headers: { 'X-File-Name': encodeURIComponent(asset.name) },
      });
      delete asset.data;
      Object.assign(asset, { type: stored.type, hash: stored.hash, bytes: stored.bytes, src: stored.src });
    }
  }

  async function inlineAssets(assets) {
    return Promise.all(assets.map(async asset => {
      const linkage = asset.linkage !== undefined ? { linkage: asset.linkage } : {};
      if (asset.data !== undefined) return { id: asset.id, name: asset.name, kind: asset.kind, data: asset.data, ...linkage };
      const response = await fetch(`${projectUrl(id)}/assets/${asset.hash}`);
      if (!response.ok) throw new Error(`Could not read ${asset.name} from the server`);
      return { id: asset.id, name: asset.name, kind: asset.kind, data: await readDataUrl(await response.blob()), ...linkage };
    }));
  }

  function partsBody(document) {
    const parts = kind => (document[kind] ?? []).map(part => {
      const key = `${kind}:${part.id}`;
      const hash = savedHashes.get(key);
      return hash && savedTexts.get(key) === JSON.stringify(part) ? { id: part.id, hash } : { id: part.id, data: part };
    });
    return { name, stage: document.stage, assets: document.assets ?? [], scenes: parts('scenes'), symbols: parts('symbols'), scripts: parts('scripts') };
  }

  async function openParts(projectId, retry = true) {
    const url = projectUrl(projectId);
    const response = await request('GET', url + '?view=manifest');
    if (response.project) return response; // Older servers send the assembled document.
    const { format, version, stage, assets } = response.manifest;
    const project = { format, version, stage, scenes: [] };
    if (assets?.length) project.assets = assets;
    const parts = {}, pending = [];
    for (const kind of ['scenes', 'symbols', 'scripts']) {
      const entries = response.manifest[kind] ?? [];
      parts[kind] = Object.fromEntries(entries.map(entry => [entry.id, entry.hash]));
      if (entries.length) project[kind] = new Array(entries.length);
      entries.forEach(({ id: partId, hash }, index) => {
        const key = `${kind}:${partId}`;
        if (id === projectId && savedHashes.get(key) === hash) {
          project[kind][index] = JSON.parse(savedTexts.get(key));
        } else {
          pending.push({ kind, hash, index });
        }
      });
    }
    let cursor = 0;
    async function worker() {
      while (cursor < pending.length) {
        const { kind, hash, index } = pending[cursor++];
        project[kind][index] = await request('GET', `${url}/parts/${hash}`);
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(8, pending.length) }, worker));
    } catch (error) {
      // A concurrent save can retire a part after its manifest was read.
      cursor = pending.length;
      if (retry && error.status === 404) return openParts(projectId, false);
      throw error;
    }
    return { ...response, project, parts };
  }

  return {
    get id() { return id; },
    get name() { return name; },
    get dirty() { return dirty; },
    get served() { return !!id; },
    get savedDocumentLength() { return savedSignature?.length ?? 0; },
    detach,
    check,

    /**
     * Debounced unsaved-change check, called after each render. With a document `version`
     * (the undo history's), renders that changed nothing skip the check: on a large project
     * it serializes megabytes, and running it after every click or hover stalls the page.
     */
    changed(version) {
      if (version !== undefined && version === checkedVersion) return;
      checkedVersion = version;
      if (!checkTimer) checkTimer = setTimeout(check, 250);
    },

    async list() {
      return (await request('GET', '/api/projects')).projects;
    },

    /** Fetch a project. The caller applies the document (and any recovered journal). */
    async fetch(projectId) {
      return openParts(projectId);
    },

    /** Point media URLs at `projectId` before decoding a project that is being opened. */
    useMediaFrom(projectId) {
      const previous = id;
      setAssetResolver(asset => `${projectUrl(projectId)}/assets/${asset.hash}`);
      return () => setAssetResolver(asset => `${projectUrl(previous)}/assets/${asset.hash}`);
    },

    /**
     * Adopt a fetched project after the editor applied it. `baseline` is the saved document as
     * the editor serializes it; `current` differs when journal edits were recovered.
     */
    opened(response, { baseline, current = baseline, journal = [] }) {
      attach(response, response.project, { journal, baseline, current });
    },

    async discardJournal(projectId) {
      await request('DELETE', `${projectUrl(projectId)}/journal`);
    },

    async save() {
      if (!id) throw new Error('Choose a name for the project first');
      if (saving) return;
      saving = true;
      emit();
      try {
        await flushJournal();
        let document = getDocument();
        if (document.assets?.some(asset => asset.data !== undefined)) {
          await uploadEmbedded(liveAssets());
          document = getDocument();
        }
        const saved = await request('PUT', projectUrl(id), {
          json: partsBody(document), headers: { 'If-Match': `"${revision}"` },
        });
        revision = saved.revision;
        name = saved.name;
        remember(document, saved.parts);
        journalSeq = 0;
        journalDoc = document;
        journalFailed = false;
        dirty = documentSignature(getDocument()) !== savedSignature;
        return saved;
      } finally {
        saving = false;
        emit();
      }
    },

    async saveAs(projectName) {
      if (saving) return;
      saving = true;
      emit();
      try {
        const document = getDocument();
        const assets = await inlineAssets(document.assets ?? []);
        const payload = { ...document };
        if (assets.length) payload.assets = assets;
        const created = await request('POST', '/api/projects', { json: { name: projectName, project: payload } });
        // Adopt the stored media entries so this session references the new project's files.
        const live = liveAssets();
        for (const stored of created.assets ?? []) {
          const asset = live.find(item => item.id === stored.id);
          if (!asset) continue;
          delete asset.data;
          Object.assign(asset, { type: stored.type, hash: stored.hash, bytes: stored.bytes, src: stored.src });
        }
        const current = getDocument();
        attach(created, current);
        return created;
      } finally {
        saving = false;
        emit();
      }
    },

    async remove(projectId) {
      await request('DELETE', projectUrl(projectId));
      if (projectId === id) detach(getDocument());
    },

    /** Upload a file into the open project. Returns null when the project is not on the server. */
    async upload(file, onProgress) {
      if (!id) return null;
      const url = `${projectUrl(id)}/assets`;
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', url);
        xhr.responseType = 'json';
        xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
        xhr.upload.onprogress = event => onProgress?.(event.loaded);
        xhr.onload = () => xhr.status >= 200 && xhr.status < 300
          ? resolve(xhr.response) : reject(new ApiError(xhr.status, xhr.response));
        xhr.onerror = xhr.onabort = () => reject(new ApiError(0, { error: { message: `Could not upload ${file.name}` } }));
        xhr.send(file);
      });
    },

    /** Export a self-contained document with embedded media. */
    async exportDocument() {
      const document = getDocument();
      if (document.assets?.length) document.assets = await inlineAssets(document.assets);
      return document;
    },

    async openSwf(file) {
      return request('POST', '/api/swf/open', { body: file, headers: { 'X-File-Name': encodeURIComponent(file.name) } });
    },

    async importSwf(file) {
      if (!id) throw new Error('Save the project before importing a SWF library into it');
      return request('POST', `${projectUrl(id)}/swf`, { body: file, headers: { 'X-File-Name': encodeURIComponent(file.name) } });
    },

    flush(options) {
      return flushJournal(options);
    },
  };
}
