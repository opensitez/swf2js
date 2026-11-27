/**
 * @fileoverview Pretty_Printer — formats a parsed SwfDocument as human-readable text.
 * Used for debugging parse output.
 */

/** @import { SwfDocument } from '../model/swf-document.js' */
/** @import { SymbolTable } from '../decoder/symbol-table.js' */

/**
 * @param {SwfDocument} doc
 * @param {import('../decoder/symbol-table.js').SymbolTable} [symbolTable]
 * @returns {string}
 */
export function prettyPrint(doc, symbolTable) {
  const lines = [];
  const { header } = doc;

  lines.push('SWF Document');
  lines.push(`  signature  : ${header.signature}`);
  lines.push(`  version    : ${header.version}`);
  lines.push(`  frameSize  : ${twips(header.frameSize.xMax)} x ${twips(header.frameSize.yMax)} px`);
  lines.push(`  frameRate  : ${header.frameRate.toFixed(2)} fps`);
  lines.push(`  frameCount : ${header.frameCount}`);
  lines.push(`  tags       : ${doc.tags.length}`);
  lines.push('');

  for (let i = 0; i < doc.tags.length; i++) {
    const raw = doc.tags[i];
    lines.push(formatTag(raw, i, symbolTable));
  }

  return lines.join('\n');
}

/**
 * @param {import('../model/swf-document.js').RawTag} raw
 * @param {number} index
 * @param {import('../decoder/symbol-table.js').SymbolTable} [symbolTable]
 * @returns {string}
 */
function formatTag(raw, index, symbolTable) {
  const name = TAG_NAMES[raw.code] ?? `Unknown(${raw.code})`;
  const prefix = `  [${String(index).padStart(4, '0')}] ${name.padEnd(32)} (code=${raw.code}, len=${raw.length})`;

  // Annotate character-definition tags
  const charId = getCharacterId(raw);
  if (charId !== undefined) {
    return `${prefix}  charId=${charId}`;
  }

  // Annotate PlaceObject tags with depth + charId
  if (raw.code === 4 || raw.code === 26 || raw.code === 70) {
    try {
      const info = parsePlaceInfo(raw);
      const parts = [`depth=${info.depth}`];
      if (info.characterId !== undefined) parts.push(`charId=${info.characterId}`);
      if (info.matrix) parts.push(`matrix=[${info.matrix.a.toFixed(2)},${info.matrix.d.toFixed(2)},tx=${info.matrix.tx},ty=${info.matrix.ty}]`);
      return `${prefix}  ${parts.join(' ')}`;
    } catch (_) {}
  }

  return prefix;
}

/**
 * Quick character ID extraction without full decoding.
 * @param {import('../model/swf-document.js').RawTag} raw
 * @returns {number|undefined}
 */
function getCharacterId(raw) {
  const CHAR_ID_TAGS = new Set([
    2, 22, 32, 83,   // DefineShape 1-4
    46, 84,          // DefineMorphShape 1-2
    6, 21, 35, 90,   // DefineBits/JPEG
    20, 36,          // DefineBitsLossless 1-2
    14,              // DefineSound
    39,              // DefineSprite
    10, 48, 75, 91,  // DefineFont 1-4
    11, 33,          // DefineText 1-2
    37,              // DefineEditText
    7, 34,           // DefineButton 1-2
    60,              // DefineVideoStream
  ]);
  if (!CHAR_ID_TAGS.has(raw.code)) return undefined;
  if (raw.data.length < 2) return undefined;
  return raw.data[0] | (raw.data[1] << 8);
}

/**
 * @param {import('../model/swf-document.js').RawTag} raw
 */
function parsePlaceInfo(raw) {
  const data = raw.data;
  if (raw.code === 4) {
    // PlaceObject1: characterId UI16, depth UI16, matrix...
    const characterId = data[0] | (data[1] << 8);
    const depth = data[2] | (data[3] << 8);
    return { characterId, depth, matrix: undefined };
  } else if (raw.code === 26 || raw.code === 70) {
    // PlaceObject2/3: flags UI8, depth UI16
    const depth = data[1] | (data[2] << 8);
    const flags = data[0];
    const hasCharId = !!(flags & 0x02);
    const characterId = hasCharId ? (data[3] | (data[4] << 8)) : undefined;
    return { characterId, depth, matrix: undefined };
  }
  return { depth: 0 };
}

/** @param {number} twipsVal @returns {number} */
function twips(twipsVal) {
  return (twipsVal / 20).toFixed(0);
}

/** Human-readable names for the most common SWF tag codes */
const TAG_NAMES = {
  0: 'End', 1: 'ShowFrame', 2: 'DefineShape', 4: 'PlaceObject',
  5: 'RemoveObject', 6: 'DefineBits', 7: 'DefineButton', 8: 'JPEGTables',
  9: 'SetBackgroundColor', 10: 'DefineFont', 11: 'DefineText', 12: 'DoAction',
  13: 'DefineFontInfo', 14: 'DefineSound', 15: 'StartSound', 17: 'DefineButtonSound',
  18: 'SoundStreamHead', 19: 'SoundStreamBlock', 20: 'DefineBitsLossless',
  21: 'DefineBitsJPEG2', 22: 'DefineShape2', 23: 'DefineButtonCxform',
  24: 'Protect', 26: 'PlaceObject2', 28: 'RemoveObject2', 32: 'DefineShape3',
  33: 'DefineText2', 34: 'DefineButton2', 35: 'DefineBitsJPEG3',
  36: 'DefineBitsLossless2', 37: 'DefineEditText', 39: 'DefineSprite',
  43: 'FrameLabel', 45: 'SoundStreamHead2', 46: 'DefineMorphShape',
  48: 'DefineFont2', 56: 'ExportAssets', 57: 'ImportAssets', 59: 'DoInitAction',
  60: 'DefineVideoStream', 61: 'VideoFrame', 62: 'DefineFontInfo2',
  64: 'EnableDebugger2', 65: 'ScriptLimits', 66: 'SetTabIndex',
  69: 'FileAttributes', 70: 'PlaceObject3', 71: 'ImportAssets2',
  73: 'DefineFontAlignZones', 74: 'CSMTextSettings', 75: 'DefineFont3',
  76: 'SymbolClass', 77: 'Metadata', 78: 'DefineScalingGrid',
  82: 'DoABC', 83: 'DefineShape4', 84: 'DefineMorphShape2',
  86: 'DefineSceneAndFrameLabelData', 87: 'DefineBinaryData',
  88: 'DefineFontName', 89: 'StartSound2', 90: 'DefineBitsJPEG4',
  91: 'DefineFont4', 93: 'EnableTelemetry',
};
