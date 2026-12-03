// Content-addressed media storage: streamed uploads, byte-level type detection, and SVG checks.
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpError, readChunks } from './http.js';

export const MEDIA_TYPES = {
  'image/png': { kind: 'image', ext: 'png' },
  'image/jpeg': { kind: 'image', ext: 'jpg' },
  'image/gif': { kind: 'image', ext: 'gif' },
  'image/webp': { kind: 'image', ext: 'webp' },
  'image/avif': { kind: 'image', ext: 'avif' },
  'image/bmp': { kind: 'image', ext: 'bmp' },
  'image/svg+xml': { kind: 'image', ext: 'svg' },
  'audio/wav': { kind: 'audio', ext: 'wav' },
  'audio/mpeg': { kind: 'audio', ext: 'mp3' },
  'audio/ogg': { kind: 'audio', ext: 'ogg' },
  'audio/flac': { kind: 'audio', ext: 'flac' },
  'audio/mp4': { kind: 'audio', ext: 'm4a' },
  'audio/aac': { kind: 'audio', ext: 'aac' },
};

const ascii = (bytes, start, text) => [...text].every((char, i) => bytes[start + i] === char.charCodeAt(0));

/** Identify media from its leading bytes. The declared type and extension are never trusted. */
export function detectMediaType(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 'PNG\r\n\x1a\n')) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) return 'image/gif';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WAVE')) return 'audio/wav';
  if (ascii(bytes, 0, 'BM') && bytes.length > 26) return 'image/bmp';
  if (ascii(bytes, 4, 'ftyp')) {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (['M4A ', 'M4B ', 'mp42', 'isom', 'dash'].includes(brand)) return 'audio/mp4';
  }
  if (ascii(bytes, 0, 'OggS')) return 'audio/ogg';
  if (ascii(bytes, 0, 'fLaC')) return 'audio/flac';
  if (ascii(bytes, 0, 'ID3')) return 'audio/mpeg';
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return 'audio/aac';
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'audio/mpeg';
  const head = new TextDecoder().decode(bytes.subarray(0, 1024)).replace(/^﻿/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return 'image/svg+xml';
  return null;
}

/**
 * Reject SVG content that could run script or load external resources. Served assets are
 * also sandboxed, so this is a second line of defense rather than the only one.
 */
export function checkSvg(text, name) {
  const problems = [
    [/<script[\s>]/i, 'scripts'],
    [/<foreignObject[\s>]/i, 'embedded HTML'],
    [/<!ENTITY/i, 'XML entities'],
    [/\son[a-z]+\s*=/i, 'event handlers'],
    [/javascript:/i, 'script URLs'],
    [/(?:xlink:)?href\s*=\s*["'](?!#|data:image\/(?:png|jpeg|gif|webp);)/i, 'external references'],
    [/url\(\s*["']?(?!#|data:image\/(?:png|jpeg|gif|webp);)/i, 'external references'],
    [/@import/i, 'external stylesheets'],
  ];
  const found = problems.find(([pattern]) => pattern.test(text));
  if (found) throw new HttpError(415, 'unsafe_svg', `${name} contains ${found[1]}, which Studio does not allow in SVG images`);
}

export const assetUrl = (projectId, hash) => `/api/projects/${projectId}/assets/${hash}`;

/**
 * Stream an upload into `dir`, hashing as it arrives. Returns the stored asset entry
 * without an `id`; the editor assigns IDs.
 */
export async function storeUpload(dir, req, { name, limit }) {
  const temp = path.join(dir, `.upload-${randomBytes(8).toString('hex')}`);
  const hash = createHash('sha256');
  const out = createWriteStream(temp, { flags: 'wx' });
  const head = [];
  let headLength = 0, bytes = 0;
  try {
    for await (const chunk of readChunks(req, limit)) {
      hash.update(chunk);
      bytes += chunk.length;
      if (headLength < 4096) { head.push(chunk); headLength += chunk.length; }
      if (!out.write(chunk)) await new Promise(resolve => out.once('drain', resolve));
    }
    await new Promise((resolve, reject) => out.end(error => error ? reject(error) : resolve()));
    if (!bytes) throw new HttpError(400, 'empty_file', `${name} is empty`);
    const first = Buffer.concat(head);
    const type = detectMediaType(first);
    if (!type) throw new HttpError(415, 'unsupported_media', `${name} is not a supported image or audio file`);
    if (type === 'image/svg+xml') {
      checkSvg(await readFile(temp, 'utf8'), name);
    }
    const digest = hash.digest('hex');
    const { kind, ext } = MEDIA_TYPES[type];
    const file = `${digest}.${ext}`;
    await rename(temp, path.join(dir, file));
    return { name, kind, type, hash: digest, bytes, src: `assets/${file}` };
  } catch (error) {
    if (!out.closed) {
      const closed = new Promise(resolve => out.once('close', resolve));
      out.destroy();
      await closed;
    }
    await rm(temp, { force: true });
    throw error;
  }
}

/** Store a base64 data URL from a portable project after checking it like an upload. */
export async function storeDataUrl(dir, dataUrl, { name, limit }) {
  const match = /^data:[^;,]*;base64,([A-Za-z0-9+/]*=*)$/.exec(dataUrl ?? '');
  if (!match) throw new HttpError(422, 'invalid_project', `${name} is not embedded as base64 media`);
  const data = Buffer.from(match[1], 'base64');
  if (data.length > limit) throw new HttpError(413, 'too_large', `${name} is larger than the upload limit`);
  const type = detectMediaType(data);
  if (!type) throw new HttpError(415, 'unsupported_media', `${name} is not a supported image or audio file`);
  if (type === 'image/svg+xml') checkSvg(data.toString('utf8'), name);
  return storeBytes(dir, data, { name, type });
}

/** Store bytes produced on the server (for example, media extracted from a SWF). */
export async function storeBytes(dir, data, { name, type }) {
  const detected = detectMediaType(data);
  const mediaType = detected ?? type;
  const info = MEDIA_TYPES[mediaType];
  if (!info) throw new Error(`Unsupported extracted media type ${type}`);
  const digest = createHash('sha256').update(data).digest('hex');
  const file = `${digest}.${info.ext}`;
  const target = path.join(dir, file);
  const exists = await stat(target).then(() => true, () => false);
  if (!exists) {
    const temp = path.join(dir, `.upload-${randomBytes(8).toString('hex')}`);
    await writeFile(temp, data, { flag: 'wx' });
    await rename(temp, target);
  }
  return { name, kind: info.kind, type: mediaType, hash: digest, bytes: data.length, src: `assets/${file}` };
}

/** Find a stored asset file by hash. */
export async function findAsset(dir, hash) {
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const files = await readdir(dir).catch(() => []);
  const file = files.find(item => item.startsWith(hash + '.'));
  if (!file) return null;
  const ext = file.slice(hash.length + 1);
  const type = Object.entries(MEDIA_TYPES).find(([, info]) => info.ext === ext)?.[0] ?? 'application/octet-stream';
  return { file: path.join(dir, file), type };
}

/** Remove asset files that are not referenced and are older than `graceMs`. */
export async function collectAssets(dir, referenced, graceMs, now = Date.now()) {
  const files = await readdir(dir).catch(() => []);
  for (const file of files) {
    const hash = file.split('.')[0];
    if (referenced.has(hash)) continue;
    const full = path.join(dir, file);
    const info = await stat(full).catch(() => null);
    if (info && now - info.mtimeMs > graceMs) await rm(full, { force: true });
  }
}
