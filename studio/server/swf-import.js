import { finalStopIndex, matchingSprites, readAuthoringMetadata } from './swf-authoring.js';
// Convert a SWF movie into an editable Studio project. Reads the swf2js parser and decoder
// output and reports everything it approximates or drops. ActionScript is kept as scripts at
// the place Flash attached it (see studiospec/actionscript.md); the transpiler only renders a
// readable copy of each script.
import { importedMorphFingerprint } from './swf-morphs.js';
import { recoverTweens } from './tween-recovery.js';
import { createHash, randomBytes } from 'node:crypto';
import { parse } from '../../swf2js/parser/swf-parser.js';
import { decode, decodeTag } from '../../swf2js/decoder/tag-decoder.js';
import { TAG } from '../../swf2js/decoder/tag-types.js';
import { decodeShape, decodeMorphShape } from '../../swf2js/decoder/shape-decoder.js';
import { decodeButton } from '../../swf2js/decoder/button-decoder.js';
import { buildFramesFromTags, buildSymbolClasses, buttonSupplementaryTags, scalingGrids } from '../../swf2js/transpiler/timeline/display-list.js';
import { morphDrawsFor } from '../../swf2js/transpiler/timeline/timeline-codegen.js';
import { encodeBitmap, mergeJpegAlpha, encodeSound, encodeSoundStreamSegments } from '../../swf2js/emitter/asset-encoder.js';
import { OP } from '../../swf2js/transpiler/avm1/avm1-opcodes.js';
import { transpileAvm1 } from '../../swf2js/transpiler/avm1/avm1-transpiler.js';
import { linkedActionSource } from '../../swf2js/transpiler/actionscript.js';
import { CLIP_EVENT_HANDLERS } from '../../swf2js/runtime/avm1-runtime.js';
import { DiagnosticsCollector } from '../../swf2js/util/diagnostics.js';
import { PROJECT_FORMAT, PROJECT_VERSION } from '../src/project-io.js';
import { numericPoseRange, POSITION_LIMIT, stageRanges, MAX_TIMELINE_FRAMES } from '../src/numeric-fields.js';
import { readColorTransform } from '../src/color-transform.js';
import { defineTextAdvancePixels, fontOutlineScale } from '../../swooflib/glyph-metrics.js';
import { createReport } from './report.js';
import { packClassLibrary } from './as3-library.js';
import { standaloneLinkedActions } from './linked-actions.js';
import { encodeBrowserFont } from '../../swf2js/emitter/font-encoder.js';
import { canMask } from '../src/masks.js';
import { componentKind, decodeComponentParameters } from '../src/components.js';

const NAME_LIMIT = 48;
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const poseSize = (boxSize, axis) => clamp(round(boxSize), ...numericPoseRange(axis));
const IDENTITY = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

export class SwfImportError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

function shortName(text, fallback) {
  const name = String(text ?? '').replace(/\s+/g, ' ').trim();
  return (name || fallback).slice(0, NAME_LIMIT);
}

// --- Colors ----------------------------------------------------------------

function parseColor(value) {
  if (value && typeof value === 'object') {
    const hex = '#' + [value.r, value.g, value.b].map(n => clamp(n | 0, 0, 255).toString(16).padStart(2, '0')).join('');
    return { hex, alpha: value.a === undefined ? 1 : value.a > 1 ? value.a / 255 : value.a };
  }
  const text = String(value ?? '#000000').trim();
  let match = /^#([0-9a-f]{6})$/i.exec(text);
  if (match) return { hex: '#' + match[1].toLowerCase(), alpha: 1 };
  match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(text);
  if (match) {
    const hex = '#' + match.slice(1, 4).map(n => clamp(Math.round(Number(n)), 0, 255).toString(16).padStart(2, '0')).join('');
    return { hex, alpha: match[4] === undefined ? 1 : clamp(Number(match[4]), 0, 1) };
  }
  return { hex: '#000000', alpha: 1 };
}

// --- Matrices --------------------------------------------------------------

function multiply(m, n) {
  // Apply n first, then m.
  return {
    a: m.a * n.a + m.c * n.b, b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d, d: m.b * n.c + m.d * n.d,
    tx: m.a * n.tx + m.c * n.ty + m.tx, ty: m.b * n.tx + m.d * n.ty + m.ty,
  };
}
const apply = (m, x, y) => ({ x: m.a * x + m.c * y + m.tx, y: m.b * x + m.d * y + m.ty });

function transformBounds(m, box) {
  if (!box) return null;
  const points = [[box.x, box.y], [box.x + box.w, box.y], [box.x, box.y + box.h], [box.x + box.w, box.y + box.h]]
    .map(([x, y]) => apply(m, x, y));
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

function unionBounds(a, b) {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/** Decompose a linear transform into Studio's rotation, skew, and positive scales. */
function decompose(m) {
  const scaleX = Math.hypot(m.a, m.b), scaleY = Math.hypot(m.c, m.d);
  const rotation = Math.atan2(m.b, m.a) * 180 / Math.PI;
  let skew = Math.atan2(-m.c, m.d) * 180 / Math.PI - rotation;
  skew = ((skew + 540) % 360) - 180;
  return { scaleX, scaleY, rotation, skew, mirrored: m.a * m.d - m.b * m.c < 0 };
}

// --- Paths -----------------------------------------------------------------

/** Split a draw-list path into Studio contours with cubic handles. Coordinates are pixels. */
function contours(path) {
  const result = [];
  let current = null;
  const close = () => {
    if (!current) return;
    const points = current.points;
    if (points.length > 1) {
      const first = points[0], last = points.at(-1);
      if (Math.abs(first.x - last.x) < 0.01 && Math.abs(first.y - last.y) < 0.01) {
        first.handleIn = last.handleIn;
        points.pop();
        current.closed = true;
      }
    }
    if (points.length >= 2) result.push(current);
    current = null;
  };
  for (const command of path) {
    const [op, ...args] = command;
    if (op === 'M') {
      close();
      current = { points: [{ x: args[0], y: args[1], handleIn: { x: 0, y: 0 }, handleOut: { x: 0, y: 0 } }], closed: false };
    } else if (op === 'L' && current) {
      current.points.push({ x: args[0], y: args[1], handleIn: { x: 0, y: 0 }, handleOut: { x: 0, y: 0 } });
    } else if (op === 'Q' && current) {
      const previous = current.points.at(-1);
      const [cx, cy, x, y] = args;
      previous.handleOut = { x: (cx - previous.x) * 2 / 3, y: (cy - previous.y) * 2 / 3 };
      current.points.push({ x, y, handleIn: { x: (cx - x) * 2 / 3, y: (cy - y) * 2 / 3 }, handleOut: { x: 0, y: 0 } });
    } else if (op === 'C' && current) {
      const previous = current.points.at(-1);
      const [c1x, c1y, c2x, c2y, x, y] = args;
      previous.handleOut = { x: c1x - previous.x, y: c1y - previous.y };
      current.points.push({ x, y, handleIn: { x: c2x - x, y: c2y - y }, handleOut: { x: 0, y: 0 } });
    } else if (op === 'Z' && current) {
      const first = current.points[0], last = current.points.at(-1);
      if (Math.abs(first.x - last.x) >= 0.01 || Math.abs(first.y - last.y) >= 0.01) {
        current.points.push({ x: first.x, y: first.y, handleIn: { x: 0, y: 0 }, handleOut: { x: 0, y: 0 } });
      }
      close();
    }
  }
  close();
  return result;
}

/** The overlap of two boxes, or null when they do not overlap. */
function intersectBounds(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x, h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** True for one closed contour of straight edges along the axes (an unrotated rectangle). */
function isRectangle(shapes) {
  if (shapes.length !== 1) return false;
  const points = shapes[0].points;
  const box = contourBounds(points);
  const edge = (value, a, b) => Math.abs(value - a) < 0.01 || Math.abs(value - b) < 0.01;
  return points.length >= 4 && points.every(point => !point.handleIn.x && !point.handleIn.y && !point.handleOut.x && !point.handleOut.y
    && edge(point.x, box.x, box.x + box.w) && edge(point.y, box.y, box.y + box.h));
}

function contourBounds(points) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const point of points) {
    for (const [x, y] of [[point.x, point.y], [point.x + point.handleIn.x, point.y + point.handleIn.y],
      [point.x + point.handleOut.x, point.y + point.handleOut.y]]) {
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

const contains = (outer, inner) => inner.x >= outer.x - 0.01 && inner.y >= outer.y - 0.01 &&
  inner.x + inner.w <= outer.x + outer.w + 0.01 && inner.y + inner.h <= outer.y + outer.h + 0.01;

// --- Images ----------------------------------------------------------------

function imageSize(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length > 24 && view.getUint32(0) === 0x89504e47) return { width: view.getUint32(16), height: view.getUint32(20) };
  if (data.length > 10 && data[0] === 0x47 && data[1] === 0x49) return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) { offset++; continue; }
      const marker = data[offset + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      offset += 2 + view.getUint16(offset + 2);
    }
  }
  return null;
}

// --- AVM1 ------------------------------------------------------------------

/** Read a sequence of simple timeline actions; returns null when anything else appears. */
function simpleActions(bytes) {
  const actions = [];
  let offset = 0;
  while (offset < bytes.length) {
    const op = bytes[offset];
    if (op === OP.End) break;
    let length = 0;
    if (op >= 0x80) {
      if (offset + 3 > bytes.length) return null;
      length = bytes[offset + 1] | (bytes[offset + 2] << 8);
    }
    const body = bytes.subarray(offset + 3, offset + 3 + length);
    if (op === OP.Stop) actions.push({ op: 'stop' });
    else if (op === OP.Play) actions.push({ op: 'play' });
    else if (op === OP.GotoFrame) actions.push({ op: 'gotoFrame', frame: (body[0] | (body[1] << 8)) + 1 });
    else if (op === OP.GotoLabel) actions.push({ op: 'gotoLabel', label: new TextDecoder().decode(body.subarray(0, Math.max(0, body.indexOf(0)))) });
    else return null;
    offset += op >= 0x80 ? 3 + length : 1;
  }
  // "goto then play" is the AS1 form of gotoAndPlay.
  const merged = [];
  for (const action of actions) {
    const previous = merged.at(-1);
    if (action.op === 'play' && previous && previous.op.startsWith('goto') && previous.play === undefined) previous.play = true;
    else merged.push(action);
  }
  return merged;
}

// Flash button transitions (BUTTONCONDACTION) by the handler name Flash's authoring tool used.
const BUTTON_CONDITIONS = [
  ['overUpToOverDown', 'press'], ['overDownToOverUp', 'release'], ['outDownToIdle', 'releaseOutside'],
  ['idleToOverUp', 'rollOver'], ['overUpToIdle', 'rollOut'], ['outDownToOverDown', 'dragOver'],
  ['overDownToOutDown', 'dragOut'], ['idleToOverDown', 'menuDragOver'], ['overDownToIdle', 'menuDragOut'],
];

/** Button trigger names for one condition record, plus its key code (0 = none). */
function buttonTriggers(conditions = {}) {
  const on = BUTTON_CONDITIONS.filter(([bit]) => conditions[bit]).map(([, name]) => name);
  if (conditions.keyPress) on.push('keyPress');
  return { on, key: conditions.keyPress || 0 };
}

/** Clip event names (onClipEvent) for a CLIPEVENTFLAGS value. */
function clipTriggers(flags) {
  return CLIP_EVENT_HANDLERS.filter(([bit]) => flags & bit).map(([, name]) => name[2].toLowerCase() + name.slice(3));
}

// --- Conversion ------------------------------------------------------------

/**
 * Convert SWF bytes. `storeMedia(data, { name, type })` stores extracted media and returns
 * an asset entry (name, kind, type, hash, bytes, src). Returns { project, report, library }.
 */
export async function convertSwf(bytes, { name, storeMedia, decompressedLimit = 256 * 1024 * 1024, idPrefix, mode = 'project', maxObjects = 50000 }) {
  if (bytes.length < 8 || !['FWS', 'CWS', 'ZWS'].includes(String.fromCharCode(bytes[0], bytes[1], bytes[2]))) {
    throw new SwfImportError(`${name} is not a SWF file`);
  }
  const declared = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) >>> 0;
  if (declared > decompressedLimit) throw new SwfImportError(`${name} expands beyond the ${Math.round(decompressedLimit / 1048576)} MB limit`);

  const diagnostics = new DiagnosticsCollector();
  let doc, tags, symbolTable;
  try {
    ({ doc } = await parse(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), diagnostics));
    ({ tags, symbolTable } = decode(doc, diagnostics));
  } catch (error) {
    throw new SwfImportError(`${name} could not be read: ${error.message}`);
  }
  if (!doc?.header) throw new SwfImportError(`${name} could not be read`);

  const report = createReport(name);
  function finishReport(summary) {
    for (const issue of diagnostics.errors()) report.approximated('Parts of the file that could not be decoded', issue.message);
    return report.finish(summary);
  }
  const prefix = idPrefix ?? `swf${randomBytes(3).toString('hex')}`;
  let sequence = 0;
  const makeId = kind => `${prefix}${kind}${++sequence}`;
  // Very large movies would produce documents the editor cannot hold; stop early instead.
  let objects = 0;
  const countObject = () => {
    if (++objects > maxObjects) {
      throw new SwfImportError(`${name} is too large to edit in Studio: it converts to more than ${maxObjects.toLocaleString('en-US')} objects`, 413);
    }
  };
  const header = doc.header;
  const version = header.version;
  // Whether any ActionScript can run: frame and init scripts (also inside clips), clip events, or
  // button actions. Scripts can change what the import decides from the timeline alone.
  const SCRIPT_TAGS = new Set([TAG.DoAction, TAG.DoInitAction, TAG.DoABC, TAG.DoABCDefine]);
  const hasActionScript = tags.some(tag => SCRIPT_TAGS.has(tag.code) || ['DoAction', 'DoInitAction', 'DoABC'].includes(tag.type)
    || tag.clipActions?.length || tag.actions?.some?.(entry => entry.bytecode?.length)
    || (tag.tags ?? []).some(raw => SCRIPT_TAGS.has(raw.code)));

  // Scripts are stored once per bytecode and SWF version, and referenced by ID.
  const scripts = [];
  const scriptIds = new Map();
  const frameCarriers = new WeakMap();
  function keepScript(bytes, name) {
    const data = Buffer.from(bytes);
    const carrier = frameCarriers.get(bytes);
    const digest = createHash('sha256').update(String(version));
    if (carrier) digest.update(`:${carrier.prefix.length}:${carrier.offset}:`).update(carrier.prefix);
    const key = digest.update(data).digest('hex');
    let id = scriptIds.get(key);
    if (id) return id;
    id = makeId('scr');
    scriptIds.set(key, id);
    let source = '';
    try {
      const linked = carrier && linkedActionSource(bytes, { code: 253, data: carrier.prefix }, carrier.offset);
      source = transpileAvm1(linked?.bytecode ?? bytes, new DiagnosticsCollector(), { entryOffset: linked?.entryOffset ?? 0 });
    } catch (error) {
      source = `// Readable copy unavailable: ${error.message}`;
    }
    scripts.push({ id, name: shortName(name, 'Script'), language: 'avm1', swfVersion: version, bytecode: data.toString('base64'), source,
      ...(carrier && { linkedPrefix: Buffer.from(carrier.prefix).toString('base64') }) });
    return id;
  }

  // Some movies keep part of a handler in the preceding SWF record. Use the
  // same validated entry point as swf2js before moving it to an editable timeline.
  const buttonPrefixes = new Map();
  function standaloneActions(bytes, previous, offset, length) {
    const linked = linkedActionSource(bytes, previous, offset, length);
    return standaloneLinkedActions(linked.bytecode, linked.entryOffset);
  }
  function resolveLinkedActions(decoded) {
    for (let index = 1; index < decoded.length; index++) {
      const previous = decoded[index - 1], tag = decoded[index];
      if (previous?.code !== 253 || !tag) continue;
      if (tag.type === 'DoAction' || tag.type === 'DoInitAction') {
        const offset = tag.type === 'DoInitAction' ? 2 : 0;
        const linked = linkedActionSource(tag.bytecode, previous, offset);
        if (linked.entryOffset) frameCarriers.set(tag.bytecode, { prefix: previous.data, offset });
      } else if (tag.type === 'Button') buttonPrefixes.set(tag.characterId, previous);
      else for (const action of tag.clipActions ?? []) {
        action.bytecode = standaloneActions(action.bytecode, previous, action.bytecodeOffset, tag.clipActionTagLength);
      }
    }
  }
  resolveLinkedActions(tags);

  // Stage settings within Studio's ranges.
  const frameSize = header.frameSize;
  const rawWidth = (frameSize.xMax - frameSize.xMin) / 20, rawHeight = (frameSize.yMax - frameSize.yMin) / 20;
  const stage = {
    width: clamp(Math.round(rawWidth), ...stageRanges.width),
    height: clamp(Math.round(rawHeight), ...stageRanges.height),
    frameRate: clamp(header.frameRate || 24, ...stageRanges.frameRate),
    background: parseColor(tags.find(tag => tag?.type === 'SetBackgroundColor')?.color ?? '#ffffff').hex,
  };
  if (stage.width !== rawWidth || stage.height !== rawHeight) {
    report.approximated(`Stage size ${rawWidth}×${rawHeight} adjusted to ${stage.width}×${stage.height}`);
  }
  if (stage.frameRate !== header.frameRate) report.approximated(`Frame rate ${round(header.frameRate)} fps rounded to ${stage.frameRate} fps`);
  const ranges = { x: POSITION_LIMIT, y: POSITION_LIMIT };

  const jpegTables = tags.find(tag => tag?.type === 'JPEGTables')?.data ?? null;
  const assets = [];
  const bitmapAssets = new Map(), soundAssets = new Map();
  const symbols = [];
  const classBindings = buildSymbolClasses(tags);
  const classCharacters = new Set(classBindings.map(binding => binding.id));
  const soundClassIds = new Map(classBindings.filter(binding => symbolTable.get(binding.id)?.type === 'Sound')
    .map(({ name, id }) => [name.replace('::', '.'), id]));
  const grids = scalingGrids(tags);
  const { buttonSounds, buttonColorTransforms } = buttonSupplementaryTags(tags, symbolTable, diagnostics);
  const buttonTransitions = new Map(buttonSounds.map(tag => [tag.buttonId, tag.sounds]));
  const nestedAbc = [];
  const generated = new Map(), baseSprites = new Map(), baseButtons = new Set();
  const protectedIds = new Set(classCharacters);
  for (const tag of tags) {
    if (tag.type === 'DoInitAction') protectedIds.add(tag.spriteId);
    if (tag.type === 'ExportAssets') for (const entry of tag.assets) protectedIds.add(entry.id);
  }
  const avm2Movie = classCharacters.size > 0 || tags.some(tag => tag.type === 'DoABC');
  for (const row of version >= 8 && !avm2Movie ? readAuthoringMetadata(doc.tags) : []) {
    const [kind, id, base, loops, stop] = row;
    if (protectedIds.has(id) || grids.has(id) || buttonTransitions.has(id)) continue;
    if (kind === 's') {
      if (!matchingSprites(symbolTable.get(base), symbolTable.get(id), loops, stop)) continue;
      baseSprites.set(base, { loops: !!loops, stop: !!stop });
    } else if (kind === 'b') {
      if (symbolTable.get(base)?.type !== 'Button' || symbolTable.get(id)?.type !== 'Button') continue;
      baseButtons.add(base);
    }
    generated.set(id, row);
  }

  const nativeClasses = mode === 'project' && avm2Movie;
  const fontIds = new Set(), fontFaces = new Map();
  const libraryId = makeId('lib');
  function keepFontLibrary() {
    if (!nativeClasses && !fontIds.size) return;
    const fontLibrary = { id: libraryId, language: 'swf-library', name: nativeClasses ? 'AS3 class library' : 'Embedded fonts',
      swfVersion: version, bytecode: packClassLibrary(doc, nativeClasses ? null : fontIds) };
    const faces = [...fontFaces.values()].filter(Boolean);
    if (faces.length) fontLibrary.fontFaces = faces;
    scripts.push(fontLibrary);
  }
  const symbolsByCharacter = new Map();
  const partsCache = new Map();
  const scriptedArtwork = new WeakMap();
  const morphs = new Map();
  const morphSources = new Map();
  const morphVariants = new Map();
  const boundsCache = new Map();

  async function bitmapAsset(id) {
    if (bitmapAssets.has(id)) return bitmapAssets.get(id);
    const bitmap = symbolTable.get(id);
    let result = null;
    if (bitmap?.type === 'Bitmap') {
      try {
        let encoded = encodeBitmap(bitmap, jpegTables);
        if (encoded.alphaData) {
          // Studio images are single files: merge the JPEG's alpha plane into a PNG.
          const merged = mergeJpegAlpha(encoded.data, encoded.alphaData);
          if (merged) encoded = { mimeType: 'image/png', ext: 'png', data: merged };
          else report.approximated('Transparency in JPEG images with invalid color or alpha data', `bitmap ${id}`);
        }
        if (/^image\/(png|jpeg|gif)$/.test(encoded.mimeType)) {
          const size = imageSize(encoded.data) ?? { width: bitmap.width || 1, height: bitmap.height || 1 };
          const stored = await storeMedia(Buffer.from(encoded.data), { name: `bitmap-${id}.${encoded.ext}`, type: encoded.mimeType });
          const asset = { id: makeId('a'), ...stored };
          assets.push(asset);
          result = { asset, ...size };
        } else {
          report.dropped('Images in unsupported formats', `bitmap ${id}`);
        }
      } catch (error) {
        report.dropped('Images that could not be decoded', `bitmap ${id}: ${error.message}`);
      }
    }
    bitmapAssets.set(id, result);
    return result;
  }

  async function soundAsset(id) {
    if (soundAssets.has(id)) return soundAssets.get(id);
    const sound = symbolTable.get(id);
    let result = null;
    if (sound?.type === 'Sound') {
      const encoded = encodeSound(sound);
      if (/^audio\//.test(encoded.mimeType)) {
        const stored = await storeMedia(Buffer.from(encoded.data), { name: `sound-${id}.${encoded.ext}`, type: encoded.mimeType });
        const asset = { id: makeId('a'), ...stored };
        assets.push(asset);
        const sampleRate = encoded.sampleRate ?? sound.sampleRate;
        const seconds = (encoded.sampleCount ?? sound.sampleCount) / sampleRate;
        result = { asset, seconds, sampleRate };
      } else {
        report.dropped('Sounds in unsupported codecs', `sound ${id}`);
      }
    }
    soundAssets.set(id, result);
    return result;
  }

  /**
   * Event sounds (`StartSound`) on frames `offset`… of a timeline become audio clips: from the
   * frame that starts the sound for its length (times its loop count), within the timeline.
   */
  async function frameSounds(timeline, frames, offset, where) {
    for (let frame = 1; frame <= timeline.durationFrames; frame++) {
      for (const sound of frames[offset + frame - 1]?.sounds ?? []) {
        const id = sound.soundId ?? soundClassIds.get(sound.soundClassName?.replace('::', '.'));
        if (id == null) { report.dropped('Sound class without a definition', sound.soundClassName ?? where); continue; }
        const source = await soundAsset(id);
        if (!source) continue;
        const info = sound.soundInfo;
        const startSeconds = (info.inPoint ?? 0) / source.sampleRate;
        const endSeconds = Math.min(source.seconds, info.outPoint == null ? source.seconds : info.outPoint / source.sampleRate);
        const duration = (endSeconds - startSeconds) * Math.max(1, info.loopCount ?? 1);
        const end = info.syncStop ? frame : Math.min(timeline.durationFrames, frame + Math.max(0, Math.ceil(duration * stage.frameRate) - 1));
        (timeline.audioClips ??= []).push({ id: makeId('c'), assetId: source.asset.id, start: frame, end,
          loop: (info.loopCount ?? 0) > 1, soundInfo: info,
          ...(sound.soundClassName ? { soundClassName: sound.soundClassName } : {}) });
      }
    }
  }

  // Stream headers can change within a timeline. Keep each encoded segment and its sample
  // anchors, including the part of a root stream that continues into the next Studio scene.
  async function streamSounds(streamTags, ranges, where) {
    for (const { start, end, encoded, native } of encodeSoundStreamSegments(streamTags, true)) {
      if (!encoded) continue;
      if (!encoded.streamSync) { report.dropped('Streaming sound in unsupported codecs', where); continue; }
      const sync = encoded.streamSync;
      if (!sync.seekMap.length) continue;
      let asset;
      for (const { timeline, offset } of ranges) {
        const first = Math.max(offset, start, sync.seekMap[0].frame);
        const last = Math.min(offset + timeline.durationFrames, end ?? Infinity);
        if (first >= last) continue;
        if (!asset) {
          const stored = await storeMedia(Buffer.from(encoded.data), { name: 'stream.' + encoded.ext, type: encoded.mimeType });
          asset = { id: makeId('a'), ...stored };
          assets.push(asset);
        }
        // Anchor frames are relative to the clip. Keep the preceding anchor for a scene
        // entered midstream, with the same MP3 latency correction it had in the original.
        const anchor = Math.max(0, sync.seekMap.findLastIndex(block => block.frame <= first));
        const seekMap = [];
        for (let i = anchor; i < sync.seekMap.length && sync.seekMap[i].frame < last; i++) {
          const block = sync.seekMap[i];
          seekMap.push({ ...block, frame: block.frame - first,
            seekSamples: block.seekSamples + (i === anchor && i > 0 ? sync.latencySeek : 0) });
        }
        (timeline.audioClips ??= []).push({ id: makeId('c'), assetId: asset.id, start: first - offset + 1,
          end: last - offset, loop: false, streamSync: { ...sync, seekMap },
          nativeStream: { code: native.code, header: native.header, frame: native.frame - first,
            packets: native.packets.filter(packet => packet.frame >= Math.max(start, offset) && packet.frame < last)
              .map(packet => ({ ...packet, frame: packet.frame - first })) } });
      }
    }
  }

  // Keep where a gradient sits in its shape, relative to the part's box (vector-style.js
  // gradientPlacement), so offset and stretched glows look as authored.
  function placedGradient(gradient, m, box) {
    if (!m) return gradient;
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    // gradientPlacement scales these coefficients by the stored pose dimensions.
    // For a subpixel contour those dimensions are 1 px, while its center stays exact.
    const w = poseSize(box.w, 'width'), h = poseSize(box.h, 'height');
    const r = value => Math.round(value * 1e5) / 1e5;
    return { ...gradient, matrix: {
      a: r(m.a * 819.2 / w), b: r(m.b * 819.2 / h), c: r(m.c * 819.2 / w), d: r(m.d * 819.2 / h),
      tx: r((m.tx - cx) / w), ty: r((m.ty - cy) / h),
    } };
  }

  // A part is one Studio element in the character's own coordinate space.
  function fillStyle(fill, where) {
    if (!fill) return null;
    if (fill.type === 'solid') {
      const color = parseColor(fill.color);
      return { fill: color.hex, alpha: color.alpha };
    }
    if (fill.type === 'linear' || fill.type === 'radial') {
      const stops = fill.stops ?? [];
      const first = parseColor(stops[0]?.color), last = parseColor(stops.at(-1)?.color);
      const gradient = fill.type === 'linear'
        ? { type: 'linear', endColor: last.hex, angle: round(Math.atan2(fill.matrix?.b ?? 0, fill.matrix?.a ?? 1) * 180 / Math.PI) }
        : { type: 'radial', endColor: last.hex, focus: clamp(round(fill.focal ?? 0), -1, 1) };
      // Every stop, with its transparency (glows fade to clear).
      const colors = stops.slice(0, 15).map(stop => ({ ...parseColor(stop.color), ratio: clamp((stop.ratio ?? 0) / 255, 0, 1) }));
      if (stops.length > 15) report.approximated('Gradients with more than 15 colors', where);
      if (fill.spreadMode) gradient.spreadMethod = fill.spreadMode === 1 ? 'reflect' : 'repeat';
      if (fill.interpolationMode === 1) gradient.interpolationMethod = 'linearRGB';
      if (colors.length > 2 || colors.length === 2 && (colors[0].ratio !== 0 || colors[1].ratio !== 1) || colors.some(stop => stop.alpha < 1)) {
        let previous = 0;
        gradient.stops = colors.map(stop => {
          previous = Math.max(previous, round(stop.ratio, 4));
          return { ratio: previous, color: stop.hex, alpha: round(stop.alpha, 4) };
        });
      }
      return { fill: first.hex, alpha: 1, gradient };
    }
    return null;
  }

  async function shapeParts(id, draws, where) {
    const parts = [];
    for (const draw of draws) {
      const shapes = contours(draw.path ?? []);
      if (draw.fill?.type === 'bitmap') {
        const fill = draw.fill;
        const source = await bitmapAsset(fill.bitmapId);
        if (!source) continue;
        const m = fill.matrix ?? IDENTITY;
        const placed = transformBounds(m, { x: 0, y: 0, w: source.width, h: source.height });
        const region = shapes.reduce((box, shape) => unionBounds(box, contourBounds(shape.points)), null);
        if (!region || !region.w || !region.h) continue;
        const straight = !m.b && !m.c && m.a > 0 && m.d > 0;
        if (straight && isRectangle(shapes) && (!fill.repeat || contains(placed, region))) {
          const visible = intersectBounds(region, placed);
          if (!visible) continue;
          const part = { kind: 'bitmap', box: visible, assetId: source.asset.id, smoothed: fill.smoothed, alpha: 1 };
          if (!contains(visible, placed)) {
            part.crop = { x: round((visible.x - m.tx) / m.a, 3), y: round((visible.y - m.ty) / m.d, 3),
              width: round(visible.w / m.a, 3), height: round(visible.h / m.d, 3) };
          }
          parts.push(part);
        } else {
          // A tiled, transformed or shaped fill is an editable path. Keep the image matrix in
          // the path's local space so separate shapes using the same bitmap stay clipped.
          const contours = shapes.filter(shape => shape.points.length >= 3);
          if (!contours.length) continue;
          const matrix = { ...m, tx: m.tx - region.x - region.w / 2, ty: m.ty - region.y - region.h / 2 };
          parts.push({ kind: 'path', box: region, closed: true, points: contours[0].points,
            subpaths: contours.slice(1).map(shape => shape.points), alpha: 1,
            style: { assetId: source.asset.id, bitmapFill: { matrix, repeat: !!fill.repeat, smoothed: !!fill.smoothed }, strokeWidth: 0 } });
        }
        continue;
      }
      if (draw.stroke) {
        const paint = fillStyle(draw.stroke.fill, where);
        const color = paint ? { hex: paint.fill, alpha: paint.alpha } : parseColor(draw.stroke.color);
        const bitmap = draw.stroke.fill?.type === 'bitmap' && await bitmapAsset(draw.stroke.fill.bitmapId);
        const width = draw.stroke.width || 1;
        for (const shape of shapes) {
          // Studio fills closed paths, so outlines stay open and end on their first point.
          const start = shape.points[0];
          const points = shape.closed
            ? [...shape.points, { x: start.x, y: start.y, handleIn: start.handleIn, handleOut: { x: 0, y: 0 } }]
            : shape.points;
          const box = contourBounds(points);
          const style = { fill: color.hex, stroke: color.hex, strokeWidth: round(width) };
          if (bitmap) {
            const m = draw.stroke.fill.matrix ?? IDENTITY;
            style.bitmapStroke = { assetId: bitmap.asset.id, repeat: !!draw.stroke.fill.repeat,
              smoothed: !!draw.stroke.fill.smoothed, matrix: { ...m, tx: m.tx - box.x - box.w / 2, ty: m.ty - box.y - box.h / 2 } };
          }
          if (paint?.gradient) style.strokeGradient = placedGradient(paint.gradient, draw.stroke.fill.matrix, box);
          parts.push({ kind: 'path', box, points, closed: false, style, alpha: color.alpha });
        }
        continue;
      }
      const style = fillStyle(draw.fill, where);
      if (!style) continue;
      const closedShapes = shapes.filter(shape => shape.points.length >= 3);
      // Contours inside another contour of the same fill are its holes (or islands within
      // holes): one compound path, filled even-odd as Flash does.
      const bounds = closedShapes.map(shape => contourBounds(shape.points));
      const area = box => box.w * box.h;
      const outerOf = closedShapes.map((_, i) => {
        let best = -1;
        bounds.forEach((box, j) => {
          if (j === i || !contains(box, bounds[i]) || area(box) <= area(bounds[i])) return;
          if (best < 0 || area(box) < area(bounds[best])) best = j;
        });
        return best;
      });
      const topOf = i => { let at = i; while (outerOf[at] >= 0) at = outerOf[at]; return at; };
      for (const [index, shape] of closedShapes.entries()) {
        if (outerOf[index] >= 0) continue;
        const subpaths = closedShapes.filter((_, j) => j !== index && topOf(j) === index).map(inner => inner.points);
        const part = { kind: 'path', box: bounds[index], points: shape.points, closed: true,
          style: { fill: style.fill, stroke: style.fill, strokeWidth: 0 }, alpha: style.alpha };
        if (subpaths.length) part.subpaths = subpaths;
        if (style.gradient) part.style.gradient = placedGradient(style.gradient, draw.fill.matrix, part.box);
        parts.push(part);
      }
    }
    return parts;
  }

  /**
   * Static text whose glyphs are all embedded outlines, drawn as Flash draws it: one compound
   * path per text run, in the font's own shapes. Returns null when outlines are missing.
   */
  function glyphTextParts(character) {
    const records = character.records ?? [];
    const outline = (record, glyph) => symbolTable.get(record.fontId)?.glyphs?.[glyph.glyphIndex]?.path;
    if (!records.some(record => record.glyphs?.length)) return null;
    for (const record of records) {
      const font = symbolTable.get(record.fontId);
      for (const glyph of record.glyphs ?? []) {
        const code = font?.codes?.[glyph.glyphIndex];
        if (!outline(record, glyph)?.length && !(code != null && /^\s$/u.test(String.fromCodePoint(code)))) return null;
      }
    }
    const m = character.matrix ?? IDENTITY;
    const parts = [];
    for (const record of records) {
      const font = symbolTable.get(record.fontId);
      const scale = fontOutlineScale(font, Math.max(1, (record.fontHeight || 240) / 20));
      const runX = (record.x || 0) / 20, runY = (record.y || 0) / 20;
      const path = [];
      let cursor = 0;
      for (const glyph of record.glyphs ?? []) {
        const originX = runX + cursor;
        for (const command of outline(record, glyph) ?? []) {
          const out = [command[0]];
          for (let i = 1; i + 1 < command.length; i += 2) {
            const x = originX + command[i] * scale, y = runY + command[i + 1] * scale;
            out.push(m.a * x + m.c * y + m.tx / 20, m.b * x + m.d * y + m.ty / 20);
          }
          path.push(out);
        }
        cursor += defineTextAdvancePixels(glyph.advance);
      }
      const shapes = contours(path).filter(shape => shape.points.length >= 3);
      if (!shapes.length) continue;
      const color = parseColor(record.color ?? '#000000');
      const box = shapes.reduce((all, shape) => unionBounds(all, contourBounds(shape.points)), null);
      const part = { kind: 'path', box, points: shapes[0].points, closed: true,
        style: { fill: color.hex, stroke: color.hex, strokeWidth: 0 }, alpha: color.alpha };
      if (shapes.length > 1) part.subpaths = shapes.slice(1).map(shape => shape.points);
      parts.push(part);
    }
    return parts.length ? parts : null;
  }

  function textPart(character, where) {
    const fontId = character.fontId ?? character.records?.[0]?.fontId ??
      (character.fontClass && classBindings.find(binding => binding.name.replace('::', '.') === character.fontClass.replace('::', '.'))?.id);
    const font = symbolTable.get(fontId);
    const nativeFont = font?.type === 'Font' && character.type === 'EditText' &&
      (nativeClasses || character.useOutlines && (font.glyphs?.length || font.fontData));
    const fontFamily = shortName(font?.name, 'Arial').replace(/[^\w\s-]/g, '') || 'Arial';
    if (nativeFont) {
      fontIds.add(fontId);
      if (character.useOutlines && !fontFaces.has(fontId)) {
        const bytes = encodeBrowserFont(font);
        fontFaces.set(fontId, bytes && { id: fontId, family: fontFamily, bold: !!(font.flags & 1), italic: !!(font.flags & 2),
          data: bytes.toString('base64') });
      }
      if (character.useOutlines && !fontFaces.get(fontId)) report.approximated('Embedded font without browser outlines (system font on editing canvas)', where);
    } else if (font?.glyphs?.length && (character.useOutlines || character.type === 'Text')) {
      report.approximated('Embedded fonts (a system font is used)', where);
    }
    const box = character.bounds
      ? { x: character.bounds.xMin / 20, y: character.bounds.yMin / 20, w: (character.bounds.xMax - character.bounds.xMin) / 20, h: (character.bounds.yMax - character.bounds.yMin) / 20 }
      : { x: 0, y: 0, w: 100, h: 20 };
    let text, size, color, align = 'left';
    if (character.type === 'EditText') {
      text = String(character.initialText ?? '').replace(/\r\n?/g, '\n');
      if (character.html) text = text.replace(/<[^>]*>/g, '');
      size = (character.fontHeight || 240) / 20;
      color = parseColor(character.color ?? '#000000');
      align = ['left', 'right', 'center', 'left'][character.align | 0];
    } else {
      const records = character.records ?? [];
      text = records.map(record => {
        const recordFont = symbolTable.get(record.fontId);
        return (record.glyphs ?? []).map(glyph => {
          const code = recordFont?.codes?.[glyph.glyphIndex];
          try { return String.fromCodePoint(code ?? 0x20); } catch { return ' '; }
        }).join('');
      }).join(' ');
      size = (records[0]?.fontHeight || 240) / 20;
      color = parseColor(records[0]?.color ?? '#000000');
      if (character.matrix && (character.matrix.a !== 1 || character.matrix.b || character.matrix.c || character.matrix.d !== 1)) {
        report.approximated('Transformed static text', where);
      }
    }
    if (size < 6 || size > 240) report.approximated('Text sizes outside 6–240 px', where);
    return {
      kind: 'text', box, alpha: color.alpha,
      text: {
        text: text || ' ', fontFamily,
        fontSize: clamp(round(size), 6, 240), textColor: color.hex, textAlign: align,
        bold: !!(font?.flags & 1), inputText: character.type === 'EditText' && !character.readOnly,
      },
      // Text field settings scripts depend on: variable bindings (`gateReadout`), HTML, editing.
      field: character.type === 'EditText' ? {
        ...(nativeFont && { fontId, fontFamily, fontLibrary: libraryId, useOutlines: !!character.useOutlines }),
        ...(character.variableName ? { variable: character.variableName } : {}),
        ...(character.html ? { html: true, htmlText: String(character.initialText ?? '') } : {}),
        multiline: !!character.multiline, wordWrap: !!character.wordWrap, editable: !character.readOnly,
        selectable: !character.noSelect, password: !!character.password, border: !!character.border,
        ...(character.maxLength ? { maxLength: character.maxLength } : {}),
      } : undefined,
    };
  }

  // Characters become either inline parts or a symbol definition, cached by ID.
  const converting = new Set();
  async function characterPlan(id, where, ratio = 0) {
    const sampled = ratio && symbolTable.get(id)?.type === 'MorphShape';
    const cache = sampled ? morphVariants : partsCache;
    const key = sampled ? `${id}@${ratio}` : id;
    if (cache.has(key)) return cache.get(key);
    if (converting.has(id)) {
      report.dropped('Symbols that contain themselves', where);
      return null;
    }
    converting.add(id);
    try {
      const plan = await convertCharacter(id, where, ratio);
      if (plan?.symbol && grids.has(id)) plan.symbol.definition.scalingGrid = grids.get(id);
      cache.set(key, plan);
      return plan;
    } finally {
      converting.delete(id);
    }
  }

  async function convertCharacter(id, where, ratio) {
    const character = symbolTable.get(id);
    let plan = null;
    const label = `character ${id}`;
    if (!character) {
      report.dropped('References to missing characters', where);
    } else if (character.type === 'Shape' || character.type === 'MorphShape') {
      let draws = [];
      try {
        if (character.type === 'Shape') draws = decodeShape(character.rawData, character.version || 1).draws;
        else {
          if (!morphs.has(id)) {
            const refs = [];
            morphs.set(id, { morph: decodeMorphShape(character.rawData, character.version || 1, refs), refs });
          }
          draws = morphDrawsFor(morphs.get(id), ratio);
        }
      } catch (error) {
        report.dropped('Shapes that could not be decoded', `${label}: ${error.message}`);
      }
      const parts = await shapeParts(id, draws, label);
      if (character.type === 'MorphShape' && parts.length) {
        const symbol = await partsSymbol(`Morph ${id} · ${ratio}/65535`, parts);
        let source = morphSources.get(id);
        if (!source) {
          const bitmaps = [];
          for (const bitmapId of new Set(morphs.get(id).refs.map(ref => ref.id))) {
            const bitmap = await bitmapAsset(bitmapId);
            if (bitmap) bitmaps.push({ id: bitmapId, asset: bitmap.asset.id });
          }
          source = { id: makeId('morph'), bitmaps };
          morphSources.set(id, source);
          scripts.push({ id: source.id, language: 'swf-morph', name: `Morph ${id}`, swfVersion: version,
            bytecode: Buffer.from(character.rawData).toString('base64') });
        }
        symbol.definition.nativeMorph = { source: source.id, version: character.version || 1, ratio, bitmaps: source.bitmaps,
          fingerprint: importedMorphFingerprint(symbol.definition) };
        plan = { symbol };
      } else if (parts.length === 1) plan = { parts };
      else if (parts.length > 1) {
        const symbol = await partsSymbol(`Shape ${id}`, parts);
        symbol.definition.compoundShape = true;
        plan = { symbol };
      }
    } else if (character.type === 'Bitmap') {
      const source = await bitmapAsset(id);
      if (source) plan = { parts: [{ kind: 'bitmap', box: { x: 0, y: 0, w: source.width, h: source.height }, assetId: source.asset.id, alpha: 1 }] };
    } else if (character.type === 'Text' && glyphTextParts(character)) {
      // Embedded-font static text keeps its exact look as vector outlines.
      const parts = glyphTextParts(character);
      plan = parts.length === 1 ? { parts } : { symbol: await partsSymbol(`Text ${id}`, parts) };
    } else if (character.type === 'Text' || character.type === 'EditText') {
      plan = { parts: [textPart(character, label)] };
    } else if (character.type === 'Sprite') {
      const row = generated.get(id);
      if (row?.[0] === 's') {
        const base = await characterPlan(row[2], where);
        if (base?.symbol) return { symbol: { ...base.symbol, mode: row[3] ? 'once' : 'loop' } };
      }
      const symbol = await spriteSymbol(id, character);
      if (symbol) plan = { symbol };
    } else if (character.type === 'Button') {
      plan = await buttonPlan(id, character, label);
    } else if (character.type === 'VideoStream') {
      report.dropped('Video', label);
    } else {
      report.dropped(`${character.type} characters`, label);
    }
    if (classCharacters.has(id) && plan?.parts?.length && character.type !== 'Bitmap') {
      plan = { symbol: await partsSymbol(`Character ${id}`, plan.parts) };
    }
    return plan;
  }

  async function characterBounds(id) {
    if (boundsCache.has(id)) return boundsCache.get(id);
    boundsCache.set(id, null); // Cycle guard.
    const plan = await characterPlan(id);
    let box = null;
    if (plan?.parts) box = plan.parts.reduce((all, part) => unionBounds(all, part.box), null);
    else if (plan?.symbol) box = plan.symbol.box;
    boundsCache.set(id, box);
    return box;
  }

  function newTimeline(nameText, durationFrames) {
    const timeline = { id: makeId('t'), name: shortName(nameText, 'Timeline'), durationFrames, startFrame: 1, loop: false, layers: [], elements: [] };
    return timeline;
  }

  // Studio artboards have size limits. Instances map the whole artboard, so the box an
  // instance uses must be the artboard itself, anchored at the content's top-left corner.
  function artboard(symbol, content) {
    symbol.width = clamp(Math.ceil(content.w) || 1, ...stageRanges.width);
    symbol.height = clamp(Math.ceil(content.h) || 1, ...stageRanges.height);
    if (Math.ceil(content.w) > stageRanges.width[1] || Math.ceil(content.h) > stageRanges.height[1]) {
      report.approximated('Symbols larger than the largest artboard (content extends past it)', symbol.name);
    }
    return { x: content.x, y: content.y, w: symbol.width, h: symbol.height };
  }

  async function partsSymbol(nameText, parts) {
    const box = parts.reduce((all, part) => unionBounds(all, part.box), null);
    const symbol = newTimeline(nameText, 1);
    symbol.id = makeId('sym');
    const layer = { id: makeId('l'), name: 'Artwork', visible: true, locked: false, order: 0 };
    symbol.layers.push(layer);
    const offset = { a: 1, b: 0, c: 0, d: 1, tx: -box.x, ty: -box.y };
    for (const part of parts) {
      const element = partElement(part, `${nameText} part`, layer.id);
      const pose = partPose(part, offset, 1);
      element.keyframes = [{ frame: 1, ...pose.pose, tween: 'hold' }];
      Object.assign(element, pose.pose);
      if (pose.points) element.points = pose.points;
      if (pose.subpaths) element.subpaths = pose.subpaths;
      symbol.elements.push(element);
    }
    const frame = artboard(symbol, box);
    symbol.origin = { x: round(box.x, 3), y: round(box.y, 3) };
    symbols.push(symbol);
    return { id: symbol.id, box: frame, definition: symbol, mode: 'single' };
  }

  function partElement(part, nameText, layerId) {
    countObject();
    const element = { id: makeId('e'), name: shortName(nameText, 'Object'), layerId };
    if (part.kind === 'path') {
      Object.assign(element, { type: 'path', closed: part.closed, ...part.style });
      if (part.style.gradient) element.gradient = part.style.gradient;
    } else if (part.kind === 'bitmap') {
      Object.assign(element, { type: 'bitmap', assetId: part.assetId, fit: 'stretch' });
      if (part.crop) element.crop = part.crop;
      if (part.smoothed !== undefined) element.smoothed = part.smoothed;
    } else if (part.kind === 'text') {
      const { inputText, ...text } = part.text;
      Object.assign(element, { type: 'text', ...text });
      if (inputText) element.inputText = true;
      if (part.field) element.field = part.field;
    }
    return element;
  }

  /**
   * Pose for a part placed by matrix `m`. Paths absorb mirroring into their points;
   * other parts report it. `alpha` multiplies the part's own alpha.
   */
  function partPose(part, m, alpha, where, notes = null) {
    // Notes collect per-object approximations so each object is reported once, not per frame.
    const note = feature => notes ? notes.add(feature) : report.approximated(feature, where);
    const box = part.box;
    const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    let linear = { ...m, tx: 0, ty: 0 };
    let points;
    let flip = 1;
    let mirror = false;
    if (decompose(linear).mirrored) {
      if (part.kind === 'path' && !part.style.bitmapStroke && !part.style.bitmapFill && !part.style.gradient && !part.style.strokeGradient) {
        flip = -1;
        linear = multiply(linear, { a: 1, b: 0, c: 0, d: -1, tx: 0, ty: 0 });
      } else {
        // Kept as `mirror`: the pose flips the object in its own space (see model.js).
        mirror = true;
        linear = multiply(linear, { a: 1, b: 0, c: 0, d: -1, tx: 0, ty: 0 });
      }
    }
    const local = contour => contour.map(point => ({
      x: round(point.x - center.x), y: round((point.y - center.y) * flip),
      handleIn: { x: round(point.handleIn.x), y: round(point.handleIn.y * flip) },
      handleOut: { x: round(point.handleOut.x), y: round(point.handleOut.y * flip) },
    }));
    let subpaths;
    if (part.kind === 'path') {
      points = local(part.points);
      if (part.subpaths?.length) subpaths = part.subpaths.map(local);
    }
    const world = apply(m, center.x, center.y);
    const parts = decompose(linear);
    if (Math.abs(parts.skew) > 85) note('Extreme skew (limited to 85°)');
    // Below 1% (Flash scales objects from 0 to make them pop in) the object is too small to see,
    // so it imports as hidden at Studio's smallest scale instead of a visible speck. Not for
    // clips and text in scripted movies: a script may grow them (`_xscale += 10`) without
    // touching their opacity, so they stay at 1%.
    const scriptable = part.kind === 'symbol' || part.kind === 'text' || part.kind === 'button';
    const vanishing = (parts.scaleX < 0.01 || parts.scaleY < 0.01) && !(scriptable && hasActionScript);
    if ((parts.scaleX < 0.01 || parts.scaleY < 0.01) && !vanishing) note('Movie clips scaled below 1% in scripted movies (shown at 1%)');
    if (parts.scaleX > 100 || parts.scaleY > 100) note('Scales above 10000%');
    const x = clamp(round(world.x), -ranges.x, ranges.x), y = clamp(round(world.y), -ranges.y, ranges.y);
    if (x !== round(world.x) || y !== round(world.y)) note('Objects far outside the stage (moved closer)');
    return {
      pose: {
        x, y,
        width: poseSize(box.w, 'width'), height: poseSize(box.h, 'height'),
        scaleX: clamp(round(parts.scaleX, 4), 0.01, 100), scaleY: clamp(round(parts.scaleY, 4), 0.01, 100),
        rotation: round(parts.rotation), skew: clamp(round(parts.skew), -85, 85),
        opacity: vanishing ? 0 : clamp(round(alpha * (part.alpha ?? 1), 3), 0, 1),
        ...(mirror ? { mirror: true } : {}),
      },
      points,
      subpaths,
    };
  }

  async function buttonPlan(id, character, label) {
    let button;
    try {
      button = decodeButton(character.rawData, character.version || 2, buttonColorTransforms.get(id));
      for (const action of button.actions ?? []) {
        action.bytecode = standaloneActions(action.bytecode, buttonPrefixes.get(id), action.bytecodeOffset, character.rawData.length);
      }
    } catch (error) {
      report.dropped('Buttons that could not be decoded', `${label}: ${error.message}`);
      return null;
    }
    const row = generated.get(id);
    const entry = button.actions?.at(-1);
    const triggers = entry && buttonTriggers(entry.conditions);
    if (row && entry?.bytecode?.length && triggers.on.length === 1 && triggers.on[0] === 'release') {
      let basePlan;
      if (row[0] === 'w' && mode !== 'library' && button.actions.length === 1 && !button.trackAsMenu) {
        const identity = Object.values(button.stateRecords).every(records => {
          if (records.length !== 1) return false;
          const { characterId, depth, matrix, colorTransform, filters, blendMode } = records[0];
          return characterId === row[2] && depth === 1 && !filters?.length && !blendMode &&
            Object.entries(IDENTITY).every(([key, value]) => matrix[key] === value) &&
            Object.entries(colorTransform ?? {}).every(([key, value]) => value === (key.endsWith('Mult') ? 256 : 0));
        });
        if (identity) {
          const artwork = await characterPlan(row[2], label);
          if (artwork?.parts?.length === 1 && !artwork.parts[0].field?.editable) basePlan = artwork;
        }
      } else if (row[0] === 'b') {
        const original = symbolTable.get(row[2]);
        let base;
        try { base = decodeButton(original.rawData, original.version || 2, buttonColorTransforms.get(row[2])); }
        catch { /* The ordinary import below reports damaged artwork. */ }
        if (base && base.trackAsMenu === button.trackAsMenu && base.actions.length + 1 === button.actions.length &&
            JSON.stringify(base.states) === JSON.stringify(button.states) &&
            base.actions.every((action, index) => JSON.stringify(action.conditions) === JSON.stringify(button.actions[index].conditions) &&
              Buffer.from(action.bytecode).equals(button.actions[index].bytecode))) {
          basePlan = await characterPlan(row[2], label);
        }
      }
      if (basePlan) {
        const simple = simpleActions(entry.bytecode);
        return simple?.length === 1 ? { ...basePlan, action: simple[0] } :
          { ...basePlan, action: { op: 'script', script: keepScript(entry.bytecode, `Button ${id}: on (release)`) } };
      }
    }
    // Like Flash's own button timelines: frames 1–4 hold the Up, Over, Down, and Hit states.
    const frames = ['up', 'over', 'down', 'hit'].map((state, frameIndex) => ({
      frameIndex, removes: frameIndex ? [...new Set(['up', 'over', 'down', 'hit'].slice(0, frameIndex)
        .flatMap(previous => (button.stateRecords[previous] ?? []).map(record => record.depth)))] : [],
      places: (button.stateRecords[state] ?? []).map(record => ({
        depth: record.depth, characterId: record.characterId, move: false, matrix: record.matrix ?? IDENTITY,
        colorTransform: record.colorTransform, filters: record.filters, blendMode: record.blendMode,
      })),
    }));
    // Buttons with no art are keyboard listeners (on (keyPress …)); they stay.
    const symbol = await timelineSymbol(`Button ${id}`, frames, [], label, { allowEmpty: true });
    if (!symbol) return null;
    symbol.mode = 'single';
    symbol.definition.button = true;
    if (button.trackAsMenu) symbol.definition.trackAsMenu = true;
    for (const [transition, cue] of Object.entries(buttonTransitions.get(id) ?? {})) {
      const source = await soundAsset(cue.soundId);
      if (source) (symbol.definition.buttonSounds ??= {})[transition] = { assetId: source.asset.id, soundInfo: cue.soundInfo };
    }
    // A single release with one constant navigation stays a typed, editable button action.
    // Anything else keeps every handler as a script on the button symbol.
    const entries = (button.actions ?? []).filter(entry => entry.bytecode?.length);
    const only = entries.length === 1 ? entries[0] : null;
    const simple = only && simpleActions(only.bytecode);
    const conditions = only ? buttonTriggers(only.conditions) : null;
    if (!baseButtons.has(id) && simple?.length === 1 && conditions.on.length === 1 && conditions.on[0] === 'release') return { symbol, action: simple[0] };
    const events = [];
    for (const entry of entries) {
      const { on, key } = buttonTriggers(entry.conditions);
      if (!on.length) continue;
      events.push({ on, ...(key ? { key } : {}), script: keepScript(entry.bytecode, `${symbol.definition.name}: on (${on.join(', ')})`) });
    }
    if (events.length) symbol.definition.scriptEvents = events;
    return { symbol, action: null };
  }

  async function spriteSymbol(id, character) {
    const authored = baseSprites.get(id);
    const rawTags = character.tags ?? [];
    const stop = authored?.stop ? finalStopIndex(rawTags) : -1;
    const decoded = (stop < 0 ? rawTags : rawTags.filter((_, i) => i !== stop)).map(raw => {
      try {
        return decodeTag(raw, { header: { version } }, diagnostics);
      } catch {
        return { type: 'Unknown' };
      }
    });
    resolveLinkedActions(decoded);
    const frames = buildFramesFromTags(decoded);
    frames.length = Math.max(frames.length, character.frameCount ?? 1);
    const name = character.name ? character.name : `Sprite ${id}`;
    // Empty clips stay: scripts draw into them, attach symbols to them, or use them as controllers.
    const symbol = await timelineSymbol(name, frames, decoded, `sprite ${id}`, { allowEmpty: true });
    if (symbol) {
      symbol.definition.loop = authored?.loops ?? true;
      if (decoded.some(tag => tag?.type === 'DoABC' || tag?.type === 'SymbolClass')) nestedAbc.push({ symbol: symbol.definition, decoded });
      // Sounds the symbol's own timeline starts, and its sound stream when it has sound data
      // (Flash writes an empty stream header into most symbols).
      await frameSounds(symbol.definition, frames, 0, `sprite ${id}`);
      await streamSounds(decoded, [{ timeline: symbol.definition, offset: 0 }], `sprite ${id}`);
    }
    return symbol;
  }

  /** Convert frames into a symbol definition whose artboard covers all its content. */
  async function timelineSymbol(nameText, frames, decodedTags, where, { allowEmpty = false } = {}) {
    const built = await buildTimeline(frames, decodedTags, { where, maxFrames: MAX_TIMELINE_FRAMES });
    if (!built.box && !allowEmpty) return null;
    const box = built.box ?? { x: 0, y: 0, w: 1, h: 1 };
    const symbol = newTimeline(nameText, built.durationFrames);
    symbol.id = makeId('sym');
    const offset = { a: 1, b: 0, c: 0, d: 1, tx: -box.x, ty: -box.y };
    const frame = artboard(symbol, box);
    // The artboard's top-left in the symbol's own coordinates. Scripts move and scale clips
    // around this registration point, so playback restores it.
    symbol.origin = { x: round(box.x, 3), y: round(box.y, 3) };
    symbols.push(symbol);
    const result = { id: symbol.id, box: frame, definition: symbol };
    await built.emit(symbol, offset);
    return result;
  }

  /**
   * Simulate a timeline's display list. Returns its duration, content bounds, and an `emit`
   * function that writes layers, elements, events, and audio clips into a Studio timeline.
   */
  async function buildTimeline(frames, decodedTags, { where, maxFrames, range }) {
    const first = range?.start ?? 0;
    const last = Math.min(range?.end ?? frames.length, first + maxFrames);
    if ((range?.end ?? frames.length) - first > maxFrames) report.approximated(`Timelines longer than ${maxFrames} frames (truncated)`, where);
    const durationFrames = Math.max(1, last - first);
    const display = new Map();
    const instances = [];
    let box = null;

    // Clip actions (onClipEvent) by "frame:depth"; buildFramesFromTags does not carry them.
    const clipActionsAt = new Map();
    {
      let frameIndex = 0;
      for (const tag of decodedTags ?? []) {
        if (tag?.type === 'ShowFrame') frameIndex++;
        else if (tag?.clipActions?.length) clipActionsAt.set(`${frameIndex}:${tag.depth}`, tag.clipActions);
      }
    }

    // Apply frames before the range so the display list is correct at its start.
    const step = (frame, frameIndex) => {
      for (const depth of frame.removes ?? []) display.delete(depth);
      for (const place of frame.places ?? []) {
        if (place.remove) { display.delete(place.depth); continue; }
        if (place.tabIndex !== undefined && place.characterId === undefined && !place.matrix) continue;
        const existing = display.get(place.depth);
        const replaces = place.characterId !== undefined && (!place.move || !existing || existing.characterId !== place.characterId);
        // A move that names a new character swaps it in place: the new character keeps the
        // transform, color, name and clip depth already at that depth (button states do this).
        const swaps = replaces && place.move && existing;
        const state = replaces
          ? swaps
            ? { ...existing, characterId: place.characterId, ratio: place.ratio, serial: Symbol('instance') }
            : { characterId: place.characterId, matrix: IDENTITY, colorTransform: null, filters: null, name: place.name, clipDepth: place.clipDepth, visible: true, ratio: place.ratio, serial: Symbol('instance') }
          : existing ? { ...existing } : null;
        if (!state) continue;
        // Placement translations are in twips; shape geometry is already in pixels.
        if (place.matrix) state.matrix = { ...place.matrix, tx: place.matrix.tx / 20, ty: place.matrix.ty / 20 };
        if (place.colorTransform) state.colorTransform = place.colorTransform;
        if (place.filters) state.filters = place.filters;
        if (place.name != null) state.name = place.name;
        if (place.clipDepth != null) state.clipDepth = place.clipDepth;
        if (place.visible != null) state.visible = !!place.visible;
        if (place.ratio != null) {
          // Studio stores each authored morph exposure as editable paths. Reuse its
          // decoded artwork at repeated ratios, including reversals and holds.
          if (!replaces && place.ratio !== (state.ratio ?? 0) && symbolTable.get(state.characterId)?.type === 'MorphShape') {
            state.serial = Symbol('morph exposure');
          }
          state.ratio = place.ratio;
        }
        if (place.blendMode !== undefined) state.blendMode = place.blendMode;
        if (replaces) state.clipActions = clipActionsAt.get(`${frameIndex}:${place.depth}`);
        display.set(place.depth, state);
      }
    };
    for (let index = 0; index < first; index++) if (frames[index]) step(frames[index], index);
    const open = new Map();
    for (let index = first; index < last; index++) {
      step(frames[index] ?? { places: [], removes: [] }, index);
      const frame = index - first + 1;
      for (const [depth, state] of display) {
        let instance = open.get(depth);
        if (!instance || instance.serial !== state.serial) {
          if (instance) instance.end = frame;
          instance = { depth, serial: state.serial, characterId: state.characterId, name: state.name, start: frame, end: null, states: [], clipDepth: state.clipDepth, clipActions: state.clipActions };
          instances.push(instance);
          open.set(depth, instance);
        }
        // Placements create a new state object only when something changes.
        if (instance.last !== state) {
          instance.states.push({ frame, ...state });
          instance.last = state;
        }
        if (state.clipDepth) instance.clipDepth = state.clipDepth;
      }
      for (const [depth, instance] of open) {
        if (!display.has(depth)) { instance.end = frame; open.delete(depth); }
      }
    }

    for (const instance of instances) {
      let plan = await characterPlan(instance.characterId, where, instance.states[0].ratio);
      if (plan?.parts && instance.clipActions?.length) {
        if (!scriptedArtwork.has(plan)) {
          const symbol = await partsSymbol(`Character ${instance.characterId}`, plan.parts);
          scriptedArtwork.set(plan, { ...plan, parts: undefined, symbol });
        }
        plan = scriptedArtwork.get(plan);
      }
      instance.plan = plan;
      if (!plan) continue;
      const local = plan.parts ? plan.parts.reduce((all, part) => unionBounds(all, part.box), null) : plan.symbol.box;
      for (const state of instance.states) box = unionBounds(box, transformBounds(state.matrix, local));
    }

    // Flash often cycles the same artwork through a depth thousands of times. Each return
    // after a blank exposure can live on its previous Studio track. Mask links and script
    // handlers belong to individual placements and keep their own tracks.
    const masks = instances.filter(instance => instance.clipDepth);
    const shapeTracks = new Map();
    const tracks = instances.filter(instance => {
      if (!instance.plan?.symbol || symbolTable.get(instance.characterId)?.type !== 'Shape' || instance.clipActions?.length ||
          masks.some(mask => instance.depth >= mask.depth && instance.depth <= mask.clipDepth)) return true;
      const state = instance.states[0];
      const matrix = state.matrix;
      const key = JSON.stringify([instance.depth, instance.characterId, instance.name, state.filters, state.colorTransform,
        state.blendMode, matrix.a * matrix.d < matrix.b * matrix.c]);
      const previous = shapeTracks.get(key);
      if (!previous || previous.end == null || previous.end >= instance.start) {
        shapeTracks.set(key, instance);
        return true;
      }
      previous.states.push({ frame: previous.end, blank: true });
      for (const state of instance.states) previous.states.push(state);
      previous.end = instance.end;
      return false;
    });

    // Frame actions and sounds from the tag stream.
    const actionsByFrame = new Map();
    let frameIndex = 0;
    for (const tag of decodedTags ?? []) {
      if (!tag) continue;
      if (tag.type === 'ShowFrame') { frameIndex++; continue; }
      if (tag.type === 'DoAction' && frameIndex >= first && frameIndex < last) {
        const list = actionsByFrame.get(frameIndex) ?? [];
        list.push(tag.bytecode ?? new Uint8Array());
        actionsByFrame.set(frameIndex, list);
      }
    }
    const labels = new Map();
    frames.forEach((frame, index) => { for (const name of frame.labels ?? (frame.label ? [frame.label] : [])) labels.set(name, index); });

    async function emit(timeline, offset, { resolveFrame } = {}) {
      const layers = new Map();
      const elementsByInstance = new Map();
      const sortedDepths = [...new Set(instances.filter(item => item.plan).map(item => item.depth))].sort((a, b) => a - b);
      sortedDepths.forEach((depth, order) => {
        const named = instances.find(item => item.depth === depth && item.name)?.name;
        const layer = { id: makeId('l'), name: shortName(named, `Depth ${depth}`), visible: true, locked: false, order };
        layers.set(depth, layer);
        timeline.layers.push(layer);
      });
      if (!timeline.layers.length) timeline.layers.push({ id: makeId('l'), name: 'Layer 1', visible: true, locked: false, order: 0 });

      for (const instance of tracks) {
        const plan = instance.plan;
        if (!plan) continue;
        const layer = layers.get(instance.depth);
        const at = `${where}, frame ${instance.start}, depth ${instance.depth}`;
        let element, part;
        if (plan.parts) {
          part = plan.parts[0];
          element = partElement(part, instance.name ?? `${part.kind === 'text' ? 'Text' : part.kind === 'bitmap' ? 'Image' : 'Shape'} ${instance.characterId}`, layer.id);
        } else {
          countObject();
          element = { id: makeId('e'), name: shortName(instance.name, `${plan.symbol.definition.name}`), layerId: layer.id, type: 'symbol', symbolId: plan.symbol.id };
          if (plan.symbol.mode) element.symbolMode = plan.symbol.mode;
          part = { kind: 'symbol', box: plan.symbol.box, alpha: 1 };
        }
        if (plan.action) {
          const action = plan.action.op === 'script' ? { trigger: 'click', type: 'script', script: plan.action.script }
            : buttonAction(plan.action, resolveFrame, at);
          if (action) element.buttonAction = action;
        }
        const clipEvents = [];
        const component = element.type === 'symbol' ? componentOf(instance.characterId) : null;
        for (const clip of instance.clipActions ?? []) {
          const on = clipTriggers(clip.eventFlags);
          if (!on.length || !clip.bytecode?.length) continue;
          // A component's parameter handler becomes data the inspector edits (controls.md §1.3).
          if (component && !element.component && on.length === 1 && (on[0] === 'initialize' || on[0] === 'construct') && !clipEvents.length) {
            const parameters = decodeComponentParameters(clip.bytecode);
            if (parameters) {
              element.component = { kind: component.kind, event: on[0], parameters };
              continue;
            }
          }
          clipEvents.push({ on, ...(clip.keyCode ? { key: clip.keyCode } : {}), script: keepScript(clip.bytecode, `${element.name}: onClipEvent (${on.join(', ')})`) });
        }
        if (clipEvents.length) {
          if (element.type === 'symbol') element.scriptEvents = clipEvents;
          else report.dropped('Clip actions on objects that are not movie clips', at);
        }
        const keyframes = [];
        const notes = new Set();
        let previous = null;
        for (const state of instance.states) {
          if (state.blank) {
            keyframes.push({ ...keyframes.at(-1), frame: state.frame, blank: true });
            previous = null;
            continue;
          }
          const ct = state.colorTransform;
          let alpha = state.visible === false ? 0 : 1;
          if (ct) {
            alpha *= clamp(((ct.aMult ?? 256) + (ct.aAdd ?? 0)) / 256, 0, 1);
            if (ct.aAdd && (ct.aMult ?? 256) !== 256) notes.add('Alpha offsets combined with alpha multipliers (opacity approximated)');
          }
          const { pose, points, subpaths } = partPose(part, multiply(offset, state.matrix), alpha, at, notes);
          // Tints and brightness: Flash color transforms map to Studio's colorTransform.
          const tint = ct && readColorTransform({
            redMultiplier: clamp((ct.rMult ?? 256) / 256, -128, 128), greenMultiplier: clamp((ct.gMult ?? 256) / 256, -128, 128),
            blueMultiplier: clamp((ct.bMult ?? 256) / 256, -128, 128), redOffset: clamp(ct.rAdd ?? 0, -512, 512),
            greenOffset: clamp(ct.gAdd ?? 0, -512, 512), blueOffset: clamp(ct.bAdd ?? 0, -512, 512),
          }, at);
          if (tint) pose.colorTransform = tint;
          if (state.filters?.length) pose.filters = state.filters;
          if (state.blendMode > 1) pose.blendMode = state.blendMode;
          const signature = JSON.stringify(pose);
          if (!keyframes.length) {
            Object.assign(element, pose);
            if (points) element.points = points;
            if (subpaths) element.subpaths = subpaths;
          }
          if (signature !== previous) keyframes.push({ frame: state.frame, ...pose, tween: 'hold' });
          previous = signature;
        }
        for (const feature of notes) report.approximated(feature, at);
        const firstPose = { ...keyframes[0] };
        delete firstPose.tween;
        if (instance.start > 1) keyframes.unshift({ ...firstPose, frame: 1, tween: 'hold', blank: true });
        if (instance.end && instance.end <= durationFrames) keyframes.push({ ...firstPose, frame: instance.end, tween: 'hold', blank: true });
        // Merge per-frame placements back into the tweens that produced them.
        element.keyframes = recoverTweens({ ...element, keyframes });

        element.depth = instance.depth; // Scripts address depths (getDepth, swapDepths, attachMovie).
        timeline.elements.push(element);
        elementsByInstance.set(instance, element);
      }

      // Masks: a closed vector at a clipping depth masks the depths it covers. Flash swaps a mask
      // by placing another object at its depth with the same clip depth; those form one mask slot
      // (swooflib-integration.md). Targets link to the slot's first closed shape, and the editor
      // clips them with whichever slot object is on stage, symbols included.
      const slots = new Map();
      for (const mask of instances.filter(item => item.clipDepth)) {
        const key = `${mask.depth}:${mask.clipDepth}`;
        slots.set(key, [...(slots.get(key) ?? []), mask]);
      }
      for (const members of slots.values()) {
        const linkable = members.map(mask => elementsByInstance.get(mask)).find(canMask);
        for (const mask of members) {
          const source = elementsByInstance.get(mask);
          // The SWF's clip depth: Preview masks every depth up to it, as Flash does.
          if (source) source.clipDepth = Math.max(source.clipDepth ?? 0, mask.clipDepth);
          if (!canMask(source)) {
            report.approximated('Masks that are not a closed shape (masking shown in Preview only)', `${where}, frame ${mask.start}, depth ${mask.depth}`);
            if (source) source.keyframes.forEach(key => { key.opacity = 0; });
          }
        }
        if (!linkable) continue;
        for (const target of instances) {
          const element = elementsByInstance.get(target);
          if (!element || members.includes(target) || element.maskId) continue;
          const overlaps = members.some(mask => target.depth > mask.depth && target.depth <= mask.clipDepth
            && target.start < (mask.end ?? Infinity) && (target.end ?? Infinity) > mask.start);
          if (overlaps) element.maskId = linkable.id;
        }
      }

      // Frame actions become typed frame events where every block is simple navigation.
      // Otherwise every block on that frame is kept as a script, in order, so nothing runs twice.
      const events = [];
      for (const [index, list] of actionsByFrame) {
        const frame = index - first + 1;
        const at = `${where}, frame ${frame}`;
        const actions = [];
        if (list.some(bytes => frameCarriers.has(bytes) || !simpleActions(bytes))) {
          list.forEach((bytes, block) => actions.push({ type: 'script', script: keepScript(bytes, `${where}, frame ${frame}${list.length > 1 ? ` (${block + 1})` : ''}`) }));
          events.push({ trigger: 'frameEnter', frame, actions });
          continue;
        }
        for (const bytes of list) {
          const simple = simpleActions(bytes);
          for (const action of simple) {
            const converted = timelineAction(action, resolveFrame, at);
            if (converted) actions.push(converted);
          }
        }
        const jump = actions.findIndex(action => action.type === 'gotoFrame' || action.type === 'gotoScene');
        if (jump >= 0) actions.splice(jump + 1);
        if (actions.length) events.push({ trigger: 'frameEnter', frame, actions });
      }
      if (events.length) timeline.events = events.sort((a, b) => a.frame - b.frame);
      // Frame labels: scripts jump to them by name.
      const frameLabels = [...labels].filter(([, index]) => index >= first && index < last)
        .map(([name, index]) => ({ frame: index - first + 1, name })).sort((a, b) => a.frame - b.frame);
      if (frameLabels.length) timeline.labels = frameLabels;
      return elementsByInstance;
    }

    function localFrame(index) {
      return index >= first && index < last ? index - first + 1 : null;
    }

    function buttonAction(action, resolveFrame, at) {
      const converted = timelineAction(action, resolveFrame, at);
      if (!converted) return null;
      const result = { trigger: 'click', type: converted.type };
      if (converted.target !== undefined) result.target = converted.target;
      if (converted.play) result.play = true;
      return result;
    }

    function timelineAction(action, resolveFrame, at) {
      if (action.op === 'stop' || action.op === 'play') return { type: action.op };
      const index = action.op === 'gotoFrame' ? action.frame - 1 : labels.get(action.label);
      if (index === undefined) {
        report.dropped('Jumps to unknown frame labels', at);
        return null;
      }
      const resolved = resolveFrame ? resolveFrame(index) : { frame: localFrame(index) };
      if (resolved?.scene) return { type: 'gotoScene', target: resolved.scene, ...(action.play ? { play: true } : {}) };
      if (!resolved?.frame) {
        report.dropped('Jumps outside the converted frames', at);
        return null;
      }
      return { type: 'gotoFrame', target: resolved.frame, ...(action.play ? { play: true } : {}) };
    }

    return { durationFrames, box, emit, instances, labels };
  }

  // #initclip code (DoInitAction) runs once before its sprite is first used; it belongs to the symbol.
  // Components (controls.md): recognized from their linkage names.
  const componentsById = new Map();
  for (const tag of tags) {
    if (tag?.type !== 'ExportAssets') continue;
    for (const { id, name } of tag.assets ?? []) {
      const kind = componentKind(name);
      if (kind && !componentsById.has(id)) componentsById.set(id, kind);
    }
  }
  function componentOf(characterId) {
    return componentsById.get(characterId) ?? null;
  }

  // Linkage names (ExportAssets): scripts create these symbols by name with attachMovie, so
  // exported clips are kept even when nothing places them on the stage.
  async function keepLinkage() {
    for (const tag of tags) {
      if (tag?.type !== 'ExportAssets') continue;
      for (const { id, name } of tag.assets ?? []) {
        const type = symbolTable.get(id)?.type;
        if (name && type === 'Sound') {
          // Scripts play exported sounds by name: new Sound().attachSound(name).
          const source = await soundAsset(id);
          if (source && !source.asset.linkage) source.asset.linkage = String(name).slice(0, 256);
          continue;
        }
        if (!name || (type !== 'Sprite' && type !== 'Button')) continue;
        const definition = (await characterPlan(id, `character ${id}`))?.symbol?.definition;
        if (definition && !definition.linkage) definition.linkage = String(name).slice(0, 256);
        if (definition && !definition.component && componentsById.has(id)) definition.component = { ...componentsById.get(id) };
      }
    }
  }

  async function keepInitScripts(resolveFrame) {
    const ordered = [];
    let frameIndex = 0;
    for (const tag of tags) {
      if (tag?.type === 'ShowFrame') frameIndex++;
      if (tag?.type !== 'DoInitAction' || !tag.bytecode?.length) continue;
      const plan = await characterPlan(tag.spriteId, `sprite ${tag.spriteId}`);
      const definition = plan?.symbol?.definition;
      if (definition) {
        definition.initScript = keepScript(tag.bytecode, `${definition.name}: #initclip`);
        const position = resolveFrame?.(frameIndex);
        if (position && frameIndex > 0) definition.initAt = { scene: position.chunk.id, frame: position.frame };
        if (!ordered.includes(definition)) ordered.push(definition);
      } else report.dropped('Initialization code for missing symbols', `sprite ${tag.spriteId}`);
    }
    // Initialization code runs in library order: put these symbols in the order the SWF runs
    // them (base classes first), in the slots they already occupy.
    const slots = symbols.map((symbol, index) => ordered.includes(symbol) ? index : -1).filter(index => index >= 0);
    slots.forEach((slot, i) => { symbols[slot] = ordered[i]; });
  }

  async function keepAvm2(sourceTags, locate, documentSymbol) {
    let frame = 0;
    for (const tag of sourceTags) {
      if (tag?.type === 'ShowFrame') { frame++; continue; }
      if (tag?.type !== 'DoABC' && tag?.type !== 'SymbolClass') continue;
      const position = locate(frame);
      if (!position) { report.dropped('ActionScript 3 records beyond the timeline'); continue; }
      const { timeline, at } = position;
      const records = timeline.avm2 ??= [];
      if (tag.type === 'DoABC') {
        const id = makeId('abc');
        scripts.push({ id, language: 'avm2', swfVersion: version, name: shortName(tag.name, 'ActionScript 3 block'),
          abcName: tag.name, flags: tag.flags, ...(tag.legacy && { legacy: true }), bytecode: Buffer.from(tag.abcData).toString('base64') });
        records.push({ frame: at, script: id });
      } else {
        const classes = [];
        for (const { name, id } of buildSymbolClasses([tag])) {
          const character = symbolTable.get(id);
          if (!id) classes.push(documentSymbol ? { name, symbol: documentSymbol } : { name, document: true });
          else if (nativeClasses && character && !partsCache.get(id)?.symbol) {
            classes.push({ name, native: id });
          }
          else if (character?.type === 'DefineBinaryData') {
            classes.push({ name, binary: Buffer.from(character.rawData).toString('base64') });
          } else if (character?.type === 'Bitmap' || character?.type === 'Sound') {
            const source = character.type === 'Bitmap' ? await bitmapAsset(id) : await soundAsset(id);
            if (source) classes.push({ name, asset: source.asset.id });
            else report.dropped('ActionScript 3 classes for unavailable media', name);
          } else {
            const symbol = (await characterPlan(id, name))?.symbol;
            if (symbol) classes.push({ name, symbol: symbol.id });
            else report.dropped('ActionScript 3 classes for unsupported characters', name);
          }
        }
        if (classes.length) records.push({ frame: at, classes });
      }
    }
  }
  async function keepNestedAvm2() {
    for (const { symbol, decoded } of nestedAbc) {
      await keepAvm2(decoded, frame => frame < symbol.durationFrames && { timeline: symbol, at: frame + 1 });
    }
  }

  if (mode === 'library') {
    await keepLinkage();
    await keepInitScripts();
    for (const id of symbolTable.ids()) {
      const type = symbolTable.get(id)?.type;
      if (type === 'Sprite' || type === 'Button') await characterPlan(id, `character ${id}`);
    }
    if (tags.some(tag => tag?.type === 'DoABC' || tag?.type === 'SymbolClass')) {
      const root = await timelineSymbol(shortName(name, 'Imported movie'), buildFramesFromTags(tags), tags, name, { allowEmpty: true });
      await keepAvm2(tags, () => ({ timeline: root.definition, at: 1 }), root.id);
    }
    await keepNestedAvm2();
    keepFontLibrary();
    const summary = `Imported ${symbols.length} symbol${symbols.length === 1 ? '' : 's'} and ${assets.length} media file${assets.length === 1 ? '' : 's'}.`;
    return { symbols, assets, scripts, report: finishReport(summary), summary, objectCount: objects };
  }

  // --- Root timeline into scenes --------------------------------------------

  const rootFrames = buildFramesFromTags(tags);
  rootFrames.length = Math.max(rootFrames.length, header.frameCount ?? 1);
  const sceneTag = tags.find(tag => tag?.type === 'SceneAndFrameLabels');
  const declaredScenes = sceneTag?.scenes?.length ? sceneTag.scenes : [{ offset: 0, name: 'Scene 1' }];
  for (const label of sceneTag?.labels ?? []) {
    const frame = rootFrames[label.frame | 0];
    if (frame) (frame.labels ??= frame.label ? [frame.label] : []).push(label.name);
  }
  const chunks = [];
  declaredScenes.forEach((scene, index) => {
    const start = scene.offset | 0;
    const end = Math.max(start + 1, declaredScenes[index + 1]?.offset ?? rootFrames.length);
    const parts = Math.ceil((end - start) / MAX_TIMELINE_FRAMES);
    if (parts > 1) report.approximated(`Scenes longer than ${MAX_TIMELINE_FRAMES} frames (split into parts)`, scene.name);
    for (let part = 0; part < parts; part++) {
      const chunkStart = start + part * MAX_TIMELINE_FRAMES;
      chunks.push({ start: chunkStart, end: Math.min(end, chunkStart + MAX_TIMELINE_FRAMES),
        name: shortName(parts > 1 ? `${scene.name || `Scene ${index + 1}`} (${part + 1})` : scene.name, `Scene ${index + 1}`), id: makeId('s') });
    }
  });
  const resolveRoot = index => {
    const chunk = chunks.find(item => index >= item.start && index < item.end);
    if (!chunk) return null;
    return { chunk, frame: index - chunk.start + 1 };
  };

  const scenes = [];
  for (const [index, chunk] of chunks.entries()) {
    const built = await buildTimeline(rootFrames, tags, { where: chunk.name, maxFrames: MAX_TIMELINE_FRAMES, range: chunk });
    const scene = { ...newTimeline(chunk.name, built.durationFrames), id: chunk.id };
    await built.emit(scene, IDENTITY, {
      resolveFrame(frameIndex) {
        const target = resolveRoot(frameIndex);
        if (!target) return null;
        if (target.chunk === chunk) return { frame: target.frame };
        if (target.frame === 1) return { scene: target.chunk.id };
        report.approximated('Jumps into the middle of another scene (go to its start)', chunk.name);
        return { scene: target.chunk.id };
      },
    });
    // The root timeline loops through every scene unless a frame action stops it.
    const lastFrame = scene.durationFrames;
    const ending = scene.events?.find(event => event.frame === lastFrame);
    const next = chunks[index + 1] ?? chunks[0];
    // A script on the last frame decides for itself; Flash then continues as the SWF does.
    const scripted = ending?.actions.some(action => action.type === 'script');
    if (scripted && chunks.length === 1) scene.loop = true;
    else if (!scripted && !ending?.actions.some(action => action.type === 'stop' || action.type.startsWith('goto'))) {
      if (chunks.length === 1) scene.loop = true;
      else {
        const event = ending ?? { trigger: 'frameEnter', frame: lastFrame, actions: [] };
        event.actions.push({ type: 'gotoScene', target: next.id, play: true });
        if (!ending) (scene.events ??= []).push(event);
      }
    }
    await frameSounds(scene, rootFrames, chunk.start, scene.name);
    scenes.push(scene);
  }

  if (rootFrames.some(frame => frame.streamBlocks?.length)) {
    await streamSounds(tags, scenes.map((timeline, i) => ({ timeline, offset: chunks[i].start })), 'Root timeline');
  }
  await keepLinkage();
  await keepInitScripts(resolveRoot);
  await keepAvm2(tags, index => {
    const position = resolveRoot(index);
    return position && { timeline: scenes.find(scene => scene.id === position.chunk.id), at: position.frame };
  });
  await keepNestedAvm2();
  keepFontLibrary();
  if (nativeClasses) {
    (scenes[0].avm2 ??= []).unshift({ frame: 1, library: libraryId, sourceLength: header.fileLength,
      sourceHash: createHash('sha256').update(bytes).digest('hex'),
      symbols: [...partsCache].filter(([id, plan]) => Number.isInteger(id) && plan?.symbol)
        .map(([id, plan]) => ({ id, symbol: plan.symbol.id })) });
  }
  const project = { format: PROJECT_FORMAT, version: PROJECT_VERSION, stage, scenes };
  if (symbols.length) project.symbols = symbols;
  if (assets.length) project.assets = assets;
  if (scripts.length) project.scripts = scripts;

  const elementCount = [...scenes, ...symbols].reduce((sum, timeline) => sum + timeline.elements.length, 0);
  const summary = `Converted ${scenes.length} scene${scenes.length === 1 ? '' : 's'}, ${symbols.length} symbol${symbols.length === 1 ? '' : 's'}, ` +
    `${elementCount} object${elementCount === 1 ? '' : 's'}, ${assets.length} media file${assets.length === 1 ? '' : 's'}, ` +
    `and ${scripts.length} script${scripts.length === 1 ? '' : 's'}.`;
  return { project, report: finishReport(summary), summary, objectCount: objects };
}
