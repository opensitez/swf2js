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
      return decodePlaceObject2(r);

    case TAG.PlaceObject3:
      return decodePlaceObject3(r);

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
    case TAG.DefineFontAlignZones:
    case TAG.DefineFontName:
    case TAG.CSMTextSettings:
      return { type: 'FontSupplementary', code: raw.code, rawData: raw.data };

    // --- Text ---
    case TAG.DefineText:
      return { type: 'Text', characterId: r.readUI16(), version: 1, rawData: raw.data };

    case TAG.DefineText2:
      return { type: 'Text', characterId: r.readUI16(), version: 2, rawData: raw.data };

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
    case TAG.ExportAssets:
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
  return {
    type: 'PlaceObject',
    characterId: r.readUI16(),
    depth: r.readUI16(),
    matrix: r.readMatrix(),
    colorTransform: undefined,
    move: false,
  };
}

function decodePlaceObject2(r) {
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
  if (hasCxform) readColorTransform(r, true);
  if (hasRatio) r.readUI16();
  const name = hasName ? r.readString() : undefined;
  if (hasClip) r.readUI16();

  return { type: 'PlaceObject2', depth, characterId, matrix, move, name };
}

function decodePlaceObject3(r) {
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
  if (hasCxform) readColorTransform(r, true);
  if (hasRatio) r.readUI16();
  const name = hasName ? r.readString() : undefined;
  if (hasClip) r.readUI16();

  return { type: 'PlaceObject3', depth, characterId, matrix, move, name };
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
  const flags = r.readUI16();
  const name = r.readString();
  return { type: 'Font', characterId, version, name, rawData };
}

function decodeDefineEditText(r, rawData) {
  const characterId = r.readUI16();
  const bounds = r.readRect();
  r.align();
  const flags = r.readUI16();
  const hasText     = !!(flags & 0x0001);
  const readOnly    = !!(flags & 0x0800);
  const hasFont     = !!(flags & 0x0002);
  if (hasFont) { r.readUI16(); r.readUI16(); } // fontId, fontHeight
  if (flags & 0x0004) r.readRGB();              // textColor (3 bytes if no alpha)
  if (flags & 0x0008) r.readSI16();             // maxLength
  if (flags & 0x0020) r.readUI8();              // align
  r.readUI16(); r.readUI16(); r.readUI16(); r.readUI16(); // leftMargin, rightMargin, indent, leading
  const variableName = r.readString();
  const initialText = hasText ? r.readString() : undefined;
  return { type: 'EditText', characterId, bounds, variableName, initialText, readOnly, rawData };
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
