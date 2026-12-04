// The script editor (studiospec/actionscript.md §4): every script is shown as ActionScript. An
// imported script is decompiled by the server; one whose bytecode has no ActionScript form is
// shown read-only as its JavaScript translation. Code is checked while it is typed, and a script
// with errors can still be kept: Preview and export then stop and name it.

import { scriptUseCount } from './scripts.js';

/** Edit one attachment. Imported bytecode stays intact until the author changes the code.
 * A shared script becomes a private copy for the attachment being edited.
 */
export async function editAttachedScript({ project, editScript, makeId }, drafts, id, name) {
  const existing = drafts.get(id) ?? project.scripts?.find(item => item.id === id);
  const base = existing ?? { name, language: 'actionscript', code: '', swfVersion: defaultScriptVersion(project) };
  const uses = existing && !drafts.has(id) ? scriptUseCount(project, id) : 0;
  const title = `${base.name ?? id} · ActionScript${uses > 1 ? ` (used in ${uses} places; changes apply here only)` : ''}`;
  const result = await editScript(base, title);
  if (!result) return null;
  const nextId = existing && uses <= 1 ? id : makeId('script');
  drafts.set(nextId, { id: nextId, ...(base.name && { name: base.name }), language: 'actionscript',
    swfVersion: base.swfVersion, code: result.code });
  return nextId;
}

/** Publish only edits still used by this dialog when the author saves. */
export function applyScriptDrafts(project, drafts, used) {
  const pending = new Map([...drafts].filter(([id]) => used.has(id)));
  if (!pending.size) return;
  const scripts = (project.scripts ?? []).map(script => {
    const replacement = pending.get(script.id);
    pending.delete(script.id);
    return replacement ?? script;
  });
  project.scripts = [...scripts, ...pending.values()];
}

/** The SWF version for a new script: that of the project's other scripts, or 8. */
export function defaultScriptVersion(project) {
  const versions = (project.scripts ?? []).map(script => script.swfVersion);
  return versions.length ? Math.max(...versions) : 8;
}

async function postJson(url, body) {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error?.message ?? `The server answered ${response.status}`);
  return answer;
}

/** ActionScript for a script: its code, or its decompiled bytecode (`{ code: null, reason }` when there is none). */
export async function scriptText(script) {
  if (script.language === 'actionscript') return { code: script.code };
  if (script.linkedPrefix) return { code: null, reason: 'the original action spans two SWF records' };
  return postJson('/api/script/decompile', { bytecode: script.bytecode, swfVersion: script.swfVersion });
}

export function createScriptEditor({ project }) {
  const dialog = document.querySelector('#script-editor');
  const form = dialog.querySelector('form');
  const code = dialog.querySelector('#script-code');
  const note = dialog.querySelector('#script-editor-note');
  const check = dialog.querySelector('#script-check');
  const done = dialog.querySelector('#script-done');
  const sourceFile = dialog.querySelector('#script-source-file');
  const openSource = dialog.querySelector('#script-open-source');
  let resolve = null, script = null, shown = '', checkTimer = 0, checkRequest = 0;

  function showCheck(error) {
    check.classList.toggle('has-error', !!error);
    code.setAttribute('aria-invalid', error ? 'true' : 'false');
    check.textContent = error
      ? `${error.line ? `Line ${error.line}, column ${error.column}: ` : ''}${error.message}`
      : 'No errors.';
  }
  async function runCheck() {
    const request = ++checkRequest;
    try {
      const { error } = await postJson('/api/script/check', {
        code: code.value, swfVersion: script.swfVersion, scenes: project.scenes.map(scene => scene.name),
      });
      if (request === checkRequest) showCheck(error);
    } catch (error) {
      if (request === checkRequest) check.textContent = `Could not check the script: ${error.message}`;
    }
  }
  code.addEventListener('input', () => {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(runCheck, 300);
  });
  openSource.onclick = () => sourceFile.click();
  sourceFile.onchange = async () => {
    const file = sourceFile.files[0], current = script;
    if (!file) return;
    sourceFile.value = '';
    try {
      const text = await file.text();
      if (!dialog.open || current !== script || code.readOnly) return;
      code.value = text;
      code.focus();
      code.setSelectionRange(0, 0);
      await runCheck();
    } catch (error) { if (dialog.open && current === script) note.textContent = error.message; }
  };
  code.addEventListener('keydown', event => {
    // Tab indents inside the editor; Escape still closes the dialog.
    if (event.key !== 'Tab' || event.shiftKey || code.readOnly) return;
    event.preventDefault();
    code.setRangeText('  ', code.selectionStart, code.selectionEnd, 'end');
    code.dispatchEvent(new Event('input'));
  });
  function finish(result) {
    clearTimeout(checkTimer);
    checkRequest++;
    if (dialog.open) dialog.close();
    const settle = resolve;
    resolve = null;
    settle?.(result);
  }
  dialog.querySelector('#script-cancel').onclick = () => finish(null);
  dialog.addEventListener('cancel', () => finish(null));
  form.onsubmit = event => {
    event.preventDefault();
    // Unchanged text keeps the script as it is (an imported script keeps its bytecode).
    finish(code.readOnly || code.value === shown ? null : { code: code.value });
  };

  /**
   * Edit `current` (a script, or a pending `{ language: 'actionscript', code }` draft of it).
   * Resolves to `{ code }` when the text changed, else null.
   */
  return async function editScript(current, title, location) {
    if (resolve) finish(null);
    script = current;
    dialog.querySelector('h2').textContent = title;
    code.value = '';
    code.readOnly = true;
    note.textContent = 'Loading the script…';
    check.textContent = '';
    check.classList.remove('has-error');
    done.disabled = true;
    openSource.disabled = true;
    const result = new Promise(next => { resolve = next; });
    dialog.showModal();
    let text;
    try {
      text = await scriptText(current);
    } catch (error) {
      text = { code: null, reason: error.message };
    }
    if (!dialog.open || script !== current) return result;
    if (text.code === null) {
      // No ActionScript form: show what runs, read-only.
      code.value = current.source ?? '';
      note.textContent = `This script can't be shown as ActionScript (${text.reason}). It keeps running as imported. Its JavaScript translation is shown below.`;
      shown = code.value;
      return result;
    }
    code.value = text.code;
    shown = text.code;
    code.readOnly = false;
    done.disabled = false;
    openSource.disabled = false;
    note.textContent = current.language === 'avm1'
      ? `ActionScript ${current.swfVersion >= 6 ? '2' : '1'} for SWF ${current.swfVersion}. The imported bytecode is kept until you change the text.`
      : `ActionScript for SWF ${current.swfVersion}. It is compiled when you preview or export.`;
    code.focus();
    const lines = code.value.split('\n');
    const row = Math.min(lines.length - 1, Math.max(0, (location?.line ?? 1) - 1));
    const column = Math.min(lines[row].length, Math.max(0, (location?.column ?? 1) - 1));
    const offset = lines.slice(0, row).reduce((sum, line) => sum + line.length + 1, column);
    code.setSelectionRange(offset, offset);
    code.scrollTop = Math.max(0, row - 2) * (parseFloat(getComputedStyle(code).lineHeight) || 18);
    runCheck();
    return result;
  };
}
