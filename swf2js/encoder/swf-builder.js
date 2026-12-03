// Write a movie in swf2js's display-list form (what the decoder and display-list builder
// produce, and what Studio's buildProjectMovie produces) as a SWF file.
//
// Input: the display list (`frames`, `characters`, `scenes`) plus the script tags that travel
// beside it (`DoAction`, `DoInitAction`, `ExportAssets`, sprites' tag lists and the
// `PlaceObject2 { clipActions }` entries that carry clip events), and bitmap data by character
// ID, and sound data by character ID (`DefineSound` fields, as the decoder reads them).
// Compression is injected (`zlib`), so this module has no Node dependencies.
import { BitWriter, parseColor } from './bit-writer.js';
import { encodeShape } from './shape-encoder.js';
import { concatBytes, encodeTag, writeSwf } from './swf-writer.js';
import { TAG } from '../decoder/tag-types.js';

const ALIGN = { left: 0, right: 1, center: 2, justify: 3 };
const IDENTITY_CXFORM = { rMult: 256, gMult: 256, bMult: 256, aMult: 256, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };

/** True when an AVM1 action list ends with its ActionEndFlag (walking records, not bytes). */
function hasActionEnd(bytes) {
  let at = 0;
  while (at < bytes.length) {
    const op = bytes[at];
    if (op === 0) return at === bytes.length - 1;
    at += op >= 0x80 ? 3 + (bytes[at + 1] | (bytes[at + 2] << 8)) : 1;
  }
  return false;
}

/** Action bytes ending with ActionEndFlag, as every action list in a SWF must. */
export function withActionEnd(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  if (hasActionEnd(data)) return data;
  const out = new Uint8Array(data.length + 1);
  out.set(data);
  return out;
}

/** Split a tag list at ShowFrame (raw `{ code }` or typed `{ type }` tags) into per-frame lists. */
function splitFrames(tags) {
  const frames = [[]];
  for (const tag of tags ?? []) {
    if (tag.code === TAG.ShowFrame || tag.type === 'ShowFrame') frames.push([]);
    else frames.at(-1).push(tag);
  }
  return frames;
}

/** A raw or typed script tag as `{ kind: 'action', bytes }` or `{ kind: 'clip', place }`. */
function scriptTag(tag) {
  if (tag.type === 'DoAction' || tag.code === TAG.DoAction) return { kind: 'action', bytes: tag.bytecode ?? tag.data };
  const place = tag.decoded ?? tag;
  if ((place.type === 'PlaceObject2' || place.type === 'PlaceObject3') && place.clipActions?.length) return { kind: 'clip', place };
  return null;
}

/** Character IDs a character uses (definition order: these must come first). */
function dependencies(character) {
  const ids = new Set();
  if (character.type === 'shape') {
    for (const draw of character.draws ?? []) if (draw.fill?.type === 'bitmap' && draw.fill.bitmapId != null) ids.add(draw.fill.bitmapId);
  } else if (character.type === 'sprite') {
    for (const frame of character.frames ?? []) for (const place of frame.places ?? []) if (place.characterId != null) ids.add(place.characterId);
  } else if (character.type === 'button') {
    const states = character.buttonStates ?? {};
    for (const record of [...(states.up ?? []), ...(states.over ?? []), ...(states.down ?? []), ...(character.buttonHitStates ?? [])]) ids.add(record.characterId);
  }
  return ids;
}

// Inverse of the decoder's FILTERLIST, used by both PlaceObject3 and DefineButton2.
function writeFilters(w, filters) {
  const types = ['dropShadow', 'blur', 'glow', 'bevel', 'gradientGlow', 'convolution', 'colorMatrix', 'gradientBevel'];
  const buffer = new DataView(new ArrayBuffer(4));
  const float = value => {
    buffer.setFloat32(0, value);
    w.writeUI32(buffer.getUint32(0));
  };
  const fixed = value => w.writeUI32(Math.round(value * 65536) >>> 0);
  w.writeUI8(filters.length);
  for (const f of filters) {
    w.writeUI8(types.indexOf(f.type));
    if (f.type === 'colorMatrix') {
      f.matrix.forEach(float);
      continue;
    }
    if (f.type === 'convolution') {
      w.writeUI8(f.matrixX);
      w.writeUI8(f.matrixY);
      float(f.divisor);
      float(f.bias);
      f.matrix.forEach(float);
      w.writeRGBA(f.defaultColor);
      w.writeUI8((f.clamp ? 2 : 0) | (f.preserveAlpha ? 1 : 0));
      continue;
    }
    const gradient = f.type === 'gradientGlow' || f.type === 'gradientBevel';
    if (gradient) {
      w.writeUI8(f.colors.length);
      f.colors.forEach(color => w.writeRGBA(color));
      f.ratios.forEach(ratio => w.writeUI8(ratio));
    } else if (f.type === 'bevel') {
      w.writeRGBA(f.shadowColor);
      w.writeRGBA(f.highlightColor);
    } else if (f.type !== 'blur') w.writeRGBA(f.color);
    fixed(f.blurX);
    fixed(f.blurY);
    if (f.type === 'blur') {
      w.writeUI8(f.passes << 3);
      continue;
    }
    if (f.type !== 'glow') {
      fixed(f.angle);
      fixed(f.distance);
    }
    w.writeFixed8(f.strength);
    w.writeUI8((f.inner ? 128 : 0) | (f.knockout ? 64 : 0) | (f.compositeSource ? 32 : 0) |
      (f.onTop ? 16 : 0) | f.passes);
  }
}

/**
 * Build the SWF. Returns `{ bytes, report }` where report lists features that were left out or
 * approximated (strings, without repeats).
 *
 * @param {object} movie
 * @param {number} movie.version SWF version
 * @param {{xMin:number,xMax:number,yMin:number,yMax:number}} movie.frameSize twips
 * @param {number} movie.frameRate
 * @param {string} [movie.background] stage color
 * @param {{frames:object[], characters:Record<string,object>, scenes?:object[]}} movie.displayList
 * @param {object[]} [movie.tags] script tags beside the display list
 * @param {Map<number,object>} [movie.bitmaps] id → `{ format: 'jpeg', bytes }` or
 *   `{ format: 'rgba', width, height, pixels }` (straight, not premultiplied, alpha)
 * @param {(data: Uint8Array) => Uint8Array} movie.zlib zlib compression (bitmap data, CWS)
 * @param {boolean} [movie.compress=true]
 */
/**
 * `sounds` maps a character ID to `{ codecId, sampleRate, is16bit, isStereo, sampleCount, data }`:
 * the `DefineSound` fields, with `data` as the tag stores it (MP3 starts with SeekSamples).
 * Frames' `sounds` cues (`{ soundId, soundInfo }`) become `StartSound` tags.
 */
export function buildSwf({ version, frameSize, frameRate, background = '#ffffff', displayList, tags = [], bitmaps = new Map(), sounds = new Map(), zlib, compress = true }) {
  const report = [];
  const note = message => { if (!report.includes(message)) report.push(message); };
  function effectFlags(place) {
    const flags = (place.filters ? 1 : 0) | (place.blendMode !== undefined ? 2 : 0);
    if (flags && version < 8) note('Placement filters and blend modes require SWF 8');
    return version >= 8 ? flags : 0;
  }
  const writeEffects = (w, flags, place) => {
    if (flags & 1) writeFilters(w, place.filters);
    if (flags & 2) w.writeUI8(place.blendMode);
  };
  const shapeVersion = version >= 8 ? 4 : 3;
  const characters = displayList.characters ?? {};
  const out = [];

  if (version >= 8) {
    // FileAttributes: AVM1, no network access flag. Must be the first tag.
    const w = new BitWriter();
    w.writeUI32(0);
    out.push(encodeTag(TAG.FileAttributes, w.toBytes()));
  }
  {
    const w = new BitWriter();
    w.writeRGB(parseColor(background));
    out.push(encodeTag(TAG.SetBackgroundColor, w.toBytes()));
  }

  // Script tags beside the display list.
  const spriteScripts = new Map(); // sprite id → per-frame script tags
  const rootScripts = [];
  const exports = [];
  const rootTagFrames = splitFrames(tags.filter(tag => tag.type !== 'Sprite'));
  for (const tag of tags) {
    if (tag.type === 'Sprite') spriteScripts.set(tag.characterId, splitFrames(tag.tags).map(frame => frame.map(scriptTag).filter(Boolean)));
  }
  rootTagFrames.forEach((frame, index) => {
    rootScripts[index] = [];
    for (const tag of frame) {
      if (tag.type === 'DoInitAction') rootScripts[index].push({ kind: 'init', tag });
      else if (tag.type === 'ExportAssets') exports.push(...(tag.assets ?? []));
      else {
        const entry = scriptTag(tag);
        if (entry) rootScripts[index].push(entry);
      }
    }
  });

  // Device fonts for text fields, one per family and weight.
  let nextId = Math.max(0, ...Object.keys(characters).map(Number), ...bitmaps.keys(), ...sounds.keys()) + 1;
  const fonts = new Map();
  const fontFor = (family, bold, italic) => {
    const key = `${family}|${bold ? 1 : 0}|${italic ? 1 : 0}`;
    if (!fonts.has(key)) fonts.set(key, { id: nextId++, family, bold, italic });
    return fonts.get(key).id;
  };

  // --- Definitions, each after what it uses ----------------------------------------------
  const definitions = new Map(); // id → encoded tag
  const ordered = [];
  const state = new Map(); // id → 'visiting' | 'done'
  const visit = id => {
    const key = Number(id);
    if (state.get(key) === 'done') return;
    if (state.get(key) === 'visiting') return; // Clips placing each other: Flash resolves at run time.
    state.set(key, 'visiting');
    const character = characters[key];
    if (character) for (const dependency of dependencies(character)) visit(dependency);
    state.set(key, 'done');
    if (bitmaps.has(key) || character) ordered.push(key);
  };
  for (const id of [...bitmaps.keys(), ...Object.keys(characters).map(Number)].sort((a, b) => a - b)) visit(id);

  const encodeBitmap = (id, bitmap) => {
    const w = new BitWriter();
    w.writeUI16(id);
    if (bitmap.format === 'jpeg') {
      w.writeBytes(bitmap.bytes);
      return encodeTag(TAG.DefineBitsJPEG2, w.toBytes());
    }
    // DefineBitsLossless2 stores premultiplied ARGB.
    const { width, height, pixels } = bitmap;
    const argb = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const a = pixels[i * 4 + 3];
      argb[i * 4] = a;
      for (let channel = 0; channel < 3; channel++) argb[i * 4 + 1 + channel] = Math.round(pixels[i * 4 + channel] * a / 255);
    }
    w.writeUI8(5);
    w.writeUI16(width);
    w.writeUI16(height);
    w.writeBytes(zlib(argb));
    return encodeTag(TAG.DefineBitsLossless2, w.toBytes());
  };

  const encodeText = (id, text) => {
    if (text.kind && text.kind !== 'edit') note('Static text with embedded glyphs (left out)');
    const w = new BitWriter();
    w.writeUI16(id);
    const b = text.bounds ?? { x: 0, y: 0, w: 100, h: 20 };
    w.writeRect({ xMin: Math.round(b.x * 20), xMax: Math.round((b.x + b.w) * 20), yMin: Math.round(b.y * 20), yMax: Math.round((b.y + b.h) * 20) });
    const initial = String(text.text ?? '');
    const maxLength = text.maxLength ?? 0;
    let flags = 0x0001 | 0x0004 | 0x2000; // HasFont, HasTextColor, HasLayout
    if (initial) flags |= 0x0080;
    if (text.wordWrap) flags |= 0x0040;
    if (text.multiline) flags |= 0x0020;
    if (text.password) flags |= 0x0010;
    if (text.readOnly ?? !text.editable) flags |= 0x0008;
    if (maxLength) flags |= 0x0002;
    if (text.autoSize) flags |= 0x4000;
    if (!text.selectable) flags |= 0x1000;
    if (text.border) flags |= 0x0800;
    if (text.wasStatic) flags |= 0x0400;
    if (text.html) flags |= 0x0200;
    w.writeUI16(flags);
    w.writeUI16(fontFor(text.font ?? '_sans', !!text.bold, !!text.italic));
    w.writeUI16(Math.max(0, Math.min(65535, Math.round((text.fontSize ?? 12) * 20))));
    w.writeRGBA(parseColor(text.color ?? '#000000'));
    if (maxLength) w.writeUI16(maxLength);
    w.writeUI8(ALIGN[text.align] ?? (typeof text.align === 'number' ? text.align : 0));
    w.writeUI16(Math.round((text.leftMargin ?? 0) * 20));
    w.writeUI16(Math.round((text.rightMargin ?? 0) * 20));
    w.writeSI16(Math.round((text.indent ?? 0) * 20));
    w.writeSI16(Math.round((text.leading ?? 0) * 20));
    w.writeString(text.variableName ?? '');
    if (initial) w.writeString(initial);
    return encodeTag(TAG.DefineEditText, w.toBytes());
  };

  const encodeButton = (id, button) => {
    const w = new BitWriter();
    w.writeUI16(id);
    w.writeUI8(button.trackAsMenu ? 1 : 0);
    const records = new BitWriter();
    const states = button.buttonStates ?? {};
    const record = (flag, item) => {
      const effects = effectFlags(item);
      records.writeUI8(flag | (effects << 4));
      records.writeUI16(item.characterId);
      records.writeUI16(item.depth);
      records.writeMatrix(item.matrix);
      records.writeColorTransform(item.colorTransform ?? IDENTITY_CXFORM, true);
      writeEffects(records, effects, item);
    };
    for (const item of states.up ?? []) record(0x01, item);
    for (const item of states.over ?? []) record(0x02, item);
    for (const item of states.down ?? []) record(0x04, item);
    for (const item of button.buttonHitStates ?? []) record(0x08, item);
    records.writeUI8(0);
    const recordBytes = records.toBytes();
    const actions = (button.actions ?? []).map(action => ({ conditions: action.conditions ?? {}, bytes: action.bytes ?? action.bytecode })).filter(action => {
      if (action.bytes) return true;
      note('Button actions without bytecode (left out)');
      return false;
    });
    // ActionOffset counts from its own field to the first BUTTONCONDACTION.
    w.writeUI16(actions.length ? 2 + recordBytes.length : 0);
    w.writeBytes(recordBytes);
    actions.forEach((action, index) => {
      const body = withActionEnd(action.bytes);
      const c = action.conditions;
      const bits = (c.idleToOverDown ? 0x8000 : 0) | (c.outDownToIdle ? 0x4000 : 0) | (c.outDownToOverDown ? 0x2000 : 0)
        | (c.overDownToOutDown ? 0x1000 : 0) | (c.overDownToOverUp ? 0x0800 : 0) | (c.overUpToOverDown ? 0x0400 : 0)
        | (c.overUpToIdle ? 0x0200 : 0) | (c.idleToOverUp ? 0x0100 : 0) | (((c.keyPress ?? 0) & 0x7f) << 1) | (c.overDownToIdle ? 1 : 0);
      w.writeUI16(index === actions.length - 1 ? 0 : 4 + body.length);
      w.writeUB(bits, 16);
      w.writeBytes(body);
    });
    return encodeTag(TAG.DefineButton2, w.toBytes());
  };

  // --- Timelines ---------------------------------------------------------------------------
  const writePlace = (place, clipActions) => {
    const w = new BitWriter();
    const hasMatrix = !!place.matrix;
    const hasCxform = !!place.colorTransform;
    const hasChar = place.characterId != null;
    const hasName = !!place.name;
    const hasClip = place.clipDepth != null;
    const hasRatio = place.ratio != null;
    const hasActions = !!clipActions?.length && version >= 5;
    const flags = (place.move ? 0x01 : 0) | (hasChar ? 0x02 : 0) | (hasMatrix ? 0x04 : 0) | (hasCxform ? 0x08 : 0)
      | (hasRatio ? 0x10 : 0) | (hasName ? 0x20 : 0) | (hasClip ? 0x40 : 0) | (hasActions ? 0x80 : 0);
    const effects = effectFlags(place);
    w.writeUI8(flags);
    if (effects) w.writeUI8(effects);
    w.writeUI16(place.depth);
    if (hasChar) w.writeUI16(place.characterId);
    if (hasMatrix) w.writeMatrix(place.matrix);
    if (hasCxform) w.writeColorTransform(place.colorTransform, true);
    if (hasRatio) w.writeUI16(place.ratio);
    if (hasName) w.writeString(place.name);
    if (hasClip) w.writeUI16(place.clipDepth);
    writeEffects(w, effects, place);
    if (hasActions) {
      const wide = version >= 6;
      const writeFlags = value => (wide ? w.writeUI32(value >>> 0) : w.writeUI16(value & 0xffff));
      w.writeUI16(0);
      writeFlags(clipActions.reduce((all, action) => all | action.eventFlags, 0));
      for (const action of clipActions) {
        const body = withActionEnd(action.bytecode ?? action.bytes);
        const key = action.eventFlags & 0x20000;
        writeFlags(action.eventFlags);
        w.writeUI32(body.length + (key ? 1 : 0));
        if (key) w.writeUI8(action.keyCode ?? 0);
        w.writeBytes(body);
      }
      writeFlags(0);
    }
    return encodeTag(effects ? TAG.PlaceObject3 : TAG.PlaceObject2, w.toBytes());
  };

  const startSoundTag = ({ soundId, soundInfo = {} }) => {
    const w = new BitWriter();
    w.writeUI16(soundId);
    const loops = soundInfo.loopCount > 1 ? Math.min(65535, soundInfo.loopCount) : 0;
    w.writeUI8((soundInfo.syncStop ? 0x20 : 0) | (soundInfo.syncNoMultiple ? 0x10 : 0) | (loops ? 0x04 : 0));
    if (loops) w.writeUI16(loops);
    return encodeTag(TAG.StartSound, w.toBytes());
  };

  const removeTag = depth => {
    const w = new BitWriter();
    w.writeUI16(depth);
    return encodeTag(TAG.RemoveObject2, w.toBytes());
  };

  const labelTag = name => {
    const w = new BitWriter();
    w.writeString(name);
    return encodeTag(TAG.FrameLabel, w.toBytes());
  };

  /** Control tags of one timeline: per frame labels, removes, places, actions, ShowFrame. */
  const timelineTags = (frames, scripts, frameLabels = new Map()) => {
    const result = [];
    frames.forEach((frame, index) => {
      const frameScripts = scripts?.[index] ?? [];
      for (const entry of frameScripts) {
        if (entry.kind !== 'init') continue;
        const w = new BitWriter();
        w.writeUI16(entry.tag.spriteId);
        w.writeBytes(withActionEnd(entry.tag.bytecode));
        result.push(encodeTag(TAG.DoInitAction, w.toBytes()));
      }
      const own = [...(frame.labels ?? (frame.label ? [frame.label] : []))];
      for (const label of own.length ? own : frameLabels.has(index) ? [frameLabels.get(index)] : []) result.push(labelTag(label));
      for (const depth of frame.removes ?? []) result.push(removeTag(depth));
      const clips = new Map(frameScripts.filter(entry => entry.kind === 'clip').map(entry => [entry.place.depth, entry.place.clipActions]));
      for (const place of frame.places ?? []) {
        if (place.remove) { result.push(removeTag(place.depth)); continue; }
        const clipActions = !place.move ? clips.get(place.depth) : null;
        if (clipActions) clips.delete(place.depth);
        result.push(writePlace(place, clipActions));
      }
      if (clips.size) note('Clip events without a matching placement (left out)');
      for (const entry of frameScripts) if (entry.kind === 'action' && entry.bytes?.length) result.push(encodeTag(TAG.DoAction, withActionEnd(entry.bytes)));
      for (const cue of frame.sounds ?? []) {
        if (sounds.has(cue.soundId)) result.push(startSoundTag(cue));
        else note('Sound (left out)');
      }
      if (frame.streamBlock) note('Sound streams (left out)');
      result.push(encodeTag(TAG.ShowFrame));
    });
    return result;
  };

  for (const id of ordered) {
    if (bitmaps.has(id) && !characters[id]) {
      definitions.set(id, encodeBitmap(id, bitmaps.get(id)));
      continue;
    }
    const character = characters[id];
    if (character.type === 'shape') {
      if (character.morph) { note('Shape tweens (morph shapes) (left out)'); continue; }
      definitions.set(id, encodeTag(shapeVersion >= 4 ? TAG.DefineShape4 : TAG.DefineShape3, encodeShape(id, character.draws ?? [], { shapeVersion, report: note, hasBitmap: bitmapId => bitmaps.has(bitmapId) })));
    } else if (character.type === 'text') {
      definitions.set(id, encodeText(id, character));
    } else if (character.type === 'button') {
      definitions.set(id, encodeButton(id, character));
    } else if (character.type === 'sprite') {
      const w = new BitWriter();
      w.writeUI16(id);
      const frames = character.frames ?? [];
      w.writeUI16(Math.max(1, frames.length));
      w.writeBytes(concatBytes([...timelineTags(frames.length ? frames : [{ places: [] }], spriteScripts.get(id)), encodeTag(TAG.End)]));
      definitions.set(id, encodeTag(TAG.DefineSprite, w.toBytes()));
    } else {
      note(`${character.type ?? 'Unknown'} characters (left out)`);
    }
  }

  // Fonts first: text fields refer to them.
  for (const font of fonts.values()) {
    const w = new BitWriter();
    w.writeUI16(font.id);
    // DefineFont2 without glyphs: a device font. Flags: WideCodes (required from SWF 6), italic, bold.
    w.writeUI8(0x04 | (font.italic ? 0x02 : 0) | (font.bold ? 0x01 : 0));
    w.writeUI8(0); // Language code.
    const name = new TextEncoder().encode(font.family);
    w.writeUI8(name.length);
    w.writeBytes(name);
    w.writeUI16(0); // No glyphs.
    w.writeUI16(2); // Code table offset, as Flash writes for device fonts.
    out.push(encodeTag(TAG.DefineFont2, w.toBytes()));
  }
  for (const [id, sound] of sounds) {
    const w = new BitWriter();
    w.writeUI16(id);
    const rate = [5512, 11025, 22050, 44100].indexOf(sound.sampleRate);
    w.writeUI8((sound.codecId & 0x0f) << 4 | Math.max(0, rate) << 2 | (sound.is16bit ? 0x02 : 0) | (sound.isStereo ? 0x01 : 0));
    w.writeUI32(sound.sampleCount >>> 0);
    w.writeBytes(sound.data);
    out.push(encodeTag(TAG.DefineSound, w.toBytes()));
  }
  for (const id of ordered) if (definitions.has(id)) out.push(definitions.get(id));

  if (exports.length) {
    const w = new BitWriter();
    w.writeUI16(exports.length);
    for (const asset of exports) {
      w.writeUI16(asset.id);
      w.writeString(asset.name);
    }
    out.push(encodeTag(TAG.ExportAssets, w.toBytes()));
  }

  // Scene names label the frame each scene starts on, when that frame has no label of its own
  // and the name is not already a label (AVM1 movies keep no scene table).
  const rootFrames = displayList.frames ?? [];
  const sceneLabels = new Map();
  const scenes = displayList.scenes ?? [];
  if (scenes.length > 1) {
    const used = new Set(rootFrames.flatMap(frame => frame.labels ?? (frame.label ? [frame.label] : [])));
    for (const scene of scenes) {
      const frame = rootFrames[scene.offset];
      if (frame && !frame.label && !frame.labels?.length && scene.name && !used.has(scene.name)) {
        sceneLabels.set(scene.offset, scene.name);
        used.add(scene.name);
      }
    }
  }
  out.push(...timelineTags(rootFrames.length ? rootFrames : [{ places: [] }], rootScripts, sceneLabels));

  const bytes = writeSwf({ version, frameSize, frameRate, frameCount: Math.max(1, rootFrames.length), tags: out, deflate: compress ? zlib : null });
  return { bytes, report };
}
