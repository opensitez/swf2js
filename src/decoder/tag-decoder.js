/**
 * @fileoverview Tag_Decoder — dispatches raw SWF tags to typed decoder functions,
 * populates the SymbolTable with character definitions.
 */

import { BitReader } from '../parser/bit-reader.js';
import { SymbolTable } from './symbol-table.js';
import { TAG } from './tag-types.js';
import { inflateSync } from 'zlib';

/** @import { SwfDocument, RawTag } from '../model/swf-document.js' */
/** @import { DiagnosticsCollector } from '../util/diagnostics.js' */

/**
 * Decode all tags in a SwfDocument.
 * @param {SwfDocument} doc
 * @param {DiagnosticsCollector} diagnostics
 * @returns {{ tags: object[], symbolTable: SymbolTable }}
 */
export function decode(doc, diagnostics) {
  const symbolTable = new SymbolTable();
  const tags = [];

  for (const rawTag of doc.tags) {
    try {
      const decoded = decodeTag(rawTag, doc, diagnostics);
      tags.push(decoded);

      // Register only character-definition tags (never PlaceObject / control tags)
      if (
        decoded &&
        decoded.characterId !== undefined &&
        CHARACTER_TYPES.has(decoded.type)
      ) {
        symbolTable.set(decoded.characterId, decoded);
      }
    } catch (err) {
      diagnostics.error(
        `Failed to decode tag code ${rawTag.code} at offset ${rawTag.offset}: ${err.message}`,
        'decode',
        { code: rawTag.code, offset: rawTag.offset }
      );
      tags.push({ type: 'Unknown', code: rawTag.code, data: rawTag.data });
    }
  }

  // FontInfo tags carry the code table for older DefineFont fonts and may also
  // supplement DefineFont2/3. Resolve them after all character definitions.
  for (const tag of tags) {
    if (tag && tag.type === 'FontSupplementary' && tag.fontId != null && tag.codes?.length) {
      const font = symbolTable.get(tag.fontId);
      if (font && (!font.codes || !font.codes.length)) font.codes = tag.codes;
      if (font && !font.name && tag.name) font.name = tag.name;
    }
  }

  return { tags, symbolTable };
}

/** Tag types that define reusable characters (eligible for SymbolTable). */
const CHARACTER_TYPES = new Set([
  'Shape', 'MorphShape', 'Bitmap', 'Sound', 'Sprite', 'Font',
  'Text', 'EditText', 'Button', 'VideoStream',
]);

/**
 * Decode a single raw tag (used for root tags and Sprite children).
 * @param {RawTag} raw
 * @param {SwfDocument|null} [doc]
 * @param {DiagnosticsCollector|null} [diagnostics]
 * @returns {object}
 */
export function decodeTag(raw, doc = null, diagnostics = null) {
  return decodeTagInner(raw, doc, diagnostics);
}

/**
 * Dispatch a single RawTag to its typed decoder.
 * @param {RawTag} raw
 * @param {SwfDocument|null} doc
 * @param {DiagnosticsCollector|null} diagnostics
 * @returns {object}
 */
function decodeTagInner(raw, doc, diagnostics) {
  const r = new BitReader(raw.data);

  switch (raw.code) {
    // --- Control tags ---
    case TAG.ShowFrame:
      return { type: 'ShowFrame' };

    case TAG.End:
      return { type: 'End' };

    case TAG.SetBackgroundColor:
      return { type: 'SetBackgroundColor', color: r.readRGB() };

    case TAG.FrameLabel:
      return { type: 'FrameLabel', name: r.readString() };

    case TAG.DefineSceneAndFrameLabelData:
      return decodeSceneAndFrameLabels(r);

    case TAG.FileAttributes:
      return { type: 'FileAttributes', flags: r.readUI32() };

    case TAG.Metadata:
      return { type: 'Metadata', xml: new TextDecoder().decode(raw.data) };

    case TAG.Protect:
      return { type: 'Protect' };

    case TAG.ScriptLimits:
      return { type: 'ScriptLimits', maxRecursionDepth: r.readUI16(), scriptTimeoutSeconds: r.readUI16() };

    // --- PlaceObject ---
    case TAG.PlaceObject:
      return decodePlaceObject1(r);

    case TAG.PlaceObject2:
      return decodePlaceObject2(r, doc && doc.header && doc.header.version);

    case TAG.PlaceObject3:
      return decodePlaceObject3(r, doc && doc.header && doc.header.version);

    // --- RemoveObject ---
    case TAG.RemoveObject:
      return { type: 'RemoveObject', characterId: r.readUI16(), depth: r.readUI16() };

    case TAG.RemoveObject2:
      return { type: 'RemoveObject2', depth: r.readUI16() };

    // --- ActionScript ---
    case TAG.DoAction:
      return { type: 'DoAction', bytecode: raw.data };

    case TAG.DoInitAction:
      return { type: 'DoInitAction', spriteId: r.readUI16(), bytecode: raw.data.slice(2) };

    case TAG.DoABC: {
      const flags = r.readUI32();
      const name = r.readString();
      const abcData = raw.data.slice(r.bytePos);
      return { type: 'DoABC', flags, name, abcData };
    }

    // --- Shape characters ---
    case TAG.DefineShape:
      return decodeDefineShape(r, raw.data, 1);

    case TAG.DefineShape2:
      return decodeDefineShape(r, raw.data, 2);

    case TAG.DefineShape3:
      return decodeDefineShape(r, raw.data, 3);

    case TAG.DefineShape4:
      return decodeDefineShape(r, raw.data, 4);

    // --- Morph shapes ---
    case TAG.DefineMorphShape:
      return { type: 'MorphShape', characterId: r.readUI16(), version: 1, rawData: raw.data };

    case TAG.DefineMorphShape2:
      return { type: 'MorphShape', characterId: r.readUI16(), version: 2, rawData: raw.data };

    // --- Bitmap characters ---
    case TAG.DefineBits:
      return { type: 'Bitmap', characterId: r.readUI16(), format: 'jpeg1', rawData: raw.data.slice(2) };

    case TAG.DefineBitsJPEG2:
      return { type: 'Bitmap', characterId: r.readUI16(), format: 'jpeg2', rawData: raw.data.slice(2) };

    case TAG.DefineBitsJPEG3: {
      const characterId = r.readUI16();
      const alphaDataOffset = r.readUI32();
      const imageStart = r.bytePos;
      const jpegData = raw.data.slice(imageStart, imageStart + alphaDataOffset);
      const alphaData = raw.data.slice(imageStart + alphaDataOffset);
      return { type: 'Bitmap', characterId, format: 'jpeg3', rawData: jpegData, alphaData };
    }

    case TAG.DefineBitsJPEG4: {
      const characterId = r.readUI16();
      const alphaDataOffset = r.readUI32();
      const deblockParam = r.readUI16();
      const imageStart = r.bytePos;
      const jpegData = raw.data.slice(imageStart, imageStart + alphaDataOffset);
      const alphaData = raw.data.slice(imageStart + alphaDataOffset);
      return { type: 'Bitmap', characterId, format: 'jpeg4', rawData: jpegData, alphaData, deblockParam };
    }

    case TAG.DefineBitsLossless:
      return decodeDefineBitsLossless(r, raw.data, 1, diagnostics);

    case TAG.DefineBitsLossless2:
      return decodeDefineBitsLossless(r, raw.data, 2, diagnostics);

    case TAG.JPEGTables:
      return { type: 'JPEGTables', data: raw.data };

    // --- Sound ---
    case TAG.DefineSound:
      return decodeDefineSound(r, raw.data);

    case TAG.StartSound:
      return { type: 'StartSound', soundId: r.readUI16(), soundInfo: raw.data.slice(2) };

    case TAG.StartSound2:
      return { type: 'StartSound2', soundClassName: r.readString(), soundInfo: raw.data.slice(r.bytePos) };

    case TAG.SoundStreamHead:
    case TAG.SoundStreamHead2:
      return { type: 'SoundStreamHead', rawData: raw.data };

    case TAG.SoundStreamBlock:
      return { type: 'SoundStreamBlock', rawData: raw.data };

    // --- Sprite ---
    case TAG.DefineSprite:
      return decodeDefineSprite(r, raw.data, doc);

    // --- Font ---
    case TAG.DefineFont:
      return { type: 'Font', characterId: r.readUI16(), version: 1, rawData: raw.data };

    case TAG.DefineFont2:
      return decodeDefineFont2(r, raw.data, 2);

    case TAG.DefineFont3:
      return decodeDefineFont2(r, raw.data, 3);

    case TAG.DefineFont4:
      return { type: 'Font', characterId: r.readUI16(), version: 4, rawData: raw.data };

    case TAG.DefineFontInfo:
    case TAG.DefineFontInfo2:
      return decodeFontInfo(r, raw.data, raw.code === TAG.DefineFontInfo2);

    case TAG.DefineFontAlignZones:
    case TAG.DefineFontName:
    case TAG.CSMTextSettings:
      return { type: 'FontSupplementary', code: raw.code, rawData: raw.data };

    // --- Text ---
    case TAG.DefineText:
      return decodeDefineText(r, raw.data, 1);

    case TAG.DefineText2:
      return decodeDefineText(r, raw.data, 2);

    case TAG.DefineEditText:
      return decodeDefineEditText(r, raw.data);

    // --- Button ---
    case TAG.DefineButton:
      return { type: 'Button', characterId: r.readUI16(), version: 1, rawData: raw.data };

    case TAG.DefineButton2:
      return { type: 'Button', characterId: r.readUI16(), version: 2, rawData: raw.data };

    case TAG.DefineButtonSound:
    case TAG.DefineButtonCxform:
      return { type: 'ButtonSupplementary', code: raw.code, rawData: raw.data };

    // --- Video ---
    case TAG.DefineVideoStream: {
      const characterId = r.readUI16();
      const frameCount = r.readUI16();
      const width = r.readUI16();
      const height = r.readUI16();
      r.readUI8(); // video flags
      const codec = r.readUI8();
      return { type: 'VideoStream', characterId, frameCount, width, height, codec };
    }

    case TAG.VideoFrame:
      return { type: 'VideoFrame', streamId: r.readUI16(), frameNum: r.readUI16(), rawData: raw.data.slice(4) };

    // --- Misc ---
    case TAG.ExportAssets: {
      // UI16 count, then (UI16 id, STRING name)* — linkage names for attachMovie
      const count = r.readUI16();
      /** @type {{ id: number, name: string }[]} */
      const assets = [];
      for (let i = 0; i < count; i++) {
        const id = r.readUI16();
        const name = r.readString();
        assets.push({ id, name });
      }
      return { type: 'ExportAssets', assets };
    }
    case TAG.ImportAssets:
    case TAG.ImportAssets2:
      return { type: 'Assets', code: raw.code, rawData: raw.data };

    case TAG.SymbolClass:
      return { type: 'SymbolClass', rawData: raw.data };

    case TAG.DefineSceneAndFrameLabelData:
      return { type: 'DefineSceneAndFrameLabelData', rawData: raw.data };

    case TAG.DefineScalingGrid:
      return { type: 'DefineScalingGrid', rawData: raw.data };

    case TAG.DefineBinaryData:
      return { type: 'DefineBinaryData', characterId: r.readUI32(), rawData: raw.data.slice(6) };

    case TAG.EnableDebugger2:
    case TAG.SetTabIndex:
    case TAG.EnableTelemetry:
      return { type: 'Misc', code: raw.code, rawData: raw.data };

    default:
      diagnostics.warn(
        `Unknown tag code ${raw.code} at offset ${raw.offset} (${raw.length} bytes)`,
        'decode',
        { code: raw.code, offset: raw.offset }
      );
      return { type: 'Unknown', code: raw.code, data: raw.data };
  }
}

// --- Individual tag decoders ---

function decodePlaceObject1(r) {
  const characterId = r.readUI16();
  const depth = r.readUI16();
  const matrix = r.readMatrix();
  const colorTransform = r.eof ? undefined : readColorTransform(r, false);
  return {
    type: 'PlaceObject',
    characterId,
    depth,
    matrix,
    colorTransform,
    move: false,
  };
}

function decodePlaceObject2(r, swfVersion) {
  const flags = r.readUI8();
  const move        = !!(flags & 0x01);
  const hasCharId   = !!(flags & 0x02);
  const hasMatrix   = !!(flags & 0x04);
  const hasCxform   = !!(flags & 0x08);
  const hasRatio    = !!(flags & 0x10);
  const hasName     = !!(flags & 0x20);
  const hasClip     = !!(flags & 0x40);
  const hasActions  = !!(flags & 0x80);

  const depth = r.readUI16();
  const characterId = hasCharId ? r.readUI16() : undefined;
  const matrix = hasMatrix ? r.readMatrix() : undefined;
  const colorTransform = hasCxform ? readColorTransform(r, true) : undefined;
  const ratio = hasRatio ? r.readUI16() : undefined;
  const name = hasName ? r.readString() : undefined;
  const clipDepth = hasClip ? r.readUI16() : undefined;
  let clipActions;
  if (hasActions) {
    try { clipActions = decodeClipActions(r, swfVersion); }
    catch (_) { clipActions = undefined; }
  }

  return { type: 'PlaceObject2', depth, characterId, matrix, colorTransform, ratio, clipDepth, move, name, clipActions };
}

function decodePlaceObject3(r, swfVersion) {
  const flags1 = r.readUI8();
  const flags2 = r.readUI8();
  const move        = !!(flags1 & 0x01);
  const hasCharId   = !!(flags1 & 0x02);
  const hasMatrix   = !!(flags1 & 0x04);
  const hasCxform   = !!(flags1 & 0x08);
  const hasRatio    = !!(flags1 & 0x10);
  const hasName     = !!(flags1 & 0x20);
  const hasClip     = !!(flags1 & 0x40);
  const hasActions  = !!(flags1 & 0x80);

  const depth = r.readUI16();
  const characterId = hasCharId ? r.readUI16() : undefined;
  const matrix = hasMatrix ? r.readMatrix() : undefined;
  const colorTransform = hasCxform ? readColorTransform(r, true) : undefined;
  const ratio = hasRatio ? r.readUI16() : undefined;
  const name = hasName ? r.readString() : undefined;
  const clipDepth = hasClip ? r.readUI16() : undefined;
  // PlaceObject3 has extra filter/blend fields before clip actions when flags2 bits set —
  // skip known optional blocks so we can still reach CLIPACTIONS.
  if (flags2 & 0x01) r.readString(); // class name
  if (flags2 & 0x02) { /* surface filter list */ try { skipFilters(r); } catch (_) {} }
  const blendMode = flags2 & 0x04 ? r.readUI8() : undefined;
  if (flags2 & 0x08) r.readUI8(); // bitmap cache
  const visible = flags2 & 0x10 ? !!r.readUI8() : undefined;
  if (flags2 & 0x20) r.readUI32(); // background color
  let clipActions;
  if (hasActions) {
    try { clipActions = decodeClipActions(r, swfVersion); }
    catch (_) { clipActions = undefined; }
  }

  return { type: 'PlaceObject3', depth, characterId, matrix, colorTransform, ratio, clipDepth, blendMode, visible, move, name, clipActions };
}

/**
 * SWF CLIPACTIONS → [{ eventFlags, keyCode?, bytecode }]
 * Event flag bits (SWF6+ UI32): press=0x400, release=0x800, enterFrame=0x2, …
 * @param {BitReader} r
 * @param {number} [swfVersion]
 */
function decodeClipActions(r, swfVersion) {
  const v = swfVersion || 9;
  const wide = v >= 6;
  try { r.readUI16(); } catch (_) { return []; } // reserved
  try {
    if (wide) r.readUI32();
    else r.readUI16();
  } catch (_) { return []; } // allEventFlags

  /** @type {{ eventFlags: number, keyCode?: number, bytecode: Uint8Array }[]} */
  const out = [];
  for (;;) {
    let eventFlags;
    try {
      eventFlags = wide ? r.readUI32() : r.readUI16();
    } catch (_) { break; }
    if (!eventFlags) break;
    let size;
    try { size = r.readUI32(); } catch (_) { break; }
    if (size < 0 || size > 1e7) break;
    let keyCode;
    let payload = size;
    if (eventFlags & 0x20000) { // ClipEventKeyPress
      try { keyCode = r.readUI8(); } catch (_) { break; }
      payload = size - 1;
    }
    if (payload < 0) break;
    const start = r.bytePos;
    const end = start + payload;
    if (end > r.length) break;
    const bytecode = r._bytes.slice(start, end);
    r.seek(end);
    out.push(keyCode != null ? { eventFlags, keyCode, bytecode } : { eventFlags, bytecode });
  }
  return out;
}

/** Best-effort skip of FILTERLIST so PlaceObject3 clip actions stay reachable. */
function skipFilters(r) {
  const n = r.readUI8();
  for (let i = 0; i < n; i++) {
    const type = r.readUI8();
    // Incomplete skip — if we mis-parse, clipActions may be empty (safe).
    if (type === 0) { // DropShadow
      r.readRGBA(); r.readUI16(); r.readUI16(); r.readUI16(); r.readUI16(); r.readUI16(); r.readUI8();
    } else if (type === 1) { // Blur
      r.readUI16(); r.readUI16(); r.readUI8();
    } else if (type === 2) { // Glow
      r.readRGBA(); r.readUI16(); r.readUI16(); r.readUI16(); r.readUI8();
    } else {
      break;
    }
  }
}

function decodeDefineShape(r, rawData, version) {
  const characterId = r.readUI16();
  const bounds = r.readRect();
  r.align();
  return { type: 'Shape', characterId, version, bounds, rawData };
}

function decodeDefineSound(r, rawData) {
  const characterId = r.readUI16();
  const flags = r.readUI8();
  const codecId   = (flags >> 4) & 0x0F;
  const sampleRate = [5512, 11025, 22050, 44100][(flags >> 2) & 0x03];
  const is16bit   = !!(flags & 0x02);
  const isStereo  = !!(flags & 0x01);
  const sampleCount = r.readUI32();
  return { type: 'Sound', characterId, codecId, sampleRate, is16bit, isStereo, sampleCount, rawData: rawData.slice(r.bytePos) };
}

function decodeDefineSprite(r, rawData, doc) {
  const characterId = r.readUI16();
  const frameCount = r.readUI16();

  // Parse the sprite's internal tag list
  const spriteTags = [];
  while (r.bytePos < rawData.length) {
    const tagStart = r.bytePos;
    let tagCodeAndLength;
    try { tagCodeAndLength = r.readUI16(); } catch (_) { break; }

    const code = (tagCodeAndLength >> 6) & 0x3FF;
    let length = tagCodeAndLength & 0x3F;
    if (length === 0x3F) { length = r.readUI32(); }
    if (code === TAG.End) break;

    const dataStart = r.bytePos;
    const dataEnd = dataStart + length;
    if (dataEnd > rawData.length) break;

    spriteTags.push({ code, length, data: rawData.slice(dataStart, dataEnd), offset: tagStart });
    r.seek(dataEnd);
  }

  return { type: 'Sprite', characterId, frameCount, tags: spriteTags };
}

function decodeDefineFont2(r, rawData, version) {
  const characterId = r.readUI16();
  const flags = r.readUI8();
  const languageCode = r.readUI8();
  const nameLength = r.readUI8();
  const name = Array.from(r.readBytes(nameLength), (b) => String.fromCharCode(b)).join('').replace(/\0+$/, '');
  const glyphCount = r.readUI16();
  // Font subsets with no glyphs end immediately after the count.
  if (!glyphCount) return { type: 'Font', characterId, version, name, languageCode, flags, codes: [], rawData };
  // DefineFont2/3 flags are packed LSB first: bits 4/5 select the offset
  // and code table widths (the low four bits describe font style/encoding).
  const wideOffsets = !!(flags & 0x10);
  const wideCodes = !!(flags & 0x20);
  const offsetTableStart = r.bytePos;
  for (let i = 0; i < glyphCount; i++) wideOffsets ? r.readUI32() : r.readUI16();
  const codeTableOffset = wideOffsets ? r.readUI32() : r.readUI16();
  const codeTableStart = offsetTableStart + codeTableOffset;
  const codes = [];
  if (codeTableStart >= offsetTableStart && codeTableStart <= rawData.length) {
    r.seek(codeTableStart);
    for (let i = 0; i < glyphCount && r.bytePos < rawData.length; i++) {
      codes.push(wideCodes ? r.readUI16() : r.readUI8());
    }
  }
  return { type: 'Font', characterId, version, name, languageCode, flags, codes, rawData };
}

function decodeFontInfo(r, rawData, version2) {
  const fontId = r.readUI16();
  const nameLength = r.readUI8();
  const name = Array.from(r.readBytes(nameLength), (b) => String.fromCharCode(b)).join('').replace(/\0+$/, '');
  const flags = r.readUI8();
  const languageCode = version2 ? r.readUI8() : 0;
  const wideCodes = !!(flags & 0x01);
  const codes = [];
  while (r.bytePos < rawData.length) codes.push(wideCodes ? r.readUI16() : r.readUI8());
  return { type: 'FontSupplementary', fontId, name, languageCode, flags, codes, rawData };
}

function decodeDefineText(r, rawData, version) {
  const characterId = r.readUI16();
  const bounds = r.readRect();
  r.align();
  const matrix = r.readMatrix();
  r.align();
  const glyphBits = r.readUI8();
  const advanceBits = r.readUI8();
  const records = [];
  let fontId = 0;
  let fontHeight = 240;
  let color = '#000000';
  let x = 0, y = 0;
  while (r.bytePos < rawData.length) {
    const type = r.readUB(1);
    if (!type) {
      const flags = r.readUB(5);
      if (!flags) break;
      const hasFont = !!(flags & 0x08);
      const hasColor = !!(flags & 0x04);
      const hasYOffset = !!(flags & 0x02);
      const hasXOffset = !!(flags & 0x01);
      if (hasFont) fontId = r.readUI16();
      if (hasColor) {
        const c = version === 2 ? r.readRGBA() : r.readRGB();
        color = version === 2
          ? `rgba(${c.r},${c.g},${c.b},${c.a / 255})`
          : `rgb(${c.r},${c.g},${c.b})`;
      }
      if (hasXOffset) x = r.readSI16();
      if (hasYOffset) y = r.readSI16();
      if (hasFont) fontHeight = r.readUI16();
      const runX = x;
      const count = r.readUI8();
      const glyphs = [];
      for (let i = 0; i < count; i++) {
        const glyphIndex = r.readUB(glyphBits);
        const advance = r.readSB(advanceBits);
        glyphs.push({ glyphIndex, advance });
        x += advance;
      }
      r.align();
      records.push({ fontId, fontHeight, color, x: runX, y, glyphs });
      continue;
    }
    // Reserved TextRecordType values are malformed; stop instead of desyncing.
    break;
  }
  return { type: 'Text', characterId, version, bounds, matrix, records, rawData };
}

function decodeSceneAndFrameLabels(r) {
  const sceneCount = readEncodedU32(r);
  const scenes = [];
  for (let i = 0; i < sceneCount; i++) scenes.push({ offset: readEncodedU32(r), name: r.readString() });
  const labelCount = readEncodedU32(r);
  const labels = [];
  for (let i = 0; i < labelCount; i++) labels.push({ frame: readEncodedU32(r), name: r.readString() });
  return { type: 'SceneAndFrameLabels', scenes, labels };
}

function readEncodedU32(r) {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    const byte = r.readUI8();
    value |= (byte & 0x7f) << (i * 7);
    if (!(byte & 0x80)) return value >>> 0;
  }
  return value >>> 0;
}

function decodeDefineEditText(r, rawData) {
  // SWF DefineEditText: UI16 flags —
  // bit0 HasText, bit1 WordWrap, bit2 Multiline, bit3 Password, bit4 ReadOnly,
  // bit5 HasTextColor, bit6 HasMaxLength, bit7 HasFont, bit8 HasFontClass, bit9 AutoSize,
  // bit10 HasLayout, bit11 NoSelect, bit12 Border, bit13 WasStatic, bit14 HTML, bit15 UseOutlines
  const characterId = r.readUI16();
  const bounds = r.readRect();
  r.align();
  const flags = r.readUI16();
  const hasText = !!(flags & 0x0001);
  const multiline = !!(flags & 0x0004);
  const readOnly = !!(flags & 0x0010);
  const hasTextColor = !!(flags & 0x0020);
  const hasMaxLength = !!(flags & 0x0040);
  const hasFont = !!(flags & 0x0080);
  const hasFontClass = !!(flags & 0x0100);
  const hasLayout = !!(flags & 0x0400);
  const html = !!(flags & 0x4000);

  let fontId = 0;
  let fontHeight = 240; // twips
  let color = '#ffffff';
  if (hasFont) {
    fontId = r.readUI16();
    fontHeight = r.readUI16();
  }
  if (hasFontClass) r.readString();
  if (hasTextColor) {
    const red = r.readUI8();
    const green = r.readUI8();
    const blue = r.readUI8();
    const alpha = r.readUI8();
    color = `rgba(${red},${green},${blue},${alpha / 255})`;
  }
  if (hasMaxLength) r.readUI16();
  if (hasLayout) {
    r.readUI8();
    r.readUI16();
    r.readUI16();
    r.readUI16();
    r.readUI16();
  }
  const variableName = r.readString();
  const initialText = hasText ? r.readString() : '';
  return {
    type: 'EditText',
    characterId,
    bounds,
    variableName,
    initialText,
    readOnly,
    fontId,
    fontHeight,
    color,
    multiline,
    html,
    rawData,
  };
}

function decodeDefineBitsLossless(r, rawData, version, diagnostics) {
  const characterId = r.readUI16();
  const bitmapFormat = r.readUI8(); // 3=8-bit paletted, 4=15-bit RGB, 5=24-bit RGB or 32-bit ARGB
  const width = r.readUI16();
  const height = r.readUI16();

  let colorTableSize = 0;
  if (bitmapFormat === 3) {
    colorTableSize = r.readUI8() + 1;
  }

  const compressedData = rawData.slice(r.bytePos);
  let pixelData;
  try {
    pixelData = new Uint8Array(inflateSync(Buffer.from(compressedData)));
  } catch (err) {
    diagnostics.warn(`DefineBitsLossless${version} characterId ${characterId}: zlib failed: ${err.message}`, 'decode');
    pixelData = new Uint8Array(0);
  }

  // Convert to RGBA
  const rgba = losslessToRGBA(pixelData, width, height, bitmapFormat, colorTableSize, version);

  return {
    type: 'Bitmap',
    characterId,
    format: version === 1 ? 'lossless1' : 'lossless2',
    width, height,
    rawData: rgba, // store decoded RGBA pixels
  };
}

/**
 * Convert DefineBitsLossless pixel data to a flat RGBA Uint8Array.
 * @param {Uint8Array} data
 * @param {number} width
 * @param {number} height
 * @param {number} format
 * @param {number} colorTableSize
 * @param {number} losslessVersion
 * @returns {Uint8Array}
 */
function losslessToRGBA(data, width, height, format, colorTableSize, losslessVersion) {
  const out = new Uint8Array(width * height * 4);
  let i = 0;

  if (format === 3) {
    // 8-bit paletted: colorTableSize entries of RGB (v1) or RGBA (v2), then indices
    const bytesPerColor = losslessVersion === 2 ? 4 : 3;
    const palette = [];
    for (let c = 0; c < colorTableSize; c++) {
      const r = data[c * bytesPerColor];
      const g = data[c * bytesPerColor + 1];
      const b = data[c * bytesPerColor + 2];
      const a = losslessVersion === 2 ? data[c * bytesPerColor + 3] : 255;
      palette.push([r, g, b, a]);
    }
    const indexOffset = colorTableSize * bytesPerColor;
    // indices are padded to 4-byte row alignment
    const rowBytes = Math.ceil(width / 4) * 4;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = data[indexOffset + y * rowBytes + x];
        const col = palette[idx] || [0, 0, 0, 0];
        out[i++] = col[0]; out[i++] = col[1]; out[i++] = col[2]; out[i++] = col[3];
      }
    }
  } else if (format === 4) {
    // 15-bit RGB (PIX15): each pixel is UI16, 5 bits per channel
    for (let p = 0; p < width * height; p++) {
      const pixel = (data[p * 2] << 8) | data[p * 2 + 1];
      out[i++] = ((pixel >> 10) & 0x1F) << 3;
      out[i++] = ((pixel >> 5) & 0x1F) << 3;
      out[i++] = (pixel & 0x1F) << 3;
      out[i++] = 255;
    }
  } else if (format === 5) {
    // 24-bit (v1): 0RGB — 4 bytes, first byte ignored
    // 32-bit (v2): ARGB
    for (let p = 0; p < width * height; p++) {
      const base = p * 4;
      if (losslessVersion === 2) {
        // ARGB → RGBA
        out[i++] = data[base + 1]; // R
        out[i++] = data[base + 2]; // G
        out[i++] = data[base + 3]; // B
        out[i++] = data[base];     // A
      } else {
        out[i++] = data[base + 1];
        out[i++] = data[base + 2];
        out[i++] = data[base + 3];
        out[i++] = 255;
      }
    }
  }

  return out;
}

/**
 * Read a CXFORM or CXFORMWITHALPHA structure.
 * @param {BitReader} r
 * @param {boolean} withAlpha
 * @returns {import('../model/swf-document.js').ColorTransform}
 */
function readColorTransform(r, withAlpha) {
  const hasAdd  = r.readUB(1);
  const hasMult = r.readUB(1);
  const nbits   = r.readUB(4);

  let rMult = 256, gMult = 256, bMult = 256, aMult = 256;
  let rAdd = 0, gAdd = 0, bAdd = 0, aAdd = 0;

  if (hasMult) {
    rMult = r.readSB(nbits);
    gMult = r.readSB(nbits);
    bMult = r.readSB(nbits);
    if (withAlpha) aMult = r.readSB(nbits);
  }
  if (hasAdd) {
    rAdd = r.readSB(nbits);
    gAdd = r.readSB(nbits);
    bAdd = r.readSB(nbits);
    if (withAlpha) aAdd = r.readSB(nbits);
  }
  r.align();
  return { rMult, gMult, bMult, aMult, rAdd, gAdd, bAdd, aAdd };
}
