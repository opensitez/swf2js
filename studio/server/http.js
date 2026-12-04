// HTTP helpers for the Studio API: typed errors, JSON bodies with limits, and JSON responses.

import * as zlib from 'node:zlib';
import { promisify } from 'node:util';

const codecs = new Map([
  ...(zlib.zstdCompress ? [['zstd', { encode: promisify(zlib.zstdCompress), decode: promisify(zlib.zstdDecompress) }]] : []),
  ['br', { encode: promisify(zlib.brotliCompress), decode: promisify(zlib.brotliDecompress),
    options: { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } } }],
  ['gzip', { encode: promisify(zlib.gzip), decode: promisify(zlib.gunzip) }],
]);

function responseEncoding(header = '') {
  const weights = new Map();
  for (const item of header.toLowerCase().split(',')) {
    const [name, ...parameters] = item.trim().split(/\s*;\s*/);
    const q = parameters.find(parameter => parameter.startsWith('q='));
    const weight = q ? Number(q.slice(2)) : 1;
    if (name) weights.set(name, weight >= 0 && weight <= 1 ? weight : 0);
  }
  let best = null, bestWeight = 0;
  for (const name of codecs.keys()) {
    const weight = weights.get(name) ?? weights.get('*') ?? 0;
    if (weight > bestWeight) { best = name; bestWeight = weight; }
  }
  if ((weights.get('identity') ?? 0) > bestWeight) return 'identity';
  if (best) return best;
  return (weights.get('identity') ?? (weights.get('*') === 0 ? 0 : 1)) ? 'identity' : null;
}

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const badRequest = message => new HttpError(400, 'bad_request', message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);

export function sendJson(res, status, body, headers = {}) {
  return sendJsonBytes(res, status, Buffer.from(JSON.stringify(body)), headers);
}

export async function sendJsonBytes(res, status, bytes, headers = {}) {
  const encoding = responseEncoding(res.req.headers['accept-encoding']);
  if (!encoding) {
    res.writeHead(406, { Vary: 'Accept-Encoding', 'Cache-Control': 'no-store' });
    return res.end();
  }
  const codec = codecs.get(encoding);
  const payload = codec ? await codec.encode(bytes, codec.options ?? {}) : bytes;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Accept-Encoding',
    ...(codec ? { 'Content-Encoding': encoding } : {}),
    ...headers,
  });
  res.end(res.req.method === 'HEAD' ? undefined : payload);
}

export function sendError(res, error) {
  // A written script that does not compile stops Preview and export, naming the script.
  if (error?.name === 'ScriptCompileError') {
    error = new HttpError(422, 'script_error', error.message, { script: error.scriptId, line: error.line, column: error.column });
  }
  if (!(error instanceof HttpError)) {
    console.error(error);
    error = new HttpError(500, 'internal', 'Internal server error');
  }
  if (res.headersSent) return res.destroy();
  return sendJson(res, error.status, { error: { code: error.code, message: error.message, ...error.extra } });
}

/** Iterate request chunks, failing with 413 once more than `limit` bytes arrive. */
export async function* readChunks(req, limit) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw tooLarge(limit);
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw tooLarge(limit);
    yield chunk;
  }
}

export async function readBuffer(req, limit) {
  const chunks = [];
  for await (const chunk of readChunks(req, limit)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export async function readJson(req, limit = 256 * 1024 * 1024) {
  const encoding = (req.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  const codec = codecs.get(encoding);
  if (!codec && encoding !== 'identity') throw new HttpError(415, 'unsupported_encoding', 'Unsupported JSON content encoding');
  // Allow framing overhead for incompressible inputs at the decoded limit.
  let bytes = await readBuffer(req, codec ? limit + Math.ceil(limit / 100) + 1024 : limit);
  if (codec) {
    try {
      bytes = await codec.decode(bytes, { maxOutputLength: limit });
    } catch (error) {
      if (error.code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge(limit);
      throw badRequest('Invalid compressed JSON body');
    }
  }
  const text = bytes.toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest('Request body must be JSON');
  }
}

export function tooLarge(limit) {
  return new HttpError(413, 'too_large', `The file is larger than the ${formatBytes(limit)} limit`);
}

export function formatBytes(bytes) {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.round(bytes / 1024)} KB`;
}

/** Decode the URI-encoded file name header, keeping only the base name. */
export function fileNameHeader(req, fallback = 'file') {
  let name = req.headers['x-file-name'];
  if (typeof name !== 'string' || !name) return fallback;
  try { name = decodeURIComponent(name); } catch { return fallback; }
  name = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
  return name || fallback;
}
