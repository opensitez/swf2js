/**
 * @fileoverview Build timeline frames + character table from decoded SWF tags.
 */

import { decodeTag } from '../../decoder/tag-decoder.js';
import { TAG } from '../../decoder/tag-types.js';
import { decodeShape, decodeMorphShape } from '../../decoder/shape-decoder.js';
import { decodeButton } from '../../decoder/button-decoder.js';
import { BitReader } from '../../parser/bit-reader.js';
import { transpileAvm1WithMeta } from '../avm1/avm1-transpiler.js';
import { OP } from '../avm1/avm1-opcodes.js';
import { DiagnosticsCollector } from '../../util/diagnostics.js';

/**
 * @typedef {Object} PlaceMutation
 * @property {number} depth
 * @property {number} [characterId]
 * @property {{ a: number, b: number, c: number, d: number, tx: number, ty: number }} [matrix]
 * @property {string} [name]
 * @property {boolean} [move]
 * @property {number} [tabIndex] - Standalone SetTabIndex mutation at this depth
 * @property {boolean} [remove] - Removal in the ordered depth mutations
 * @property {number} [removeCharacterId] - Character match required by legacy RemoveObject
 */

/**
 * @typedef {Object} TimelineFrame
 * @property {number} frameIndex
 * @property {PlaceMutation[]} places
 * @property {number[]} removes - Unconditional removals before the ordered mutations
 * @property {Array<{soundId?:number,soundClassName?:string,soundInfo:object}>} [sounds] - Event sounds for this frame
 * @property {string} [label]
 * @property {string[]} [labels] - All names when more than one names the same frame
 * @property {string[]} [namedAnchors]
 */

/**
 * @typedef {Object} CharacterInfo
 * @property {string} type - bitmap | shape | sprite | button | text | other
 * @property {number} [assetId] - bitmap asset id (== characterId)
 * @property {{ x: number, y: number, w: number, h: number }} [bounds] - pixels
 * @property {string} [color] - placeholder fill for buttons/text
 * @property {object[]} [draws] - shape path draw list (from shape-decoder)
 * @property {boolean} [evenOdd]
 * @property {{ up: object[], over: object[], down: object[] }} [buttonStates] - Depth-ordered visual records
 * @property {TimelineFrame[]} [frames] - sprite timeline
 * @property {number} [frameCount]
 * @property {{ x: number, y: number, w: number, h: number }} [scalingGrid] - 9-slice center in pixels
 */

/**
 * @param {object[]} tags - decoded root tags
 * @param {import('../../decoder/symbol-table.js').SymbolTable} symbolTable
 * @param {object} [diagnostics]
 * @param {object} [opts]
 * @param {boolean} [opts.sharedAvm1Runtime=false]
 * @param {number} [opts.swfVersion]
 * @param {Map<number, string[]>} [opts.legacyButtonScripts]
 * @returns {{ frames: TimelineFrame[], characters: Record<string, CharacterInfo> }}
 */
export function buildDisplayList(tags, symbolTable, diagnostics = null, opts = {}) {
  const frames = buildFramesFromTags(tags);
  const sceneTag = (tags || []).find((tag) => tag && tag.type === 'SceneAndFrameLabels');
  const rawScenes = sceneTag?.scenes?.length ? sceneTag.scenes : [{ offset: 0, name: 'Scene 1' }];
  const scenes = rawScenes.map((scene, index) => ({
    name: scene.name || `Scene ${index + 1}`,
    offset: scene.offset | 0,
    numFrames: Math.max(0, (rawScenes[index + 1]?.offset ?? frames.length) - (scene.offset | 0)),
  }));
  for (const label of sceneTag?.labels || []) {
    const frame = frames[label.frame | 0];
    if (frame) addFrameLabel(frame, label.name);
  }
  /** @type {Record<string, CharacterInfo>} */
  const characters = {};
  const fontClasses = new Map(buildSymbolClasses(tags)
    .filter(({ id }) => symbolTable.get(id)?.type === 'Font')
    .map(({ id, name }) => [name.replace('::', '.'), id]));
  const { buttonSounds, buttonColorTransforms } = buttonSupplementaryTags(tags, symbolTable, diagnostics);
  for (const id of symbolTable.ids()) {
    const char = symbolTable.get(id);
    if (!char) continue;
    if (char.type === 'Sprite') {
      for (const raw of char.tags || []) {
        if (raw.code !== TAG.DefineButtonSound && raw.code !== TAG.DefineButtonCxform) continue;
        try {
          const tag = decodeTag(raw);
          if (tag.type === 'ButtonSound') buttonSounds.push(tag);
          else buttonColorTransforms.set(tag.buttonId, tag.colorTransforms);
        } catch (err) {
          diagnostics?.warn?.(`Sprite ${id} button supplementary tag decode failed: ${err.message}`, 'transpile');
        }
      }
    }
  }
  for (const id of symbolTable.ids()) {
    const char = symbolTable.get(id);
    if (!char) continue;
    characters[String(id)] = characterInfoFromDefine(char, diagnostics, symbolTable, opts, fontClasses, buttonColorTransforms.get(id));
  }
  for (const { buttonId, sounds } of buttonSounds) {
    const button = characters[buttonId];
    if (button?.type === 'button') button.buttonSounds = sounds;
  }
  for (const [id, grid] of scalingGrids(tags)) {
    const character = characters[id];
    if (character?.type === 'sprite' || character?.type === 'button') character.scalingGrid = grid;
  }

  // Ensure every PlaceObject characterId has an entry (even if define missing)
  for (const frame of frames) {
    for (const p of frame.places) {
      if (p.characterId == null) continue;
      const key = String(p.characterId);
      if (!characters[key]) {
        characters[key] = { type: 'other', color: colorForId(p.characterId) };
        diagnostics?.warn?.(
          `PlaceObject references missing character ${p.characterId}`,
          'transpile',
          { characterId: p.characterId }
        );
      }
    }
  }

  // Nested sprite places may reference characters — already in table from defines
  for (const info of Object.values(characters)) {
    if (info.type !== 'sprite' || !info.frames) continue;
    for (const frame of info.frames) {
      for (const p of frame.places) {
        if (p.characterId == null) continue;
        const key = String(p.characterId);
        if (!characters[key]) {
          characters[key] = { type: 'other', color: colorForId(p.characterId) };
        }
      }
    }
  }

  return { frames, characters, scenes };
}

function addFrameLabel(frame, name) {
  if (frame.label != null && frame.label !== name) {
    const labels = frame.labels ?? (frame.labels = [frame.label]);
    if (!labels.includes(name)) labels.push(name);
  }
  frame.label = name;
}

/**
 * @param {object[]} tags
 * @returns {TimelineFrame[]}
 */
export function buildFramesFromTags(tags) {
  /** @type {TimelineFrame[]} */
  const frames = [];
  /** @type {PlaceMutation[]} */
  let places = [];
  /** @type {number[]} */
  let removes = [];
  /** @type {TimelineFrame['sounds']} */
  let sounds = [];
  let streamHead = null;
  let streamBlocks = [];
  let frameLabels = { label: undefined };
  let namedAnchors = [];

  for (const tag of tags) {
    if (!tag || !tag.type) continue;

    if (tag.type === 'FrameLabel') {
      addFrameLabel(frameLabels, tag.name);
      if (tag.namedAnchor && tag.name) namedAnchors.push(tag.name);
      continue;
    }

    if (
      tag.type === 'PlaceObject' ||
      tag.type === 'PlaceObject2' ||
      tag.type === 'PlaceObject3'
    ) {
      places.push(serializePlace(tag));
      continue;
    }

    if (tag.type === 'SetTabIndex') {
      places.push({ depth: tag.depth, tabIndex: tag.tabIndex });
      continue;
    }

    if (tag.type === 'RemoveObject' || tag.type === 'RemoveObject2') {
      const depth = tag.depth | 0;
      if (tag.type === 'RemoveObject') {
        places.push({ depth, remove: true, removeCharacterId: tag.characterId });
      } else if (places.length) {
        places.push({ depth, remove: true });
      } else {
        removes.push(depth);
      }
      continue;
    }

    if (tag.type === 'StartSound' && tag.soundId != null) {
      sounds.push({ soundId: tag.soundId | 0, soundInfo: tag.soundInfo || {} });
      continue;
    }
    if (tag.type === 'StartSound2' && tag.soundClassName) {
      sounds.push({ soundClassName: tag.soundClassName, soundInfo: tag.soundInfo || {} });
      continue;
    }

    if (tag.type === 'SoundStreamHead') {
      streamHead = tag;
      continue;
    }

    if (tag.type === 'SoundStreamBlock') {
      if (streamHead) {
        let sampleCount = tag.sampleCount;
        let seekSamples = tag.seekSamples;
        if (streamHead.streamCompression === 2 && (sampleCount == null || seekSamples == null)) {
          const bytes = tag.rawData || new Uint8Array(0);
          if (bytes.length >= 4) {
            sampleCount = bytes[0] | (bytes[1] << 8);
            seekSamples = (bytes[2] | (bytes[3] << 8));
            if (seekSamples & 0x8000) seekSamples -= 0x10000;
          }
        }
        streamBlocks.push({ ...tag, sampleCount, seekSamples });
      }
      continue;
    }

    if (tag.type === 'ShowFrame') {
      /** @type {TimelineFrame} */
      const frame = {
        frameIndex: frames.length,
        places,
        removes,
        ...frameLabels,
      };
      if (namedAnchors.length) frame.namedAnchors = namedAnchors;
      if (sounds.length) frame.sounds = sounds;
      if (streamHead) frame.streamHead = streamHead;
      if (streamBlocks.length) {
        frame.streamBlocks = streamBlocks;
        const block = streamBlocks[0];
        if (streamHead.streamCompression === 2 && block.sampleCount != null && block.seekSamples != null) {
          frame.streamSeek = { sampleCount: block.sampleCount, seekSamples: block.seekSamples };
        }
      }
      frames.push(frame);
      places = [];
      removes = [];
      sounds = [];
      streamBlocks = [];
      frameLabels = { label: undefined };
      namedAnchors = [];
    }
  }

  // Trailing mutations without ShowFrame — still one frame (common for single-frame SWFs)
  if (places.length || removes.length || sounds.length || frames.length === 0) {
    if (places.length || removes.length || sounds.length || frameLabels.label) {
      /** @type {TimelineFrame} */
      const frame = {
        frameIndex: frames.length,
        places,
        removes,
        ...frameLabels,
      };
      if (namedAnchors.length) frame.namedAnchors = namedAnchors;
      if (sounds.length) frame.sounds = sounds;
      if (streamHead) frame.streamHead = streamHead;
      if (streamBlocks.length) {
        frame.streamBlocks = streamBlocks;
        const block = streamBlocks[0];
        if (streamHead.streamCompression === 2 && block.sampleCount != null && block.seekSamples != null) {
          frame.streamSeek = { sampleCount: block.sampleCount, seekSamples: block.seekSamples };
        }
      }
      frames.push(frame);
    } else if (frames.length === 0) {
      frames.push({ frameIndex: 0, places: [], removes: [] });
    }
  }

  return frames;
}

/** Scaling rectangles in the local pixel coordinates of their symbols. */
export function scalingGrids(tags) {
  const grids = new Map();
  for (const tag of tags ?? []) {
    if (tag?.type !== 'DefineScalingGrid' || !tag.splitter) continue;
    const { xMin, xMax, yMin, yMax } = tag.splitter;
    if (xMax > xMin && yMax > yMin) {
      grids.set(tag.characterId, { x: xMin / 20, y: yMin / 20, w: (xMax - xMin) / 20, h: (yMax - yMin) / 20 });
    }
  }
  return grids;
}

/** Collect legacy button color transforms and sound transitions, including nested definitions. */
export function buttonSupplementaryTags(tags, symbolTable, diagnostics) {
  const buttonSounds = (tags || []).filter(tag => tag?.type === 'ButtonSound');
  const buttonColorTransforms = new Map((tags || [])
    .filter(tag => tag?.type === 'ButtonColorTransforms')
    .map(tag => [tag.buttonId, tag.colorTransforms]));

  return { buttonSounds, buttonColorTransforms };
}

/**
 * Parse SymbolClass tag → linkage map (characterId 0 = document class).
 * @param {object[]} tags
 * @returns {{ id: number, name: string }[]}
 */
export function buildSymbolClasses(tags) {
  /** @type {{ id: number, name: string }[]} */
  const out = [];
  for (const tag of tags) {
    if (tag?.type !== 'SymbolClass') continue;
    if (tag.classes) { out.push(...tag.classes); continue; }
    if (!tag.rawData) continue;
    try {
      const r = new BitReader(tag.rawData);
      const n = r.readUI16();
      for (let i = 0; i < n && !r.eof; i++) {
        const id = r.readUI16();
        const name = r.readString();
        if (name) out.push({ id, name });
      }
    } catch (_) {
      /* skip malformed */
    }
  }
  return out;
}

/**
 * Parse ExportAssets tags → AVM1 attachMovie linkage (name → characterId).
 * @param {object[]} tags
 * @returns {{ id: number, name: string }[]}
 */
export function buildExportAssets(tags) {
  /** @type {{ id: number, name: string }[]} */
  const out = [];
  const seen = new Set();
  for (const tag of tags) {
    if (!tag || tag.type !== 'ExportAssets' || !tag.assets) continue;
    for (const a of tag.assets) {
      if (!a || !a.name) continue;
      const key = a.name + '#' + (a.id | 0);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: a.id | 0, name: String(a.name) });
    }
  }
  return out;
}

/**
 * @param {object} tag
 * @returns {PlaceMutation}
 */
function serializePlace(tag) {
  /** @type {PlaceMutation} */
  const p = {
    depth: tag.depth | 0,
    move: !!tag.move,
  };
  if (tag.characterId != null) p.characterId = tag.characterId | 0;
  if (tag.name != null) p.name = String(tag.name);
  if (tag.matrix) {
    p.matrix = {
      a: num(tag.matrix.a, 1),
      b: num(tag.matrix.b, 0),
      c: num(tag.matrix.c, 0),
      d: num(tag.matrix.d, 1),
      tx: num(tag.matrix.tx, 0),
      ty: num(tag.matrix.ty, 0),
    };
  }
  for (const key of ['ratio', 'clipDepth', 'blendMode', 'visible', 'filters', 'className', 'hasImage', 'cacheAsBitmap', 'opaqueBackground']) {
    if (tag[key] != null) p[key] = tag[key];
  }
  if (tag.colorTransform) p.colorTransform = { ...tag.colorTransform };
  return p;
}

function fontFaceStyle(font) {
  // FontInfo puts WideCodes below the style bits, unlike DefineFont2/3.
  const flags = font?.version === 1 ? font.fontInfoFlags >> 1 : font?.flags;
  return { bold: flags & 1 ? true : undefined, italic: flags & 2 ? true : undefined };
}

/**
 * @param {object} char
 * @param {object|null} diagnostics
 * @returns {CharacterInfo}
 */
function characterInfoFromDefine(char, diagnostics, symbolTable, opts, fontClasses, buttonColorTransforms) {
  switch (char.type) {
    case 'Bitmap':
      return { type: 'bitmap', assetId: char.characterId | 0 };
    case 'Shape': {
      try {
        const decoded = decodeShape(char.rawData, char.version || 1);
        return {
          type: 'shape',
          bounds: boundsToPixels(decoded.bounds || char.bounds),
          draws: decoded.draws,
          evenOdd: decoded.evenOdd,
        };
      } catch (err) {
        diagnostics?.warn?.(
          `Shape ${char.characterId} decode failed: ${err.message}`,
          'transpile',
          { characterId: char.characterId }
        );
        return {
          type: 'shape',
          bounds: boundsToPixels(char.bounds),
          draws: [],
        };
      }
    }
    case 'MorphShape': {
      try {
        const refs = [];
        const morph = decodeMorphShape(char.rawData, char.version || 1, refs);
        const character = {
          type: 'shape',
          bounds: boundsToPixels(morph.startBounds, 0),
          morph: {
            startDraws: morph.startDraws, endDraws: morph.endDraws,
            endBounds: boundsToPixels(morph.endBounds, 0),
            ...(morph.startEdgeBounds && { startEdgeBounds: boundsToPixels(morph.startEdgeBounds, 0) }),
          },
          draws: morph.startDraws,
        };
        // Preserve the original paired edge records for a native writer without
        // including their binary copy in a generated HTML display list.
        Object.defineProperty(character, 'nativeMorph', { value: { rawData: char.rawData,
          version: char.version || 1, dependencies: refs.map(ref => ref.id) } });
        return character;
      } catch (err) {
        diagnostics?.warn?.(`MorphShape ${char.characterId} decode failed: ${err.message}`, 'transpile', { characterId: char.characterId });
        return { type: 'shape', bounds: boundsToPixels(char.bounds), draws: [] };
      }
    }
    case 'Sprite': {
      const labelContext = opts.swfVersion == null ? null : { header: { version: opts.swfVersion } };
      const decoded = (char.tags || []).map((raw) => {
        try {
          return decodeTag(raw, raw.code === TAG.FrameLabel ? labelContext : null, diagnostics);
        } catch (err) {
          diagnostics?.warn?.(
            `Failed to decode sprite ${char.characterId} child tag: ${err.message}`,
            'transpile',
            { characterId: char.characterId }
          );
          return { type: 'Unknown' };
        }
      });
      const frames = buildFramesFromTags(decoded);
      let buttonVisualStopFrame;
      let visualFrame = 0;
      for (const tag of decoded) {
        if (tag.type === 'ShowFrame') visualFrame++;
        if (tag.type !== 'DoAction') continue;
        const bytes = tag.bytecode;
        if (!bytes?.length || bytes[0] === OP.End) continue;
        if (bytes[0] !== OP.Stop || bytes.length > 1 && bytes[1] !== OP.End) {
          buttonVisualStopFrame = undefined;
          break;
        }
        buttonVisualStopFrame ??= visualFrame;
      }
      return {
        type: 'sprite',
        frameCount: char.frameCount || frames.length || 1,
        tagStreamBytes: char.tagStreamBytes,
        hasStream: frames.some((frame) => frame.streamBlocks?.length),
        frames,
        buttonVisualStopFrame,
      };
    }
    case 'Button': {
      try {
        const btn = decodeButton(char.rawData, char.version || 2, buttonColorTransforms);
        const actionDiagnostics = diagnostics || new DiagnosticsCollector();
        const compiledActions = opts.legacyButtonScripts?.get(char.characterId);
        const serializeButtonRecord = (record) => ({
          characterId: record.characterId,
          depth: record.depth,
          matrix: {
            a: num(record.matrix?.a, 1), b: num(record.matrix?.b, 0),
            c: num(record.matrix?.c, 0), d: num(record.matrix?.d, 1),
            tx: num(record.matrix?.tx, 0), ty: num(record.matrix?.ty, 0),
          },
          colorTransform: record.colorTransform,
          filters: record.filters,
          blendMode: record.blendMode,
        });
        return {
          type: 'button',
          trackAsMenu: btn.trackAsMenu,
          actions: btn.actions.map((action, index) => {
            if (compiledActions?.[index] != null) {
              return { conditions: action.conditions, script: compiledActions[index] };
            }
            const meta = transpileAvm1WithMeta(action.bytecode, actionDiagnostics, {
              timelineDeclarations: true,
              scopeLookup: true,
              sharedAvm1Runtime: opts.sharedAvm1Runtime,
              nameSpellings: opts.swfVersion >= 7 ? null : undefined,
              label: `button_${char.characterId}_action_${index}`,
            });
            return { conditions: action.conditions, script: meta.js };
          }),
          buttonHitStates: btn.hitStates.map(serializeButtonRecord),
          buttonStates: Object.fromEntries(['up', 'over', 'down'].map((state) => [state,
            btn.stateRecords[state].map(serializeButtonRecord).sort((a, b) => a.depth - b.depth)])),
        };
      } catch (err) {
        diagnostics?.warn?.(
          `Button ${char.characterId} decode failed: ${err.message}`,
          'transpile',
          { characterId: char.characterId }
        );
        return { type: 'button' };
      }
    }
    case 'Text':
      const textRuns = (char.records || []).map((record) => {
        const font = symbolTable?.get?.(record.fontId);
        const glyphs = (record.glyphs || []).map((glyph) => {
          const code = font?.codes?.[glyph.glyphIndex];
          const cp = code == null ? glyph.glyphIndex : code;
          let glyphText;
          try { glyphText = String.fromCodePoint(cp); } catch (_) { glyphText = '\uFFFD'; }
          return {
            glyphIndex: glyph.glyphIndex,
            advance: glyph.advance,
            hasOutline: !!font?.glyphs?.[glyph.glyphIndex]?.path?.length,
            text: glyphText,
          };
        });
        return {
          text: glyphs.map((glyph) => glyph.text).join(''),
          fontId: record.fontId,
          glyphs,
          x: (record.x || 0) / 20,
          y: (record.y || 0) / 20,
          font: font?.name || 'Arial',
          fontSize: Math.max(1, (record.fontHeight || 240) / 20),
          color: record.color || '#000000',
        };
      });
      const plainText = textRuns.map((run) => run.text).join('');
      const firstRun = textRuns.find((run) => run.text) || textRuns[0] || { fontSize: 12, color: '#000000' };
      const hasOutlineGlyphs = textRuns.some((run) => run.glyphs.length > 0) &&
        textRuns.every((run) => run.glyphs.every((glyph) => glyph.hasOutline || /^\s+$/u.test(glyph.text)));
      const textBounds = boundsToPixels(char.bounds) || { x: 0, y: 0, w: 80, h: 16 };
      const positionedRuns = textRuns.map(({ text: _text, glyphs, ...run }) => ({
        ...run,
        glyphs: glyphs.map(({ hasOutline: _hasOutline, ...glyph }) => glyph),
      }));
      return {
        type: 'text',
        kind: 'static',
        bounds: textBounds,
        matrix: char.matrix || undefined,
        color: firstRun.color,
        text: plainText,
        outlineGlyphRuns: hasOutlineGlyphs ? positionedRuns : undefined,
        fallbackGlyphRuns: hasOutlineGlyphs ? undefined : positionedRuns,
        fontSize: firstRun.fontSize,
        csmTextSettings: char.csmTextSettings,
        readOnly: true,
        editable: false,
      };
    case 'EditText': {
      const fontSize = (char.fontHeight || 240) / 20;
      const fontId = char.fontId || (char.fontClass && fontClasses.get(char.fontClass.replace('::', '.')));
      const font = symbolTable?.get?.(fontId);
      return {
        type: 'text',
        kind: 'edit',
        bounds: boundsToPixels(char.bounds) || { x: 0, y: 0, w: 80, h: 16 },
        color: char.color || '#ffffff',
        text: char.initialText != null ? String(char.initialText).replace(/\r\n/g, '\n').replace(/\r/g, '\n') : '',
        hasText: !!char.hasText,
        fontSize,
        font: font?.name || char.fontClass || 'Arial',
        ...fontFaceStyle(font),
        outlineFontId: char.useOutlines && fontId || undefined,
        csmTextSettings: char.csmTextSettings,
        readOnly: !!char.readOnly,
        editable: !char.readOnly,
        selectable: char.noSelect ? false : undefined,
        border: !!char.border,
        wasStatic: !!char.wasStatic,
        password: !!char.password,
        wordWrap: !!char.wordWrap,
        multiline: !!char.multiline,
        autoSize: char.autoSize && (opts.swfVersion ?? 6) >= 6 || undefined,
        html: !!char.html,
        maxLength: char.maxLength || 0,
        align: ['left', 'right', 'center', 'justify'][char.align | 0] || 'left',
        leftMargin: (char.leftMargin || 0) / 20,
        rightMargin: (char.rightMargin || 0) / 20,
        indent: (char.indent || 0) / 20,
        leading: (char.leading || 0) / 20,
        variableName: char.variableName || '',
      };
    }
    case 'Font':
      return { type: 'font', name: char.name || '', version: char.version || 1, glyphs: char.glyphs || [],
        codes: char.layout ? char.codes : undefined, layout: char.layout, ...fontFaceStyle(char) };
    default:
      return { type: 'other', color: colorForId(char.characterId) };
  }
}

/**
 * @param {import('../../model/swf-document.js').Rect|undefined} bounds
 * @returns {{ x: number, y: number, w: number, h: number }|undefined}
 */
function boundsToPixels(bounds, minimum = 1) {
  if (!bounds) return undefined;
  const x = (bounds.xMin || 0) / 20;
  const y = (bounds.yMin || 0) / 20;
  const w = Math.max(minimum, ((bounds.xMax || 0) - (bounds.xMin || 0)) / 20);
  const h = Math.max(minimum, ((bounds.yMax || 0) - (bounds.yMin || 0)) / 20);
  return { x, y, w, h };
}

/**
 * @param {number} id
 * @returns {string}
 */
function colorForId(id) {
  const n = (Number(id) * 2654435761) >>> 0;
  const r = 80 + (n & 0x7f);
  const g = 80 + ((n >> 8) & 0x7f);
  const b = 80 + ((n >> 16) & 0x7f);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * @param {unknown} v
 * @param {number} fallback
 * @returns {number}
 */
function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
