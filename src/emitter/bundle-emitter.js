/**
 * @fileoverview Bundle_Emitter — writes index.html + bundle.js + asset files
 * for a transpiled SWF.
 */

import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { basename, join } from 'path';
import { encodeBitmap, encodeSound } from './asset-encoder.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { buildDisplayList, buildSymbolClasses, buildExportAssets } from '../transpiler/timeline/display-list.js';
import { generateTimelineEngine } from '../transpiler/timeline/timeline-codegen.js';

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

  const displayList = buildDisplayList(tags, symbolTable, diagnostics);
  const symbolClasses = buildSymbolClasses(tags);
  const exportAssets = buildExportAssets(tags);
  const timelineJs = generateTimelineEngine(displayList, {
    frameRate,
    frameCount,
    stageW,
    stageH,
    backgroundColor,
  });

  const title = basename(swfPath).replace(/\.swf$/i, '');
  const needsSwflib = actionScript.needsSwflib !== false; // default on; shared player API
  const html = buildHtml({ title, stageW, stageH, backgroundColor, includeSwflib: needsSwflib });
  const bundleJs = buildBundleJs({
    stageW,
    stageH,
    frameRate,
    frameCount,
    backgroundColor,
    assetManifest,
    actionScriptJs: actionScript.fullJs || '',
    timelineJs,
    symbolClasses,
    exportAssets,
  });

  const htmlPath = join(bundleDir, 'index.html');
  const jsPath = join(bundleDir, 'bundle.js');
  const swflibPath = join(bundleDir, 'swflib.js');
  writeFileSync(htmlPath, html, 'utf8');
  writeFileSync(jsPath, bundleJs, 'utf8');
  writeFileSync(swflibPath, `${SWFLIB_SOURCE}\n`, 'utf8');

  return {
    bundleDir,
    assetCount: assetManifest.filter(a => a.path).length,
    htmlPath,
    jsPath,
    swflibPath,
  };
}

/**
 * @param {{ title: string, stageW: number, stageH: number, backgroundColor: string, includeSwflib?: boolean }} opts
 * @returns {string}
 */
function buildHtml(opts) {
  const { title, stageW, stageH, backgroundColor, includeSwflib = true } = opts;
  const scripts = includeSwflib
    ? `  <script src="swflib.js"></script>\n  <script src="bundle.js"></script>`
    : `  <script src="bundle.js"></script>`;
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
    #stage-wrap {
      position: relative;
      aspect-ratio: ${stageW} / ${stageH};
      width: min(100vw, ${stageW}px, calc(100vh * ${stageW} / ${stageH}));
      height: auto;
      max-height: 100vh;
      background: ${backgroundColor};
    }
    #stage {
      display: block;
      width: 100%;
      height: 100%;
    }
    /* HTML overlay in stage-pixel space, scaled to match the canvas CSS box */
    #stage-hud {
      position: absolute;
      left: 0; top: 0;
      width: ${stageW}px;
      height: ${stageH}px;
      transform-origin: 0 0;
      pointer-events: none;
      overflow: hidden;
    }
    #stage-hud .swoof-hud {
      position: absolute;
      pointer-events: auto;
      box-sizing: border-box;
      line-height: 1.15;
      white-space: pre-wrap;
      overflow: hidden;
      border: none;
      background: transparent;
      color: #f0f0f0;
      font-family: Arial, Helvetica, sans-serif;
      margin: 0;
      padding: 0;
      cursor: default;
    }
    #stage-hud button.swoof-hud {
      cursor: pointer;
      background: rgba(255,255,255,0.08);
      border: 1px solid rgba(255,255,255,0.35);
      color: #fff;
    }
    #stage-hud button.swoof-hud:hover {
      background: rgba(255,255,255,0.18);
    }
    #stage-hud input.swoof-hud, #stage-hud textarea.swoof-hud {
      background: rgba(0,0,0,0.35);
      border: 1px solid rgba(255,255,255,0.25);
      color: #fff;
      padding: 2px 4px;
    }
  </style>
</head>
<body>
  <div id="stage-wrap">
    <canvas id="stage" width="${stageW}" height="${stageH}" aria-label="${escapeHtml(title)}"></canvas>
    <div id="stage-hud" aria-hidden="false"></div>
  </div>
${scripts}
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
    backgroundColor,
    assetManifest,
    actionScriptJs,
    timelineJs,
    symbolClasses = [],
    exportAssets = [],
  } = opts;

  const manifestLiteral = JSON.stringify(assetManifest, null, 2);
  const symbolsLiteral = JSON.stringify(symbolClasses);
  const exportLiteral = JSON.stringify(exportAssets);
  const asBlock = actionScriptJs && actionScriptJs.trim()
    ? actionScriptJs
    : '  /* no ActionScript in this SWF */';

  const engine = timelineJs && timelineJs.trim()
    ? timelineJs
    : '  var timeline = { frame: 0, play: function () {}, stop: function () {}, render: function () {} };';

  // Concatenate AS separately so template literals / ${} inside transpiled JS cannot break emission.
  const preamble = `/* swoof generated bundle — display list + assets + scripts */
(function () {
  "use strict";

  var STAGE_WIDTH = ${stageW};
  var STAGE_HEIGHT = ${stageH};
  var FRAME_RATE = ${JSON.stringify(frameRate)};
  var BACKGROUND = ${JSON.stringify(backgroundColor)};
  var SYMBOL_CLASSES = ${symbolsLiteral};
  var EXPORT_ASSETS = ${exportLiteral};

  var ASSETS = ${manifestLiteral};

  var loaded = Object.create(null);

  var canvas = document.getElementById("stage");
  var ctx = canvas ? canvas.getContext("2d") : null;

  function loadAssets() {
    // Bitmaps block boot (needed to paint). Audio loads in the background —
    // waiting on canplaythrough for hundreds of sounds (Plazma) hangs forever.
    var bitmapPromises = [];
    ASSETS.forEach(function (asset) {
      if (!asset.path) {
        loaded[asset.id] = null;
        return;
      }
      if (asset.type === "bitmap") {
        bitmapPromises.push(new Promise(function (resolve) {
          var img = new Image();
          img.onload = function () { loaded[asset.id] = img; resolve(); };
          img.onerror = function () { loaded[asset.id] = null; resolve(); };
          img.src = asset.path;
        }));
        return;
      }
      if (asset.type === "audio") {
        try {
          var audio = new Audio();
          audio.preload = "auto";
          loaded[asset.id] = audio;
          audio.addEventListener("error", function () { loaded[asset.id] = null; });
          audio.src = asset.path;
        } catch (_) {
          loaded[asset.id] = null;
        }
      }
    });
    return Promise.all(bitmapPromises);
  }

  ${engine}

  // Movie-clip root — AVM1_RUNTIME_STUB reuses this via __swoof_root
  var root = {
    name: "root",
    x: 0, y: 0, scaleX: 100, scaleY: 100,
    width: STAGE_WIDTH, height: STAGE_HEIGHT,
    alpha: 100, visible: true, rotation: 0,
    currentFrame: 1, totalFrames: FRAME_COUNT,
    parent: null,
    gotoAndPlay: function (f) { timeline.gotoAndPlay(f); },
    gotoAndStop: function (f) { timeline.gotoAndStop(f); },
    nextFrame: function () { timeline.gotoAndStop(Math.min(timeline.frame + 2, FRAME_COUNT)); },
    prevFrame: function () { timeline.gotoAndStop(Math.max(timeline.frame, 1)); },
    play: function () { timeline.play(); },
    stop: function () { timeline.stop(); },
  };
  var __swoof_root = root;

  // Wire AS3 stage size + bitmap assets into BitmapData for beginBitmapFill / Bitmap
  if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage) {
    __swoof_swflib.stage.stageWidth = STAGE_WIDTH;
    __swoof_swflib.stage.stageHeight = STAGE_HEIGHT;
    __swoof_swflib.stage.frameRate = FRAME_RATE;
    __swoof_swflib.stage.loaderInfo.width = STAGE_WIDTH;
    __swoof_swflib.stage.loaderInfo.height = STAGE_HEIGHT;
  }

  window.__swoof = {
    stageWidth: STAGE_WIDTH,
    stageHeight: STAGE_HEIGHT,
    frameRate: FRAME_RATE,
    frameCount: FRAME_COUNT,
    background: BACKGROUND,
    assets: ASSETS,
    loaded: loaded,
    timeline: timeline,
    displayList: displayList,
    characters: CHARACTERS,
    frames: FRAMES,
    root: root,
    symbolClasses: SYMBOL_CLASSES,
    playSound: function (id, loops) {
      if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.playSound) {
        return __swoof_swflib.playSound(id, loops);
      }
      return null;
    },
  };

  // --- transpiled ActionScript ---
`;

  const postamble = `
  // --- boot ---
  // Scene timeline may stop() on frame 0/menu — heartbeat still runs sprites + onEnterFrame.
  // AVM2-only movies (no root FRAME_SCRIPTS) stay stopped on scene 0 until AS navigates.
  function bindBitmapAssets() {
    window.__swoof.bitmapData = Object.create(null);
    if (typeof BitmapData === 'undefined') return;
    for (var i = 0; i < ASSETS.length; i++) {
      var a = ASSETS[i];
      if (a.type !== 'bitmap' || !loaded[a.id]) continue;
      var img = loaded[a.id];
      var bd = new BitmapData(img.naturalWidth || a.width || 0, img.naturalHeight || a.height || 0, true);
      bd._img = img;
      window.__swoof.bitmapData[a.id] = bd;
    }
  }

  function resolveLinkedClass(name) {
    if (!name || typeof name !== 'string') return null;
    if (typeof globalThis[name] === 'function') return globalThis[name];
    var parts = name.split('.');
    var cur = globalThis;
    for (var i = 0; i < parts.length; i++) {
      if (cur == null) break;
      cur = cur[parts[i]];
    }
    if (typeof cur === 'function') return cur;
    var shortName = parts[parts.length - 1];
    if (typeof globalThis[shortName] === 'function') return globalThis[shortName];
    return null;
  }

  function bootDocumentClass() {
    // characterId 0 = document class (e.g. pb2_re34_fla.MainTimeline)
    for (var i = 0; i < SYMBOL_CLASSES.length; i++) {
      var sc = SYMBOL_CLASSES[i];
      if (sc.id !== 0) continue;
      var Cls = resolveLinkedClass(sc.name);
      if (typeof Cls !== 'function') {
        if (typeof console !== 'undefined') console.warn('swoof: missing document class', sc.name);
        continue;
      }
      try {
        var main = new Cls();
        main.totalFrames = FRAME_COUNT;
        main.framesLoaded = FRAME_COUNT;
        main.currentFrame = (timeline.frame | 0) + 1;
        // Mark as host-driven so goto/stop/play hit the PlaceObject timeline.
        main._swoofHostTimeline = true;
        if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage) {
          __swoof_swflib.stage.addChild(main);
          globalThis.stage = __swoof_swflib.stage;
        }
        window.__swoof.main = main;
        // Attach named PlaceObject instances before frame scripts run
        // (frame1 does this.darkness.alpha / this.conti.visible = …).
        if (typeof syncNamedInstances === 'function') syncNamedInstances(main);
        // Run AS3 frame scripts for the landed frame (addFrameScript index 0 = frame1).
        if (typeof runAs3FrameScripts === 'function') {
          try { runAs3FrameScripts(main, timeline.frame | 0); } catch (e0) {
            if (typeof console !== 'undefined') console.warn('swoof: as3 frame scripts', e0 && e0.message ? e0.message : e0);
          }
        }
      } catch (err) {
        if (typeof console !== 'undefined') console.warn('swoof: document class', sc.name, err && err.message ? err.message : err);
      }
    }
  }

  window.addEventListener("load", function () {
    loadAssets().then(function () {
      bindBitmapAssets();
      timeline.rebuild();
      // Always boot stopped — frame-0 scripts call play()/stop() as needed.
      // (Old: playing=!!FRAME_SCRIPTS raced past preloader into buffer_sound.)
      timeline.playing = false;
      timeline.enter();
      bootDocumentClass();
      timeline.start(); // heartbeat always (sprites animate even when scene is stopped)
      try { timeline.render(); } catch (_) {}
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
