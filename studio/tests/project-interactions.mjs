import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwyBNIP+fwYGBgBG4AX7NBl3wQAAAABJRU5ErkJggg==';

export async function verifyProjects({ call, js, click, change, key, dialogs, game }) {
  const until = async (expression, message = expression, evaluate = js) => {
    for (let i = 0; i < 200; i++) {
      if (await evaluate(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail(`Timed out waiting for ${message}`);
  };
  const api = path => js(`fetch(${JSON.stringify(path)}).then(r => r.json())`);
  const state = () => js(`({
    dirty: document.querySelector('#save-project').dataset.dirty === 'true',
    title: document.title,
    label: document.querySelector('#project-state').textContent,
  })`);
  const reload = async () => {
    const before = await js('performance.timeOrigin');
    await call('Page.reload');
    for (let i = 0; i < 200; i++) {
      if (await js(`performance.timeOrigin !== ${before} && document.readyState === 'complete' && !!document.querySelector('#stage')?.dataset.tool`).catch(() => false)) break;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  };

  await js(`window.projectWrites = []; window.originalFetch = window.fetch;
    window.fetch = (url, init) => {
      if (init?.body && String(url).startsWith('/api/projects')) {
        projectWrites.push({ method: init.method, url: String(url), encoding: new Headers(init.headers).get('content-encoding') });
      }
      return originalFetch(url, init);
    }`);

  // Start from a clean example, then save it as a server project.
  await click('#browse-examples');
  await click('[data-example="01-space-mission.json"]');
  await until("document.querySelector('#project-state').textContent === 'Untitled project'");
  assert.equal((await state()).dirty, false);
  await click('#projects-button');
  assert.equal(await js("document.querySelector('#projects-dialog').open"), true);
  await change('project-name', 'Mission Control', 'input');
  await click('#project-save-as');
  await until("!document.querySelector('#projects-dialog').open", 'Save as to finish');
  let current = await state();
  assert.equal(current.dirty, false);
  assert.equal(current.title, 'Mission Control — Swoof Studio');
  assert.equal(current.label, 'Mission Control, saved');
  const list = await api('/api/projects');
  const id = list.projects.find(project => project.name === 'Mission Control').id;
  assert.equal((await api(`/api/projects/${id}`)).revision, 1);

  // Opening the next project directly from a running scripted Preview must expose its stage.
  const scripted = {
    stage: { width: 200, height: 150, frameRate: 12, background: '#cc3300' },
    scenes: [{ id: 'scene', name: 'Red stage', durationFrames: 1, elements: [],
      events: [{ trigger: 'frameEnter', frame: 1, actions: [{ type: 'script', script: 'stop' }] }] }],
    scripts: [{ id: 'stop', name: 'Stop', language: 'actionscript', swfVersion: 8, code: 'stop();' }],
  };
  const red = await js(`fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: ${JSON.stringify(JSON.stringify({ name: 'Scripted stage', project: scripted }))} }).then(r => r.json())`);
  const open = async projectId => {
    await click('#projects-button');
    await until(`!!document.querySelector('[data-open="${projectId}"]')`);
    await click(`[data-open="${projectId}"]`);
    await until("!document.querySelector('#projects-dialog').open");
  };
  const corner = () => js("Array.from(document.querySelector('#stage').getContext('2d').getImageData(0, 0, 1, 1).data)");
  const missionCorner = await corner();
  await open(red.id);
  assert.deepEqual(await corner(), [204, 51, 0, 255]);
  await click('#preview-button');
  await until("!!globalThis.__swoof?.root", 'the running scripted Preview', game);
  assert.equal(await js("document.querySelector('#swf-player').contentDocument"), null, 'Preview is isolated from the editor');
  await open(id);
  assert.equal(await js("document.querySelector('#swf-player').hidden"), true, 'the previous movie no longer covers the editor');
  assert.deepEqual(await corner(), missionCorner, 'the reopened project appears immediately');

  // Editing marks the project unsaved; Ctrl/Cmd+S saves only the changed scene.
  await change('scene-name', 'Launch Pad');
  await until("document.querySelector('#save-project').dataset.dirty === 'true'");
  assert.match((await state()).title, /^• Mission Control/);
  await key('s', 'KeyS', 83, 2);
  await until("document.querySelector('#save-project').dataset.dirty === 'false'", 'Ctrl+S to save');
  const saved = await api(`/api/projects/${id}`);
  assert.equal(saved.revision, 2);
  assert.equal(saved.project.scenes[0].name, 'Launch Pad');

  const writes = await js('window.projectWrites');
  for (const [method, url] of [['POST', '/api/projects'], ['PUT', `/api/projects/${id}`], ['POST', `/api/projects/${id}/journal`]]) {
    assert.ok(writes.some(item => item.url === url && item.method === method && item.encoding === 'gzip'), `${method} ${url} was compressed`);
  }
  await js('window.fetch = window.originalFetch');
  await open(red.id);
  await js('performance.clearResourceTimings()');
  await open(id);
  const transferred = await js(`performance.getEntriesByType('resource')
    .filter(entry => entry.name.includes('/api/projects/${id}/parts/') && entry.transferSize > 0)
    .map(entry => entry.name.split('/').pop())`);
  assert.deepEqual(transferred, [saved.parts.scenes[saved.project.scenes[0].id]], 'only the edited scene crossed the network');

  // Undoing back to the saved state clears the marker again.
  await change('scene-name', 'Temporary');
  await until("document.querySelector('#save-project').dataset.dirty === 'true'");
  await click('#undo');
  await until("document.querySelector('#save-project').dataset.dirty === 'false'", 'undo to the saved state');

  // Edits are journaled in the background and recoverable after the page closes.
  await change('scene-name', 'Recovered Pad');
  await until("document.querySelector('#save-project').dataset.dirty === 'true'");
  for (let i = 0; i < 200 && !(await api(`/api/projects/${id}`)).journal.length; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const pending = await api(`/api/projects/${id}`);
  assert.equal(pending.journal.length, 1);
  assert.equal(pending.journal[0].base, 2);
  const before = dialogs.length;
  await reload();
  assert.ok(dialogs.slice(before).some(dialog => dialog.type === 'beforeunload'), 'unload warning for unsaved changes');
  assert.equal((await state()).label, 'Untitled project');
  await click('#projects-button');
  await until(`!!document.querySelector('[data-open="${id}"]')`);
  await click(`[data-open="${id}"]`);
  await until("document.querySelector('#recovery-dialog').open", 'the recovery prompt');
  assert.match(await js("document.querySelector('#recovery-description').textContent"), /1 unsaved change/);
  await click('#recovery-accept');
  await until("document.querySelector('#scene-name').value === 'Recovered Pad'", 'recovered edits');
  current = await state();
  assert.equal(current.dirty, true);
  assert.equal(current.label, 'Mission Control, unsaved changes');
  await key('s', 'KeyS', 83, 4);
  await until("document.querySelector('#save-project').dataset.dirty === 'false'", 'Cmd+S to save');
  assert.equal((await api(`/api/projects/${id}`)).journal.length, 0);

  // Discarding recovery opens the last saved version.
  await change('scene-name', 'Discard me');
  await until("document.querySelector('#save-project').dataset.dirty === 'true'");
  for (let i = 0; i < 200 && !(await api(`/api/projects/${id}`)).journal.length; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await reload();
  await click('#projects-button');
  await until(`!!document.querySelector('[data-open="${id}"]')`);
  await click(`[data-open="${id}"]`);
  await until("document.querySelector('#recovery-dialog').open");
  await click('#recovery-discard');
  await until("document.querySelector('#scene-name').value === 'Recovered Pad'", 'the saved version');
  assert.equal((await state()).dirty, false);
  assert.equal((await api(`/api/projects/${id}`)).journal.length, 0);

  // A save from another tab makes this tab's save a conflict instead of an overwrite.
  const other = await api(`/api/projects/${id}`);
  const body = { name: other.name, stage: other.project.stage, assets: [],
    scenes: other.project.scenes.map(scene => ({ id: scene.id, data: { ...scene, name: scene.name + ' (other tab)' } })), symbols: [] };
  assert.equal(await js(`fetch('/api/projects/${id}', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': '"${other.revision}"' },
    body: ${JSON.stringify(JSON.stringify(body))} }).then(r => r.status)`), 200);
  await change('scene-name', 'Mine');
  await until("document.querySelector('#save-project').dataset.dirty === 'true'");
  await click('#save-project');
  await until("document.querySelector('#status-message').textContent.includes('saved elsewhere')", 'the conflict message');
  assert.equal((await api(`/api/projects/${id}`)).project.scenes[0].name, 'Recovered Pad (other tab)');

  // Reopen the other tab's version, then upload media by dropping files on the Library.
  await click('#projects-button');
  await until(`!!document.querySelector('[data-open="${id}"]')`);
  await click(`[data-open="${id}"]`);
  await until("document.querySelector('#scene-name').value === 'Recovered Pad (other tab)'");
  await js("document.querySelector('[role=tab]#tab-library')?.click()");
  await js(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(PNG)}), c => c.charCodeAt(0));
    window.uploadMeters = [];
    new MutationObserver(records => {
      for (const record of records) for (const row of record.addedNodes) {
        window.uploadMeters.push({ name: row.textContent, meter: row.querySelector('progress') });
      }
    }).observe(document.querySelector('#media-transfers'), { childList: true });
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'dot.png', { type: 'image/png' }));
    const panel = document.querySelector('#library-panel');
    panel.dispatchEvent(new DragEvent('dragover', { dataTransfer: transfer, bubbles: true, cancelable: true }));
    panel.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  })()`);
  await until("document.querySelector('#media-library').options[0]?.text === 'dot.png'", 'the dropped upload');
  assert.deepEqual(await js("window.uploadMeters.map(({name, meter}) => [name, meter.value, meter.max])"),
    [['dot.png', Buffer.from(PNG, 'base64').length, Buffer.from(PNG, 'base64').length]]);
  assert.equal(await js("document.querySelector('#media-transfers').childElementCount"), 0);
  const assets = (await api(`/api/projects/${id}`)).project.assets;
  assert.equal(assets, undefined, 'uploads are stored but not saved until Save');
  assert.match(await js("document.querySelector('#media-thumbnail').getAttribute('src')"), new RegExp(`^/api/projects/${id}/assets/[0-9a-f]{64}$`));
  await click('#media-place');
  await until("document.querySelector('#save-project').dataset.dirty === 'true'");
  await click('#save-project');
  await until("document.querySelector('#save-project').dataset.dirty === 'false'");
  const stored = (await api(`/api/projects/${id}`)).project;
  assert.equal(stored.assets.length, 1);
  assert.equal(stored.assets[0].type, 'image/png');
  assert.ok(stored.scenes[0].elements.some(element => element.type === 'bitmap' && element.assetId === stored.assets[0].id));

  // Export embeds server media so the JSON stays portable.
  await click('#export-project');
  await until("document.querySelector('#project-io-textarea').value.length > 0", 'the export to embed media');
  const exported = JSON.parse(await js("document.querySelector('#project-io-textarea').value"));
  await click('#project-io-close');
  assert.equal(exported.assets[0].data, `data:image/png;base64,${PNG}`);
  assert.equal(exported.assets[0].hash, undefined);

  // Importing that file creates a fresh unsaved project; Save as stores its embedded media.
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify(exported));
  await click('#project-io-submit');
  await until("document.querySelector('#project-state').textContent === 'Untitled project'");
  await click('#projects-button');
  await change('project-name', 'Mission Copy', 'input');
  await click('#project-save-as');
  await until("!document.querySelector('#projects-dialog').open");
  const copy = (await api('/api/projects')).projects.find(project => project.name === 'Mission Copy');
  const copied = await api(`/api/projects/${copy.id}`);
  assert.equal(copied.project.assets[0].hash, stored.assets[0].hash);
  assert.equal(await js("document.querySelector('#media-thumbnail').getAttribute('src') ?? ''").then(src => src.startsWith('data:') || src.startsWith('/api/')), true);

  // Delete from the Projects dialog.
  await click('#projects-button');
  await until(`!!document.querySelector('[data-remove="${copy.id}"]')`);
  await click(`[data-remove="${copy.id}"]`);
  await until(`!document.querySelector('[data-remove="${copy.id}"]')`);
  assert.equal((await api('/api/projects')).projects.some(project => project.id === copy.id), false);
  const oldCanvas = await js("document.querySelector('#stage').toDataURL()");
  const { root } = await call('DOM.getDocument');
  const { nodeId } = await call('DOM.querySelector', { nodeId: root.nodeId, selector: '#swf-file' });
  await call('DOM.setFileInputFiles', { nodeId, files: [fileURLToPath(new URL('../../demos/neon-grid.swf', import.meta.url))] });
  await until("document.querySelector('#swf-report-dialog').open", 'the SWF conversion report');
  const report = await js("document.querySelector('#swf-report-summary').textContent");
  assert.match(report, /neon-grid\.swf.*Converted.*125 objects/);
  assert.equal((await state()).label, 'neon-grid, saved');
  await js("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.notEqual(await js("document.querySelector('#stage').toDataURL()"), oldCanvas, 'the new movie draws before Preview');
  await click('#swf-report-close');
  await js("document.querySelector('#swf-report-open').click()");
  assert.equal(await js("document.querySelector('#swf-report-dialog').open"), true);
  assert.equal(await js("document.querySelector('#swf-report-summary').textContent"), report);
  await click('#swf-report-close');
}
