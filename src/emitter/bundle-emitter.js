/**
 * @fileoverview Bundle_Emitter — writes index.html + bundle.js + asset files
 * for a transpiled SWF.
 */

import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { basename, join } from 'path';
import { encodeBitmap, encodeSound } from './asset-encoder.js';

/** @import { DiagnosticsCollector } from '../util/diagnostics.js' */
/** @import { SymbolTable } from '../decoder/symbol-table.js' */

/**
 * @typedef {Object} EmitInput
 * @property {import('../model/swf-document.js').SwfHeader} header
 * @property {object[]} tags - decoded tags
 * @property {SymbolTable} symbolTable
 * @property {{ fullJs: string, jsFragments: string[], avm1Scripts: object[], avm2Blocks: object[] }} actionScript
 * @property {string|null} [backgroundColor] - CSS hex, e.g. "#000000"
 */

/**
 * Resolve a unique output folder for `<name>.swf` under `outputDir`.
 * Re-runs overwrite the same folder. Within one CLI invocation, duplicate
 * basenames become name_2, name_3, … (pass `usedNames` to track them).
 *
 * @param {string} swfPath
 * @param {string} outputDir
 * @param {Set<string>} [usedNames]
 * @returns {string} path to the bundle folder
 */
export function resolveBundleDir(swfPath, outputDir, usedNames) {
  const base = basename(swfPath).replace(/\.swf$/i, '') || 'bundle';
  let name = base;
  if (usedNames) {
    if (usedNames.has(name)) {
      let n = 2;
      while (usedNames.has(`${base}_${n}`)) n++;
      name = `${base}_${n}`;
    }
    usedNames.add(name);
  }
  return join(outputDir, name);
}

/**
 * Collect SetBackgroundColor as a CSS hex string.
 * @param {object[]} tags
 * @returns {string|null}
 */
export function backgroundFromTags(tags) {
  const bg = tags.find(t => t.type === 'SetBackgroundColor');
  if (!bg || !bg.color) return null;
  const { r, g, b } = bg.color;
  return `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Emit a runnable bundle folder.
 *
 * @param {EmitInput} input
 * @param {string} swfPath
 * @param {string} outputDir - parent directory (bundle goes in a basename subfolder)
 * @param {DiagnosticsCollector} diagnostics
 * @param {{ usedNames?: Set<string> }} [opts]
 * @returns {{ bundleDir: string, assetCount: number, htmlPath: string, jsPath: string }}
 */
export function emit(input, swfPath, outputDir, diagnostics, opts = {}) {
  const { header, tags, symbolTable, actionScript } = input;
  const backgroundColor = input.backgroundColor ?? backgroundFromTags(tags) ?? '#000000';

  const bundleDir = resolveBundleDir(swfPath, outputDir, opts.usedNames);
  // Fresh assets folder each emit so deleted characters do not linger
  rmSync(join(bundleDir, 'assets'), { recursive: true, force: true });
  const assetsDir = join(bundleDir, 'assets');
  mkdirSync(assetsDir, { recursive: true });

  const jpegTablesTag = tags.find(t => t.type === 'JPEGTables');
  const jpegTables = jpegTablesTag ? jpegTablesTag.data : null;

  /** @type {Array<{ id: number, type: string, mimeType: string, path: string, width?: number, height?: number }>} */
  const assetManifest = [];

  for (const id of symbolTable.ids()) {
    const char = symbolTable.get(id);
    if (!char) continue;

    try {
      if (char.type === 'Bitmap') {
        const encoded = encodeBitmap(char, jpegTables);
        const fileName = `bitmap_${id}.${encoded.ext}`;
        const relPath = `assets/${fileName}`;
        writeFileSync(join(assetsDir, fileName), encoded.data);
        assetManifest.push({
          id,
          type: 'bitmap',
          mimeType: encoded.mimeType,
          path: relPath,
          width: char.width,
          height: char.height,
        });
      } else if (char.type === 'Sound') {
        const encoded = encodeSound(char);
        if (encoded.warning) {
          diagnostics.warn(encoded.warning, 'emit', { characterId: id, codecId: char.codecId });
        }
        const fileName = `sound_${id}.${encoded.ext}`;
        const relPath = `assets/${fileName}`;
        writeFileSync(join(assetsDir, fileName), encoded.data);
        assetManifest.push({
          id,
          type: 'audio',
          mimeType: encoded.mimeType,
          path: relPath,
        });
      }
    } catch (err) {
      diagnostics.error(
        `Failed to encode asset character ${id}: ${err.message}`,
        'emit',
        { characterId: id, type: char.type }
      );
      assetManifest.push({
        id,
        type: char.type === 'Sound' ? 'audio' : 'bitmap',
        mimeType: 'application/octet-stream',
        path: '',
      });
    }
  }

  const stageW = Math.max(1, Math.round((header.frameSize.xMax - header.frameSize.xMin) / 20));
  const stageH = Math.max(1, Math.round((header.frameSize.yMax - header.frameSize.yMin) / 20));
  const frameRate = header.frameRate || 24;
  const frameCount = header.frameCount || 1;

  const title = basename(swfPath).replace(/\.swf$/i, '');
  const html = buildHtml({ title, stageW, stageH, backgroundColor });
  const bundleJs = buildBundleJs({
    stageW,
    stageH,
    frameRate,
    frameCount,
    backgroundColor,
    assetManifest,
    actionScriptJs: actionScript.fullJs || '',
  });

  const htmlPath = join(bundleDir, 'index.html');
  const jsPath = join(bundleDir, 'bundle.js');
  writeFileSync(htmlPath, html, 'utf8');
  writeFileSync(jsPath, bundleJs, 'utf8');

  return {
    bundleDir,
    assetCount: assetManifest.filter(a => a.path).length,
    htmlPath,
    jsPath,
  };
}

/**
 * @param {{ title: string, stageW: number, stageH: number, backgroundColor: string }} opts
 * @returns {string}
 */
function buildHtml(opts) {
  const { title, stageW, stageH, backgroundColor } = opts;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%; height: 100%;
      background: #111;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    #stage {
      background: ${backgroundColor};
      aspect-ratio: ${stageW} / ${stageH};
      width: min(100vw, ${stageW}px, calc(100vh * ${stageW} / ${stageH}));
      height: auto;
      max-height: 100vh;
    }
  </style>
</head>
<body>
  <canvas id="stage" width="${stageW}" height="${stageH}" aria-label="${escapeHtml(title)}"></canvas>
  <script src="bundle.js"></script>
</body>
</html>
`;
}

/**
 * @param {object} opts
 * @returns {string}
 */
function buildBundleJs(opts) {
  const {
    stageW,
    stageH,
    frameRate,
    frameCount,
    backgroundColor,
    assetManifest,
    actionScriptJs,
  } = opts;

  const manifestLiteral = JSON.stringify(assetManifest, null, 2);
  const asBlock = actionScriptJs && actionScriptJs.trim()
    ? actionScriptJs
    : '  /* no ActionScript in this SWF */';

  // Concatenate AS separately so template literals / ${} inside transpiled JS cannot break emission.
  const preamble = `/* swoof generated bundle — shapes/timeline are stubs; assets + scripts are real */
(function () {
  "use strict";

  var STAGE_WIDTH = ${stageW};
  var STAGE_HEIGHT = ${stageH};
  var FRAME_RATE = ${JSON.stringify(frameRate)};
  var FRAME_COUNT = ${frameCount};
  var BACKGROUND = ${JSON.stringify(backgroundColor)};

  var ASSETS = ${manifestLiteral};

  var loaded = Object.create(null);

  var canvas = document.getElementById("stage");
  var ctx = canvas ? canvas.getContext("2d") : null;

  function loadAssets() {
    var promises = ASSETS.map(function (asset) {
      if (!asset.path) {
        loaded[asset.id] = null;
        return Promise.resolve();
      }
      if (asset.type === "bitmap") {
        return new Promise(function (resolve) {
          var img = new Image();
          img.onload = function () { loaded[asset.id] = img; resolve(); };
          img.onerror = function () { loaded[asset.id] = null; resolve(); };
          img.src = asset.path;
        });
      }
      if (asset.type === "audio") {
        return new Promise(function (resolve) {
          var audio = new Audio();
          audio.preload = "auto";
          var done = false;
          function finish() {
            if (done) return;
            done = true;
            loaded[asset.id] = audio;
            resolve();
          }
          audio.oncanplaythrough = finish;
          audio.onloadeddata = finish;
          audio.onerror = function () { loaded[asset.id] = null; resolve(); };
          audio.src = asset.path;
        });
      }
      return Promise.resolve();
    });
    return Promise.all(promises);
  }

  // Minimal display-list / timeline stub — real PlaceObject wiring comes later
  var timeline = {
    frame: 0,
    playing: false,
    _timer: null,
    play: function () {
      var self = this;
      if (self.playing) return;
      self.playing = true;
      var interval = Math.max(1, Math.round(1000 / FRAME_RATE));
      self._timer = setInterval(function () {
        self.tick();
      }, interval);
      self.tick();
    },
    stop: function () {
      this.playing = false;
      if (this._timer) clearInterval(this._timer);
      this._timer = null;
    },
    tick: function () {
      this.frame = (this.frame + 1) % Math.max(1, FRAME_COUNT);
      try {
        if (typeof _enterFrameAll === "function") _enterFrameAll();
      } catch (err) {
        if (typeof console !== "undefined") console.warn("swoof: enterFrame tick", err && err.message ? err.message : err);
      }
      try {
        this.render();
      } catch (err) {
        if (typeof console !== "undefined") console.warn("swoof: render", err && err.message ? err.message : err);
      }
    },
    render: function () {
      if (!ctx) return;
      ctx.fillStyle = BACKGROUND;
      ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);

      // Placeholder: draw loaded bitmaps in a simple grid so assets are visible
      var x = 0, y = 0, rowH = 0;
      var pad = 4;
      for (var i = 0; i < ASSETS.length; i++) {
        var a = ASSETS[i];
        if (a.type !== "bitmap") continue;
        var img = loaded[a.id];
        if (!img) continue;
        var w = Math.min(img.naturalWidth || img.width || 64, STAGE_WIDTH);
        var h = Math.min(img.naturalHeight || img.height || 64, STAGE_HEIGHT);
        var scale = Math.min(1, 128 / Math.max(w, h));
        var dw = Math.max(1, Math.round(w * scale));
        var dh = Math.max(1, Math.round(h * scale));
        if (x + dw + pad > STAGE_WIDTH) {
          x = 0;
          y += rowH + pad;
          rowH = 0;
        }
        if (y + dh > STAGE_HEIGHT) break;
        ctx.drawImage(img, x, y, dw, dh);
        x += dw + pad;
        rowH = Math.max(rowH, dh);
      }
    }
  };

  // Movie-clip root — AVM1_RUNTIME_STUB reuses this via __swoof_root
  var root = {
    name: "root",
    x: 0, y: 0, scaleX: 100, scaleY: 100,
    width: STAGE_WIDTH, height: STAGE_HEIGHT,
    alpha: 100, visible: true, rotation: 0,
    currentFrame: 1, totalFrames: FRAME_COUNT,
    parent: null,
    gotoAndPlay: function () { timeline.play(); },
    gotoAndStop: function () { timeline.stop(); },
    play: function () { timeline.play(); },
    stop: function () { timeline.stop(); },
  };
  var __swoof_root = root;

  window.__swoof = {
    stageWidth: STAGE_WIDTH,
    stageHeight: STAGE_HEIGHT,
    frameRate: FRAME_RATE,
    frameCount: FRAME_COUNT,
    background: BACKGROUND,
    assets: ASSETS,
    loaded: loaded,
    timeline: timeline,
    root: root,
  };

  // --- transpiled ActionScript ---
`;

  const postamble = `
  // --- boot ---
  window.addEventListener("load", function () {
    loadAssets().then(function () {
      timeline.play();
    });
  });
})();
`;

  return preamble + asBlock + postamble;
}

/**
 * @param {string} s
 * @returns {string}
 */
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
