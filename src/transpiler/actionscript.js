/**
 * @fileoverview ActionScript transpilation coordinator.
 * Extracts and transpiles all AVM1 (DoAction, DoInitAction, Sprite scripts)
 * and AVM2 (DoABC) bytecode from decoded SWF tags.
 */

import { TAG } from '../decoder/tag-types.js';
import { decodeTag } from '../decoder/tag-decoder.js';
import { BitReader } from '../parser/bit-reader.js';
import { transpileAvm1WithMeta, AVM1_RUNTIME_STUB } from './avm1/avm1-transpiler.js';
import { transpileAvm2, AVM2_RUNTIME_STUB } from './avm2/avm2-transpiler.js';

/** CLIPEVENTFLAGS bit → AVM1 handler property name */
const CLIP_EVENT_HANDLERS = [
  [0x00001, 'onLoad'],
  [0x00002, 'onEnterFrame'],
  [0x00004, 'onUnload'],
  [0x00008, 'onMouseMove'],
  [0x00010, 'onMouseDown'],
  [0x00020, 'onMouseUp'],
  [0x00040, 'onKeyDown'],
  [0x00080, 'onKeyUp'],
  [0x00100, 'onData'],
  [0x00200, 'onInitialize'],
  [0x00400, 'onPress'],
  [0x00800, 'onRelease'],
  [0x01000, 'onReleaseOutside'],
  [0x02000, 'onRollOver'],
  [0x04000, 'onRollOut'],
  [0x08000, 'onDragOver'],
  [0x10000, 'onDragOut'],
  [0x20000, 'onKeyPress'],
  [0x40000, 'onConstruct'],
];

/** @import { DiagnosticsCollector } from '../util/diagnostics.js' */

/**
 * @typedef {Object} CompiledActionScript
 * @property {Array<{ frameIndex: number, spriteId?: number, jsSource: string }>} avm1Scripts
 * @property {Array<{ name: string, flags: number, jsSource: string }>} avm2Blocks
 * @property {string[]} jsFragments
 * @property {string} fullJs
 * @property {boolean} needsSwflib - true when bundle should load swflib.js
 */

/**
 * Decode and transpile all ActionScript tags (AVM1 + AVM2) from decoded SWF tags.
 *
 * @param {object[]} tags - Decoded tags from `decode()`
 * @param {DiagnosticsCollector} diagnostics
 * @param {object} [opts]
 * @param {boolean} [opts.skeletonOnly=false]
 * @param {number} [opts.maxAbcMethods=Infinity]
 * @returns {CompiledActionScript}
 */
export function transpileActionScript(tags, diagnostics, opts = {}) {
  /** @type {Array<{ frameIndex: number, spriteId?: number, jsSource: string }>} */
  const avm1Scripts = [];
  /** @type {Array<{ name: string, flags: number, jsSource: string }>} */
  const avm2Blocks = [];
  /** @type {string[]} */
  const jsFragments = [];

  let frameIndex = 0;

  for (const tag of tags) {
    if (tag.type === 'ShowFrame') {
      frameIndex++;
      continue;
    }

    // PlaceObject clip actions: on(press)/on(release)/onClipEvent(…)
    if (
      (tag.type === 'PlaceObject2' || tag.type === 'PlaceObject3') &&
      tag.clipActions &&
      tag.clipActions.length &&
      tag.name
    ) {
      const bound = wrapClipActions(tag, frameIndex, null, diagnostics);
      for (const w of bound) {
        avm1Scripts.push({ frameIndex, jsSource: w });
        jsFragments.push(w);
      }
    }

    if (tag.type === 'DoAction') {
      const meta = transpileAvm1WithMeta(tag.bytecode, diagnostics, {
        label: `frame_${frameIndex}`,
      });
      // Root DoAction runs when the playhead enters this frame — not at load.
      const wrapped = wrapAvm1Script(`frame ${frameIndex} DoAction`, meta.js, {
        frameIndex,
        seedProps: meta.seedProps,
      });
      avm1Scripts.push({ frameIndex, jsSource: wrapped });
      jsFragments.push(wrapped);
    } else if (tag.type === 'DoInitAction') {
      const meta = transpileAvm1WithMeta(tag.bytecode, diagnostics, {
        label: `sprite_${tag.spriteId}`,
      });
      // DoInitAction (#initclip) runs once at load / first define.
      const wrapped = wrapAvm1Script(`sprite ${tag.spriteId} DoInitAction`, meta.js, {
        spriteId: tag.spriteId,
        seedProps: meta.seedProps,
        init: true,
      });
      avm1Scripts.push({ frameIndex, spriteId: tag.spriteId, jsSource: wrapped });
      jsFragments.push(wrapped);
    } else if (tag.type === 'Sprite' && Array.isArray(tag.tags)) {
      let spriteFrame = 0;
      for (const raw of tag.tags) {
        if (raw.code === TAG.ShowFrame) {
          spriteFrame++;
        } else if (raw.code === TAG.PlaceObject2 || raw.code === TAG.PlaceObject3) {
          // Sprite-internal PlaceObject may carry on(release) handlers.
          try {
            const placed = decodeTag(raw, null, diagnostics);
            if (placed && placed.clipActions && placed.clipActions.length && placed.name) {
              const bound = wrapClipActions(placed, spriteFrame, tag.characterId, diagnostics);
              for (const w of bound) {
                avm1Scripts.push({ frameIndex: spriteFrame, spriteId: tag.characterId, jsSource: w });
                jsFragments.push(w);
              }
            }
          } catch (_) {}
        } else if (raw.code === TAG.DoAction) {
          const meta = transpileAvm1WithMeta(raw.data, diagnostics, {
            label: `sprite_${tag.characterId}`,
          });
          // Nested sprite frame scripts: register for that sprite's playhead (not root load).
          const wrapped = wrapAvm1Script(
            `sprite ${tag.characterId} frame ${spriteFrame} DoAction`,
            meta.js,
            {
              spriteId: tag.characterId,
              frameIndex: spriteFrame,
              seedProps: meta.seedProps,
            }
          );
          avm1Scripts.push({ frameIndex: spriteFrame, spriteId: tag.characterId, jsSource: wrapped });
          jsFragments.push(wrapped);
        } else if (raw.code === TAG.DoInitAction && raw.data.length >= 2) {
          const spriteId = raw.data[0] | (raw.data[1] << 8);
          const meta = transpileAvm1WithMeta(raw.data.slice(2), diagnostics, {
            label: `sprite_${spriteId}`,
          });
          const wrapped = wrapAvm1Script(`sprite ${spriteId} DoInitAction`, meta.js, {
            spriteId,
            seedProps: meta.seedProps,
            init: true,
          });
          avm1Scripts.push({ frameIndex: spriteFrame, spriteId, jsSource: wrapped });
          jsFragments.push(wrapped);
        } else if (raw.code === TAG.DoABC) {
          const r = new BitReader(raw.data);
          const flags = r.readUI32();
          const name = r.readString();
          const abcData = raw.data.slice(r.bytePos);
          const jsSource = transpileAvm2(abcData, diagnostics, {
            skeletonOnly: opts.skeletonOnly,
            maxMethods: opts.maxAbcMethods,
          });
          avm2Blocks.push({ name, flags, jsSource });
          jsFragments.push(jsSource);
        }
      }
    } else if (tag.type === 'DoABC') {
      const jsSource = transpileAvm2(tag.abcData, diagnostics, {
        skeletonOnly: opts.skeletonOnly,
        maxMethods: opts.maxAbcMethods,
      });
      avm2Blocks.push({ name: tag.name ?? '', flags: tag.flags ?? 0, jsSource });
      jsFragments.push(jsSource);
    }
  }

  // AVM glue + game scripts only — swflib.js is emitted as a separate file by the bundle emitter
  const headerStubs = [];
  if (avm1Scripts.length > 0) headerStubs.push(AVM1_RUNTIME_STUB);
  if (avm2Blocks.length > 0) headerStubs.push(AVM2_RUNTIME_STUB);

  const fullJs = [...headerStubs, ...jsFragments].join('\n\n');

  return {
    avm1Scripts,
    avm2Blocks,
    jsFragments,
    fullJs,
    needsSwflib: avm1Scripts.length > 0 || avm2Blocks.length > 0,
  };
}

/**
 * @param {string} label
 * @param {string} body
 * @param {object} [opts]
 * @param {number} [opts.frameIndex]
 * @param {number|null} [opts.spriteId]
 * @param {string[]} [opts.seedProps]
 * @param {boolean} [opts.init] - DoInitAction: run once at load
 * @returns {string}
 */
function wrapAvm1Script(label, body, opts = {}) {
  const { frameIndex = 0, spriteId = null, seedProps, init = false } = opts;
  const seedLit =
    seedProps && seedProps.length > 0 ? `, ${JSON.stringify(seedProps.slice(0, 80))}` : '';
  const fn = `function () {\n${indent(body)}\n}`;

  // Init clips execute immediately when the bundle loads.
  if (init) {
    const mc = spriteId != null ? `_clip(${spriteId}${seedLit})` : `root`;
    return `/* ${label} */\nrunClipScript(${mc}, ${fn});`;
  }

  // Root timeline: register for playhead enter (FPS keyframe).
  if (spriteId == null) {
    return (
      `/* ${label} */\n` +
      `(FRAME_SCRIPTS[${frameIndex}] || (FRAME_SCRIPTS[${frameIndex}] = [])).push(${fn});`
    );
  }

  // Sprite timeline: register on that character's frame list (run when sprite playhead enters).
  const seedLine =
    seedProps && seedProps.length > 0 ? `  _clip(${spriteId}${seedLit});\n` : '';
  return (
    `/* ${label} */\n` +
    `(function () {\n` +
    `  var _ss = SPRITE_FRAME_SCRIPTS[${spriteId}] || (SPRITE_FRAME_SCRIPTS[${spriteId}] = []);\n` +
    `  (_ss[${frameIndex}] || (_ss[${frameIndex}] = [])).push(${fn});\n` +
    seedLine +
    `})();`
  );
}

function indent(src) {
  return src.split('\n').map(l => '  ' + l).join('\n');
}

/**
 * Bind PlaceObject CLIPACTIONS onto a named instance when the host frame is entered.
 * @param {object} place - decoded PlaceObject2/3 with name + clipActions
 * @param {number} frameIndex
 * @param {number|null} hostSpriteId - null = root timeline
 * @param {DiagnosticsCollector} diagnostics
 * @returns {string[]}
 */
function wrapClipActions(place, frameIndex, hostSpriteId, diagnostics) {
  const name = String(place.name || '');
  if (!name || !place.clipActions || !place.clipActions.length) return [];
  const nameLit = JSON.stringify(name);
  const charId = place.characterId != null ? (place.characterId | 0) : null;
  /** @type {string[]} */
  const out = [];

  for (let i = 0; i < place.clipActions.length; i++) {
    const ca = place.clipActions[i];
    if (!ca || !ca.bytecode || !ca.bytecode.length) continue;
    const handlers = CLIP_EVENT_HANDLERS.filter(([bit]) => (ca.eventFlags & bit) !== 0).map(([, n]) => n);
    if (!handlers.length) continue;

    const meta = transpileAvm1WithMeta(ca.bytecode, diagnostics, {
      label: `${name}_${handlers.join('_')}`,
    });
    if (!meta.js || !meta.js.trim()) continue;

    const assignLines = handlers
      .map((h) => {
        if (h === 'onLoad' || h === 'onInitialize' || h === 'onConstruct') {
          return `  mc.${h} = _fn;\n  try { _fn.call(mc); } catch (_e) {}`;
        }
        return `  mc.${h} = _fn;`;
      })
      .join('\n');

    const body =
      `var mc = _ensureNamedClip(${nameLit}${charId != null ? `, ${charId}` : ''});\n` +
      `var _fn = function () {\n${indent(meta.js)}\n};\n` +
      assignLines;

    const label = `clip ${name} ${handlers.join('+')} @${frameIndex}`;
    const wrapped = wrapAvm1Script(label, body, {
      frameIndex,
      spriteId: hostSpriteId,
    });
    out.push(wrapped);
  }
  return out;
}
