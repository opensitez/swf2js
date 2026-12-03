// The script editor (studiospec/actionscript.md §4): every script is shown as ActionScript. An
// imported script is decompiled by the server; one whose bytecode has no ActionScript form is
// shown read-only as its JavaScript translation. Code is checked while it is typed, and a script
// with errors can still be kept: Preview and export then stop and name it.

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
  return postJson('/api/script/decompile', { bytecode: script.bytecode, swfVersion: script.swfVersion });
}

export function createScriptEditor({ project }) {
  const dialog = document.querySelector('#script-editor');
  const form = dialog.querySelector('form');
  const code = dialog.querySelector('#script-code');
  const note = dialog.querySelector('#script-editor-note');
  const check = dialog.querySelector('#script-check');
  const done = dialog.querySelector('#script-done');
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
  return async function editScript(current, title) {
    if (resolve) finish(null);
    script = current;
    dialog.querySelector('h2').textContent = title;
    code.value = '';
    code.readOnly = true;
    note.textContent = 'Loading the script…';
    check.textContent = '';
    check.classList.remove('has-error');
    done.disabled = true;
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
    note.textContent = current.language === 'avm1'
      ? `ActionScript ${current.swfVersion >= 6 ? '2' : '1'} for SWF ${current.swfVersion}. The imported bytecode is kept until you change the text.`
      : `ActionScript for SWF ${current.swfVersion}. It is compiled when you preview or export.`;
    code.focus();
    code.setSelectionRange(0, 0);
    code.scrollTop = 0;
    runCheck();
    return result;
  };
}
