import { createHash } from 'node:crypto';
import { decodeMorphShape } from '../../swf2js/decoder/shape-decoder.js';
import { parseProjectJson, serializeTimeline } from '../src/project-io.js';

function artworkFingerprint(symbol) {
  const { elements, layers } = serializeTimeline(symbol, { expandPaths: true });
  return createHash('sha256').update(JSON.stringify([symbol.width, symbol.height, symbol.origin,
    symbol.durationFrames, elements, layers])).digest('hex');
}

export function importedMorphFingerprint(symbol) {
  // Apply the editor's normal defaults before comparing future saved copies.
  const ids = new Set(symbol.elements.flatMap(element => [element.assetId, element.bitmapStroke?.assetId]).filter(Boolean));
  const assets = Array.from(ids, id => ({ id, kind: 'image', name: 'Bitmap', data: 'data:image/png;base64,AA==' }));
  const project = parseProjectJson(JSON.stringify({ stage: { width: 320, height: 240, frameRate: 24 },
    scenes: [{ elements: [] }], symbols: [symbol], assets }));
  return artworkFingerprint(project.symbols[0]);
}

/** Unmodified sampled artwork can share its original morph. Edited symbols keep their editable paths. */
export async function nativeMorphs(project, allocate, bitmapFor, characters, note) {
  const variants = new Map(), sources = new Map();
  const scripts = new Map((project.scripts ?? []).map(item => [item.id, item]));
  for (const symbol of project.symbols ?? []) {
    const m = symbol.nativeMorph;
    if (!m) continue;
    if (m.fingerprint !== artworkFingerprint(symbol) || symbol.button || symbol.linkage || symbol.events?.length ||
        symbol.audioClips?.length || symbol.scriptEvents?.length || symbol.initScript || symbol.avm2?.length) {
      note('Edited morph artwork exported as editable sampled shapes');
      continue;
    }
    if (!sources.has(m.source)) {
      const rawData = Buffer.from(scripts.get(m.source).bytecode, 'base64');
      const references = [];
      try {
        decodeMorphShape(rawData, m.version, references);
      } catch {
        note('Morph artwork with unreadable source edges exported as sampled shapes');
        sources.set(m.source, null);
        continue;
      }
      const dependencies = new Set();
      let complete = true;
      for (const reference of references) {
        const mapping = m.bitmaps.find(bitmap => bitmap.id === reference.id);
        const bitmap = mapping && await bitmapFor(mapping.asset);
        if (!bitmap) { complete = false; break; }
        dependencies.add(bitmap.id);
        rawData.writeUInt16LE(bitmap.id, reference.position);
      }
      if (!complete) {
        note('Morph artwork with missing bitmap references exported as sampled shapes');
        sources.set(m.source, null);
      } else {
        const id = allocate();
        characters[id] = { type: 'shape', nativeMorph: { version: m.version, rawData, dependencies: [...dependencies] } };
        sources.set(m.source, id);
      }
    }
    const id = sources.get(m.source);
    if (id) variants.set(symbol.id, { id, ratio: m.ratio });
  }
  return variants;
}
