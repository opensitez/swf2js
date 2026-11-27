/**
 * @fileoverview Decompressor — handles CWS (zlib) and ZWS (LZMA) SWF bodies.
 * Uses Node's built-in zlib for CWS; lzma-js (pure JS) for ZWS.
 */

import { inflateSync } from 'zlib';
import { createRequire } from 'module';

/**
 * Decompress a CWS (zlib) SWF body.
 * The first 8 bytes of the SWF are uncompressed header; only bytes 8+ are compressed.
 * @param {Uint8Array} fullBytes - the entire SWF file bytes
 * @returns {Uint8Array} decompressed body (bytes 8 onwards, uncompressed)
 */
export function decompressCWS(fullBytes) {
  const compressed = fullBytes.slice(8);
  const decompressed = inflateSync(Buffer.from(compressed));
  return new Uint8Array(decompressed);
}

/**
 * Decompress a ZWS (LZMA) SWF body.
 * @param {Uint8Array} fullBytes - the entire SWF file bytes
 * @param {number} fileLength - uncompressed file length from SWF header
 * @returns {Promise<Uint8Array>} decompressed body (bytes 8 onwards)
 */
export async function decompressZWS(fullBytes, fileLength) {
  // Dynamically load lzma-js via createRequire (it's a legacy CJS-style global script)
  let LZMA;
  try {
    const require = createRequire(import.meta.url);
    const lzmaModule = require('lzma-js/src/lzma.js');
    // lzma-js attaches to a global LZMA var — access it via the module's scope
    // The file uses a global LZMA object; we need to execute it in a scope that captures it
    LZMA = lzmaModule;
    if (!LZMA || typeof LZMA.decompressFile !== 'function') {
      // Fallback: execute the file and read the global
      const { readFileSync } = await import('fs');
      const src = readFileSync(require.resolve('lzma-js/src/lzma.js'), 'utf8');
      const fn = new Function('return (function(){ var LZMA = {}; ' + src.replace('var LZMA = LZMA || {};', '') + '; return LZMA; })()');
      LZMA = fn();
    }
  } catch (err) {
    throw new Error(
      'ZWS (LZMA) compressed SWF detected but lzma-js is not installed.\n' +
      'Run: npm install lzma-js\n' + err.message
    );
  }

  // ZWS layout after the 8-byte SWF header:
  //   4 bytes: compressed body length (UI32 LE)
  //   5 bytes: LZMA properties (1 byte props + 4 bytes dict size)
  //   rest:    raw LZMA compressed stream (no uncompressed-size field)
  //
  // lzma-js decodeHeader expects a 13-byte header:
  //   1 byte props + 4 bytes dict size + 8 bytes uncompressed size
  // We build that by appending the known uncompressed size (from SWF fileLength).

  const uncompressedSize = fileLength - 8; // SWF header is 8 bytes

  // Extract the 5-byte LZMA properties from bytes 12-16
  const lzmaProps = fullBytes.slice(12, 17);
  // Compressed stream starts at byte 17
  const compressedStream = fullBytes.slice(17);

  // Build the 13-byte lzma-js header
  const header = new Uint8Array(13);
  header.set(lzmaProps, 0); // 5 bytes: props + dict size
  // 8-byte uncompressed size, little-endian
  header[5]  = uncompressedSize & 0xFF;
  header[6]  = (uncompressedSize >> 8) & 0xFF;
  header[7]  = (uncompressedSize >> 16) & 0xFF;
  header[8]  = (uncompressedSize >> 24) & 0xFF;
  header[9]  = 0; header[10] = 0; header[11] = 0; header[12] = 0;

  // Concatenate header + compressed stream
  const lzmaData = new Uint8Array(header.length + compressedStream.length);
  lzmaData.set(header, 0);
  lzmaData.set(compressedStream, header.length);

  return new Promise((resolve, reject) => {
    try {
      const inStream = { data: Array.from(lzmaData), offset: 0, readByte() { return this.data[this.offset++]; } };
      const outStream = { data: [], writeByte(b) { this.data.push(b); } };
      LZMA.decompressFile(inStream, outStream);
      resolve(new Uint8Array(outStream.data));
    } catch (err) {
      reject(new Error('LZMA decompression failed: ' + err.message));
    }
  });
}
