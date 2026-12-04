import { tokenize } from '../../swf2js/compiler/as2-parser.js';
import { referencedScripts } from './scripts.js';

const cache = new WeakMap();

function scriptNames(script) {
  const contents = script.code ?? script.bytecode;
  const previous = cache.get(script);
  if (previous?.contents === contents) return previous.names;
  const names = new Set();
  function record(text) {
    if (script.swfVersion <= 6) text = text.toLowerCase();
    names.add(text);
    for (const part of text.split(/[./:]/)) if (part) names.add(part);
  }
  if (script.language === 'actionscript') {
    try {
      for (const token of tokenize(contents)) if (token.type === 'name' || token.type === 'string') record(token.value);
    } catch {
      // An incomplete edit can still contain valid references before the syntax error.
      for (const word of contents.match(/[\p{L}\p{N}_$]+/gu) ?? []) record(word);
    }
  } else if (script.language === 'avm1') {
    const decoder = new TextDecoder(script.swfVersion >= 6 ? 'utf-8' : 'windows-1252');
    const scan = encoded => {
      const bytes = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
      let i = 0;
      while (i < bytes.length) {
        const op = bytes[i++];
        if (op < 0x80) continue;
        const length = bytes[i] | bytes[i + 1] << 8;
        i += 2;
        const end = Math.min(i + length, bytes.length);
        const string = () => {
          const start = i;
          while (i < end && bytes[i] !== 0) i++;
          record(decoder.decode(bytes.subarray(start, i)));
          i++;
        };
        if (op === 0x88) {
          const count = bytes[i] | bytes[i + 1] << 8;
          i += 2;
          for (let n = 0; n < count && i < end; n++) string();
        } else if (op === 0x96) {
          while (i < end) {
            const kind = bytes[i++];
            if (kind === 0) string();
            else i += [0, 4, 0, 0, 1, 1, 8, 4, 1, 2][kind] ?? end - i;
          }
        }
        // DefineFunction, With, and Try bodies follow their headers as action lists.
        i = end;
      }
    };
    if (script.linkedPrefix) scan(script.linkedPrefix);
    scan(script.bytecode);
  }
  cache.set(script, { contents, names });
  return names;
}

/** Match authored identifiers and literal Flash target paths against remaining script attachments. */
export function scriptReferenceWarnings(project, elements) {
  const names = [...new Set(elements.map(element => element.name).filter(Boolean))];
  const used = referencedScripts(project);
  const warnings = [];
  for (const script of project.scripts ?? []) {
    if (!used.has(script.id) || !['actionscript', 'avm1'].includes(script.language)) continue;
    const references = scriptNames(script);
    const matches = names.filter(name => references.has(script.swfVersion <= 6 ? name.toLowerCase() : name));
    if (matches.length) warnings.push(`${script.name || script.id} refers to ${matches.join(', ')}`);
  }
  return warnings;
}
