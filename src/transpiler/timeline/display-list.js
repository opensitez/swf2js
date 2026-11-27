/**
 * @fileoverview Build timeline frames + character table from decoded SWF tags.
 */

import { decodeTag } from '../../decoder/tag-decoder.js';
import { decodeShape, decodeMorphShape } from '../../decoder/shape-decoder.js';
import { decodeButton } from '../../decoder/button-decoder.js';
import { BitReader } from '../../parser/bit-reader.js';

/**
 * @typedef {Object} PlaceMutation
 * @property {number} depth
 * @property {number} [characterId]
 * @property {{ a: number, b: number, c: number, d: number, tx: number, ty: number }} [matrix]
 * @property {string} [name]
 * @property {boolean} [move]
 */

/**
 * @typedef {Object} TimelineFrame
 * @property {number} frameIndex
 * @property {PlaceMutation[]} places
 * @property {number[]} removes
 * @property {number[]} [sounds] - StartSound character ids for this frame
 * @property {string} [label]
 */

/**
 * @typedef {Object} CharacterInfo
 * @property {string} type - bitmap | shape | sprite | button | text | other
 * @property {number} [assetId] - bitmap asset id (== characterId)
 * @property {{ x: number, y: number, w: number, h: number }} [bounds] - pixels
 * @property {string} [color] - placeholder fill for buttons/text
 * @property {object[]} [draws] - shape path draw list (from shape-decoder)
 * @property {boolean} [evenOdd]
 * @property {{ characterId: number, matrix: object }} [buttonUp] - DefineButton up-state
 * @property {TimelineFrame[]} [frames] - sprite timeline
 * @property {number} [frameCount]
 */

/**
 * @param {object[]} tags - decoded root tags
 * @param {import('../../decoder/symbol-table.js').SymbolTable} symbolTable
 * @param {object} [diagnostics]
 * @returns {{ frames: TimelineFrame[], characters: Record<string, CharacterInfo> }}
 */
export function buildDisplayList(tags, symbolTable, diagnostics = null) {
  const frames = buildFramesFromTags(tags);
  const sceneTag = (tags || []).find((tag) => tag && tag.type === 'SceneAndFrameLabels');
  const rawScenes = sceneTag?.scenes?.length ? sceneTag.scenes : [{ offset: 0, name: 'Scene 1' }];
  const scenes = rawScenes.map((scene, index) => ({
    name: scene.name || `Scene ${index + 1}`,
    offset: scene.offset | 0,
    numFrames: Math.max(0, (rawScenes[index + 1]?.offset ?? frames.length) - (scene.offset | 0)),
  }));
  for (const label of sceneTag?.labels || []) {
    if (frames[label.frame | 0]) frames[label.frame | 0].label = label.name;
  }
  /** @type {Record<string, CharacterInfo>} */
  const characters = {};

  for (const id of symbolTable.ids()) {
    const char = symbolTable.get(id);
    if (!char) continue;
    characters[String(id)] = characterInfoFromDefine(char, diagnostics, symbolTable);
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
  /** @type {number[]} */
  let sounds = [];
  /** @type {string|undefined} */
  let label;

  for (const tag of tags) {
    if (!tag || !tag.type) continue;

    if (tag.type === 'FrameLabel') {
      label = tag.name;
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

    if (tag.type === 'RemoveObject' || tag.type === 'RemoveObject2') {
      removes.push(tag.depth | 0);
      continue;
    }

    if (tag.type === 'StartSound' && tag.soundId != null) {
      sounds.push(tag.soundId | 0);
      continue;
    }

    if (tag.type === 'ShowFrame') {
      /** @type {TimelineFrame} */
      const frame = {
        frameIndex: frames.length,
        places,
        removes,
        label,
      };
      if (sounds.length) frame.sounds = sounds;
      frames.push(frame);
      places = [];
      removes = [];
      sounds = [];
      label = undefined;
    }
  }

  // Trailing mutations without ShowFrame — still one frame (common for single-frame SWFs)
  if (places.length || removes.length || sounds.length || frames.length === 0) {
    if (places.length || removes.length || sounds.length || label) {
      /** @type {TimelineFrame} */
      const frame = {
        frameIndex: frames.length,
        places,
        removes,
        label,
      };
      if (sounds.length) frame.sounds = sounds;
      frames.push(frame);
    } else if (frames.length === 0) {
      frames.push({ frameIndex: 0, places: [], removes: [] });
    }
  }

  return frames;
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
    if (!tag || tag.type !== 'SymbolClass' || !tag.rawData) continue;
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
  if (tag.name) p.name = String(tag.name);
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
  for (const key of ['ratio', 'clipDepth', 'blendMode', 'visible']) {
    if (tag[key] != null) p[key] = tag[key];
  }
  if (tag.colorTransform) p.colorTransform = { ...tag.colorTransform };
  return p;
}

/**
 * @param {object} char
 * @param {object|null} diagnostics
 * @returns {CharacterInfo}
 */
function characterInfoFromDefine(char, diagnostics, symbolTable) {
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
        const morph = decodeMorphShape(char.rawData, char.version || 1);
        return {
          type: 'shape',
          bounds: boundsToPixels(morph.startBounds),
          morph: { startDraws: morph.startDraws, endDraws: morph.endDraws },
          draws: morph.startDraws,
        };
      } catch (err) {
        diagnostics?.warn?.(`MorphShape ${char.characterId} decode failed: ${err.message}`, 'transpile', { characterId: char.characterId });
        return { type: 'shape', bounds: boundsToPixels(char.bounds), draws: [] };
      }
    }
    case 'Sprite': {
      const decoded = (char.tags || []).map((raw) => {
        try {
          return decodeTag(raw, null, diagnostics);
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
      return {
        type: 'sprite',
        frameCount: char.frameCount || frames.length || 1,
        frames,
      };
    }
    case 'Button': {
      try {
        const btn = decodeButton(char.rawData, char.version || 2);
        return {
          type: 'button',
          buttonStates: Object.fromEntries(['up', 'over', 'down', 'hit'].map((state) => [state,
            btn[state] ? {
              characterId: btn[state].characterId,
              depth: btn[state].depth,
              matrix: {
                a: num(btn[state].matrix?.a, 1), b: num(btn[state].matrix?.b, 0),
                c: num(btn[state].matrix?.c, 0), d: num(btn[state].matrix?.d, 1),
                tx: num(btn[state].matrix?.tx, 0), ty: num(btn[state].matrix?.ty, 0),
              },
            } : null])),
          buttonUp: btn.up
            ? {
                characterId: btn.up.characterId,
                matrix: {
                  a: num(btn.up.matrix?.a, 1),
                  b: num(btn.up.matrix?.b, 0),
                  c: num(btn.up.matrix?.c, 0),
                  d: num(btn.up.matrix?.d, 1),
                  tx: num(btn.up.matrix?.tx, 0),
                  ty: num(btn.up.matrix?.ty, 0),
                },
              }
            : undefined,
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
        const value = (record.glyphs || []).map((glyph) => {
          const code = font?.codes?.[glyph.glyphIndex];
          const cp = code == null ? glyph.glyphIndex : code;
          try { return String.fromCodePoint(cp); } catch (_) { return '\uFFFD'; }
        }).join('');
        return {
          text: value,
          x: (record.x || 0) / 20,
          y: (record.y || 0) / 20,
          font: font?.name || 'Arial',
          fontSize: Math.max(1, (record.fontHeight || 240) / 20),
          color: record.color || '#000000',
        };
      });
      const plainText = textRuns.map((run) => run.text).join('');
      const firstRun = textRuns.find((run) => run.text) || textRuns[0] || { fontSize: 12, color: '#000000' };
      const textBounds = boundsToPixels(char.bounds) || { x: 0, y: 0, w: 80, h: 16 };
      const richText = textRuns.map((run) => `<span style="position:absolute;left:${run.x - textBounds.x}px;top:${run.y - textBounds.y}px;white-space:pre;font-family:&quot;${escapeTextHtml(run.font)}&quot;;font-size:${run.fontSize}px;color:${escapeTextHtml(run.color)}">${escapeTextHtml(run.text)}</span>`).join('');
      return {
        type: 'text',
        kind: 'static',
        bounds: textBounds,
        matrix: char.matrix || undefined,
        color: firstRun.color,
        text: plainText,
        html: !!richText,
        htmlText: richText,
        fontSize: firstRun.fontSize,
        readOnly: true,
        editable: false,
      };
    case 'EditText': {
      const fontSize = Math.max(8, Math.round((char.fontHeight || 240) / 20));
      return {
        type: 'text',
        kind: 'edit',
        bounds: boundsToPixels(char.bounds) || { x: 0, y: 0, w: 80, h: 16 },
        color: char.color || '#ffffff',
        text: char.initialText != null ? String(char.initialText).replace(/\r\n/g, '\n').replace(/\r/g, '\n') : '',
        fontSize,
        readOnly: !!char.readOnly,
        editable: !char.readOnly,
        multiline: !!char.multiline,
        html: !!char.html,
        variableName: char.variableName || '',
      };
    }
    case 'Font':
      // Fonts are never drawn as stage stubs
      return { type: 'font', name: char.name || '' };
    default:
      return { type: 'other', color: colorForId(char.characterId) };
  }
}

/**
 * @param {import('../../model/swf-document.js').Rect|undefined} bounds
 * @returns {{ x: number, y: number, w: number, h: number }|undefined}
 */
function boundsToPixels(bounds) {
  if (!bounds) return undefined;
  const x = (bounds.xMin || 0) / 20;
  const y = (bounds.yMin || 0) / 20;
  const w = Math.max(1, ((bounds.xMax || 0) - (bounds.xMin || 0)) / 20);
  const h = Math.max(1, ((bounds.yMax || 0) - (bounds.yMin || 0)) / 20);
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

function escapeTextHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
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
