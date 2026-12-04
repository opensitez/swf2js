#!/usr/bin/env node
// Serves Swoof Studio over node:http: static editor files and the /api routes for
// project storage, media uploads, and SWF import.
import { externalResourcesMode } from '../swf2js/emitter/external-resources.js';
import { exportProjectSwf } from './server/swf-export.js';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HttpError, readJson, sendError, sendJson } from './server/http.js';
import { createProjectStore } from './server/projects.js';
import { createApiRoutes } from './server/routes.js';
import { createPreviewStore, exportProjectHtml } from './server/project-preview.js';
import { checkActionScript } from '../swf2js/compiler/index.js';
import { decompileAvm1, DecompileError } from '../swf2js/decompiler/avm1-decompiler.js';

export const studioRoot = path.dirname(fileURLToPath(import.meta.url));
// The runtime is shared with swf2js and lives at the repository root. Studio modules
// import it as ../swooflib/*.js, which resolves to /swooflib/ on this server.
export const swooflibRoot = path.resolve(studioRoot, '../swooflib');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

// Development, test, and server files that the editor never requests.
const HIDDEN = [/^tests\//, /\.test\.js$/, /^server\.js$/, /^server\//];

function send(res, status, body = '', headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}

async function serveStatic(root, pathname, req, res, extraHeaders = {}) {
  let relative;
  try {
    relative = decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    return send(res, 400, 'Bad request');
  }
  if (relative === '' || relative.endsWith('/')) relative += 'index.html';
  const file = path.resolve(root, relative);
  const inside = path.relative(root, file);
  if (inside.startsWith('..') || path.isAbsolute(inside) || relative.includes('\0')
      || HIDDEN.some(pattern => pattern.test(inside.split(path.sep).join('/')))) {
    return send(res, 404, 'Not found');
  }
  let info;
  try {
    info = await stat(file);
  } catch {
    return send(res, 404, 'Not found');
  }
  if (info.isDirectory()) {
    res.writeHead(301, { Location: `${pathname}/` });
    return res.end();
  }
  const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const headers = { ...extraHeaders, 'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
  let status = 200, range;
  if (type.startsWith('audio/')) {
    // Media elements probe and seek with single byte-range requests.
    headers['Accept-Ranges'] = 'bytes';
    const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (match && (match[1] || match[2])) {
      const start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]));
      const end = match[1] && match[2] ? Math.min(info.size - 1, Number(match[2])) : info.size - 1;
      if (start >= info.size || start > end) {
        return send(res, 416, '', { 'Content-Range': `bytes */${info.size}` });
      }
      range = { start, end };
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
      headers['Content-Length'] = end - start + 1;
    }
  }
  res.writeHead(status, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(file, range);
  res.once('close', () => stream.destroy());
  stream.on('error', error => res.destroy(error)).pipe(res);
}

/** Compile "METHOD /path/:param" keys into matchers. */
function compileRoutes(routes) {
  return Object.entries(routes).map(([key, handler]) => {
    const [method, pattern] = key.split(' ');
    const names = [];
    const source = pattern.split('/').map(segment => {
      if (!segment.startsWith(':')) return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      names.push(segment.slice(1));
      return '([^/]+)';
    }).join('/');
    return { method, regex: new RegExp(`^${source}$`), names, handler };
  });
}

function matchRoute(compiled, method, pathname) {
  let allowed = false;
  for (const route of compiled) {
    const match = route.regex.exec(pathname);
    if (!match) continue;
    if (route.method !== method && !(method === 'HEAD' && route.method === 'GET')) { allowed = true; continue; }
    let params;
    try {
      params = Object.fromEntries(route.names.map((name, i) => [name, decodeURIComponent(match[i + 1])]));
    } catch {
      return { error: 400 };
    }
    return { route, params };
  }
  return allowed ? { error: 405 } : null;
}

/**
 * Creates the Studio HTTP server without listening. Pass `projectsDir` to enable the
 * project API, or `routes` to add handlers keyed by "METHOD /path/:param".
 */
export function createStudioServer({ root = studioRoot, swooflibDir = swooflibRoot, projectsDir, routes = {}, limits = {} } = {}) {
  const base = path.resolve(root);
  const swooflib = path.resolve(swooflibDir);
  let store = null;
  if (projectsDir) {
    const resolved = path.resolve(projectsDir);
    const inside = path.relative(base, resolved);
    if (!inside || (!inside.startsWith('..') && !path.isAbsolute(inside))) {
      throw new Error('Keep the projects directory outside the Studio folder so it is never served as static files');
    }
    store = createProjectStore(resolved, limits);
  }
  const previews = createPreviewStore(projectsDir ?? base);
  async function readMovieRequest(req) {
    const body = await readJson(req, limits.jsonLimit);
    const projectId = typeof body?.projectId === 'string' ? body.projectId : null;
    const readStoredAsset = store && projectId ? async hash => {
      const asset = await store.assetFile(projectId, hash).catch(() => null);
      return asset ? readFile(asset.file) : null;
    } : null;
    const name = typeof body?.name === 'string' && body.name.trim() ? body.name.trim() : 'movie';
    let externalResources;
    try { externalResources = externalResourcesMode(body?.externalResources); }
    catch (error) { throw new HttpError(400, 'bad_request', error.message); }
    return { project: body?.project, readStoredAsset, name, externalResources, projectId };
  }
  // POST /api/preview builds the posted project (with `projectId` for stored media) on the
  // swf2js runtime; GET /api/preview/<token>/ serves the result.
  const previewRoutes = {
    'POST /api/preview': async (req, res) => {
      const { project, readStoredAsset, externalResources } = await readMovieRequest(req);
      const { token, notes } = await previews.create(project, readStoredAsset, externalResources);
      return sendJson(res, 201, { url: `/api/preview/${token}/`, notes });
    },
    // POST /api/script/check checks ActionScript while it is edited:
    // `{ code, swfVersion }` → `{ error: null | { message, line, column } }`.
    'POST /api/script/check': async (req, res) => {
      const body = await readJson(req, 4 * 1024 * 1024);
      if (typeof body?.code !== 'string') throw new HttpError(400, 'bad_request', 'code must be text');
      const swfVersion = Number.isInteger(body.swfVersion) ? body.swfVersion : 8;
      const scenes = Array.isArray(body.scenes) ? Object.fromEntries(body.scenes.map((name, index) => [String(name), index])) : null;
      return sendJson(res, 200, { error: checkActionScript(body.code, { swfVersion, scenes }) });
    },
    // POST /api/script/decompile shows an imported script as ActionScript:
    // `{ bytecode (base64), swfVersion }` → `{ code }`, or `{ code: null, reason }` for bytecode
    // that has no ActionScript form (it is then shown read-only).
    'POST /api/script/decompile': async (req, res) => {
      const body = await readJson(req, 16 * 1024 * 1024);
      if (typeof body?.bytecode !== 'string') throw new HttpError(400, 'bad_request', 'bytecode must be base64');
      const swfVersion = Number.isInteger(body.swfVersion) ? body.swfVersion : 8;
      let result;
      try {
        result = { code: decompileAvm1(new Uint8Array(Buffer.from(body.bytecode, 'base64')), { swfVersion }) };
      } catch (error) {
        if (!(error instanceof DecompileError)) throw error;
        result = { code: null, reason: error.reason ?? error.message };
      }
      return sendJson(res, 200, result);
    },
    'POST /api/export/html': async (req, res) => {
      const { project, readStoredAsset, name, externalResources, projectId } = await readMovieRequest(req);
      const { bytes, notes } = await exportProjectHtml(project, { readStoredAsset, name, externalResources, projectId });
      const filename = Buffer.from(name.slice(0, 128)).toString().replace(/[\\/:*?"<>|\x00-\x1f\x7f]+/g, '-') + '.html';
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8', 'Content-Length': bytes.length,
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(filename).replace(/'/g, '%27'),
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'X-Swoof-Notes': encodeURIComponent(JSON.stringify(notes)),
      });
      res.end(bytes);
    },
    // POST /api/export/swf exports the posted project (unsaved edits included) as a SWF file:
    // `{ name, swf (base64), version, report }`.
    'POST /api/export/swf': async (req, res) => {
      const { project, readStoredAsset, name } = await readMovieRequest(req);
      const { bytes, version, report } = await exportProjectSwf(project, { readStoredAsset, name });
      return sendJson(res, 200, { name: `${name.replace(/[\\/:*?"<>|]+/g, '-')}.swf`, version, swf: Buffer.from(bytes).toString('base64'), report });
    },
  };
  const compiled = compileRoutes({ ...(store ? createApiRoutes(store, limits) : {}), ...previewRoutes, ...routes });
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      // Opaque sandboxed movies can read packaged files. Editor API writes belong to the editor origin.
      if (url.pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(req.method) && req.headers.origin) {
        let originHost;
        try { originHost = new URL(req.headers.origin).host; } catch {}
        if (originHost !== req.headers.host) throw new HttpError(403, 'forbidden', 'Studio requires a same-origin request');
      }
      const found = matchRoute(compiled, req.method, url.pathname);
      if (found?.route) return await found.route.handler(req, res, url, found.params);
      const preview = /^\/api\/preview\/([0-9a-f]+)(\/.*)?$/.exec(url.pathname);
      if (preview && (req.method === 'GET' || req.method === 'HEAD')) {
        const folder = await previews.folder(preview[1]);
        if (!folder) return sendError(res, new HttpError(404, 'not_found', 'This preview has expired. Press Preview again'));
        if (!preview[2]) {
          res.writeHead(301, { Location: `${url.pathname}/` });
          return res.end();
        }
        return await serveStatic(folder, preview[2], req, res, {
          'Access-Control-Allow-Origin': 'null',
          'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-popups',
          'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), payment=(), usb=()',
        });
      }
      if (found?.error === 405) return sendError(res, new HttpError(405, 'method_not_allowed', 'Method not allowed'));
      if (url.pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: { code: 'not_found', message: 'Unknown API route' } });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
      }
      if (url.pathname === '/vendor/clipper.js') {
        const file = fileURLToPath(import.meta.resolve('clipper-lib'));
        return await serveStatic(path.dirname(file), path.basename(file), req, res);
      }
      if (url.pathname === '/swf2js/compiler/as2-parser.js') {
        const parser = fileURLToPath(new URL('../swf2js/compiler/as2-parser.js', import.meta.url));
        return await serveStatic(path.dirname(parser), path.basename(parser), req, res);
      }
      if (url.pathname.startsWith('/swooflib/')) {
        return await serveStatic(swooflib, url.pathname.slice('/swooflib'.length), req, res);
      }
      await serveStatic(base, url.pathname, req, res);
    } catch (error) {
      sendError(res, error);
    }
  });
  server.store = store;
  return server;
}

function parseArgs(argv) {
  const options = {
    port: Number(process.env.PORT) || 4810,
    host: process.env.HOST || '127.0.0.1',
    projects: process.env.SWOOF_PROJECTS || path.resolve('studio-projects'),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.split('=', 2);
    const value = () => inline ?? argv[++i];
    if (flag === '--port' || flag === '-p') options.port = Number(value());
    else if (flag === '--host') options.host = value();
    else if (flag === '--projects') options.projects = path.resolve(value());
    else if (flag === '--help' || flag === '-h') options.help = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new Error('Port must be an integer from 0 to 65535');
  }
  return options;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let options, server;
  try {
    options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.log('Usage: studio [--port 4810] [--host 127.0.0.1] [--projects ./studio-projects]');
      process.exit(0);
    }
    server = createStudioServer({ projectsDir: options.projects });
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${options.port} is already in use` : error.message);
    process.exit(1);
  });
  server.listen(options.port, options.host, () => {
    const { port } = server.address();
    const shown = options.host === '0.0.0.0' || options.host === '::' ? 'localhost' : options.host;
    console.log(`Swoof Studio running at http://${shown.includes(':') ? `[${shown}]` : shown}:${port}/`);
    console.log(`Projects are stored in ${options.projects}`);
    if (!LOOPBACK.has(options.host)) {
      console.warn('Warning: the Studio API has no authentication. Anyone who can reach this address can read and change projects.');
    }
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
}
