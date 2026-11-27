/**
 * @fileoverview ActionScript transpilation coordinator.
 * Extracts and transpiles all AVM1 (DoAction, DoInitAction, Sprite scripts)
 * and AVM2 (DoABC) bytecode from decoded SWF tags.
 */

import { TAG } from '../decoder/tag-types.js';
import { BitReader } from '../parser/bit-reader.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { transpileAvm1WithMeta, AVM1_RUNTIME_STUB } from './avm1/avm1-transpiler.js';
import { transpileAvm2, AVM2_RUNTIME_STUB } from './avm2/avm2-transpiler.js';

/** @import { DiagnosticsCollector } from '../util/diagnostics.js' */

/**
 * @typedef {Object} CompiledActionScript
 * @property {Array<{ frameIndex: number, spriteId?: number, jsSource: string }>} avm1Scripts
 * @property {Array<{ name: string, flags: number, jsSource: string }>} avm2Blocks
 * @property {string[]} jsFragments
 * @property {string} fullJs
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

    if (tag.type === 'DoAction') {
      const meta = transpileAvm1WithMeta(tag.bytecode, diagnostics, {
        label: `frame_${frameIndex}`,
      });
      const wrapped = wrapAvm1Script(`frame ${frameIndex} DoAction`, meta.js, null, meta.seedProps);
      avm1Scripts.push({ frameIndex, jsSource: wrapped });
      jsFragments.push(wrapped);
    } else if (tag.type === 'DoInitAction') {
      const meta = transpileAvm1WithMeta(tag.bytecode, diagnostics, {
        label: `sprite_${tag.spriteId}`,
      });
      const wrapped = wrapAvm1Script(
        `sprite ${tag.spriteId} DoInitAction`,
        meta.js,
        tag.spriteId,
        meta.seedProps
      );
      avm1Scripts.push({ frameIndex, spriteId: tag.spriteId, jsSource: wrapped });
      jsFragments.push(wrapped);
    } else if (tag.type === 'Sprite' && Array.isArray(tag.tags)) {
      let spriteFrame = 0;
      for (const raw of tag.tags) {
        if (raw.code === TAG.ShowFrame) {
          spriteFrame++;
        } else if (raw.code === TAG.DoAction) {
          const meta = transpileAvm1WithMeta(raw.data, diagnostics, {
            label: `sprite_${tag.characterId}`,
          });
          const wrapped = wrapAvm1Script(
            `sprite ${tag.characterId} frame ${spriteFrame} DoAction`,
            meta.js,
            tag.characterId,
            meta.seedProps
          );
          avm1Scripts.push({ frameIndex: spriteFrame, spriteId: tag.characterId, jsSource: wrapped });
          jsFragments.push(wrapped);
        } else if (raw.code === TAG.DoInitAction && raw.data.length >= 2) {
          const spriteId = raw.data[0] | (raw.data[1] << 8);
          const meta = transpileAvm1WithMeta(raw.data.slice(2), diagnostics, {
            label: `sprite_${spriteId}`,
          });
          const wrapped = wrapAvm1Script(
            `sprite ${spriteId} DoInitAction`,
            meta.js,
            spriteId,
            meta.seedProps
          );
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

  // swflib first (shared player APIs), then AVM1/AVM2 glue, then game scripts
  const headerStubs = [];
  if (avm1Scripts.length > 0 || avm2Blocks.length > 0) headerStubs.push(SWFLIB_SOURCE);
  if (avm1Scripts.length > 0) headerStubs.push(AVM1_RUNTIME_STUB);
  if (avm2Blocks.length > 0) headerStubs.push(AVM2_RUNTIME_STUB);

  const fullJs = [...headerStubs, ...jsFragments].join('\n\n');

  return { avm1Scripts, avm2Blocks, jsFragments, fullJs };
}

/**
 * @param {string} label
 * @param {string} body
 * @param {number|null|undefined} spriteId
 * @param {string[]} [seedProps]
 * @returns {string}
 */
function wrapAvm1Script(label, body, spriteId, seedProps) {
  const seedLit =
    seedProps && seedProps.length > 0 ? `, ${JSON.stringify(seedProps.slice(0, 80))}` : '';
  const mc = spriteId != null ? `_clip(${spriteId}${seedLit})` : `root`;
  return `/* ${label} */\nrunClipScript(${mc}, function () {\n${indent(body)}\n});`;
}

function indent(src) {
  return src.split('\n').map(l => '  ' + l).join('\n');
}
