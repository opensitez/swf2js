/**
 * @fileoverview ActionScript transpilation coordinator.
 * Extracts and transpiles all AVM1 (DoAction, DoInitAction, Sprite scripts)
 * and AVM2 (DoABC) bytecode from decoded SWF tags.
 */

import { TAG } from '../decoder/tag-types.js';
import { BitReader } from '../parser/bit-reader.js';
import { transpileAvm1, AVM1_RUNTIME_STUB } from './avm1/avm1-transpiler.js';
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
      const body = transpileAvm1(tag.bytecode, diagnostics);
      const wrapped = `/* frame ${frameIndex} DoAction */\n(function(_this) {\nvar _registers = new Array(4);\n${indent(body)}\n})(_root);`;
      avm1Scripts.push({ frameIndex, jsSource: wrapped });
      jsFragments.push(wrapped);
    } else if (tag.type === 'DoInitAction') {
      const body = transpileAvm1(tag.bytecode, diagnostics);
      const wrapped = `/* sprite ${tag.spriteId} DoInitAction */\n(function(_this) {\nvar _registers = new Array(4);\n${indent(body)}\n})(_root);`;
      avm1Scripts.push({ frameIndex, spriteId: tag.spriteId, jsSource: wrapped });
      jsFragments.push(wrapped);
    } else if (tag.type === 'Sprite' && Array.isArray(tag.tags)) {
      let spriteFrame = 0;
      for (const raw of tag.tags) {
        if (raw.code === TAG.ShowFrame) {
          spriteFrame++;
        } else if (raw.code === TAG.DoAction) {
          const body = transpileAvm1(raw.data, diagnostics);
          const wrapped = `/* sprite ${tag.characterId} frame ${spriteFrame} DoAction */\n(function(_this) {\nvar _registers = new Array(4);\n${indent(body)}\n})(_root);`;
          avm1Scripts.push({ frameIndex: spriteFrame, spriteId: tag.characterId, jsSource: wrapped });
          jsFragments.push(wrapped);
        } else if (raw.code === TAG.DoInitAction && raw.data.length >= 2) {
          const spriteId = raw.data[0] | (raw.data[1] << 8);
          const body = transpileAvm1(raw.data.slice(2), diagnostics);
          const wrapped = `/* sprite ${spriteId} DoInitAction */\n(function(_this) {\nvar _registers = new Array(4);\n${indent(body)}\n})(_root);`;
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

  const headerStubs = [];
  if (avm1Scripts.length > 0) headerStubs.push(AVM1_RUNTIME_STUB);
  if (avm2Blocks.length > 0) headerStubs.push(AVM2_RUNTIME_STUB);

  const fullJs = [...headerStubs, ...jsFragments].join('\n\n');

  return { avm1Scripts, avm2Blocks, jsFragments, fullJs };
}

function indent(src) {
  return src.split('\n').map(l => '  ' + l).join('\n');
}
