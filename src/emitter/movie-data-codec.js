import { deflateRawSync, gzipSync } from 'node:zlib';

// Auto mode packs data from this size when packing saves at least a quarter of it.
const PACK_THRESHOLD_BYTES = 512 * 1024;
const PACK_MIN_SAVING = 0.25;

// movie-data.js holds everything about a movie except code: the stage settings, asset
// list, symbol classes, and the timeline (frames, characters, scenes, shape geometry).
// bundle.js holds only transpiled code and mounts the movie from this data.
//
// A classic script can be loaded relative to index.html under file://. Only
// the already-read bytes go through the browser decompressor.
// `geometry` holds deflated shape geometry pieces (see swooflib/path-stream.js); they are
// decompressed here so the runtime receives raw bytes.
export function openPackedMovieData(payload, geometry) {
  function fail(error) {
    console.error('swoof: packed movie data', error);
    function showError() {
      var message = document.createElement('p');
      message.setAttribute('role', 'alert');
      message.textContent = error.message;
      document.body.appendChild(message);
    }
    if (document.body) showError();
    else document.addEventListener('DOMContentLoaded', showError, { once: true });
  }

  if (typeof DecompressionStream !== 'function') {
    fail(new Error('This browser cannot decode packed movie data. Regenerate this bundle with --plain-timeline.'));
    return;
  }

  function bytesOf(base64) {
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(base64);
    var raw = atob(base64);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }
  function inflate(base64, format) {
    return new Response(new Blob([bytesOf(base64)]).stream().pipeThrough(new DecompressionStream(format)));
  }

  Promise.all([
    inflate(payload, 'gzip').text(),
    Promise.all((geometry || []).map(function (piece) {
      return inflate(piece, 'deflate-raw').arrayBuffer().then(function (buffer) { return new Uint8Array(buffer); });
    })),
  ]).then(function (results) {
    var data = JSON.parse(results[0]);
    if (results[1].length) data.timelineData.geometry = results[1];
    globalThis.__swoofMovieData = data;
    var script = document.createElement('script');
    script.src = 'bundle.js';
    script.onerror = function () { fail(new Error('Unable to load bundle.js after decoding the movie data.')); };
    document.head.appendChild(script);
  }).catch(fail);
}

/**
 * @param {object} movie - descriptor: stage settings, assets, symbol classes, exports
 * @param {object} data - serialized timeline (see serializeTimelineData)
 * @param {'plain'|'auto'|'packed'} mode
 */
export function encodeMovieDataScript(movie, data, mode = 'plain') {
  const descriptor = JSON.stringify(movie, null, 2).slice(0, -2);
  const timeline = `
  "timelineData": {
  "frames": ${data.frames},
  "characters": ${data.characters},
  "frameCount": ${data.frameCount},
  "scenes": ${data.scenes}`;
  // Plain data carries geometry as uncompressed base64 pieces.
  const raw = `globalThis.__swoofMovieData = ${descriptor},${timeline}${data.geometry ? `,
  "geometry": ${data.geometry}` : ''}
  }
};\n`;
  if (mode === 'plain' || (mode === 'auto' && Buffer.byteLength(raw) < PACK_THRESHOLD_BYTES)) {
    return { source: raw, packed: false };
  }

  // Packed data deflates each geometry piece on its own, which compresses far better
  // than gzipping base64 text, and keeps every string under the piece size.
  const payload = gzipSync(`${descriptor},${timeline}\n}\n}`).toString('base64');
  const geometry = (data.geometryPieces || []).map(piece => deflateRawSync(piece).toString('base64'));
  const source = `globalThis.__swoof_swflib.openPackedMovieData(${JSON.stringify(payload)}${geometry.length ? `, [\n${geometry.map(piece => JSON.stringify(piece)).join(',\n')}\n]` : ''});\n`;
  if (mode === 'auto' && Buffer.byteLength(source) > Buffer.byteLength(raw) * (1 - PACK_MIN_SAVING)) {
    return { source: raw, packed: false };
  }
  return { source, packed: true };
}
