/**
 * @fileoverview SWF_Parser — reads SWF binary bytes and produces a SwfDocument.
 * Handles FWS (uncompressed), CWS (zlib), and ZWS (LZMA) compression.
 */

import { BitReader } from './bit-reader.js';
import { decompressCWS, decompressZWS } from './decompressor.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

/** @import { SwfDocument, SwfHeader, RawTag } from '../model/swf-document.js' */

const SWF_MIN_VERSION = 1;
const SWF_MAX_VERSION = 45;
const TAG_END = 0;

/**
 * Parse a SWF binary and return a SwfDocument.
 * Never throws — errors are recorded in the returned diagnostics.
 *
 * @param {Uint8Array} bytes
 * @param {DiagnosticsCollector} [diagnostics]
 * @returns {Promise<{ doc: SwfDocument, diagnostics: DiagnosticsCollector }>}
 */
export async function parse(bytes, diagnostics) {
  const diag = diagnostics ?? new DiagnosticsCollector();

  if (bytes.length < 8) {
    diag.error('SWF file too short to contain a valid header', 'parse', { byteLength: bytes.length });
    return { doc: emptyDoc(), diagnostics: diag };
  }

  // --- Detect signature ---
  const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2]);

  if (sig !== 'FWS' && sig !== 'CWS' && sig !== 'ZWS') {
    diag.error(`Unknown SWF signature: ${JSON.stringify(sig)}`, 'parse', { sig });
    return { doc: emptyDoc(), diagnostics: diag };
  }

  const version = bytes[3];
  // fileLength is UI32 LE at bytes 4-7 (total uncompressed file length)
  const fileLength = bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24);

  if (version < SWF_MIN_VERSION || version > SWF_MAX_VERSION) {
    diag.warn(`SWF version ${version} is outside the expected range (${SWF_MIN_VERSION}–${SWF_MAX_VERSION})`, 'parse', { version });
  }

  // --- Decompress body ---
  let body; // Uint8Array of decompressed bytes starting at offset 8

  if (sig === 'FWS') {
    body = bytes.slice(8);
  } else if (sig === 'CWS') {
    try {
      body = decompressCWS(bytes);
    } catch (err) {
      diag.error(`zlib decompression failed: ${err.message}`, 'parse');
      return { doc: emptyDoc(), diagnostics: diag };
    }
  } else { // ZWS
    try {
      body = await decompressZWS(bytes, fileLength);
    } catch (err) {
      diag.error(`LZMA decompression failed: ${err.message}`, 'parse');
      return { doc: emptyDoc(), diagnostics: diag };
    }
  }

  // --- Parse header fields from decompressed body ---
  const reader = new BitReader(body);

  let frameSize;
  try {
    frameSize = reader.readRect();
    reader.align();
  } catch (err) {
    diag.error(`Failed to read frame size RECT: ${err.message}`, 'parse');
    return { doc: emptyDoc(), diagnostics: diag };
  }

  const frameRateRaw = reader.readUI16(); // 8.8 fixed-point
  const frameRate = frameRateRaw / 256;
  const frameCount = reader.readUI16();

  /** @type {SwfHeader} */
  const header = {
    signature: /** @type {"FWS"|"CWS"|"ZWS"} */ (sig),
    version,
    fileLength,
    frameSize,
    frameRate,
    frameCount,
  };

  // --- Parse tags ---
  /** @type {RawTag[]} */
  const tags = [];

  while (reader.bytePos < body.length) {
    const tagStart = reader.bytePos;

    let tagCodeAndLength;
    try {
      tagCodeAndLength = reader.readUI16();
    } catch (_) {
      break; // reached end of body
    }

    const code = (tagCodeAndLength >> 6) & 0x3FF;
    let length = tagCodeAndLength & 0x3F;

    // Long-form tag: sentinel length 0x3F means UI32 follows
    if (length === 0x3F) {
      try {
        length = reader.readUI32();
      } catch (err) {
        diag.warn(`Could not read long-form tag length at offset ${tagStart}`, 'parse', { offset: tagStart });
        break;
      }
    }

    // End tag
    if (code === TAG_END) break;

    // Boundary check
    const dataStart = reader.bytePos;
    const dataEnd = dataStart + length;

    if (dataEnd > body.length) {
      diag.warn(
        `Tag at offset ${tagStart} (code ${code}) length ${length} exceeds remaining bytes; skipping`,
        'parse',
        { offset: tagStart, code, length }
      );
      // Skip to end of available data
      reader.seek(body.length);
      break;
    }

    const data = body.slice(dataStart, dataEnd);
    tags.push({ code, length, data, offset: tagStart });
    reader.seek(dataEnd);
  }

  return {
    doc: { header, tags },
    diagnostics: diag,
  };
}

/** @returns {SwfDocument} */
function emptyDoc() {
  return {
    header: {
      signature: 'FWS',
      version: 0,
      fileLength: 0,
      frameSize: { xMin: 0, xMax: 0, yMin: 0, yMax: 0 },
      frameRate: 0,
      frameCount: 0,
    },
    tags: [],
  };
}
