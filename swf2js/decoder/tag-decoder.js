/**
 * @fileoverview Tag_Decoder — dispatches raw SWF tags to typed decoder functions,
 * populates the SymbolTable with character definitions.
 */

import { BitReader } from '../parser/bit-reader.js';
import { SymbolTable } from './symbol-table.js';
import { BUTTON_SOUND_TRANSITIONS, TAG } from './tag-types.js';
import { inflateSync } from 'zlib';
import { decodeGlyphShape } from './shape-decoder.js';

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

  // Resolve supplementary font and text data after all character definitions.
  for (const tag of tags) {
    if (tag?.type === 'CSMTextSettings' && tag.csmTextSettings) {
      const text = symbolTable.get(tag.textId);
      if (text?.type === 'Text' || text?.type === 'EditText') text.csmTextSettings = tag.csmTextSettings;
      continue;
    }
    if (tag?.type !== 'FontSupplementary' || tag.fontId == null) continue;
    const font = symbolTable.get(tag.fontId);
    if (font?.type !== 'Font') continue;
    if (tag.code === TAG.DefineFontName && tag.fullName != null) {
      font.fullName = tag.fullName;
      font.copyright = tag.copyright;
    } else if (tag.code === TAG.DefineFontAlignZones && tag.alignmentZones && font.version === 3) {
      if (tag.alignmentZones.records.length === font.glyphs.length) font.alignmentZones = tag.alignmentZones;
      else diagnostics?.warn('DefineFontAlignZones record count does not match the font', 'decode', { fontId: tag.fontId });
    } else if (tag.codes) {
      if (tag.codes.length && !font.codes?.length) font.codes = tag.codes;
      if (!font.name && tag.name) font.name = tag.name;
      if (font.version === 1) font.fontInfoFlags = tag.flags;
    }
  }

  return { tags, symbolTable };
}

/** Tag types that define reusable characters (eligible for SymbolTable). */
const CHARACTER_TYPES = new Set([
  'Shape', 'MorphShape', 'Bitmap', 'Sound', 'Sprite', 'Font',
  'Text', 'EditText', 'Button', 'VideoStream', 'DefineBinaryData',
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

    case TAG.FrameLabel: {
      const utf8 = doc?.header?.version >= 6;
      const label = { type: 'FrameLabel', name: r.readString(utf8) };
      if (utf8 && !r.eof && r.readUI8() !== 0) label.namedAnchor = true;
      return label;
    }

    case TAG.DefineSceneAndFrameLabelData:
      return decodeSceneAndFrameLabels(r, doc?.header?.version >= 6);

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

    case TAG.DoABCDefine:
      return { type: 'DoABC', legacy: true, flags: 0, name: '', abcData: raw.data };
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
      return { type: 'StartSound', soundId: r.readUI16(), soundInfo: decodeSoundInfo(r) };

    case TAG.StartSound2:
      return { type: 'StartSound2', soundClassName: r.readString(), soundInfo: decodeSoundInfo(r) };

    case TAG.SoundStreamHead:
    case TAG.SoundStreamHead2: {
      const first = r.readUI8();
      const second = r.readUI8();
      const streamCompression = second >> 4;
      const sampleCount = r.readUI16();
      const latencySeek = streamCompression === 2 ? r.readSI16() : null;
      return {
        type: 'SoundStreamHead', code: raw.code,
        playbackRate: (first >> 2) & 3,
        playback16bit: !!(first & 2),
        playbackStereo: !!(first & 1),
        streamCompression,
        streamRate: (second >> 2) & 3,
        stream16bit: !!(second & 2),
        streamStereo: !!(second & 1),
        sampleCount,
        latencySeek,
        rawData: raw.data,
      };
    }

    case TAG.SoundStreamBlock:
      return { type: 'SoundStreamBlock', rawData: raw.data };

    // --- Sprite ---
    case TAG.DefineSprite:
      return decodeDefineSprite(r, raw.data, doc);

    // --- Font ---
    case TAG.DefineFont:
      return decodeDefineFont1(r, raw.data);

    case TAG.DefineFont2:
      return decodeDefineFont2(r, raw.data, 2, doc?.header?.version || 6);

    case TAG.DefineFont3:
      return decodeDefineFont2(r, raw.data, 3, 8);

    case TAG.DefineFont4:
      return decodeDefineFont4(r, raw.data, diagnostics);

    case TAG.DefineFontInfo:
      return decodeFontInfo(r, raw.data, false, doc?.header?.version || 6);

    case TAG.DefineFontInfo2:
      return decodeFontInfo(r, raw.data, true, 6);

    case TAG.DefineFontName:
      return decodeFontNameMetadata(r, raw.data, diagnostics);

    case TAG.DefineFontAlignZones:
      return decodeFontAlignZones(r, raw.data, diagnostics);

    case TAG.CSMTextSettings:
      return decodeCSMTextSettings(raw.data, diagnostics);

    // --- Text ---
    case TAG.DefineText:
      return decodeDefineText(r, raw.data, 1);

    case TAG.DefineText2:
      return decodeDefineText(r, raw.data, 2);

    case TAG.DefineEditText:
      return decodeDefineEditText(r, raw.data, doc?.header?.version >= 6);

    // --- Button ---
    case TAG.DefineButton:
      return { type: 'Button', characterId: r.readUI16(), version: 1, rawData: raw.data };

    case TAG.DefineButton2:
      return { type: 'Button', characterId: r.readUI16(), version: 2, rawData: raw.data };

    case TAG.DefineButtonSound:
      return decodeDefineButtonSound(r);

    case TAG.DefineButtonCxform: {
      const buttonId = r.readUI16();
      const colorTransforms = [];
      while (!r.eof) colorTransforms.push(readColorTransform(r, false));
      return { type: 'ButtonColorTransforms', buttonId, colorTransforms };
    }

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
    case TAG.ImportAssets2: {
      const url = r.readString();
      if (raw.code === TAG.ImportAssets2) {
        r.readUI8();
        r.readUI8();
      }
      const count = r.readUI16();
      const assets = [];
      for (let i = 0; i < count; i++) assets.push({ id: r.readUI16(), name: r.readString() });
      return { type: raw.code === TAG.ImportAssets2 ? 'ImportAssets2' : 'ImportAssets', url, assets };
    }

    case TAG.SymbolClass:
      return { type: 'SymbolClass', rawData: raw.data };

    case TAG.DefineSceneAndFrameLabelData:
      return { type: 'DefineSceneAndFrameLabelData', rawData: raw.data };

    case TAG.DefineScalingGrid:
      return { type: 'DefineScalingGrid', characterId: r.readUI16(), splitter: r.readRect(), rawData: raw.data };

    case TAG.DefineBinaryData: {
      const characterId = r.readUI16();
      r.readUI32(); // reserved
      return { type: 'DefineBinaryData', characterId, rawData: r.readBytes(raw.data.length - 6) };
    }

    case TAG.SetTabIndex:
      return { type: 'SetTabIndex', depth: r.readUI16(), tabIndex: r.readUI16() };

    case TAG.EnableDebugger2:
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

  return {
    type: 'PlaceObject2', depth, characterId, matrix, colorTransform, ratio, clipDepth, move, name, clipActions,
    ...(clipActions?.length ? { clipActionTagLength: r.length } : {}),
  };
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
  const hasImage = !!(flags2 & 0x10);
  // Authored bitmap placements can supply the image by character ID.
  const hasClassName = (flags2 & 0x08) || (hasImage && !hasCharId);
  const className = hasClassName ? r.readString() : undefined;
  const characterId = hasCharId ? r.readUI16() : undefined;
  const matrix = hasMatrix ? r.readMatrix() : undefined;
  const colorTransform = hasCxform ? readColorTransform(r, true) : undefined;
  const ratio = hasRatio ? r.readUI16() : undefined;
  const name = hasName ? r.readString() : undefined;
  const clipDepth = hasClip ? r.readUI16() : undefined;
  const filters = flags2 & 0x01 ? decodeFilters(r) : undefined;
  const blendMode = flags2 & 0x02 ? r.readUI8() : undefined;
  const cacheAsBitmap = flags2 & 0x04 ? !!r.readUI8() : undefined;
  const visible = flags2 & 0x20 ? !!r.readUI8() : undefined;
  const opaqueBackground = flags2 & 0x40 ? r.readRGBA() : undefined;
  let clipActions;
  if (hasActions) {
    try { clipActions = decodeClipActions(r, swfVersion); }
    catch (_) { clipActions = undefined; }
  }

  return {
    type: 'PlaceObject3', depth, className, hasImage, characterId, matrix, colorTransform, ratio, clipDepth,
    filters, blendMode, cacheAsBitmap, visible, opaqueBackground, move, name, clipActions,
    ...(clipActions?.length ? { clipActionTagLength: r.length } : {}),
  };
}

/**
 * SWF CLIPACTIONS → [{ eventFlags, keyCode?, bytecodeOffset, bytecode }]
 * bytecodeOffset is relative to the start of the PlaceObject tag body.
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

  /** @type {{ eventFlags: number, keyCode?: number, bytecodeOffset: number, bytecode: Uint8Array }[]} */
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
    out.push(keyCode != null ? { eventFlags, keyCode, bytecodeOffset: start, bytecode }
      : { eventFlags, bytecodeOffset: start, bytecode });
  }
  return out;
}

const FILTER_TYPES = ['dropShadow', 'blur', 'glow', 'bevel', 'gradientGlow', 'convolution', 'colorMatrix', 'gradientBevel'];

export function decodeFilters(r) {
  const count = r.readUI8();
  return Array.from({ length: count }, () => decodeFilter(r));
}

function decodeFilter(r) {
  const id = r.readUI8();
  const type = FILTER_TYPES[id];
  if (!type) throw new Error(`Unknown SWF filter type ${id}`);

  if (id === 5 || id === 6) {
    const floatBuffer = new DataView(new ArrayBuffer(4));
    const readFloat = () => {
      floatBuffer.setUint32(0, r.readUI32());
      return floatBuffer.getFloat32(0);
    };
    if (id === 6) return { type, matrix: Array.from({ length: 20 }, readFloat) };

    const matrixX = r.readUI8();
    const matrixY = r.readUI8();
    const divisor = readFloat();
    const bias = readFloat();
    const matrix = Array.from({ length: matrixX * matrixY }, readFloat);
    const defaultColor = r.readRGBA();
    const flags = r.readUI8();
    return { type, matrixX, matrixY, divisor, bias, matrix, defaultColor, clamp: !!(flags & 2), preserveAlpha: !!(flags & 1) };
  }

  const filter = { type };
  const gradient = id === 4 || id === 7;
  if (gradient) {
    const colorCount = r.readUI8();
    filter.colors = Array.from({ length: colorCount }, () => r.readRGBA());
    filter.ratios = Array.from({ length: colorCount }, () => r.readUI8());
  } else if (id === 3) {
    filter.shadowColor = r.readRGBA();
    filter.highlightColor = r.readRGBA();
  } else if (id !== 1) {
    filter.color = r.readRGBA();
  }

  filter.blurX = (r.readUI32() | 0) / 65536;
  filter.blurY = (r.readUI32() | 0) / 65536;
  if (id === 1) {
    filter.passes = r.readUI8() >> 3;
    return filter;
  }
  if (id !== 2) {
    filter.angle = (r.readUI32() | 0) / 65536;
    filter.distance = (r.readUI32() | 0) / 65536;
  }
  filter.strength = r.readSI16() / 256;
  const flags = r.readUI8();
  filter.inner = !!(flags & 0x80);
  filter.knockout = !!(flags & 0x40);
  filter.compositeSource = !!(flags & 0x20);
  if (gradient || id === 3) {
    filter.onTop = !!(flags & 0x10);
    filter.passes = flags & 0x0f;
  } else {
    filter.passes = flags & 0x1f;
  }
  return filter;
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

function decodeDefineButtonSound(r) {
  const buttonId = r.readUI16();
  const sounds = {};
  for (const transition of BUTTON_SOUND_TRANSITIONS) {
    const soundId = r.readUI16();
    if (soundId) sounds[transition] = { soundId, soundInfo: decodeSoundInfo(r) };
  }
  return { type: 'ButtonSound', buttonId, sounds };
}

function decodeSoundInfo(r) {
  const flags = r.readUI8();
  const info = {
    syncStop: !!(flags & 0x20),
    syncNoMultiple: !!(flags & 0x10),
    inPoint: null,
    outPoint: null,
    loopCount: null,
    envelope: [],
  };
  if (flags & 0x01) info.inPoint = r.readUI32();
  if (flags & 0x02) info.outPoint = r.readUI32();
  if (flags & 0x04) info.loopCount = r.readUI16();
  if (flags & 0x08) {
    const count = r.readUI8();
    for (let i = 0; i < count; i++) {
      info.envelope.push({
        position: r.readUI32(),
        leftLevel: r.readUI16(),
        rightLevel: r.readUI16(),
      });
    }
  }
  return info;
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

  return { type: 'Sprite', characterId, frameCount, tags: spriteTags, tagStreamBytes: rawData.length - 4 };
}

function decodeDefineFont4(r, rawData, diagnostics) {
  const characterId = r.readUI16();
  const flags = r.readUI8();
  const nameEnd = rawData.indexOf(0, r.bytePos);
  if (nameEnd < 0) throw new Error('Unterminated DefineFont4 name');
  const name = new TextDecoder().decode(rawData.subarray(r.bytePos, nameEnd));
  const hasFontData = !!(flags & 4);
  let fontData;
  if (hasFontData) {
    const bytes = rawData.subarray(nameEnd + 1);
    if (hasOpenTypeCffTables(bytes)) fontData = bytes;
    else diagnostics?.warn('Invalid DefineFont4 OpenType CFF data', 'decode', { characterId });
  }
  return { type: 'Font', characterId, version: 4, name, flags, hasFontData, fontData, rawData };
}

// Validate the SFNT directory and the required SWF table structure. The
// browser's font sanitizer validates the glyph programs when FontFace loads.
function hasOpenTypeCffTables(bytes) {
  if (bytes.length < 12) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x4f54544f) return false; // OTTO
  const count = view.getUint16(4);
  const directoryEnd = 12 + 16 * count;
  if (directoryEnd > bytes.length) return false;
  const tables = new Map();
  for (let entry = 12; entry < directoryEnd; entry += 16) {
    const tag = String.fromCharCode(...bytes.subarray(entry, entry + 4));
    const offset = view.getUint32(entry + 8);
    const length = view.getUint32(entry + 12);
    if (tables.has(tag) || offset < directoryEnd || offset % 4 || offset + length > bytes.length) return false;
    tables.set(tag, { offset, length });
  }
  const hasTables = names => names.every(name => tables.get(name)?.length);
  if (!hasTables(['CFF ', 'cmap', 'head', 'maxp', 'OS/2', 'post']) ||
      !(hasTables(['hhea', 'hmtx']) || hasTables(['vhea', 'vmtx', 'VORG']))) return false;
  if (tables.get('head').length < 54) return false;
  const cff = tables.get('CFF ');
  if (cff.length < 4 || bytes[cff.offset] !== 1 ||
      bytes[cff.offset + 2] < 4 || bytes[cff.offset + 2] >= cff.length) return false;
  const { offset, length } = tables.get('cmap');
  if (length < 4 || view.getUint16(offset) !== 0) return false;
  const end = 4 + 8 * view.getUint16(offset + 2);
  if (end > length) return false;
  for (let entry = 4; entry < end; entry += 8) {
    const platform = view.getUint16(offset + entry);
    const encoding = view.getUint16(offset + entry + 2);
    if (!(platform === 0 && (encoding === 3 || encoding === 4)) &&
        !(platform === 3 && (encoding === 0 || encoding === 1 || encoding === 10))) continue;
    const start = view.getUint32(offset + entry + 4);
    if (start < end || start + 4 > length) continue;
    const format = view.getUint16(offset + start);
    if ([0, 2, 4, 6].includes(format)) {
      const tableLength = view.getUint16(offset + start + 2);
      if (tableLength >= 6 && start + tableLength <= length) return true;
    } else if ([8, 10, 12, 13].includes(format) && start + 8 <= length) {
      const tableLength = view.getUint32(offset + start + 4);
      if (tableLength >= 12 && start + tableLength <= length) return true;
    }
  }
  return false;
}

function decodeFontNameMetadata(r, rawData, diagnostics) {
  const tag = { type: 'FontSupplementary', code: TAG.DefineFontName, rawData };
  const fontId = rawData.length >= 2 ? r.readUI16() : undefined;
  const nameEnd = rawData.indexOf(0, r.bytePos);
  const copyrightEnd = nameEnd < 0 ? -1 : rawData.indexOf(0, nameEnd + 1);
  if (fontId == null || copyrightEnd < 0) {
    diagnostics?.warn('Truncated DefineFontName metadata', 'decode', { fontId });
    return tag;
  }
  const utf8 = new TextDecoder();
  return { ...tag, fontId, fullName: utf8.decode(rawData.subarray(r.bytePos, nameEnd)),
    copyright: utf8.decode(rawData.subarray(nameEnd + 1, copyrightEnd)) };
}

function readFontZoneValue(r) {
  const bits = r.readUI16();
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >>> 10) & 0x1f;
  const fraction = (bits & 0x3ff) / 1024;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  // The SWF FLOAT16 exponent bias is 16.
  if (exponent === 0) return sign * fraction * 2 ** -15;
  return sign * (1 + fraction) * 2 ** (exponent - 16);
}

function decodeFontAlignZones(r, rawData, diagnostics) {
  const tag = { type: 'FontSupplementary', code: TAG.DefineFontAlignZones, rawData };
  if (r.length < 3) {
    diagnostics?.warn('Truncated DefineFontAlignZones header', 'decode');
    return tag;
  }
  const fontId = r.readUI16();
  const csmTableHint = r.readUI8() >>> 6;
  const records = [];
  while (!r.eof) {
    const count = r.readUI8();
    if (count !== 2 || r.bytePos + 4 * count + 1 > r.length) {
      diagnostics?.warn('Invalid DefineFontAlignZones record', 'decode', { fontId, glyphIndex: records.length });
      return { ...tag, fontId };
    }
    const data = Array.from({ length: count }, () => ({ coordinate: readFontZoneValue(r), range: readFontZoneValue(r) }));
    const mask = r.readUI8();
    records.push({ data, maskX: !!(mask & 1), maskY: !!(mask & 2) });
  }
  return { ...tag, fontId, alignmentZones: { csmTableHint, records } };
}

function decodeCSMTextSettings(rawData, diagnostics) {
  const tag = { type: 'CSMTextSettings', code: TAG.CSMTextSettings, rawData };
  if (rawData.length < 12) {
    diagnostics?.warn('Truncated CSMTextSettings record', 'decode');
    return tag;
  }
  const view = new DataView(rawData.buffer, rawData.byteOffset, rawData.byteLength);
  const textId = view.getUint16(0, true);
  const flags = view.getUint8(2);
  const thickness = view.getFloat32(3, true);
  const sharpness = view.getFloat32(7, true);
  if (!Number.isFinite(thickness) || !Number.isFinite(sharpness)) {
    diagnostics?.warn('Invalid CSMTextSettings thickness or sharpness', 'decode', { textId });
    return { ...tag, textId };
  }
  return { ...tag, textId, csmTextSettings: { useFlashType: flags >>> 6, gridFit: (flags >>> 3) & 7, thickness, sharpness } };
}

function decodeDefineFont2(r, rawData, version, swfVersion) {
  const characterId = r.readUI16();
  const flags = r.readUI8();
  const languageCode = r.readUI8();
  const nameLength = r.readUI8();
  const name = decodeFontName(r.readBytes(nameLength), swfVersion, flags & 0x40, flags & 0x10);
  const glyphCount = r.readUI16();
  // Font subsets with no glyphs end immediately after the count.
  if (!glyphCount) return { type: 'Font', characterId, version, name, languageCode, flags, codes: [], glyphs: [], rawData };
  // DefineFont2/3 flags are MSB-first in the spec: WideOffsets is bit 3
  // (0x08), WideCodes is bit 4 (0x04).
  const wideOffsets = !!(flags & 0x08);
  const wideCodes = !!(flags & 0x04);
  const offsetTableStart = r.bytePos;
  const offsets = [];
  for (let i = 0; i < glyphCount; i++) offsets.push(wideOffsets ? r.readUI32() : r.readUI16());
  const codeTableOffset = wideOffsets ? r.readUI32() : r.readUI16();
  const codeTableStart = offsetTableStart + codeTableOffset;
  const codes = [];
  if (codeTableStart >= offsetTableStart && codeTableStart <= rawData.length) {
    r.seek(codeTableStart);
    for (let i = 0; i < glyphCount && r.bytePos < rawData.length; i++) {
      codes.push(wideCodes ? r.readUI16() : r.readUI8());
    }
  }
  let layout;
  if ((flags & 0x80) && codes.length === glyphCount && r.bytePos + 6 + glyphCount * 2 <= rawData.length) {
    const ascent = r.readUI16();
    const descent = r.readUI16();
    const leading = r.readSI16();
    // Wide Font3 glyphs can exceed the signed 16-bit range.
    const advances = Array.from({ length: glyphCount }, () => r.readUI16());
    const kerning = [];
    // Some older producers omit the optional bounds and kerning tables.
    if (!r.eof) {
      try {
        for (let i = 0; i < glyphCount; i++) { r.readRect(); r.align(); }
        if (!r.eof) {
          const count = r.readUI16();
          for (let i = 0; i < count; i++) {
            const left = wideCodes ? r.readUI16() : r.readUI8();
            const right = wideCodes ? r.readUI16() : r.readUI8();
            kerning.push([left, right, r.readSI16()]);
          }
        }
      } catch (_) { kerning.length = 0; }
    }
    layout = { ascent, descent, leading, advances, kerning };
  }
  const glyphs = decodeGlyphTable(rawData, offsetTableStart, offsets, codeTableStart);
  return { type: 'Font', characterId, version, name, languageCode, flags, codes, glyphs, layout, rawData };
}

function decodeDefineFont1(r, rawData) {
  const characterId = r.readUI16();
  if (r.bytePos + 2 > rawData.length) return { type: 'Font', characterId, version: 1, codes: [], glyphs: [], rawData };
  const offsetTableStart = r.bytePos;
  const firstOffset = r.readUI16();
  const glyphCount = firstOffset / 2;
  if (!Number.isInteger(glyphCount) || glyphCount < 1 || glyphCount > 32767) {
    return { type: 'Font', characterId, version: 1, codes: [], glyphs: [], rawData };
  }
  const offsets = [firstOffset];
  for (let i = 1; i < glyphCount; i++) offsets.push(r.readUI16());
  return {
    type: 'Font', characterId, version: 1, codes: [],
    glyphs: decodeGlyphTable(rawData, offsetTableStart, offsets, rawData.length), rawData,
  };
}

function decodeGlyphTable(rawData, offsetTableStart, offsets, endOffset) {
  const glyphs = [];
  for (let i = 0; i < offsets.length; i++) {
    const start = offsetTableStart + offsets[i];
    const end = i + 1 < offsets.length ? offsetTableStart + offsets[i + 1] : endOffset;
    if (start < offsetTableStart || end <= start || end > rawData.length) {
      glyphs.push(null);
      continue;
    }
    try { glyphs.push(decodeGlyphShape(rawData.subarray(start, end))); }
    catch (_) { glyphs.push(null); }
  }
  return glyphs;
}

function decodeFontName(bytes, swfVersion, shiftJis, ansi) {
  // Font names are length-prefixed bytes and use UTF-8 from SWF 6 onward.
  // Earlier movies depend on the authoring code page, with these two hints.
  const encoding = swfVersion >= 6 ? 'utf-8' : shiftJis ? 'shift_jis' : ansi ? 'windows-1252' : null;
  const name = encoding ? new TextDecoder(encoding).decode(bytes) : String.fromCharCode(...bytes);
  return name.replace(/\0+$/, '');
}

function decodeFontInfo(r, rawData, version2, swfVersion) {
  const fontId = r.readUI16();
  const nameLength = r.readUI8();
  const nameBytes = r.readBytes(nameLength);
  const flags = r.readUI8();
  const name = decodeFontName(nameBytes, swfVersion, flags & 0x10, flags & 0x08);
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
    // A zero TextRecordType is the EndOfRecordsFlag. Text records always have
    // type 1; the following three bits are reserved, then come four style flags.
    if (!type) break;
    r.readUB(3); // StyleFlagsReserved
    const hasFont = !!r.readUB(1);
    const hasColor = !!r.readUB(1);
    const hasYOffset = !!r.readUB(1);
    const hasXOffset = !!r.readUB(1);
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
  }
  return { type: 'Text', characterId, version, bounds, matrix, records, rawData };
}

function decodeSceneAndFrameLabels(r, utf8) {
  const sceneCount = readEncodedU32(r);
  const scenes = [];
  for (let i = 0; i < sceneCount; i++) scenes.push({ offset: readEncodedU32(r), name: r.readString(utf8) });
  const labelCount = readEncodedU32(r);
  const labels = [];
  for (let i = 0; i < labelCount; i++) labels.push({ frame: readEncodedU32(r), name: r.readString(utf8) });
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

function decodeDefineEditText(r, rawData, utf8) {
  // EditTextFlag uses the low bits for the first fields in the SWF tag:
  // HasFont is bit 0 and HasText is bit 7; higher bits carry layout flags.
  const characterId = r.readUI16();
  const bounds = r.readRect();
  r.align();
  const flags = r.readUI16();
  const hasText = !!(flags & 0x0080);
  const wordWrap = !!(flags & 0x0040);
  const multiline = !!(flags & 0x0020);
  const password = !!(flags & 0x0010);
  const readOnly = !!(flags & 0x0008);
  const hasTextColor = !!(flags & 0x0004);
  const hasMaxLength = !!(flags & 0x0002);
  const hasFont = !!(flags & 0x0001);
  const hasFontClass = !!(flags & 0x8000);
  const autoSize = !!(flags & 0x4000);
  const hasLayout = !!(flags & 0x2000);
  const noSelect = !!(flags & 0x1000);
  const border = !!(flags & 0x0800);
  const wasStatic = !!(flags & 0x0400);
  const html = !!(flags & 0x0200);
  const useOutlines = !!(flags & 0x0100);

  let fontId = 0;
  let fontClass = '';
  let fontHeight = 240; // twips
  let color = '#000000';
  let maxLength = 0;
  let align = 0;
  let leftMargin = 0, rightMargin = 0, indent = 0, leading = 0;
  if (hasFont) fontId = r.readUI16();
  if (hasFontClass) fontClass = r.readString();
  if (hasFont || hasFontClass) fontHeight = r.readUI16();
  if (hasTextColor) {
    const red = r.readUI8();
    const green = r.readUI8();
    const blue = r.readUI8();
    const alpha = r.readUI8();
    color = `rgba(${red},${green},${blue},${alpha / 255})`;
  }
  if (hasMaxLength) maxLength = r.readUI16();
  if (hasLayout) {
    align = r.readUI8();
    leftMargin = r.readUI16();
    rightMargin = r.readUI16();
    indent = r.readSI16();
    leading = r.readSI16();
  }
  const variableName = r.readString();
  const initialText = hasText ? r.readString(utf8) : '';
  return {
    type: 'EditText',
    characterId,
    bounds,
    variableName,
    initialText,
    hasText,
    wordWrap,
    password,
    readOnly,
    noSelect,
    border,
    wasStatic,
    autoSize,
    useOutlines,
    maxLength,
    fontId,
    fontClass,
    fontHeight,
    color,
    align,
    leftMargin,
    rightMargin,
    indent,
    leading,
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

function straightColorChannel(channel, alpha) {
  return Math.min(255, Math.round(channel * 255 / alpha));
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
      // Lossless2 palettes also store premultiplied color, as in Tron's indexed artwork.
      palette.push(a > 0 && a < 255
        ? [straightColorChannel(r, a), straightColorChannel(g, a), straightColorChannel(b, a), a]
        : [r, g, b, a]);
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
    // Two bytes per PIX15, with each row padded to a 32-bit boundary.
    const rowBytes = Math.ceil(width / 2) * 4;
    for (let y = 0; y < height; y++) {
      const rowOffset = y * rowBytes;
      for (let x = 0; x < width; x++) {
        const offset = rowOffset + x * 2;
        const pixel = (data[offset] << 8) | data[offset + 1];
        out[i++] = ((pixel >> 10) & 0x1F) << 3;
        out[i++] = ((pixel >> 5) & 0x1F) << 3;
        out[i++] = (pixel & 0x1F) << 3;
        out[i++] = 255;
      }
    }
  } else if (format === 5) {
    // 24-bit (v1): 0RGB — 4 bytes, first byte ignored
    // 32-bit (v2): premultiplied ARGB
    for (let p = 0; p < width * height; p++) {
      const base = p * 4;
      const alpha = losslessVersion === 2 ? data[base] : 255;
      if (alpha > 0 && alpha < 255) {
        // PNG stores RGB independently of alpha.
        for (let channel = 1; channel <= 3; channel++) {
          out[i++] = straightColorChannel(data[base + channel], alpha);
        }
      } else {
        out[i++] = data[base + 1];
        out[i++] = data[base + 2];
        out[i++] = data[base + 3];
      }
      out[i++] = alpha;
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
export function readColorTransform(r, withAlpha) {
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
