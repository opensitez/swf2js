/**
 * @fileoverview ActionScript transpilation coordinator.
 * Extracts and transpiles all AVM1 (DoAction, DoInitAction, Sprite scripts)
 * and AVM2 (DoABC) bytecode from decoded SWF tags.
 */

import { TAG } from '../decoder/tag-types.js';
import { decodeTag } from '../decoder/tag-decoder.js';
import { decodeButton } from '../decoder/button-decoder.js';
import { BitReader } from '../parser/bit-reader.js';
import { OP } from './avm1/avm1-opcodes.js';
import { transpileAvm1WithMeta } from './avm1/avm1-transpiler.js';
import { AVM1_RUNTIME_BOOTSTRAP, AVM1_RUNTIME_STUB, CLIP_EVENT_HANDLERS } from '../runtime/avm1-runtime.js';
import { transpileAvm2, AVM2_RUNTIME_BOOTSTRAP, AVM2_RUNTIME_STUB } from './avm2/avm2-transpiler.js';

/** @import { DiagnosticsCollector } from '../util/diagnostics.js' */

/**
 * @typedef {Object} CompiledActionScript
 * @property {Array<{ frameIndex: number, spriteId?: number, jsSource: string }>} avm1Scripts
 * @property {Array<{ name: string, flags: number, jsSource: string }>} avm2Blocks
 * @property {string[]} jsFragments
 * @property {string} fullJs
 * @property {Map<number, string[]>} legacyButtonScripts - button handlers compiled in movie tag order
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
 * @param {boolean} [opts.deferAvm2Initializers=false]
 * @param {boolean} [opts.sharedAvm1Runtime=false]
 * @param {boolean} [opts.sharedAvm2Runtime=false]
 * @param {number} [opts.swfVersion]
 * @returns {CompiledActionScript}
 */
export function transpileActionScript(tags, diagnostics, opts = {}) {
  /** @type {Array<{ frameIndex: number, spriteId?: number, jsSource: string }>} */
  const avm1Scripts = [];
  /** @type {Array<{ name: string, flags: number, jsSource: string }>} */
  const avm2Blocks = [];
  /** @type {string[]} */
  const jsFragments = [];
  let avm2BlockIndex = 0;
  const sharedAvm1Runtime = opts.sharedAvm1Runtime;
  const decodingContext = { header: { version: opts.swfVersion } };
  // Unversioned bytecode retains the historical function lookup heuristic.
  let nameSpellings;
  if (opts.swfVersion > 0) nameSpellings = opts.swfVersion < 7 ? new Map() : null;
  const legacyButtonScripts = new Map();
  let hasButtonActions = false;
  // Identical script bodies are emitted once (shared runtime only). Authors often paste the
  // same clip with its onClipEvent code many times; each copy would otherwise be transpiled
  // into its own function.
  const bodies = sharedAvm1Runtime ? createBodyRegistry() : null;

  let frameIndex = 0;

  for (const [index, tag] of tags.entries()) {
    const previousTag = tags[index - 1];
    if (tag.type === 'ShowFrame') {
      frameIndex++;
      continue;
    }

    // PlaceObject clip actions: on(press)/on(release)/onClipEvent(…)
    if (
      (tag.type === 'PlaceObject2' || tag.type === 'PlaceObject3') &&
      tag.clipActions &&
      tag.clipActions.length
    ) {
      const bound = wrapClipActions(tag, frameIndex, null, diagnostics, sharedAvm1Runtime, nameSpellings, previousTag, bodies);
      for (const w of bound) {
        avm1Scripts.push({ frameIndex, jsSource: w });
        jsFragments.push(w);
      }
    }

    if (tag.type === 'Button' && tag.rawData) {
      let actions;
      try { actions = decodeButton(tag.rawData, tag.version || 2).actions; }
      catch (_) { continue; } // The display-list compiler reports malformed buttons.
      hasButtonActions ||= actions.length > 0;
      if ((nameSpellings || sharedAvm1Runtime || previousTag?.code === 253) && actions.length) {
        // Compile in tag order so button scripts can also contribute companion URLs.
        legacyButtonScripts.set(tag.characterId, actions.map((action, index) => {
          const { bytecode, entryOffset } = linkedActionSource(action.bytecode, previousTag, action.bytecodeOffset ?? null, tag.rawData.length);
          return transpileAvm1WithMeta(bytecode, diagnostics, {
            entryOffset, timelineDeclarations: true,
            sharedAvm1Runtime, nameSpellings, useRuntimeNumbers: true, label: `button_${tag.characterId}_action_${index}`,
          }).js;
        }));
      }
    } else if (tag.type === 'DoAction') {
      const { bytecode, entryOffset } = linkedActionSource(tag.bytecode, previousTag);
      const meta = transpileAvm1WithMeta(bytecode, diagnostics, {
        entryOffset,
        timelineDeclarations: true,
        spriteFrameScope: opts.swfVersion >= 6,
        sharedAvm1Runtime,
        nameSpellings,
        useRuntimeNumbers: true,
        label: `frame_${frameIndex}`,
      });
      // Root DoAction runs when the playhead enters this frame — not at load.
      const wrapped = wrapAvm1Script(`frame ${frameIndex} DoAction`, meta.js, {
        frameIndex,
        sharedAvm1Runtime,
        bodies,
      });
      avm1Scripts.push({ frameIndex, jsSource: wrapped });
      jsFragments.push(wrapped);
    } else if (tag.type === 'DoInitAction') {
      const { bytecode, entryOffset } = linkedActionSource(tag.bytecode, previousTag, 2);
      const meta = transpileAvm1WithMeta(bytecode, diagnostics, {
        entryOffset,
        sharedAvm1Runtime,
        nameSpellings,
        useRuntimeNumbers: true,
        scopeLookup: true,
        label: `sprite_${tag.spriteId}`,
      });
      // A root DoInitAction runs before the referenced sprite is instantiated.
      // Its definitions belong to the movie timeline that contains the tag.
      const wrapped = wrapAvm1Script(`sprite ${tag.spriteId} DoInitAction`, meta.js, {
        frameIndex,
        sharedAvm1Runtime,
        bodies,
        init: true,
      });
      avm1Scripts.push({ frameIndex, spriteId: tag.spriteId, jsSource: wrapped });
      jsFragments.push(wrapped);
    } else if (tag.type === 'Sprite' && Array.isArray(tag.tags)) {
      let spriteFrame = 0;
      for (const [spriteTagIndex, raw] of tag.tags.entries()) {
        const previousSpriteTag = tag.tags[spriteTagIndex - 1];
        if (raw.code === TAG.ShowFrame) {
          spriteFrame++;
        } else if (raw.code === TAG.PlaceObject2 || raw.code === TAG.PlaceObject3) {
          // Sprite-internal PlaceObject may carry on(release) handlers.
          try {
            // Studio's preview supplies sprite placements already decoded (studio/server/project-movie.js).
            const placed = raw.decoded ?? decodeTag(raw, decodingContext, diagnostics);
            if (placed && placed.clipActions && placed.clipActions.length) {
              const bound = wrapClipActions(placed, spriteFrame, tag.characterId, diagnostics, sharedAvm1Runtime, nameSpellings, previousSpriteTag, bodies);
              for (const w of bound) {
                avm1Scripts.push({ frameIndex: spriteFrame, spriteId: tag.characterId, jsSource: w });
                jsFragments.push(w);
              }
            }
          } catch (_) {}
        } else if (raw.code === TAG.DoAction) {
          const { bytecode, entryOffset } = linkedActionSource(raw.data, previousSpriteTag);
          const meta = transpileAvm1WithMeta(bytecode, diagnostics, {
            entryOffset,
            timelineDeclarations: true,
            spriteFrameScope: opts.swfVersion >= 6,
            sharedAvm1Runtime,
            nameSpellings,
            useRuntimeNumbers: true,
            label: `sprite_${tag.characterId}`,
          });
          // Nested sprite frame scripts: register for that sprite's playhead (not root load).
          const wrapped = wrapAvm1Script(
            `sprite ${tag.characterId} frame ${spriteFrame} DoAction`,
            meta.js,
            {
              spriteId: tag.characterId,
              frameIndex: spriteFrame,
              sharedAvm1Runtime,
              bodies,
            }
          );
          avm1Scripts.push({ frameIndex: spriteFrame, spriteId: tag.characterId, jsSource: wrapped });
          jsFragments.push(wrapped);
        } else if (raw.code === TAG.DoInitAction && raw.data.length >= 2) {
          const spriteId = raw.data[0] | (raw.data[1] << 8);
          const { bytecode, entryOffset } = linkedActionSource(raw.data.subarray(2), previousSpriteTag, 2);
          const meta = transpileAvm1WithMeta(bytecode, diagnostics, {
            entryOffset,
            sharedAvm1Runtime,
            nameSpellings,
            useRuntimeNumbers: true,
            scopeLookup: true,
            label: `sprite_${spriteId}`,
          });
          const wrapped = wrapAvm1Script(`sprite ${spriteId} DoInitAction`, meta.js, {
            spriteId,
            sharedAvm1Runtime,
            bodies,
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
            blockId: avm2BlockIndex++,
          });
          avm2Blocks.push({ name, flags, jsSource });
          jsFragments.push(jsSource);
        }
      }
    } else if (tag.type === 'DoABC') {
      const jsSource = transpileAvm2(tag.abcData, diagnostics, {
        skeletonOnly: opts.skeletonOnly,
        maxMethods: opts.maxAbcMethods,
        blockId: avm2BlockIndex++,
      });
      avm2Blocks.push({ name: tag.name ?? '', flags: tag.flags ?? 0, jsSource });
      jsFragments.push(jsSource);
    }
  }

  if (bodies) {
    for (let i = 0; i < jsFragments.length; i++) jsFragments[i] = bodies.resolve(jsFragments[i]);
    for (const script of avm1Scripts) script.jsSource = bodies.resolve(script.jsSource);
  }

  // AVM glue + game scripts only — swflib.js is emitted as a separate file by the bundle emitter
  const headerStubs = [];
  if (avm1Scripts.length > 0 || hasButtonActions) {
    if (!sharedAvm1Runtime && opts.swfVersion) headerStubs.push(`var SWF_VERSION = ${Number(opts.swfVersion) || 0};`);
    headerStubs.push(sharedAvm1Runtime ? AVM1_RUNTIME_BOOTSTRAP : AVM1_RUNTIME_STUB);
  }
  if (avm2Blocks.length > 0) {
    headerStubs.push(opts.sharedAvm2Runtime ? AVM2_RUNTIME_BOOTSTRAP : AVM2_RUNTIME_STUB);
  }

  const fullJs = [
    ...headerStubs,
    ...jsFragments,
    ...(avm2Blocks.length > 0 && !opts.deferAvm2Initializers ? ['_runAvm2Initializers();'] : []),
  ].join('\n\n');

  return {
    avm1Scripts,
    avm2Blocks,
    jsFragments,
    fullJs,
    legacyButtonScripts,
    needsSwflib: avm1Scripts.length > 0 || hasButtonActions || avm2Blocks.length > 0,
  };
}

// Bodies smaller than this are cheaper to repeat than to share.
const SHARED_BODY_MIN_LENGTH = 256;

/**
 * Shares transpiled bodies that occur more than once (keyed by their text without the
 * leading label comment). Use sites get placeholders while scripts are transpiled;
 * `resolve` then inlines bodies used once, exactly as before, and for repeated bodies
 * defines one function at the first use and refers to it everywhere else.
 */
function createBodyRegistry() {
  const uses = [];
  const counts = new Map();
  return {
    /**
     * @param {string} js - transpiled body
     * @param {'direct'|'wrapped'} mode - `direct` passes the shared function itself;
     *   `wrapped` gives each registration its own function object that calls it.
     * @returns {{ definition: string, ref: string }} placeholders for the use site
     */
    share(js, mode) {
      const fn = `function () {\n${indent(js)}\n}`;
      if (js.length < SHARED_BODY_MIN_LENGTH) return { definition: '', ref: fn };
      const key = js.replace(/^\s*\/\*[^\n]*\*\/\n/, '');
      counts.set(key, (counts.get(key) ?? 0) + 1);
      const index = uses.push({ key, fn, mode }) - 1;
      return { definition: `\u0000D${index}\u0000`, ref: `\u0000U${index}\u0000` };
    },
    /** Replace placeholders in emitted fragments. */
    resolve(text) {
      return text.replace(/\u0000([DU])(\d+)\u0000/g, (_, kind, index) => this.expand(kind, Number(index)));
    },
    names: new Map(),
    expand(kind, index) {
      const use = uses[index];
      if (counts.get(use.key) === 1) return kind === 'D' ? '' : use.fn;
      let name = this.names.get(use.key);
      if (!name) {
        name = `_avm1Body${this.names.size}`;
        this.names.set(use.key, name);
        use.defines = true;
      }
      if (kind === 'D') return use.defines ? `var ${name} = ${use.fn};\n` : '';
      return use.mode === 'direct' ? name : `function () { return ${name}.apply(this, arguments); }`;
    },
  };
}

function bridgeJumpTarget(bytes, offset) {
  if (bytes[offset] !== OP.Jump || bytes[offset + 1] !== 2 || bytes[offset + 2] !== 0) return null;
  const displacement = bytes[offset + 3] | (bytes[offset + 4] << 8);
  return offset + 5 + ((displacement << 16) >> 16);
}

function linkedActionSource(bytecode, previousTag, bodyOffset = 0, bodyLength = bodyOffset + bytecode.length) {
  const prefix = previousTag?.code === 253 ? previousTag.data : null;
  if (!prefix || prefix.length < 10 || bodyLength < 0x3f || !Number.isInteger(bodyOffset) ||
      bodyOffset < 0 || bodyOffset + bytecode.length > bodyLength) return { bytecode, entryOffset: 0 };
  // Obfuscated long-form action carriers can branch into the adjacent tag 253.
  // The final two Jump records bridge in both directions across the tag header.
  const bridge = prefix.length - 10;
  const bodyStart = prefix.length + 6;
  const entryOffset = bodyStart + bodyOffset;
  const returnTarget = bridgeJumpTarget(prefix, bridge);
  const hiddenTarget = bridgeJumpTarget(prefix, bridge + 5);
  if (returnTarget == null || returnTarget < bodyStart || returnTarget >= bodyStart + bodyLength ||
      hiddenTarget == null || hiddenTarget < 0 || hiddenTarget >= bridge) return { bytecode, entryOffset: 0 };

  const source = new Uint8Array(entryOffset + bytecode.length);
  source.set(prefix);
  source.set(bytecode, entryOffset);
  return { bytecode: source, entryOffset };
}

/**
 * @param {string} label
 * @param {string} body
 * @param {object} [opts]
 * @param {number} [opts.frameIndex]
 * @param {number|null} [opts.spriteId]
 * @param {boolean} [opts.sharedAvm1Runtime]
 * @param {boolean} [opts.init] - DoInitAction initializer
 * @param {number} [opts.clipRegistration] - timeline clip event flags
 * @param {number|null} [opts.placementDepth] - depth of the clip event placement
 * @returns {string}
 */
function wrapAvm1Script(label, body, opts = {}) {
  const { frameIndex = 0, spriteId = null, init = false, sharedAvm1Runtime, clipRegistration, placementDepth, bodies } = opts;
  const parameters = clipRegistration ? 'initializeOnly, cloneSource, clone' : '';
  let bodyFunction = `function (${parameters}) {\n${indent(body)}\n}`;
  let definition = '';
  if (bodies && sharedAvm1Runtime && !clipRegistration) {
    // Each registration keeps its own function object; only the body is shared.
    ({ definition, ref: bodyFunction } = bodies.share(body, 'wrapped'));
  }
  const fn = clipRegistration
    ? `_avm1MarkClipRegistration(${bodyFunction}, ${clipRegistration}, ${placementDepth})`
    : bodyFunction;

  if (init && spriteId == null) {
    return `/* ${label} */\n${definition}timeline.registerRootInitializer(${frameIndex}, ${fn});`;
  }

  if (sharedAvm1Runtime) {
    const registration = init
      ? `_avm1InitScript(${spriteId}, ${fn});`
      : `_avm1FrameScript(${spriteId}, ${frameIndex}, ${fn});`;
    return `/* ${label} */\n${definition}${registration}`;
  }

  // Sprite-internal initializers still use their symbol's init clip.
  if (init) {
    return `/* ${label} */\nrunClipScript(_clip(${spriteId}), ${fn});`;
  }

  // Root timeline: register for playhead enter (FPS keyframe).
  if (spriteId == null) {
    return (
      `/* ${label} */\n` +
      `(FRAME_SCRIPTS[${frameIndex}] || (FRAME_SCRIPTS[${frameIndex}] = [])).push(${fn});`
    );
  }

  // Sprite timeline: register on that character's frame list (run when sprite playhead enters).
  return (
    `/* ${label} */\n` +
    `(function () {\n` +
    `  var _ss = SPRITE_FRAME_SCRIPTS[${spriteId}] || (SPRITE_FRAME_SCRIPTS[${spriteId}] = []);\n` +
    `  (_ss[${frameIndex}] || (_ss[${frameIndex}] = [])).push(${fn});\n` +
    `})();`
  );
}

function indent(src) {
  return src.split('\n').map(l => '  ' + l).join('\n');
}

/**
 * Bind PlaceObject clip actions onto the live placement when the host frame is entered.
 * @param {object} place - decoded PlaceObject2/3 with depth and clipActions
 * @param {number} frameIndex
 * @param {number|null} hostSpriteId - null = root timeline
 * @param {DiagnosticsCollector} diagnostics
 * @param {boolean} sharedAvm1Runtime
 * @param {Map<string, string>|null|undefined} nameSpellings
 * @param {object} [previousTag]
 * @returns {string[]}
 */
function wrapClipActions(place, frameIndex, hostSpriteId, diagnostics, sharedAvm1Runtime, nameSpellings, previousTag, bodies) {
  const name = String(place.name || '');
  const depth = Number.isInteger(place.depth) ? place.depth : null;
  if ((!name && depth == null) || !place.clipActions?.length) return [];
  const nameLit = JSON.stringify(name);
  const charId = place.characterId != null ? (place.characterId | 0) : null;
  /** @type {string[]} */
  const out = [];

  for (let i = 0; i < place.clipActions.length; i++) {
    const ca = place.clipActions[i];
    if (!ca || !ca.bytecode || !ca.bytecode.length) continue;
    const handlers = CLIP_EVENT_HANDLERS.filter(([bit]) => (ca.eventFlags & bit) !== 0).map(([, n]) => n);
    if (!handlers.length) continue;

    const { bytecode, entryOffset } = linkedActionSource(ca.bytecode, previousTag, ca.bytecodeOffset ?? null, place.clipActionTagLength);
    const meta = transpileAvm1WithMeta(bytecode, diagnostics, {
      entryOffset,
      timelineDeclarations: true,
      clipActionScope: true,
      sharedAvm1Runtime,
      nameSpellings,
      useRuntimeNumbers: true,
      label: `${name || `depth_${depth}`}_${handlers.join('_')}`,
    });
    if (!meta.js || !meta.js.trim()) continue;

    const label = `clip ${name || `depth ${depth}`} ${handlers.join('+')} @${frameIndex}`;
    const keyCode = ca.keyCode != null ? (ca.keyCode | 0) : 0;
    if (sharedAvm1Runtime) {
      // The runtime wraps the action per placement, so placements can share one body.
      const { definition, ref } = bodies ? bodies.share(meta.js, 'direct') : { definition: '', ref: `function () {\n${indent(meta.js)}\n}` };
      out.push(
        `/* ${label} */\n${definition}` +
        `_avm1ClipAction(${hostSpriteId}, ${frameIndex}, ${nameLit}, ${charId}, ${ca.eventFlags | 0}, ${keyCode}, ${i}, ${ref}, ${depth});`
      );
      continue;
    }

    const body =
      `var mc = _resolveAvm1ActionClip(this, ${hostSpriteId}, ${depth}, ${nameLit}, ${charId}, cloneSource, clone);\n` +
      `if (!mc) return;\n` +
      `var _fn = function () {\n${indent(meta.js)}\n};\n` +
      `_avm1InstallClipAction(mc, ${ca.eventFlags | 0}, ${JSON.stringify(`${keyCode}:${frameIndex}:${i}`)}, _fn, initializeOnly);`;

    const wrapped = wrapAvm1Script(label, body, {
      frameIndex,
      spriteId: hostSpriteId,
      clipRegistration: ca.eventFlags | 0,
      placementDepth: depth,
    });
    out.push(wrapped);
  }
  return out;
}
