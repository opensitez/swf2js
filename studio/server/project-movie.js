// Studio project → swf2js movie (studiospec/actionscript.md §3). Preview plays the project itself
// on the swf2js runtime, so ActionScript kept from imported SWFs runs against the project's own
// objects, edits included.
//
// The output is what swf2js builds from a SWF: a display list (frames with placements, and
// shape, text, sprite, and button characters) plus the tags the ActionScript transpiler reads
// (DoAction per frame, DoInitAction, sprites with their frame scripts). Shapes are drawn by
// Studio's own geometry code into a swooflib Graphics recorder, so they match the editor.
import '../../swooflib/flash.js';
import { Graphics } from '../../swooflib/graphics.js';
import { Matrix } from '../../swooflib/geom.js';
import { TAG } from '../../swf2js/decoder/tag-types.js';
import { transpileAvm1WithMeta } from '../../swf2js/transpiler/avm1/avm1-transpiler.js';
import { DiagnosticsCollector } from '../../swf2js/util/diagnostics.js';
import { paintVectorGeometry } from '../src/vector-geometry.js';
import { nativeMorphs } from './swf-morphs.js';
import { placementFilters } from '../src/placement-effects.js';
import { bitmapLayout } from '../src/media-assets.js';
import { matrixComponents, orderedSceneElements, poseAt, visibleAt } from '../src/model.js';
import { beginVectorFill, hasVectorFill } from '../src/vector-style.js';
import { CLIP_EVENT_HANDLERS } from '../../swf2js/runtime/avm1-runtime.js';
import { encodeComponentParameters } from '../src/components.js';
import { fieldText } from '../src/text-fields.js';
import { audioInfo } from './audio-info.js';
import { openClassLibrary } from './as3-library.js';
import { CompileError, compileActionScript } from '../../swf2js/compiler/index.js';

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const CLIP_FLAGS = Object.fromEntries(CLIP_EVENT_HANDLERS.map(([bit, name]) => [name[2].toLowerCase() + name.slice(3), bit]));
const BUTTON_CONDITIONS = {
  press: 'overUpToOverDown', release: 'overDownToOverUp', releaseOutside: 'outDownToIdle', rollOver: 'idleToOverUp',
  rollOut: 'overUpToIdle', dragOver: 'outDownToOverDown', dragOut: 'overDownToOutDown',
  menuDragOver: 'idleToOverDown', menuDragOut: 'overDownToIdle',
};
// Flash key codes for Studio's keyboard triggers (BUTTONCONDACTION keyPress codes).
const KEY_PRESS = { ArrowLeft: 1, ArrowRight: 2, Home: 3, End: 4, Insert: 5, Delete: 6, Backspace: 8, Enter: 13, ArrowUp: 14, ArrowDown: 15, Space: 32 };

// --- Colors and fills -------------------------------------------------------

function hexNumber(hex) {
  return parseInt(String(hex ?? '#000000').slice(1, 7), 16) || 0;
}

function cssColor(color, alpha = 1) {
  if (typeof color === 'string' && !color.startsWith('#')) return color;
  const value = typeof color === 'number' ? color : hexNumber(color);
  const r = (value >> 16) & 255, g = (value >> 8) & 255, b = value & 255;
  if (alpha >= 1) return '#' + value.toString(16).padStart(6, '0');
  return `rgba(${r},${g},${b},${Math.round(alpha * 10000) / 10000})`;
}

const plainMatrix = m => ({ a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx, ty: m.ty });

function fillFromGraphics(fill, bitmapIds) {
  if (!fill) return null;
  if (fill.gradientType) {
    return {
      type: fill.gradientType === 'radial' ? 'radial' : 'linear',
      matrix: plainMatrix(fill.matrix ?? new Matrix()),
      stops: fill.colors.map((color, i) => ({ ratio: fill.ratios[i] ?? 0, color: cssColor(color, fill.alphas[i] ?? 1) })),
      focal: fill.focalPointRatio || 0, spreadMode: { reflect: 1, repeat: 2 }[fill.spreadMethod] ?? 0,
      interpolationMode: fill.interpolationMethod === 'linearRGB' ? 1 : 0,
    };
  }
  if (fill.bitmap) {
    return { type: 'bitmap', bitmapId: bitmapIds(fill.bitmap), matrix: plainMatrix(fill.matrix ?? new Matrix()), repeat: !!fill.repeat, smoothed: !!fill.smooth };
  }
  return { type: 'solid', color: fill.color };
}

// --- Graphics recording → swf2js draw lists ----------------------------------

// SWF geometry is stored in twips (1/20 px). Draws snapped to whole twips match what Flash
// itself can express, and swf2js stores them in its compact geometry encoding
// (swooflib/path-stream.js), which takes only whole-twip coordinates.
const TWIP = 1 / 20;
const snap = value => Math.round(value * 20) / 20;
const snapCommand = command => command.map((value, index) => index === 0 ? value : snap(value));

// Cubic → quadratics. A cubic that is an elevated quadratic (SWF curves imported as cubic
// handles, whose stored handles are rounded) becomes that quadratic when its two control-point
// estimates agree within a twip; others are split in four.
function cubicToQuads(x0, y0, c1x, c1y, c2x, c2y, x, y) {
  // Studio draws every segment as a cubic; one whose control points lie on the line between its
  // ends (no handles, as on straight edges) is that line.
  if (onSegment(c1x, c1y, x0, y0, x, y) && onSegment(c2x, c2y, x0, y0, x, y)) return [['L', x, y]];
  const qx1 = (3 * c1x - x0) / 2, qy1 = (3 * c1y - y0) / 2;
  const qx2 = (3 * c2x - x) / 2, qy2 = (3 * c2y - y) / 2;
  if (Math.abs(qx1 - qx2) <= TWIP && Math.abs(qy1 - qy2) <= TWIP) return [['Q', (qx1 + qx2) / 2, (qy1 + qy2) / 2, x, y]];
  const out = [];
  const point = (t, a, b, c, d) => {
    const u = 1 - t;
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  };
  const derivative = (t, a, b, c, d) => {
    const u = 1 - t;
    return 3 * (u * u * (b - a) + 2 * u * t * (c - b) + t * t * (d - c));
  };
  const steps = 4;
  let px = x0, py = y0;
  for (let i = 1; i <= steps; i++) {
    const t0 = (i - 1) / steps, t1 = i / steps;
    const ex = point(t1, x0, c1x, c2x, x), ey = point(t1, y0, c1y, c2y, y);
    // Control point where the end tangents meet; midpoint fallback when parallel.
    const d0x = derivative(t0, x0, c1x, c2x, x), d0y = derivative(t0, y0, c1y, c2y, y);
    const d1x = derivative(t1, x0, c1x, c2x, x), d1y = derivative(t1, y0, c1y, c2y, y);
    const cross = d0x * d1y - d0y * d1x;
    let cx, cy;
    if (Math.abs(cross) > 1e-9) {
      const s = ((ex - px) * d1y - (ey - py) * d1x) / cross;
      cx = px + d0x * s; cy = py + d0y * s;
    } else {
      const mt = (t0 + t1) / 2;
      cx = 2 * point(mt, x0, c1x, c2x, x) - (px + ex) / 2; cy = 2 * point(mt, y0, c1y, c2y, y) - (py + ey) / 2;
    }
    out.push(['Q', cx, cy, ex, ey]);
    px = ex; py = ey;
  }
  return out;
}

/** True when (px, py) lies within half a twip of the segment (ax, ay)–(bx, by). */
function onSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= TWIP / 2;
}

function circlePath(x, y, r) {
  const k = 0.5522847498 * r;
  return [['M', x + r, y],
    ...cubicToQuads(x + r, y, x + r, y + k, x + k, y + r, x, y + r),
    ...cubicToQuads(x, y + r, x - k, y + r, x - r, y + k, x - r, y),
    ...cubicToQuads(x - r, y, x - r, y - k, x - k, y - r, x, y - r),
    ...cubicToQuads(x, y - r, x + k, y - r, x + r, y - k, x + r, y), ['Z']];
}

/** Convert recorded Graphics commands into swf2js draws: one fill draw and one stroke draw per run. */
function graphicsDraws(commands, bitmapIds) {
  const draws = [];
  let fill = null, line = null, path = [], x = 0, y = 0, startX = 0, startY = 0, evenOdd = false;
  const flush = () => {
    if (path.length > 1 || path.some(command => command[0] !== 'M')) {
      path = path.map(snapCommand);
      if (fill) draws.push({ fill: fillFromGraphics(fill, bitmapIds), evenOdd, path });
      if (line && line.width > 0) {
        const stroke = { width: line.width, color: line.color, cap: line.cap, join: line.join };
        if (line.fill) stroke.fill = fillFromGraphics(line.fill, bitmapIds);
        draws.push({ stroke, path });
      }
    }
    path = [];
  };
  for (const command of commands) {
    switch (command.op) {
      case 'winding': flush(); evenOdd = command.rule === 'evenodd'; break;
      case 'fill': flush(); fill = command.fill; break;
      case 'endFill': flush(); fill = null; break;
      case 'lineStyle': flush(); line = command.line; break;
      case 'M': path.push(['M', command.x, command.y]); x = startX = command.x; y = startY = command.y; break;
      case 'L': path.push(['L', command.x, command.y]); x = command.x; y = command.y; break;
      case 'Q': path.push(['Q', command.cx, command.cy, command.x, command.y]); x = command.x; y = command.y; break;
      case 'C': path.push(...cubicToQuads(x, y, command.c1x, command.c1y, command.c2x, command.c2y, command.x, command.y)); x = command.x; y = command.y; break;
      case 'Z': path.push(['L', startX, startY]); x = startX; y = startY; break;
      case 'circle': path.push(...circlePath(command.x, command.y, command.r)); break;
      default: break;
    }
  }
  flush();
  return draws;
}

function drawsBounds(draws) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const draw of draws) {
    const pad = (draw.stroke?.width ?? 0) / 2;
    for (const command of draw.path) {
      for (let i = 1; i < command.length; i += 2) {
        minX = Math.min(minX, command[i] - pad); maxX = Math.max(maxX, command[i] + pad);
        minY = Math.min(minY, command[i + 1] - pad); maxY = Math.max(maxY, command[i + 1] + pad);
      }
    }
  }
  if (minX === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

// A multipart imported shape has editable Studio layers. Preserve its native Shape
// identity on a frame seek: Flash can retain a MovieClip instance when rewinding.
function compoundDraws(places, characters) {
  const draws = [];
  for (const place of places) {
    const shape = characters[place.characterId], m = place.matrix;
    if (shape?.type !== 'shape' || !shape.draws || place.colorTransform || place.filters?.length ||
        place.blendMode > 1 || place.clipDepth || place.name || !m || m.a !== 1 || m.d !== 1 || m.b || m.c) return null;
    const x = m.tx / 20, y = m.ty / 20;
    const translateFill = fill => fill?.matrix
      ? { ...fill, matrix: { ...fill.matrix, tx: fill.matrix.tx + x, ty: fill.matrix.ty + y } } : fill;
    for (const draw of shape.draws) {
      const path = draw.path.map(([op, ...coords]) => [op, ...coords.map((v, i) => snap(v + (i % 2 ? y : x)))]);
      draws.push({ ...draw, path, ...(draw.fill && { fill: translateFill(draw.fill) }),
        ...(draw.stroke?.fill && { stroke: { ...draw.stroke, fill: translateFill(draw.stroke.fill) } }) });
    }
  }
  return draws;
}

// --- AVM1 for Studio's typed actions ------------------------------------------

function avm1String(text) {
  return [0, ...Buffer.from(String(text), 'utf8'), 0];
}
function avm1Push(...values) {
  const body = values.flatMap(value => {
    if (typeof value === 'string') return avm1String(value);
    if (typeof value === 'boolean') return [5, value ? 1 : 0];
    const bytes = Buffer.alloc(8);
    bytes.writeDoubleLE(value);
    return [6, ...bytes.subarray(4), ...bytes.subarray(0, 4)]; // AVM1 doubles store the high word first.
  });
  return [0x96, body.length & 255, body.length >> 8, ...body];
}
const gotoFrame = index => [0x81, 2, 0, index & 255, (index >> 8) & 255];

/** Bytecode for typed actions. `frameIndex(target)` maps Studio frames to timeline indexes. */
function typedActionBytes(actions, { frameIndex, sceneStart, objectPath }) {
  const out = [];
  for (const action of actions) {
    if (action.type === 'stop') out.push(0x07);
    else if (action.type === 'play') out.push(0x06);
    else if (action.type === 'gotoFrame') {
      out.push(...gotoFrame(frameIndex(action.target)));
      if (action.play) out.push(0x06); else out.push(0x07);
    } else if (action.type === 'gotoScene') {
      const start = sceneStart(action.target);
      if (start == null) continue;
      // Scenes live on the root timeline: SetTarget2 "_root", jump, then back to this timeline.
      out.push(...avm1Push('_root'), 0x20, ...gotoFrame(start), action.play ? 0x06 : 0x07, ...avm1Push(''), 0x20);
    } else if (action.type === 'show' || action.type === 'hide' || action.type === 'toggleVisibility') {
      const path = objectPath(action.target);
      if (!path) continue;
      if (action.type === 'toggleVisibility') out.push(...avm1Push(path, 7, path, 7), 0x22, 0x12, 0x23);
      else out.push(...avm1Push(path, 7, action.type === 'show'), 0x23);
    }
  }
  return out.length ? new Uint8Array([...out, 0]) : null;
}

// --- Images -------------------------------------------------------------------

export function imageSize(data) {
  if (data[0] === 0x89 && data[1] === 0x50) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  if (data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) { offset++; continue; }
      const marker = data[offset + 1];
      const length = data.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: data.readUInt16BE(offset + 7), height: data.readUInt16BE(offset + 5) };
      }
      offset += 2 + length;
    }
  }
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return null;
  if (data.toString('ascii', 0, 3) === 'GIF') return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  return null;
}

// Same placement as Studio's bitmapLayout for "stretch", "contain", and "cover".
// --- Conversion -----------------------------------------------------------------

/** A written script that does not compile: Preview and export stop with it, naming the script. */
export class ScriptCompileError extends Error {
  constructor(message, scriptId, cause) {
    super(message);
    this.name = 'ScriptCompileError';
    this.scriptId = scriptId;
    this.line = cause.line ?? null;
    this.column = cause.column ?? null;
  }
}

/**
 * Convert a parsed project. `readAsset(asset)` returns `{ bytes, ext, mimeType }` for an image
 * or audio asset. Returns the emit input plus the asset files to write.
 */
export async function buildProjectMovie(project, { readAsset, streamAudio = true, nativeControls = false }) {
  const report = [];
  const note = message => { if (!report.includes(message)) report.push(message); };
  const usesAvm2 = [...project.scenes, ...(project.symbols ?? [])].some(timeline => timeline.avm2?.length);
  const swfVersion = Math.max(usesAvm2 ? 9 : 6, ...(project.scripts ?? []).map(script => script.swfVersion));
  const scriptsById = new Map((project.scripts ?? []).map(script => [script.id, script]));
  // Written scripts are compiled here, when the project is built for playback (actionscript.md §4.4).
  const sceneOffsets = {};
  project.scenes.reduce((offset, scene) => { sceneOffsets[scene.name] = offset; return offset + scene.durationFrames; }, 0);
  const compiledScripts = new Map();
  const bytecodeOf = script => {
    if (script.language !== 'actionscript') return new Uint8Array(Buffer.from(script.bytecode, 'base64'));
    if (!compiledScripts.has(script.id)) {
      try {
        compiledScripts.set(script.id, compileActionScript(script.code, { swfVersion: script.swfVersion, scenes: sceneOffsets }));
      } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        const where = error.line ? ` (line ${error.line}, column ${error.column})` : '';
        throw new ScriptCompileError(`Script "${script.name ?? script.id}" has an error${where}: ${error.reason}`, script.id, error);
      }
    }
    return compiledScripts.get(script.id);
  };
  const symbolsById = new Map((project.symbols ?? []).map(symbol => [symbol.id, symbol]));
  // Keep the original adjacent record with its frame action. An AVM1 branch can
  // enter that record even when its total size exceeds the signed jump range.
  const frameActionTags = (script, fields) => {
    const action = { ...fields, bytecode: bytecodeOf(script) };
    return script.linkedPrefix ? [{ code: 253, data: Buffer.from(script.linkedPrefix, 'base64') }, action] : [action];
  };
  const characters = {};
  const nativeLibrary = await openClassLibrary(project);
  let nextId = (nativeLibrary?.maxId ?? 0) + 1;
  const allocate = () => nextId++;

  // Images become bitmap assets that shapes fill.
  const files = [];
  const assetManifest = [];
  const bitmaps = new Map();
  async function bitmapFor(assetId) {
    if (bitmaps.has(assetId)) return bitmaps.get(assetId);
    const asset = (project.assets ?? []).find(item => item.id === assetId);
    let entry = null;
    if (asset) {
      const file = await readAsset(asset);
      if (file) {
        const id = allocate();
        const name = `image_${id}.${file.ext}`;
        files.push({ name, bytes: file.bytes });
        assetManifest.push({ id, type: 'bitmap', mimeType: file.mimeType, path: `assets/${name}` });
        entry = { id, size: imageSize(file.bytes) ?? { width: 1, height: 1 } };
      }
    }
    bitmaps.set(assetId, entry);
    return entry;
  }

  // Sounds: audio assets that clips play or scripts attach by linkage name.
  const sounds = new Map(); // asset id → { id, seconds }
  const eventSoundAssets = new Set();
  async function soundFor(assetId, streamOnly = false) {
    if (!streamOnly) eventSoundAssets.add(assetId);
    if (sounds.has(assetId)) return sounds.get(assetId);
    const asset = (project.assets ?? []).find(item => item.kind === 'audio' && item.id === assetId);
    let entry = null;
    const file = asset && await readAsset(asset);
    if (file) {
      const id = allocate();
      const name = `sound_${id}.${file.ext}`;
      const info = audioInfo(file.bytes);
      files.push({ name, bytes: file.bytes });
      assetManifest.push({ id, type: 'audio', mimeType: file.mimeType, path: `assets/${name}`,
        sampleRate: info?.sampleRate ?? 44100, sampleCount: info?.sampleCount ?? 0 });
      entry = { id, seconds: info?.sampleCount ? info.sampleCount / info.sampleRate : 0 };
    }
    sounds.set(assetId, entry);
    return entry;
  }

  /**
   * Frame cues for a timeline's audio clips (swooflib-integration.md): a clip starts its sound at
   * its start frame, looping for its length when `loop` is set, and stops it on the frame after
   * its end, as leaving a clip does in the editor.
   */
  const linkedSounds = new Set([...project.scenes, ...(project.symbols ?? [])].flatMap(timeline =>
    (timeline.avm2 ?? []).flatMap(record => (record.classes ?? []).filter(binding =>
      binding.asset ? project.assets?.some(asset => asset.kind === 'audio' && asset.id === binding.asset)
        : nativeLibrary?.symbolTable.get(binding.native)?.type === 'Sound').map(binding => binding.name.replace('::', '.')))));
  async function clipSounds(timeline, frame) {
    const cues = [];
    for (const clip of timeline.audioClips ?? []) {
      if (streamAudio && clip.streamSync && !clip.loop) continue;
      if (clip.start !== frame && clip.end + 1 !== frame) continue;
      const byClass = clip.soundClassName && linkedSounds.has(clip.soundClassName.replace('::', '.'));
      const sound = byClass ? null : await soundFor(clip.assetId);
      if (!byClass && !sound) continue;
      if (clip.soundInfo) {
        const reference = byClass ? { soundClassName: clip.soundClassName } : { soundId: sound.id };
        if (clip.start === frame) cues.push({ ...reference, soundInfo: clip.soundInfo });
        if (clip.cutAtEnd && frame === clip.end + 1) cues.push({ ...reference, soundInfo: { syncStop: true } });
        continue;
      }
      if (clip.start === frame) {
        const seconds = (clip.end - clip.start + 1) / project.stage.frameRate;
        const loopCount = clip.loop ? (sound.seconds ? Math.max(1, Math.ceil(seconds / sound.seconds)) : 1000) : null;
        cues.push({ soundId: sound.id, soundInfo: { loopCount } });
      }
      if (clip.end + 1 === frame) cues.push({ soundId: sound.id, soundInfo: { syncStop: true } });
    }
    return cues;
  }

  // A streamed sound follows its owning timeline when a script jumps, pauses, or loops.
  // Multiple segments can reference the same media file but need distinct runtime entries.
  async function attachStreams(timeline, frameOffset, spriteId) {
    let attached = false;
    for (const clip of timeline.audioClips ?? []) {
      if (!clip.streamSync || clip.loop) continue;
      if (!streamAudio) { note('Streaming audio exported as event sounds'); continue; }
      const sound = await soundFor(clip.assetId, true);
      if (!sound) continue;
      const asset = assetManifest.find(entry => entry.id === sound.id);
      const segment = asset.stream ? { ...asset, id: allocate() } : asset;
      const start = frameOffset + clip.start - 1;
      Object.assign(segment, { stream: true, spriteStream: spriteId, streamStart: start, streamEnd: frameOffset + clip.end,
        streamSync: { ...clip.streamSync, seekMap: clip.streamSync.seekMap.map(block => ({ ...block, frame: start + block.frame })) } });
      if (streamAudio === 'native' && clip.nativeStream) segment.nativeStream = clip.nativeStream;
      if (segment !== asset) assetManifest.push(segment);
      attached = true;
    }
    return attached;
  }

  // Shape and text characters are shared by every placement with the same look.
  const looks = new Map();
  async function artworkCharacter(element, pose) {
    if (element.type === 'text') {
      const field = element.field ?? {};
      const key = JSON.stringify(['text', element.id, pose.width, pose.height, pose.text, pose.fontFamily, pose.fontSize, pose.textColor, pose.textAlign, pose.bold]);
      if (looks.has(key)) return looks.get(key);
      const id = allocate();
      const fontId = field.fontLibrary ? nativeLibrary?.fontIds.get(field.fontLibrary)?.get(field.fontId) : field.fontId;
      characters[id] = {
        type: 'text', kind: 'edit', bounds: { x: -pose.width / 2, y: -pose.height / 2, w: pose.width, h: pose.height },
        ...(pose.fontFamily === field.fontFamily && nativeLibrary?.symbolTable.get(fontId)?.type === 'Font' &&
          { fontId, ...(field.useOutlines && { outlineFontId: fontId }) }),
        color: cssColor(pose.textColor), text: fieldText(element, pose), hasText: true,
        fontSize: pose.fontSize, font: pose.fontFamily, bold: !!pose.bold,
        readOnly: !(field.editable ?? element.inputText), editable: !!(field.editable ?? element.inputText),
        selectable: !!(field.selectable ?? element.inputText), border: !!field.border, wasStatic: false,
        password: !!field.password, wordWrap: field.wordWrap ?? true, multiline: field.multiline ?? true, html: !!field.html,
        maxLength: field.maxLength ?? 0, align: pose.textAlign ?? 'left', leftMargin: 0, rightMargin: 0, indent: 0, leading: 0,
        variableName: field.variable ?? '',
      };
      looks.set(key, id);
      return id;
    }
    const graphics = new Graphics();
    let key;
    if (element.type === 'bitmap') {
      const bitmap = await bitmapFor(element.assetId);
      if (!bitmap) return null;
      // Same layout as the editor (canvas.js), crop-to-fill alignment and source rectangle included.
      const box = bitmapLayout(pose.width, pose.height, bitmap.size.width || pose.width, bitmap.size.height || pose.height,
        element.fit, element.cropX, element.cropY, element.crop);
      key = JSON.stringify(['bitmap', element.assetId, element.smoothed, element.fit, element.cropX, element.cropY, element.crop, pose.width, pose.height]);
      if (looks.has(key)) return looks.get(key);
      const matrix = new Matrix(box.scaleX, 0, 0, box.scaleY, box.x, box.y);
      graphics.beginBitmapFill(bitmap.id, matrix, false, element.smoothed ?? true);
      graphics.drawRect(-box.width / 2, -box.height / 2, box.width, box.height);
      graphics.endFill();
    } else {
      key = JSON.stringify(['vector', element.type, element.assetId, element.bitmapFill, element.bitmapStroke, element.closed, pose.starPoints, pose.starRadius, pose.cornerRadius, pose.erasures, pose.width, pose.height, pose.fill, pose.stroke, pose.strokeWidth, pose.strokeGradient, pose.gradient, pose.points, pose.subpaths]);
      if (looks.has(key)) return looks.get(key);
      const filled = hasVectorFill(element);
      if (element.bitmapFill) {
        const bitmap = await bitmapFor(element.assetId);
        if (!bitmap) return null;
        const { matrix: m, repeat, smoothed } = element.bitmapFill;
        graphics.beginBitmapFill(bitmap.id, new Matrix(m.a, m.b, m.c, m.d, m.tx, m.ty), repeat, smoothed);
      } else if (filled) beginVectorFill(graphics, pose);
      const strokeBitmap = element.bitmapStroke && await bitmapFor(element.bitmapStroke.assetId);
      paintVectorGeometry(graphics, element, pose, filled, strokeBitmap?.id);
    }
    const draws = graphicsDraws(graphics._cmds, bitmap => bitmap);
    const id = allocate();
    characters[id] = { type: 'shape', bounds: drawsBounds(draws), draws };
    looks.set(key, id);
    return id;
  }

  // Sprite IDs first, so timelines can refer to symbols defined later (and to themselves).
  const morphVariants = nativeControls ? await nativeMorphs(project, allocate, bitmapFor, characters, note) : new Map();
  const spriteIds = new Map();
  for (const symbol of project.symbols ?? []) spriteIds.set(symbol.id, nativeLibrary?.ids.get(symbol.id) ?? allocate());
  // A Flash clip loops unless a script stops it. Studio sets looping per symbol and per instance
  // (symbolMode), so an instance that plays differently from its symbol gets its own copy.
  const pendingSprites = (project.symbols ?? []).map(symbol => ({ symbol, id: spriteIds.get(symbol.id), loops: !!symbol.loop }));
  const spriteVariants = new Map();
  const authoringVariants = [], automaticStops = new Set();
  function spriteFor(symbolId, loops) {
    const symbol = symbolsById.get(symbolId);
    if (!symbol) return null;
    if (symbol.button || loops === undefined || loops === !!symbol.loop) return spriteIds.get(symbolId);
    const key = `${symbolId}:${loops}`;
    if (!spriteVariants.has(key)) {
      const id = allocate();
      spriteVariants.set(key, id);
      if (nativeControls) authoringVariants.push(['s', id, spriteIds.get(symbolId), Number(!!symbol.loop)]);
      pendingSprites.push({ symbol, id, loops });
    }
    return spriteVariants.get(key);
  }

  /** Matrix for an element at `pose`, in its parent's coordinates (translation in twips). */
  function placementMatrix(element, pose, parentOrigin) {
    const { a, b, c, d } = matrixComponents(pose);
    let m;
    if (element.type === 'symbol') {
      const definition = symbolsById.get(element.symbolId);
      const sx = pose.width / (definition?.width || pose.width || 1), sy = pose.height / (definition?.height || pose.height || 1);
      const origin = definition?.origin ?? { x: 0, y: 0 };
      const lx = -sx * origin.x - pose.width / 2, ly = -sy * origin.y - pose.height / 2;
      m = { a: a * sx, b: b * sx, c: c * sy, d: d * sy, tx: pose.x + a * lx + c * ly, ty: pose.y + b * lx + d * ly };
    } else if (element.type === 'control') {
      const sx = pose.width / element.width, sy = pose.height / element.height;
      m = { a: a * sx, b: b * sx, c: c * sy, d: d * sy, tx: pose.x, ty: pose.y };
    } else {
      m = { a, b, c, d, tx: pose.x, ty: pose.y };
    }
    const r = value => Math.round(value * 1e6) / 1e6;
    return { a: r(m.a), b: r(m.b), c: r(m.c), d: r(m.d), tx: Math.round((m.tx + parentOrigin.x) * 20), ty: Math.round((m.ty + parentOrigin.y) * 20) };
  }

  const buttonWrappers = new Map();
  /** A clickable non-symbol element becomes a button whose states show its artwork. */
  function wrapAsButton(characterId, actions) {
    const key = `${characterId}:${JSON.stringify(actions)}`;
    if (buttonWrappers.has(key)) return buttonWrappers.get(key);
    const id = allocate();
    const record = { characterId, depth: 1, matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 } };
    characters[id] = { type: 'button', trackAsMenu: false, actions, buttonHitStates: [record], buttonStates: { up: [record], over: [record], down: [record] } };
    buttonWrappers.set(key, id);
    if (nativeControls) authoringVariants.push(['w', id, characterId]);
    return id;
  }

  function transpiled(bytes, label) {
    return transpileAvm1WithMeta(bytes, new DiagnosticsCollector(), {
      timelineDeclarations: true, scopeLookup: true, sharedAvm1Runtime: true, nameSpellings: swfVersion >= 7 ? null : undefined, label,
    }).js;
  }

  /** A Studio button action as a Flash button handler: `{ conditions, bytes, script }`. */
  function buttonActionScript(action, timeline, timelineInfo) {
    const bytes = action.type === 'script' ? bytecodeOf(scriptsById.get(action.script)) : typedActionBytes([action], timelineInfo);
    if (!bytes) return null;
    const conditions = {};
    if (action.trigger === 'keyDown' || action.trigger === 'keyUp') {
      // Flash key handlers fire on press; Studio's key-up bindings run then too.
      const code = KEY_PRESS[action.key] ?? (action.key?.length === 1 ? action.key.toLowerCase().charCodeAt(0) : 0);
      if (!code) return null;
      conditions.keyPress = code;
    } else if (action.trigger === 'click' || action.trigger === undefined || action.trigger === 'touchTap') {
      conditions.overDownToOverUp = true;
    } else {
      return null; // Swipes have no Flash equivalent.
    }
    return { conditions, bytes, script: transpiled(bytes, `studio_button_${timeline.id}`) };
  }

  // A control has a stable MovieClip identity. Each live placement receives its own
  // parameters, value and listeners before the owning timeline's frame script runs.
  async function controlCharacter(element, timeline, timelineInfo) {
    const id = allocate();
    const actions = [];
    for (const event of timeline.events ?? []) {
      if (event.source !== element.id) continue;
      for (const action of event.actions) {
        const bytes = action.type === 'script' ? bytecodeOf(scriptsById.get(action.script)) : typedActionBytes([action], timelineInfo);
        if (bytes) actions.push({ conditions: { [event.trigger]: true },
          ...(nativeControls ? { bytes } : { script: transpiled(bytes, `control_${id}_${actions.length}`) }) });
      }
    }
    const parameters = element.parameters ?? {};
    const assets = Object.create(null);
    for (const path of [parameters.contentPath, parameters.icon]) {
      if (!path) continue;
      const asset = project.assets?.find(asset => asset.kind === 'image' && [asset.id, asset.name, asset.linkage].includes(path));
      const bitmap = asset && await bitmapFor(asset.id);
      if (bitmap) assets[path] = bitmap.id;
    }
    const bounds = { x: -element.width / 2, y: -element.height / 2, w: element.width, h: element.height };
    characters[id] = { type: 'sprite', frameCount: 1, frames: [{ frameIndex: 0, places: [], removes: [] }], bounds, actions,
      studioControl: { kind: element.control, parameters, variable: element.variable, assets } };
    return id;
  }

  // Button symbols placed with their own Studio action get a copy carrying that handler.
  const buttonVariants = [];

  /**
   * How a symbol instance plays and responds: its character, and clip actions for a start
   * frame (Studio's firstFrame and single-frame mode) or a click action on a movie clip.
   */
  function symbolInstance(element, timeline, timelineInfo) {
    const definition = symbolsById.get(element.symbolId);
    if (!definition) return null;
    const morph = morphVariants.get(element.symbolId);
    if (morph && !element.buttonAction && !element.scriptEvents?.length && !element.component && !timeline.button) {
      return { characterId: morph.id, ratio: morph.ratio, clipActions: [] };
    }
    const mode = element.symbolMode;
    let characterId = spriteFor(element.symbolId, mode === 'loop' ? true : mode === 'once' ? false : undefined);
    const clipActions = [];
    const start = element.firstFrame ?? definition.startFrame ?? 1;
    if (!definition.button && definition.durationFrames > 1 && (mode === 'single' || start !== 1)) {
      clipActions.push({ eventFlags: CLIP_FLAGS.load, bytecode: new Uint8Array([...gotoFrame(start - 1), mode === 'single' ? 0x07 : 0x06, 0]) });
    }
    if (element.buttonAction) {
      const action = buttonActionScript(element.buttonAction, timeline, timelineInfo);
      if (!action) {
        note('Swipe actions do not run in ActionScript preview');
      } else if (definition.button) {
        const id = allocate();
        if (nativeControls) authoringVariants.push(['b', id, characterId]);
        buttonVariants.push({ id, baseId: characterId, action: { conditions: action.conditions, script: action.script, bytes: action.bytes } });
        characterId = id;
      } else {
        // Clip scripts run in the placed clip. Studio's navigation presets target the owning timeline.
        const body = element.buttonAction.type === 'script' ? action.bytes
          : new Uint8Array([...avm1Push('_parent'), 0x20, ...action.bytes.subarray(0, -1), 0]);
        clipActions.push(action.conditions.keyPress
          ? { eventFlags: CLIP_FLAGS.keyPress, keyCode: action.conditions.keyPress, bytecode: body }
          : { eventFlags: CLIP_FLAGS.release, bytecode: body });
      }
    }
    return { characterId, clipActions };
  }

  /**
   * Convert one timeline. Returns display-list frames plus the script tags for the transpiler:
   * `frameTags[i]` lists DoAction tags (and clip-action placements) for frame i.
   */
  async function convertTimeline(timeline, { origin = { x: 0, y: 0 }, frameOffset = 0, sceneStart, isRoot, loops = !!timeline.loop }) {
    let automaticStop = false;
    const visibleElements = orderedSceneElements(timeline, { includeHidden: false });
    // Masks: Studio links targets to a mask by `maskId`, in any order; Flash masks a depth range
    // (clipDepth). A mask stacked above its first target moves just below it; it clips up to its
    // last target.
    const targetsOf = new Map();
    for (const element of visibleElements) {
      if (element.maskId) targetsOf.set(element.maskId, [...(targetsOf.get(element.maskId) ?? []), element]);
    }
    const masks = new Map(visibleElements.filter(element => targetsOf.has(element.id)).map(element => [element.id, element]));
    const firstTarget = new Map([...targetsOf].map(([id, targets]) => [id, visibleElements.indexOf(targets[0])]));
    const inPlace = mask => visibleElements.indexOf(mask) < firstTarget.get(mask.id);
    const elements = [];
    for (const element of visibleElements) {
      if (masks.has(element.id) && inPlace(element)) {
        if (element.maskId) note('Masks that are themselves masked (the outer mask is ignored)');
        elements.push(element);
        continue;
      }
      if (masks.has(element.id)) continue;
      // A target whose mask is on a hidden layer is hidden too, as in the editor.
      if (element.maskId && !masks.has(element.maskId)) continue;
      const mask = masks.get(element.maskId);
      if (mask && !elements.includes(mask)) {
        if (mask.maskId) note('Masks that are themselves masked (the outer mask is ignored)');
        elements.push(mask);
      }
      elements.push(element);
    }
    // Depths follow Studio's stacking order. Imported objects keep their SWF depth (scripts use
    // it) while the order allows; objects added or reordered in Studio take the next depth up.
    const depthOf = new Map();
    let below = 0, belowStored;
    for (const element of elements) {
      const stored = element.depth;
      const depth = stored !== undefined && (stored > below || (stored === below && stored === belowStored)) ? stored : below + 1;
      depthOf.set(element.id, depth);
      below = depth;
      belowStored = stored;
    }
    // Imported masks keep their SWF clip depth while the depths it covers are as imported: the
    // mask and everything in its range keep their SWF depth and no object there belongs to
    // another mask. That covers a mask that replaces another at the same depth (Flash animates
    // masks that way) and symbol masks the editor cannot link; an object added or moved into the
    // range falls back to the editor's links, so Preview never masks what the editor shows.
    // A target linked to an earlier mask in the same slot (same depth and clip depth) counts as
    // this mask's: the editor links a target to one mask, Flash swaps the shape at the depth.
    const sameSlot = (mask, id) => {
      const other = timeline.elements.find(item => item.id === id);
      return other && other.depth === mask.depth && other.clipDepth === mask.clipDepth;
    };
    const asImported = (mask, clipDepth) => depthOf.get(mask.id) === mask.depth && elements.every(other => {
      const depth = depthOf.get(other.id);
      if (depth <= mask.depth || depth > clipDepth) return true;
      return other.depth === depth && (!other.maskId || other.maskId === mask.id || sameSlot(mask, other.maskId));
    });
    const clipDepthOf = new Map();
    for (const element of elements) {
      const targets = targetsOf.get(element.id);
      const last = targets ? depthOf.get(targets.at(-1).id) : 0;
      const kept = element.clipDepth !== undefined && asImported(element, element.clipDepth) ? element.clipDepth : 0;
      if (last || kept) clipDepthOf.set(element.id, Math.max(last, kept));
    }
    const shown = element => new Set(Array.from({ length: timeline.durationFrames }, (_, i) => i + 1).filter(frame => visibleAt(element, frame)));
    for (const [id, mask] of masks) {
      const from = elements.indexOf(mask), to = elements.indexOf(targetsOf.get(id).at(-1));
      const between = elements.slice(from + 1, to).filter(element => element.maskId !== id);
      if (!between.length) continue;
      const frames = shown(mask);
      if (between.some(element => [...shown(element)].some(frame => frames.has(frame)))) note('Objects stacked between masked objects are masked too');
    }
    const nameOf = element => IDENTIFIER.test(element.name) ? element.name : undefined;
    const timelineInfo = {
      frameIndex: target => frameOffset + target - 1,
      sceneStart,
      objectPath: id => {
        const element = timeline.elements.find(item => item.id === id);
        return element && nameOf(element);
      },
    };
    const frames = [];
    const frameTags = [];
    const current = new Map(); // depth → { characterId, matrixKey, ctKey, elementId }
    const instances = new Map(); // element id → symbolInstance()
    const artworkActions = new Map(); // element id → button handler for drawn objects
    for (let frame = 1; frame <= timeline.durationFrames; frame++) {
      const places = [];
      const removes = [];
      const tags = [];
      const present = new Set();
      for (const element of elements) {
        if (!visibleAt(element, frame)) continue;
        const keyStart = (element.keyframes[0]?.frame ?? 1);
        if (frame < keyStart) continue;
        const depth = depthOf.get(element.id);
        const pose = poseAt(element, frame, element.keyframes);
        let characterId;
        let instance = null;
        if (element.type === 'symbol') {
          if (!instances.has(element.id)) instances.set(element.id, symbolInstance(element, timeline, timelineInfo));
          instance = instances.get(element.id);
          characterId = instance?.characterId;
        } else if (element.type === 'control') {
          if (!instances.has(element.id)) instances.set(element.id, await controlCharacter(element, timeline, timelineInfo));
          characterId = instances.get(element.id);
        } else {
          characterId = await artworkCharacter(element, pose);
        }
        if (!characterId) continue;
        if (element.buttonAction && element.type !== 'symbol' && element.type !== 'control') {
          if (!artworkActions.has(element.id)) artworkActions.set(element.id, buttonActionScript(element.buttonAction, timeline, timelineInfo));
          const action = artworkActions.get(element.id);
          if (action) characterId = wrapAsButton(characterId, [{ conditions: action.conditions, script: action.script, bytes: action.bytes }]);
          else note('Swipe actions do not run in ActionScript preview');
        }
        present.add(depth);
        const matrix = placementMatrix(element, pose, origin);
        const alpha = Math.max(0, Math.min(1, pose.opacity ?? 1));
        const tint = pose.colorTransform;
        // Masks clip by shape only; their color and opacity do not apply.
        const colorTransform = !clipDepthOf.has(element.id) && (alpha < 1 || tint) ? {
          rMult: Math.round((tint?.redMultiplier ?? 1) * 256), gMult: Math.round((tint?.greenMultiplier ?? 1) * 256),
          bMult: Math.round((tint?.blueMultiplier ?? 1) * 256), aMult: Math.round(alpha * 256),
          rAdd: Math.round(tint?.redOffset ?? 0), gAdd: Math.round(tint?.greenOffset ?? 0), bAdd: Math.round(tint?.blueOffset ?? 0), aAdd: 0,
        } : undefined;
        const filters = placementFilters(pose);
        const blendMode = pose.blendMode ?? 1;
        const fxKey = JSON.stringify([filters, blendMode]);
        const previous = current.get(depth);
        const matrixKey = JSON.stringify(matrix), ctKey = JSON.stringify(colorTransform ?? null);
        const ratio = instance?.ratio;
        const name = nameOf(element), clipDepth = clipDepthOf.get(element.id);
        if (previous && (previous.elementId === element.id || (ratio != null && previous.characterId === characterId &&
            previous.name === name && previous.clipDepth === clipDepth))) {
          if (previous.characterId === characterId && previous.matrixKey === matrixKey && previous.ctKey === ctKey && previous.fxKey === fxKey && previous.ratio === ratio) continue;
          const place = { depth, move: true, matrix };
          if (previous.characterId !== characterId) place.characterId = characterId;
          if (ratio != null && previous.ratio !== ratio) place.ratio = ratio;
          place.colorTransform = colorTransform ?? { rMult: 256, gMult: 256, bMult: 256, aMult: 256, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
          if (previous.fxKey !== fxKey) Object.assign(place, { filters, blendMode });
          places.push(place);
          current.set(depth, { ...previous, elementId: element.id, characterId, matrixKey, ctKey, fxKey, ratio });
          continue;
        }
        if (previous) places.push({ depth, remove: true });
        const place = { depth, move: false, characterId, matrix };
        if (clipDepthOf.has(element.id)) place.clipDepth = clipDepthOf.get(element.id);
        if (ratio != null) place.ratio = ratio;
        if (name) place.name = name;
        if (colorTransform) place.colorTransform = colorTransform;
        if (filters.length) place.filters = filters;
        if (blendMode !== 1) place.blendMode = blendMode;
        places.push(place);
        current.set(depth, { elementId: element.id, characterId, matrixKey, ctKey, fxKey, name, clipDepth, ratio });
        // A component's parameters run first, as Flash's generated handler did (controls.md §1.4).
        const parameters = element.component && CLIP_FLAGS[element.component.event]
          ? [{ eventFlags: CLIP_FLAGS[element.component.event], bytecode: encodeComponentParameters(element.component.parameters) }] : [];
        const clipActions = [...parameters, ...(instance?.clipActions ?? []), ...(element.scriptEvents ?? []).map(event => {
          const script = scriptsById.get(event.script);
          const eventFlags = event.on.reduce((flags, name) => flags | (CLIP_FLAGS[name] ?? 0), 0);
          return script && eventFlags ? { eventFlags, ...(event.key ? { keyCode: event.key } : {}), bytecode: bytecodeOf(script) } : null;
        }).filter(Boolean)];
        if (clipActions.length) tags.push({ type: 'PlaceObject2', depth, characterId, clipActions, name });
      }
      for (const depth of [...current.keys()]) {
        if (present.has(depth)) continue;
        if (places.length) places.push({ depth, remove: true }); else removes.push(depth);
        current.delete(depth);
      }
      const entry = { frameIndex: frame - 1, places, removes };
      const cues = await clipSounds(timeline, frame);
      if (cues.length) entry.sounds = cues;
      const labels = (timeline.labels ?? []).filter(item => item.frame === frame).map(item => item.name);
      if (labels.length) {
        entry.label = labels.at(-1);
        if (labels.length > 1) entry.labels = labels;
      }
      // Frame events: scripts run as written; typed actions become small AVM1 blocks, in order.
      const event = timeline.events?.find(item => item.frame === frame && item.trigger === 'frameEnter');
      const actions = [...(frame === 1 ? timeline.events?.filter(item => item.trigger === 'timelineStart').flatMap(item => item.actions) ?? [] : []),
        ...(event?.actions ?? [])];
      let typed = [];
      const flushTyped = () => {
        const bytes = typedActionBytes(typed, timelineInfo);
        if (bytes) tags.push({ type: 'DoAction', bytecode: bytes });
        typed = [];
      };
      for (const action of actions) {
        if (action.type === 'script') {
          flushTyped();
          const script = scriptsById.get(action.script);
          if (script) tags.push(...frameActionTags(script, { type: 'DoAction' }));
        } else {
          typed.push(action);
        }
      }
      flushTyped();
      // Studio timelines stop at their last frame unless they loop (Flash would continue).
      if (frame === timeline.durationFrames && !isRoot && !usesAvm2) {
        const jumps = actions.some(action => ['stop', 'gotoFrame', 'gotoScene', 'script'].includes(action.type));
        if (!jumps && !loops && timeline.durationFrames > 1) {
          tags.push({ type: 'DoAction', bytecode: new Uint8Array([0x07, 0]) });
          automaticStop = true;
        }
      }
      frames.push(entry);
      frameTags.push(tags);
    }
    return { frames, frameTags, automaticStop };
  }

  // Symbols → sprite (or button) characters with their own frame scripts.
  const spriteTags = [];
  const mergedParts = new Set();
  const scriptedInstances = new Set([...project.scenes, ...(project.symbols ?? [])].flatMap(timeline =>
    timeline.elements.filter(e => e.type === 'symbol' && (e.scriptEvents?.length || e.buttonAction || e.component ||
      timeline.events?.some(event => event.source === e.id))).map(e => e.symbolId)));
  async function convertSymbol({ symbol, id, loops }) {
    const morph = morphVariants.get(symbol.id);
    if (morph) {
      characters[id] = { type: 'sprite', frameCount: 1, frames: [{ frameIndex: 0, removes: [],
        places: [{ depth: 1, characterId: morph.id, ratio: morph.ratio }] }] };
      return;
    }
    const origin = symbol.origin ?? { x: 0, y: 0 };
    const { frames, frameTags, automaticStop } = await convertTimeline(symbol, { origin, sceneStart: () => null, isRoot: false, loops });
    if (symbol.compoundShape && frames.length === 1 && !symbol.button && !symbol.scalingGrid && !symbol.linkage &&
        !symbol.audioClips?.length && !symbol.events?.length && !symbol.avm2?.length && !symbol.scriptEvents?.length &&
        !symbol.initScript && !scriptedInstances.has(symbol.id) && !nativeLibrary?.ids.has(symbol.id) &&
        symbol.elements.every(e => !e.buttonAction && !e.scriptEvents?.length && !e.maskId)) {
      const draws = compoundDraws(frames[0].places, characters);
      if (draws) {
        for (const place of frames[0].places) mergedParts.add(place.characterId);
        characters[id] = { type: 'shape', draws, bounds: drawsBounds(draws) };
        return;
      }
    }
    if (automaticStop) automaticStops.add(id);
    if (symbol.button) {
      const records = index => (frames.slice(0, index + 1).reduce((display, frame) => {
        for (const depth of frame.removes) display.delete(depth);
        for (const place of frame.places) {
          if (place.remove) display.delete(place.depth);
          else display.set(place.depth, { ...display.get(place.depth), ...place });
        }
        return display;
      }, new Map()));
      const state = index => [...records(index).values()].map(place => ({
        characterId: place.characterId, depth: place.depth, matrix: place.matrix,
        ...(place.filters?.length && { filters: place.filters }), ...(place.blendMode && { blendMode: place.blendMode }),
        colorTransform: place.colorTransform ?? { rMult: 256, gMult: 256, bMult: 256, aMult: 256, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 },
      })).sort((a, b) => a.depth - b.depth);
      const actions = (symbol.scriptEvents ?? []).map((event, index) => {
        const script = scriptsById.get(event.script);
        if (!script) return null;
        const conditions = {};
        for (const name of event.on) if (BUTTON_CONDITIONS[name]) conditions[BUTTON_CONDITIONS[name]] = true;
        if (event.on.includes('keyPress')) conditions.keyPress = event.key ?? 0;
        // Bytes beside the transpiled script: SWF export writes them as they are.
        const bytes = bytecodeOf(script);
        return { conditions, bytes, script: transpiled(bytes, `button_${id}_action_${index}`) };
      }).filter(Boolean);
      const last = Math.min(3, frames.length - 1);
      const buttonSounds = {};
      for (const [transition, cue] of Object.entries(symbol.buttonSounds ?? {})) {
        const sound = await soundFor(cue.assetId);
        if (sound) buttonSounds[transition] = { soundId: sound.id, soundInfo: cue.soundInfo };
      }
      characters[id] = { type: 'button', trackAsMenu: !!symbol.trackAsMenu, actions,
        ...(symbol.scalingGrid && { scalingGrid: symbol.scalingGrid }),
        ...(Object.keys(buttonSounds).length ? { buttonSounds } : {}),
        buttonStates: { up: state(0), over: state(Math.min(1, last)), down: state(Math.min(2, last)) }, buttonHitStates: state(last) };
      return;
    }
    characters[id] = { type: 'sprite', ...(symbol.scalingGrid && { scalingGrid: symbol.scalingGrid }),
      frameCount: frames.length, hasStream: await attachStreams(symbol, 0, id), frames, tagStreamBytes: 0 };
    const raw = [];
    frameTags.forEach(tags => {
      for (const tag of tags) {
        if (tag.code === 253) raw.push(tag);
        else if (tag.type === 'DoAction') raw.push({ code: TAG.DoAction, data: tag.bytecode });
        else raw.push({ code: TAG.PlaceObject2, data: new Uint8Array(0), decoded: tag });
      }
      raw.push({ code: TAG.ShowFrame, data: new Uint8Array(0) });
    });
    if (raw.some(tag => tag.code !== TAG.ShowFrame)) spriteTags.push({ type: 'Sprite', characterId: id, tags: raw });
  }

  // Converting a timeline can ask for more sprite copies; convert until none are left.
  const drainSprites = async () => {
    while (pendingSprites.length) await convertSymbol(pendingSprites.shift());
  };
  await drainSprites();

  // Scenes play one after another on the root timeline, as in a SWF.
  const scenes = [];
  let offset = 0;
  for (const scene of project.scenes) {
    scenes.push({ name: scene.name, offset, numFrames: scene.durationFrames });
    offset += scene.durationFrames;
  }
  const sceneStart = id => scenes[project.scenes.findIndex(scene => scene.id === id)]?.offset ?? null;
  const rootFrames = [];
  const rootTagFrames = [];
  for (const [index, scene] of project.scenes.entries()) {
    const { frames, frameTags } = await convertTimeline(scene, { frameOffset: scenes[index].offset, sceneStart, isRoot: true });
    await attachStreams(scene, scenes[index].offset);
    // A scene starts with a fresh stage: clear what the previous scene left.
    if (index > 0 && rootFrames.length) {
      const live = new Set();
      for (const frame of rootFrames) {
        for (const depth of frame.removes) live.delete(depth);
        for (const place of frame.places) place.remove ? live.delete(place.depth) : live.add(place.depth);
      }
      frames[0].places.unshift(...[...live].map(depth => ({ depth, remove: true })));
    }
    const lastIndex = frames.length - 1;
    frames.forEach((frame, i) => {
      frame.frameIndex = scenes[index].offset + i;
      rootFrames.push(frame);
      const rootTags = frameTags[i];
      rootTagFrames.push(rootTags);
      // Studio scenes stop at their end unless they loop or jump.
      if (i === lastIndex && !usesAvm2) {
        const event = scene.events?.find(item => item.frame === i + 1);
        const jumps = event?.actions.some(action => ['stop', 'gotoFrame', 'gotoScene', 'script'].includes(action.type));
        if (!jumps) {
          if (scene.loop && frames.length > 1) rootTags.push({ type: 'DoAction', bytecode: new Uint8Array([...gotoFrame(scenes[index].offset), 0x06, 0]) });
          else if (!scene.loop) rootTags.push({ type: 'DoAction', bytecode: new Uint8Array([0x07, 0]) });
        }
      }
      rootTags.push({ type: 'ShowFrame' });
    });
  }

  await drainSprites();
  for (const { id, baseId, action } of buttonVariants) {
    const base = characters[baseId];
    if (base) characters[id] = { ...base, actions: [...(base.actions ?? []), action] };
  }
  if (mergedParts.size) {
    // Shared parts can also be placed directly in a different clip or button.
    for (const frames of [rootFrames, ...Object.values(characters).map(character => character.frames ?? [])]) {
      for (const frame of frames) for (const place of frame.places) mergedParts.delete(place.characterId);
    }
    for (const character of Object.values(characters)) {
      for (const records of [...Object.values(character.buttonStates ?? {}), character.buttonHitStates ?? []]) {
        for (const record of records) mergedParts.delete(record.characterId);
      }
    }
    for (const id of mergedParts) delete characters[id];
  }
  const exports = (project.symbols ?? []).filter(symbol => symbol.linkage).map(symbol => ({ id: spriteIds.get(symbol.id), name: symbol.linkage }));
  for (const asset of project.assets ?? []) {
    if (asset.kind !== 'audio' || !asset.linkage) continue;
    const sound = await soundFor(asset.id);
    if (sound) exports.push({ id: sound.id, name: asset.linkage });
  }
  // A later frame may introduce or replace a component class. Preserve initialization
  // order within each source frame, including classes no instance has placed yet.
  const initializers = new Map();
  for (const symbol of project.symbols ?? []) {
    const script = scriptsById.get(symbol.initScript);
    if (!script) continue;
    const frame = symbol.initAt ? sceneStart(symbol.initAt.scene) + symbol.initAt.frame - 1 : 0;
    if (!initializers.has(frame)) initializers.set(frame, []);
    initializers.get(frame).push(...frameActionTags(script, { type: 'DoInitAction', spriteId: spriteIds.get(symbol.id) }));
  }
  const rootTags = [...spriteTags];
  if (exports.length) rootTags.push({ type: 'ExportAssets', assets: exports });
  const avm2Frames = new Map();
  async function appendAvm2(timeline, offset) {
    for (const record of timeline.avm2 ?? []) {
      if (record.library) continue;
      // Library declarations become available from the host movie's first frame.
      const frame = offset == null ? 0 : offset + record.frame - 1;
      if (!avm2Frames.has(frame)) avm2Frames.set(frame, []);
      const target = avm2Frames.get(frame);
      if (record.script) {
        const script = scriptsById.get(record.script);
        target.push({ type: 'DoABC', flags: script.flags, name: script.abcName, legacy: script.legacy, abcData: bytecodeOf(script) });
        continue;
      }
      const classes = [];
      for (const binding of record.classes) {
        let id;
        if (binding.document) id = 0;
        else if (binding.native) id = binding.native;
        else if (binding.symbol) id = spriteIds.get(binding.symbol);
        else if (binding.binary !== undefined) {
          id = allocate();
          rootTags.push({ type: 'DefineBinaryData', characterId: id, rawData: Buffer.from(binding.binary, 'base64') });
        } else {
          const asset = project.assets?.find(item => item.id === binding.asset);
          if (asset) id = (asset.kind === 'image' ? await bitmapFor(asset.id) : await soundFor(asset.id))?.id;
        }
        if (id !== undefined) classes.push({ id, name: binding.name });
        else note(`Missing artwork for ActionScript 3 class ${binding.name}`);
      }
      if (classes.length) target.push({ type: 'SymbolClass', classes });
    }
  }
  for (const symbol of project.symbols ?? []) await appendAvm2(symbol, null);
  for (const [index, scene] of project.scenes.entries()) await appendAvm2(scene, scenes[index].offset);
  rootTagFrames.forEach((tags, i) => {
    for (const tag of avm2Frames.get(i) ?? []) rootTags.push(tag);
    for (const tag of initializers.get(i) ?? []) rootTags.push(tag);
    for (const tag of tags) rootTags.push(tag);
  });

  const header = {
    version: swfVersion, frameRate: project.stage.frameRate, frameCount: rootFrames.length, fileLength: nativeLibrary?.sourceLength ?? 0,
    frameSize: { xMin: 0, yMin: 0, xMax: project.stage.width * 20, yMax: project.stage.height * 20 },
  };
  return {
    header, tags: rootTags, displayList: { frames: rootFrames, characters, scenes },
    ...(nativeControls && { authoringVariants: authoringVariants.map(row => row[0] === 's'
      ? [...row, Number(automaticStops.has(row[2]))] : row) }),
    assetManifest, files, backgroundColor: project.stage.background, report, nativeLibrary,
    ...(streamAudio === 'native' && { eventSoundIds: new Set([...eventSoundAssets].map(id => sounds.get(id)?.id)) }),
  };
}
