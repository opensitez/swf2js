// ActionScript: kept from imported SWFs as bytecode (`avm1`), or written in Studio (`actionscript`)
// (studiospec/actionscript.md). Scripts live once in the
// project's `scripts` table and are referenced by ID from frame events (`{ type: 'script' }`),
// button symbols, and placed movie clips (`scriptEvents`). Studio does not run them itself:
// Preview runs projects with scripts on the swf2js player.

/** Button handlers, named as in Flash's `on (…)`. */
export const BUTTON_TRIGGERS = new Set(['press', 'release', 'releaseOutside', 'rollOver', 'rollOut',
  'dragOver', 'dragOut', 'menuDragOver', 'menuDragOut', 'keyPress']);

/** Clip handlers, named as in Flash's `onClipEvent (…)` and the AS2 handlers placements may carry. */
export const CLIP_TRIGGERS = new Set(['load', 'enterFrame', 'unload', 'mouseMove', 'mouseDown', 'mouseUp',
  'keyDown', 'keyUp', 'data', 'initialize', 'press', 'release', 'releaseOutside', 'rollOver', 'rollOut',
  'dragOver', 'dragOut', 'keyPress', 'construct']);

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate the project's script table. */
export function readScripts(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('scripts must be an array');
  const seen = new Set();
  return raw.map((item, index) => {
    const label = `scripts[${index}]`;
    if (!isPlainObject(item)) throw new Error(`${label} must be an object`);
    if (typeof item.id !== 'string' || !item.id.trim()) throw new Error(`${label}.id must be text`);
    if (seen.has(item.id)) throw new Error(`Duplicate script id "${item.id}"`);
    seen.add(item.id);
    if (!Number.isInteger(item.swfVersion) || item.swfVersion < 1 || item.swfVersion > 60) throw new Error(`${label}.swfVersion must be a SWF version`);
    let script;
    if (['avm1', 'avm2', 'swf-library', 'swf-morph'].includes(item.language)) {
      // Imported: the original bytecode, shown as ActionScript but kept as it was.
      if (typeof item.bytecode !== 'string' || !BASE64.test(item.bytecode)) throw new Error(`${label}.bytecode must be base64`);
      script = { id: item.id, language: item.language, swfVersion: item.swfVersion, bytecode: item.bytecode };
      if (item.language === 'avm1' && item.linkedPrefix !== undefined) {
        if (typeof item.linkedPrefix !== 'string' || !BASE64.test(item.linkedPrefix)) throw new Error(`${label}.linkedPrefix must be base64`);
        script.linkedPrefix = item.linkedPrefix;
      }
      if (item.language === 'swf-library' && item.fontFaces !== undefined) {
        if (!Array.isArray(item.fontFaces)) throw new Error(`${label}.fontFaces must be an array`);
        script.fontFaces = item.fontFaces.map(face => {
          if (!Number.isInteger(face?.id) || face.id < 1 || face.id > 65535 || typeof face.family !== 'string' ||
              !face.family.trim() || typeof face.data !== 'string' || !BASE64.test(face.data)) throw new Error(`${label} has an invalid embedded font`);
          return { id: face.id, family: face.family, bold: !!face.bold, italic: !!face.italic, data: face.data };
        });
      }
      if (item.language === 'avm2') {
        if (item.swfVersion < 9 || typeof item.abcName !== 'string' || item.abcName.includes('\0') ||
          !Number.isInteger(item.flags) || item.flags < 0 || item.flags > 0xffffffff) throw new Error(`${label} has invalid DoABC fields`);
        script.abcName = item.abcName;
        script.flags = item.flags;
        if (item.legacy === true) script.legacy = true;
      }
      if (item.source !== undefined) script.source = String(item.source);
    } else if (item.language === 'actionscript') {
      // Written or edited: the code is the source of truth, compiled for Preview and export.
      if (typeof item.code !== 'string') throw new Error(`${label}.code must be text`);
      script = { id: item.id, language: 'actionscript', swfVersion: item.swfVersion, code: item.code };
    } else {
      throw new Error(`${label}.language "${item.language}" is not supported`);
    }
    if (item.name !== undefined) script.name = String(item.name).slice(0, 120);
    return script;
  });
}

/** Validate `scriptEvents` on a button symbol (`button`) or a placed clip (`clip`). */
export function readScriptEvents(raw, kind, label) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error(`${label}.scriptEvents must be an array`);
  const allowed = kind === 'button' ? BUTTON_TRIGGERS : CLIP_TRIGGERS;
  const events = raw.map((item, index) => {
    const at = `${label}.scriptEvents[${index}]`;
    if (!isPlainObject(item)) throw new Error(`${at} must be an object`);
    if (!Array.isArray(item.on) || !item.on.length || item.on.some(name => !allowed.has(name))) {
      throw new Error(`${at}.on lists an unsupported ${kind} event`);
    }
    if (typeof item.script !== 'string') throw new Error(`${at}.script must be a script id`);
    const event = { on: [...item.on], script: item.script };
    if (item.key !== undefined) {
      if (!Number.isInteger(item.key) || item.key < 1 || item.key > 255) throw new Error(`${at}.key must be a key code`);
      event.key = item.key;
    }
    return event;
  });
  return events.length ? events : undefined;
}

function* scriptReferences(project) {
  for (const timeline of [...project.scenes, ...(project.symbols ?? [])]) {
    for (const event of timeline.events ?? []) for (const action of event.actions) if (action.type === 'script') yield action.script;
    for (const event of timeline.scriptEvents ?? []) yield event.script;
    if (timeline.initScript) yield timeline.initScript;
    for (const element of timeline.elements) {
      if (element.buttonAction?.type === 'script') yield element.buttonAction.script;
      for (const event of element.scriptEvents ?? []) yield event.script;
    }
  }
}

/** Every script ID the project refers to. */
export function referencedScripts(project) {
  const used = new Set(scriptReferences(project));
  for (const timeline of [...project.scenes, ...(project.symbols ?? [])]) {
    if (timeline.nativeMorph) used.add(timeline.nativeMorph.source);
    for (const element of timeline.elements) if (element.field?.fontLibrary) used.add(element.field.fontLibrary);
    for (const record of timeline.avm2 ?? []) {
      if (record.script || record.library) used.add(record.script ?? record.library);
    }
  }
  return used;
}

/** How many places run the script: frame actions, button and clip handlers, `#initclip`. */
export function scriptUseCount(project, id) {
  let count = 0;
  for (const reference of scriptReferences(project)) if (reference === id) count++;
  return count;
}

/** Reject references to scripts missing from the table. */
export function validateScriptReferences(project) {
  const known = new Map((project.scripts ?? []).map(script => [script.id, script]));
  for (const id of scriptReferences(project)) {
    if (!known.has(id)) throw new Error(`Missing script "${id}"`);
    if (['avm2', 'swf-library', 'swf-morph'].includes(known.get(id).language)) throw new Error('An AVM1 handler cannot reference an ActionScript 3 block');
  }
  let hasNativeBinding = false;
  let hasLibrary = false;
  for (const timeline of [...project.scenes, ...(project.symbols ?? [])]) {
    if (timeline.nativeMorph && known.get(timeline.nativeMorph.source)?.language !== 'swf-morph') throw new Error('Missing Flash morph source');
    for (const element of timeline.elements) {
      if (element.field?.fontLibrary && known.get(element.field.fontLibrary)?.language !== 'swf-library') throw new Error('Missing embedded font library');
    }
    for (const record of timeline.avm2 ?? []) {
      if (record.script && known.get(record.script)?.language !== 'avm2') throw new Error(`Missing ActionScript 3 block "${record.script}"`);
      if (record.library) {
        if (known.get(record.library)?.language !== 'swf-library') throw new Error('Missing AS3 class library');
        if (hasLibrary || !project.scenes.includes(timeline)) throw new Error('The AS3 class library must appear once on a root scene');
        hasLibrary = true;
      }
      if (record.classes?.some(binding => binding.native)) hasNativeBinding = true;
    }
  }
  if (hasNativeBinding && !hasLibrary) throw new Error('Missing AS3 class library for native SymbolClass bindings');
}

/** True when Preview must run the project on the swf2js player. */
export function hasScripts(project) {
  return [...project.scenes, ...(project.symbols ?? [])].some(timeline => timeline.avm2?.length) || !scriptReferences(project).next().done;
}

/** Ordered DoABC and SymbolClass records on imported timelines. References use Studio IDs. */
export function readAvm2Records(raw, durationFrames, label) {
  if (!Array.isArray(raw)) throw new Error(`${label}.avm2 must be an array`);
  return raw.map(record => {
    if (!Number.isInteger(record?.frame) || record.frame < 1 || record.frame > durationFrames) throw new Error(`${label}.avm2 frame outside the timeline`);
    if (typeof record.script === 'string' && record.script) return { frame: record.frame, script: record.script };
    if (typeof record.library === 'string' && record.library && Array.isArray(record.symbols)) {
      if (!Number.isInteger(record.sourceLength) || record.sourceLength < 0 || record.sourceLength > 0xffffffff) throw new Error('Invalid AS3 source length');
      const symbols = record.symbols.map(ref => {
        if (!Number.isInteger(ref?.id) || ref.id <= 0 || ref.id > 65535 || typeof ref.symbol !== 'string') throw new Error('Invalid AS3 library symbol');
        return { id: ref.id, symbol: ref.symbol };
      });
      if (record.sourceHash !== undefined && !/^[a-f0-9]{64}$/.test(record.sourceHash)) throw new Error('Invalid AS3 source hash');
      return { frame: record.frame, library: record.library, sourceLength: record.sourceLength, symbols,
        ...(record.sourceHash && { sourceHash: record.sourceHash }) };
    }
    if (!Array.isArray(record.classes)) throw new Error(`${label}.avm2 requires a script or classes`);
    const classes = record.classes.map(binding => {
      if (!binding?.name || typeof binding.name !== 'string' || binding.name.includes('\0')) throw new Error('Invalid SymbolClass name');
      if (binding.document === true) return { name: binding.name, document: true };
      if (Number.isInteger(binding.native) && binding.native > 0 && binding.native <= 65535) return { name: binding.name, native: binding.native };
      if (typeof binding.symbol === 'string' && binding.symbol) return { name: binding.name, symbol: binding.symbol };
      if (typeof binding.asset === 'string' && binding.asset) return { name: binding.name, asset: binding.asset };
      if (typeof binding.binary === 'string' && BASE64.test(binding.binary)) return { name: binding.name, binary: binding.binary };
      throw new Error(`Invalid SymbolClass binding for "${binding.name}"`);
    });
    return { frame: record.frame, classes };
  });
}
