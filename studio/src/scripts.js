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
    if (item.language === 'avm1') {
      // Imported: the original bytecode, shown as ActionScript but kept as it was.
      if (typeof item.bytecode !== 'string' || !BASE64.test(item.bytecode)) throw new Error(`${label}.bytecode must be base64`);
      script = { id: item.id, language: 'avm1', swfVersion: item.swfVersion, bytecode: item.bytecode };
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

/** Every script ID the project refers to. */
export function referencedScripts(project) {
  const ids = new Set();
  for (const timeline of [...project.scenes, ...(project.symbols ?? [])]) {
    for (const event of timeline.events ?? []) for (const action of event.actions) if (action.type === 'script') ids.add(action.script);
    for (const event of timeline.scriptEvents ?? []) ids.add(event.script);
    if (timeline.initScript) ids.add(timeline.initScript);
    for (const element of timeline.elements) for (const event of element.scriptEvents ?? []) ids.add(event.script);
  }
  return ids;
}

/** How many places run the script: frame actions, button and clip handlers, `#initclip`. */
export function scriptUseCount(project, id) {
  let count = 0;
  for (const timeline of [...project.scenes, ...(project.symbols ?? [])]) {
    for (const event of timeline.events ?? []) for (const action of event.actions) if (action.type === 'script' && action.script === id) count++;
    for (const event of timeline.scriptEvents ?? []) if (event.script === id) count++;
    if (timeline.initScript === id) count++;
    for (const element of timeline.elements) for (const event of element.scriptEvents ?? []) if (event.script === id) count++;
  }
  return count;
}

/** Reject references to scripts missing from the table. */
export function validateScriptReferences(project) {
  const known = new Set((project.scripts ?? []).map(script => script.id));
  for (const id of referencedScripts(project)) {
    if (!known.has(id)) throw new Error(`Missing script "${id}"`);
  }
}

/** True when Preview must run the project on the swf2js player. */
export function hasScripts(project) {
  return referencedScripts(project).size > 0;
}
