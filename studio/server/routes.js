// /api route table for createStudioServer. Handlers adapt HTTP to the project store.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { badRequest, fileNameHeader, HttpError, readBuffer, readJson, sendJson, sendJsonBytes } from './http.js';
import { importSwfLibrary, openSwfProject } from './swf-routes.js';

function ifMatch(req) {
  const match = /^"?(\d+)"?$/.exec(req.headers['if-match'] ?? '');
  if (!match) throw new HttpError(428, 'precondition_required', 'Saving requires the revision you opened (If-Match)');
  return Number(match[1]);
}

export function createApiRoutes(store, { swfLimit = 100 * 1024 * 1024, decompressedLimit = 256 * 1024 * 1024, swfObjects = 50000, jsonLimit } = {}) {
  const swfOptions = { swfLimit, decompressedLimit, maxObjects: swfObjects };
  return {
    'GET /api/projects': async (req, res) => sendJson(res, 200, { projects: await store.list() }),

    'POST /api/projects': async (req, res) => {
      const body = await readJson(req, jsonLimit);
      const created = await store.create({ name: body?.name, document: body?.project });
      return sendJson(res, 201, created, { ETag: `"${created.revision}"` });
    },

    'GET /api/projects/:id': async (req, res, url, { id }) => {
      const project = await store.load(id, { manifestOnly: url.searchParams.get('view') === 'manifest' });
      return sendJson(res, 200, project, { ETag: `"${project.revision}"` });
    },

    'GET /api/projects/:id/parts/:hash': async (req, res, url, { id, hash }) => {
      const bytes = await store.part(id, hash);
      const headers = { ETag: `W/"${hash}"`, 'Cache-Control': 'private, max-age=31536000, immutable' };
      const validators = (req.headers['if-none-match'] ?? '').split(',').map(item => item.trim().replace(/^W\//, ''));
      if (validators.includes(`"${hash}"`) || validators.includes('*')) {
        res.writeHead(304, { ...headers, Vary: 'Accept-Encoding' });
        return res.end();
      }
      return sendJsonBytes(res, 200, bytes, headers);
    },

    'PUT /api/projects/:id': async (req, res, url, { id }) => {
      const revision = ifMatch(req);
      const saved = await store.save(id, revision, await readJson(req, jsonLimit));
      return sendJson(res, 200, saved, { ETag: `"${saved.revision}"` });
    },

    'DELETE /api/projects/:id': async (req, res, url, { id }) => {
      await store.remove(id);
      return sendJson(res, 200, { deleted: id });
    },

    'POST /api/projects/:id/journal': async (req, res, url, { id }) => {
      return sendJson(res, 200, await store.appendJournal(id, await readJson(req, jsonLimit)));
    },

    'DELETE /api/projects/:id/journal': async (req, res, url, { id }) => {
      await store.discardJournal(id);
      return sendJson(res, 200, { discarded: true });
    },

    'POST /api/projects/:id/assets': async (req, res, url, { id }) => {
      return sendJson(res, 201, await store.upload(id, req, fileNameHeader(req, 'media')));
    },

    'GET /api/projects/:id/assets/:hash': async (req, res, url, { id, hash }) => {
      const asset = await store.assetFile(id, hash);
      if (!asset) throw new HttpError(404, 'not_found', 'Media not found');
      const info = await stat(asset.file);
      res.writeHead(200, {
        'Content-Type': asset.type,
        'Content-Length': info.size,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
      });
      if (req.method === 'HEAD') return res.end();
      createReadStream(asset.file).pipe(res);
    },

    'POST /api/swf/open': async (req, res) => {
      const name = fileNameHeader(req, 'movie.swf');
      const bytes = await readBuffer(req, swfLimit);
      if (!bytes.length) throw badRequest(`${name} is empty`);
      return sendJson(res, 201, await openSwfProject(store, bytes, name, swfOptions));
    },

    'POST /api/projects/:id/swf': async (req, res, url, { id }) => {
      const name = fileNameHeader(req, 'movie.swf');
      const bytes = await readBuffer(req, swfLimit);
      if (!bytes.length) throw badRequest(`${name} is empty`);
      return sendJson(res, 200, await importSwfLibrary(store, id, bytes, name, swfOptions));
    },
  };
}
