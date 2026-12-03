// HTTP helpers for the Studio API: typed errors, JSON bodies with limits, and JSON responses.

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
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(text);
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
  sendJson(res, error.status, { error: { code: error.code, message: error.message, ...error.extra } });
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

export async function readJson(req, limit = 32 * 1024 * 1024) {
  const text = (await readBuffer(req, limit)).toString('utf8');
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
