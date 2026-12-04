// Imported HTML fields carry the original markup beside the plain base text.
// New keyframes can override it by storing their own text or markup.
export function fieldText(element, pose) {
  return element.field?.html && element.field.htmlText !== undefined && pose.text === element.text
    ? element.field.htmlText : pose.text;
}

export function materializeHtmlText(element) {
  const field = element.field;
  if (!field?.html || field.htmlText === undefined) return;
  for (const key of element.keyframes) if (key.text === element.text) key.text = field.htmlText;
  element.text = field.htmlText;
  delete field.htmlText;
}

export function isEditableText(element) {
  return element.type === 'text' && (element.field?.editable ?? !!element.inputText);
}

// Canvas and native text inputs can use the same embedded subset as the published SWF.
// Remove a project's faces when it closes so another movie can use a different subset
// with the same Flash family name. HTML face spans use that original family name.
let activeScripts;
const faces = new Map();
export function syncEmbeddedFonts(scripts, repaint) {
  if (scripts === activeScripts || typeof FontFace !== 'function' || !document.fonts) return;
  activeScripts = scripts;
  const next = new Set();
  const loading = [];
  for (const script of scripts ?? []) for (const font of script.fontFaces ?? []) {
    const key = `${script.id}/${font.id}`;
    next.add(key);
    if (faces.get(key)?.data === font.data) continue;
    for (const old of faces.get(key)?.registered ?? []) document.fonts.delete(old);
    const entry = { data: font.data, alias: 'StudioFont' + script.id.replace(/\W/g, '_') + '_' + font.id, registered: [] };
    faces.set(key, entry);
    try {
      const bytes = Uint8Array.from(atob(font.data), c => c.charCodeAt(0));
      for (const family of [entry.alias, font.family]) {
        const face = new FontFace(JSON.stringify(family), bytes, { weight: font.bold ? 'bold' : 'normal', style: font.italic ? 'italic' : 'normal' });
        document.fonts.add(face);
        entry.registered.push(face);
        loading.push(face.load());
      }
    } catch { /* An unsupported font uses the field's fallback family. */ }
  }
  for (const [key, entry] of faces) if (!next.has(key)) {
    for (const face of entry.registered) document.fonts.delete(face);
    faces.delete(key);
  }
  if (loading.length) Promise.allSettled(loading).then(() => { if (activeScripts === scripts) repaint(); });
}

export function editorFieldFont(element, pose) {
  const field = element.field;
  const entry = field?.useOutlines && field.fontFamily === pose.fontFamily && faces.get(`${field.fontLibrary}/${field.fontId}`);
  return entry?.registered?.[0]?.status === 'loaded' ? entry.alias : pose.fontFamily;
}
