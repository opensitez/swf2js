// Projects dialog, journal recovery, Save/Save as, SWF open/import, and the conversion report.
import { applyPatch } from './json-patch.js';
import { nextPaint, startBusy } from './busy.js';
import { parseProjectJson, serializeProject } from './project-io.js';

const el = id => document.getElementById(id);

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Normalize a document through the editor schema, then serialize it the way the editor does. */
export function editorForm(document) {
  return JSON.parse(serializeProject(parseProjectJson(JSON.stringify(document)), 0));
}

export function createProjectsUi({ session, app }) {
  const dialog = el('projects-dialog'), list = el('project-list'), nameInput = el('project-name');
  const error = el('projects-error'), notice = el('projects-notice');
  const recovery = el('recovery-dialog'), reportDialog = el('swf-report-dialog');
  let reports = [];
  let busy = false;

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  let stopIndicator = null;
  function setBusy(value, message = '') {
    busy = value;
    stopIndicator?.();
    stopIndicator = value ? startBusy(message || 'Working…') : null;
    notice.textContent = message;
    for (const control of dialog.querySelectorAll('button:not(#projects-close), input')) control.disabled = value;
  }

  async function refresh() {
    try {
      const projects = await session.list();
      list.replaceChildren(...projects.map(project => {
        const item = document.createElement('li');
        if (project.id === session.id) item.setAttribute('aria-current', 'true');
        const entry = document.createElement('div');
        entry.className = 'project-entry';
        const title = document.createElement('strong');
        title.textContent = project.name;
        const meta = document.createElement('span');
        meta.textContent = `Saved ${formatDate(project.modified)} · revision ${project.revision}`;
        entry.append(title, meta);
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'tool-button';
        open.textContent = 'Open';
        open.setAttribute('aria-label', `Open ${project.name}`);
        open.dataset.open = project.id;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'tool-button';
        remove.textContent = 'Delete';
        remove.setAttribute('aria-label', `Delete ${project.name}`);
        remove.dataset.remove = project.id;
        remove.dataset.name = project.name;
        item.append(entry, open, remove);
        return item;
      }));
      el('projects-empty').hidden = projects.length > 0;
    } catch (failure) {
      showError(failure.message);
    }
  }

  function show() {
    app.beforeDialog();
    showError('');
    notice.textContent = '';
    nameInput.value = session.served ? `${session.name} copy` : '';
    el('projects-save').hidden = !session.served;
    dialog.showModal();
    (session.served ? dialog.querySelector('[data-open]') ?? nameInput : nameInput).focus();
    refresh().then(() => { if (!session.served && dialog.open && document.activeElement === document.body) nameInput.focus(); });
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  function askRecovery(response) {
    const entries = response.journal;
    el('recovery-description').textContent =
      `${response.name} has ${entries.length} unsaved change${entries.length === 1 ? '' : 's'} from ` +
      `${formatDate(entries.at(-1).time)}. Recover them to continue where you left off, or discard them to open the last saved version.`;
    recovery.showModal();
    el('recovery-accept').focus();
    return new Promise(resolve => {
      const finish = choice => {
        el('recovery-accept').onclick = el('recovery-discard').onclick = recovery.oncancel = null;
        recovery.close();
        resolve(choice);
      };
      el('recovery-accept').onclick = () => finish(true);
      el('recovery-discard').onclick = () => finish(false);
      recovery.oncancel = event => { event.preventDefault(); };
    });
  }

  async function openProject(projectId, { skipConfirm = false } = {}) {
    if (!skipConfirm && !app.confirmDiscard()) return false;
    const stopLoading = startBusy('Loading the project…');
    let response;
    try {
      response = await session.fetch(projectId);
    } finally {
      stopLoading();
    }
    let current = response.project;
    let journal = response.journal ?? [];
    if (journal.length) {
      close();
      if (await askRecovery(response)) {
        try {
          current = journal.reduce((document, entry) => applyPatch(document, entry.ops), response.project);
          parseProjectJson(JSON.stringify(current));
        } catch (failure) {
          app.report(`The unsaved changes could not be recovered: ${failure.message}`, true);
          current = response.project;
          journal = [];
          await session.discardJournal(projectId);
        }
      } else {
        current = response.project;
        journal = [];
        await session.discardJournal(projectId);
      }
    }
    const restore = session.useMediaFrom(projectId);
    const stop = startBusy(`Opening ${response.name ?? 'project'}…`);
    try {
      // Let the indicator paint before building the editor for a large project.
      await nextPaint();
      await app.applyDocument(parseProjectJson(JSON.stringify(current)), { name: response.name });
    } catch (failure) {
      restore();
      throw failure;
    } finally {
      stop();
    }
    session.opened(response, { baseline: editorForm(response.project), current: app.getDocument(), journal });
    reports = response.reports ?? [];
    renderReportButton();
    if (current !== response.project) session.check();
    return true;
  }

  async function save() {
    if (!session.served) {
      show();
      return;
    }
    try {
      app.report('Saving…');
      const saved = await session.save();
      if (saved) app.report(`Saved ${saved.name}`);
    } catch (failure) {
      app.report(failure.status === 409
        ? 'This project was saved elsewhere. Use Projects → Save as to keep your version'
        : `Could not save: ${failure.message}`, true);
    }
  }

  function renderReportButton() {
    const button = el('swf-report-open');
    button.hidden = !reports.length;
  }

  function showReport(report) {
    app.beforeDialog();
    const body = el('swf-report-body');
    const total = report.entries.reduce((sum, entry) => sum + entry.count, 0);
    el('swf-report-summary').textContent = total
      ? `${report.source}: ${report.summary} ${total} item${total === 1 ? '' : 's'} were approximated or not converted.`
      : `${report.source}: ${report.summary} Everything was converted.`;
    const sections = [];
    for (const [severity, heading] of [['dropped', 'Not converted'], ['approximated', 'Approximated']]) {
      const entries = report.entries.filter(entry => entry.severity === severity);
      if (!entries.length) continue;
      const section = document.createElement('section');
      const title = document.createElement('h3');
      title.textContent = heading;
      const items = document.createElement('ul');
      for (const entry of entries) {
        const item = document.createElement('li');
        item.append(`${entry.feature} (${entry.count})`);
        if (entry.where?.length) {
          const where = document.createElement('div');
          where.className = 'report-where';
          where.textContent = entry.where.join('; ') + (entry.count > entry.where.length ? '; …' : '');
          item.append(where);
        }
        items.append(item);
      }
      section.append(title, items);
      sections.push(section);
    }
    body.replaceChildren(...sections);
    reportDialog.showModal();
    el('swf-report-close').focus();
  }

  dialog.addEventListener('click', async event => {
    if (event.target === dialog) return close();
    const open = event.target.closest('[data-open]');
    const remove = event.target.closest('[data-remove]');
    if (busy || (!open && !remove)) return;
    showError('');
    if (open) {
      setBusy(true, 'Opening…');
      try {
        if (await openProject(open.dataset.open)) close();
      } catch (failure) {
        if (!dialog.open) app.report(failure.message, true);
        showError(failure.message);
      } finally { setBusy(false); }
    } else if (window.confirm(`Delete ${remove.dataset.name}? This cannot be undone.`)) {
      setBusy(true, 'Deleting…');
      try {
        await session.remove(remove.dataset.remove);
        await refresh();
        notice.textContent = `Deleted ${remove.dataset.name}`;
      } catch (failure) { showError(failure.message); }
      finally { setBusy(false, notice.textContent); }
    }
  });

  el('projects-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const name = nameInput.value.trim();
    if (!name) {
      showError('Give the project a name');
      nameInput.focus();
      return;
    }
    setBusy(true, 'Saving…');
    try {
      const created = await session.saveAs(name);
      close();
      app.report(`Saved as ${created.name}`);
    } catch (failure) {
      showError(failure.message);
    } finally { setBusy(false); }
  });

  el('swf-file').addEventListener('change', async () => {
    const file = el('swf-file').files[0];
    el('swf-file').value = '';
    if (!file || busy || !app.confirmDiscard()) return;
    showError('');
    setBusy(true, `Converting ${file.name}…`);
    try {
      const created = await session.openSwf(file);
      await openProject(created.id, { skipConfirm: true });
      close();
      app.report(`Opened ${file.name}`);
      showReport(created.report);
    } catch (failure) {
      showError(failure.message);
    } finally { setBusy(false); }
  });

  el('swf-import').addEventListener('click', () => {
    if (!session.served) return app.report('Save the project before importing a SWF library into it', true);
    el('swf-library-file').click();
  });
  el('swf-library-file').addEventListener('change', async () => {
    const file = el('swf-library-file').files[0];
    el('swf-library-file').value = '';
    if (!file) return;
    app.report(`Converting ${file.name}…`);
    const stop = startBusy(`Converting ${file.name}…`);
    try {
      const imported = await session.importSwf(file);
      await app.mergeLibrary(imported);
      reports.push(imported.report);
      renderReportButton();
      app.report(`Imported ${imported.symbols.length} symbol${imported.symbols.length === 1 ? '' : 's'} from ${file.name}`);
      showReport(imported.report);
    } catch (failure) {
      app.report(`Could not import ${file.name}: ${failure.message}`, true);
    } finally {
      stop();
    }
  });
  el('swf-report-open').addEventListener('click', () => reports.length && showReport(reports.at(-1)));
  el('swf-report-close').addEventListener('click', () => reportDialog.close());
  reportDialog.addEventListener('click', event => { if (event.target === reportDialog) reportDialog.close(); });
  el('projects-close').addEventListener('click', close);
  el('projects-save').addEventListener('click', () => { close(); save(); });
  el('projects-button').addEventListener('click', show);
  el('save-project').addEventListener('click', save);

  return {
    show,
    save,
    openProject,
    resetReports() {
      reports = [];
      renderReportButton();
    },
    showReport,
  };
}
