// SWF file framing: tag records and the file header. Compression is injected (`deflate`
// returning zlib data) so this module has no Node dependencies.
import { BitWriter } from './bit-writer.js';
import { TAG } from '../decoder/tag-types.js';

// Bitmap tags are always written with the long header, as Flash's own output does; some
// players read their size from it.
const LONG_FORM = new Set([TAG.DefineBits, TAG.DefineBitsJPEG2, TAG.DefineBitsJPEG3, TAG.DefineBitsLossless, TAG.DefineBitsLossless2]);

/** One tag record: header (short or long form) and body. */
export function encodeTag(code, body = new Uint8Array(0)) {
  const long = body.length >= 63 || LONG_FORM.has(code);
  const out = new Uint8Array((long ? 6 : 2) + body.length);
  const header = (code << 6) | (long ? 63 : body.length);
  out[0] = header & 0xff;
  out[1] = header >> 8;
  if (long) {
    out[2] = body.length & 0xff;
    out[3] = (body.length >> 8) & 0xff;
    out[4] = (body.length >> 16) & 0xff;
    out[5] = (body.length >>> 24) & 0xff;
  }
  out.set(body, long ? 6 : 2);
  return out;
}

export function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Write a SWF file. `frameSize` is a RECT in twips; `tags` are encoded tag records (an End tag
 * is added). With `deflate`, the file is compressed (CWS).
 */
export function writeSwf({ version, frameSize, frameRate, frameCount, tags, deflate = null }) {
  const head = new BitWriter();
  head.writeRect(frameSize);
  head.writeUI16(Math.round(frameRate * 256));
  head.writeUI16(frameCount);
  const body = concatBytes([head.toBytes(), ...tags, encodeTag(TAG.End)]);
  const fileLength = 8 + body.length;
  const payload = deflate ? deflate(body) : body;
  const out = new Uint8Array(8 + payload.length);
  out.set([deflate ? 0x43 : 0x46, 0x57, 0x53, version], 0);
  out.set([fileLength & 0xff, (fileLength >> 8) & 0xff, (fileLength >> 16) & 0xff, (fileLength >>> 24) & 0xff], 4);
  out.set(payload, 8);
  return out;
}
