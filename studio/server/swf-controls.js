// Native publishing uses AVM1 MovieClips, device text fields and the drawing API available
// since Flash Player 6. The HTML player keeps using its accessible native browser widgets.
import { readFile } from 'node:fs/promises';
import { compileActionScript } from '../../swf2js/compiler/index.js';
import { BitWriter } from '../../swf2js/encoder/bit-writer.js';
import { TAG } from '../../swf2js/decoder/tag-types.js';
import { imageSize } from './project-movie.js';

const libraryUrl = new URL('./swf-control-runtime.as', import.meta.url);

// Define the supplied action on the timeline that owns the control. Its original bytecode
// (including imported scripts) uses that timeline for relative paths and playback commands.
function timelineHandler(name, bytes) {
  const header = new BitWriter();
  header.writeString(name);
  header.writeUI16(0);
  header.writeUI16(bytes.length);
  const body = header.toBytes();
  const action = new BitWriter();
  action.writeUI8(0x9b); // DefineFunction
  action.writeUI16(body.length);
  action.writeBytes(body);
  action.writeBytes(bytes);
  action.writeUI8(0);
  return action.toBytes();
}

export async function publishNativeControls(movie, version, report) {
  const characters = movie.displayList.characters;
  const controls = Object.entries(characters).filter(([, clip]) => clip.studioControl);
  if (!controls.length) return;
  const source = await readFile(libraryUrl, 'utf8');
  const exports = movie.tags.filter(tag => tag.type === 'ExportAssets').flatMap(tag => tag.assets);
  let prefix = '__swoof_native_control_';
  while (exports.some(item => item.name.startsWith(prefix))) prefix += '_';
  const declarations = [], linkages = [], handlers = new Map();
  const sprites = new Map(movie.tags.filter(tag => tag.type === 'Sprite').map(tag => [tag.characterId, tag]));
  let nextId = Math.max(0, ...Object.keys(characters).map(Number), ...movie.assetManifest.map(entry => entry.id)) + 1;
  const images = new Map();
  for (const [id, clip] of controls) {
    const { kind, parameters, variable, assets } = clip.studioControl;
    const name = prefix + id;
    const callbacks = Object.create(null);
    const pictures = Object.create(null);
    if (['Tree', 'Menu', 'MenuBar', 'Accordion', 'TileList', 'DataGrid'].includes(kind)) {
      report.approximated('Collection controls use Flash-native rows and selection', kind);
    }
    if (kind === 'ColorPicker') report.approximated('Color picker uses an editable RGB value', kind);
    for (const path of [parameters.icon, parameters.contentPath]) {
      if (path && !assets[path]) report.dropped('Control image outside the project library', path);
    }
    const functions = [];
    for (const [index, action] of (clip.actions ?? []).entries()) {
      if (!action.bytes?.length) continue;
      const event = Object.keys(action.conditions)[0];
      if (action.bytes.length > 65535) {
        report.dropped('Control event handler exceeds the AVM1 function size limit', kind + ' ' + event);
        continue;
      }
      const method = name + '_' + index;
      (callbacks[event] ??= []).push(method);
      functions.push(timelineHandler(method, action.bytes));
    }
    if (functions.length) handlers.set(Number(id), functions);
    for (const [path, bitmapId] of Object.entries(assets ?? {})) {
      if (!images.has(bitmapId)) {
        // Publish an attachable sprite for an authored bitmap. SWF 6 can attachMovie
        // this sprite without external files or the SWF 8 BitmapData API.
        const asset = movie.assetManifest.find(entry => entry.id === bitmapId);
        const file = asset && movie.files.find(file => 'assets/' + file.name === asset.path);
        if (!file) continue;
        const { width, height } = imageSize(file.bytes) ?? { width: 1, height: 1 };
        const shapeId = nextId++, spriteId = nextId++;
        const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
        characters[shapeId] = { type: 'shape', bounds: { x: 0, y: 0, w: width, h: height }, draws: [{
          fill: { type: 'bitmap', bitmapId, matrix, repeat: false, smoothed: true },
          path: [['M', 0, 0], ['L', width, 0], ['L', width, height], ['L', 0, height], ['L', 0, 0]],
        }] };
        characters[spriteId] = { type: 'sprite', frameCount: 1, frames: [{ frameIndex: 0, places: [{ depth: 1, characterId: shapeId, matrix }], removes: [] }] };
        const linkage = prefix + 'image_' + bitmapId;
        linkages.push({ id: spriteId, name: linkage });
        images.set(bitmapId, linkage);
      }
      pictures[path] = images.get(bitmapId);
    }
    const data = [name, kind, parameters, clip.bounds.w, clip.bounds.h, variable || '', callbacks, pictures]
      .map(arg => JSON.stringify(arg)).join(', ');
    const factory = `_global[${JSON.stringify(prefix)}]`;
    const library = declarations.length ? '' : `${factory} = ${source};\n`;
    const bytecode = compileActionScript(`${library}${factory}(${data});`, { swfVersion: version });
    declarations.push({ type: 'DoInitAction', spriteId: Number(id), bytecode });
    linkages.push({ id: Number(id), name });
    delete clip.studioControl;
    delete clip.actions;
  }

  function attachHandlers(frames, tags, raw) {
    const seen = new Set(), added = [];
    for (const frame of frames) for (const place of frame.places) {
      if (seen.has(place.characterId)) continue;
      seen.add(place.characterId);
      for (const bytecode of handlers.get(place.characterId) ?? [])
        added.push(raw ? { code: TAG.DoAction, data: bytecode } : { type: 'DoAction', bytecode });
    }
    tags.unshift(...added);
  }
  attachHandlers(movie.displayList.frames, movie.tags, false);
  for (const [key, clip] of Object.entries(characters)) {
    if (!clip.frames?.some(frame => frame.places.some(place => handlers.has(place.characterId)))) continue;
    const id = Number(key);
    let sprite = sprites.get(id);
    if (!sprite) {
      sprite = { type: 'Sprite', characterId: id, tags: [] };
      movie.tags.push(sprite);
    }
    attachHandlers(clip.frames, sprite.tags, true);
  }
  movie.tags.unshift({ type: 'ExportAssets', assets: linkages }, ...declarations);
}
