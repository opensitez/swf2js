import { gzipSync } from 'node:zlib';

const PACK_THRESHOLD_BYTES = 8 * 1024 * 1024;

// A classic script can be loaded relative to index.html under file://. Only
// the already-read bytes go through the browser decompressor.
export function openPackedTimeline(payload) {
  function fail(error) {
    console.error('swoof: packed timeline', error);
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
    fail(new Error('This browser cannot decode packed SWF timelines. Regenerate this bundle with --plain-timeline.'));
    return;
  }

  Promise.resolve().then(function () {
    var raw = atob(payload);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    var gzip = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(gzip).text();
  }).then(function (json) {
    globalThis.__swoofTimelineData = JSON.parse(json);
    var script = document.createElement('script');
    script.src = 'bundle.js';
    script.onerror = function () { fail(new Error('Unable to load bundle.js after decoding the SWF timeline.')); };
    document.head.appendChild(script);
  }).catch(fail);
}

export function encodeTimelineDataScript(data, mode = 'plain') {
  const json = `{
  "frames": ${data.frames},
  "characters": ${data.characters},
  "frameCount": ${data.frameCount},
  "scenes": ${data.scenes}
}`;
  const raw = `globalThis.__swoofTimelineData = ${json};\n`;
  if (mode === 'plain' || (mode === 'auto' && Buffer.byteLength(raw) < PACK_THRESHOLD_BYTES)) {
    return { source: raw, packed: false };
  }

  const payload = gzipSync(json).toString('base64');
  const source = `globalThis.__swoof_swflib.openPackedTimeline(${JSON.stringify(payload)});\n`;
  if (mode === 'auto' && Buffer.byteLength(source) >= Buffer.byteLength(raw)) {
    return { source: raw, packed: false };
  }
  return { source, packed: true };
}
