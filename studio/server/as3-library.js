// AS3 constructs library classes that may never appear on an editable timeline. Keep their
// native definitions and dependencies, including binary assets and font/scale-grid metadata.
import { deflateSync, inflateSync } from 'node:zlib';
import { TAG } from '../../swf2js/decoder/tag-types.js';
import { decode } from '../../swf2js/decoder/tag-decoder.js';
import { SymbolTable } from '../../swf2js/decoder/symbol-table.js';
import { encodeTag, writeSwf } from '../../swf2js/encoder/swf-writer.js';
import { parse } from '../../swf2js/parser/swf-parser.js';
import { DiagnosticsCollector } from '../../swf2js/util/diagnostics.js';
import { badRequest } from './http.js';

const definitions = new Set(Object.entries(TAG).filter(([name]) => name.startsWith('Define') &&
  name !== 'DefineSceneAndFrameLabelData').map(([, code]) => code));
const metadata = new Set([TAG.JPEGTables, TAG.CSMTextSettings, TAG.VideoFrame]);
const isLibraryTag = tag => definitions.has(tag.code) || metadata.has(tag.code);

const FONT_TAGS = new Set([TAG.DefineFont, TAG.DefineFont2, TAG.DefineFont3, TAG.DefineFont4, TAG.DefineFontInfo,
  TAG.DefineFontInfo2, TAG.DefineFontAlignZones, TAG.DefineFontName]);

export function packClassLibrary(doc, fontIds = null) {
  const tags = doc.tags.filter(tag => fontIds
    ? FONT_TAGS.has(tag.code) && fontIds.has(tag.data[0] | tag.data[1] << 8)
    : isLibraryTag(tag)).map(tag => encodeTag(tag.code, tag.data));
  return Buffer.from(writeSwf({ ...doc.header, frameCount: 1, tags, deflate: deflateSync })).toString('base64');
}

async function readLibrary(script) {
  const packed = Buffer.from(script.bytecode, 'base64');
  if (packed.length < 8 || packed.toString('ascii', 0, 3) !== 'CWS') throw badRequest('Invalid AS3 class library');
  const limit = 256 * 1024 * 1024;
  const length = packed.readUInt32LE(4);
  if (length < 8 || length > limit) throw badRequest('Invalid AS3 library size');
  let body;
  try { body = inflateSync(packed.subarray(8), { maxOutputLength: length - 8 }); }
  catch { throw badRequest('Invalid compressed AS3 library'); }
  if (body.length !== length - 8) throw badRequest('Invalid AS3 library length');
  const diagnostics = new DiagnosticsCollector();
  const { doc } = await parse(Buffer.concat([Buffer.from('FWS'), packed.subarray(3, 8), body]), diagnostics);
  return { doc, diagnostics };
}

async function openNativeClasses(project, record) {
  const script = project.scripts.find(item => item.id === record.library);
  const { doc, diagnostics } = await readLibrary(script);
  const { tags, symbolTable } = decode(doc, diagnostics);
  // A Studio symbol already on the stage remains editable everywhere its original ID is used.
  const live = new Set((project.symbols ?? []).map(symbol => symbol.id));
  const ids = new Map(record.symbols.filter(ref => live.has(ref.symbol)).map(ref => [ref.symbol, ref.id]));
  const editing = new Set(ids.values());
  const native = new SymbolTable();
  for (const id of symbolTable.ids()) if (!editing.has(id)) native.set(id, symbolTable.get(id));
  const rawTags = doc.tags.filter((raw, i) => isLibraryTag(raw) &&
    !(editing.has(tags[i]?.characterId) && (symbolTable.get(tags[i].characterId) === tags[i] || raw.code === TAG.DefineScalingGrid)));
  return { ids, maxId: Math.max(0, ...symbolTable.ids()), rawTags, tags: tags.filter(tag => !editing.has(tag?.characterId)),
    symbolTable: native, sourceLength: record.sourceLength, sourceHash: record.sourceHash };
}

/** Imported font libraries can be merged into another project. Allocate a fresh native ID
 * for each source font, including its name and alignment records. */
export async function openClassLibrary(project) {
  const record = project.scenes.flatMap(scene => scene.avm2 ?? []).find(record => record.library);
  let library = record ? await openNativeClasses(project, record) : null;
  const fontIds = new Map();
  if (record) fontIds.set(record.library, new Map(library.symbolTable.ids().filter(id => library.symbolTable.get(id)?.type === 'Font').map(id => [id, id])));
  const references = new Set([...project.scenes, ...(project.symbols ?? [])]
    .flatMap(timeline => timeline.elements.map(element => element.field?.fontLibrary)).filter(Boolean));
  for (const reference of references) {
    if (fontIds.has(reference)) continue;
    const script = project.scripts.find(item => item.id === reference);
    const { doc, diagnostics } = await readLibrary(script);
    if (!library) library = { ids: new Map(), maxId: 0, rawTags: [], tags: [], symbolTable: new SymbolTable() };
    const remap = new Map();
    const mapped = doc.tags.filter(tag => FONT_TAGS.has(tag.code)).map(tag => {
      const from = tag.data[0] | tag.data[1] << 8;
      if (!remap.has(from)) remap.set(from, ++library.maxId);
      const to = remap.get(from);
      if (to > 65535) throw badRequest('Font library exceeds SWF character IDs');
      const data = Uint8Array.from(tag.data);
      data[0] = to & 255;
      data[1] = to >> 8;
      return { ...tag, data };
    });
    const { tags, symbolTable } = decode({ ...doc, tags: mapped }, diagnostics);
    for (const id of symbolTable.ids()) library.symbolTable.set(id, symbolTable.get(id));
    library.rawTags.push(...mapped);
    library.tags.push(...tags);
    fontIds.set(reference, remap);
  }
  if (library) library.fontIds = fontIds;
  return library;
}
