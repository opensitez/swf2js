import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function verifyHtmlExport({ call, js, click, change, profile }) {
  const folder = await mkdtemp(path.join(profile, 'html-'));
  await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });
  const project = {
    stage: { width: 400, height: 300, background: '#abcdef', frameRate: 12 },
    scenes: [{ id: 'main', durationFrames: 1,
      elements: [{ type: 'control', control: 'CheckBox', id: 'check', name: 'check', width: 100, height: 32, x: 100, y: 100 }],
      events: [{ trigger: 'frameEnter', frame: 1, actions: [{ type: 'script', script: 'init' }] },
        { trigger: 'click', source: 'check', actions: [{ type: 'script', script: 'clicked' }] }] }],
    scripts: [{ id: 'init', language: 'actionscript', swfVersion: 8, code: 'check.label = "Offline"; stop();' },
      { id: 'clicked', language: 'actionscript', swfVersion: 8, code: '_root.testValue = check.selected;' }],
  };
  const large = structuredClone(project);
  large.scripts.push({ id: 'imported', language: 'avm1', swfVersion: 8, bytecode: 'AA==', source: 'x'.repeat(1048577) });
  large.scenes[0].events[0].actions.push({ type: 'script', script: 'imported' });
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify(large));
  await click('#project-io-submit');
  await click('#export-project');
  assert.equal(await js("document.querySelector('#project-io-textarea').hidden"), true, 'Large JSON stays out of the editor text layout');
  assert.equal(await js("document.querySelector('#download-html').hidden"), false);
  await click('#download-project');
  let exported;
  for (let attempt = 0; attempt < 200 && !exported; attempt++) {
    try { exported = JSON.parse(await readFile(path.join(folder, 'swoof-project.json'), 'utf8')); }
    catch { await new Promise(resolve => setTimeout(resolve, 30)); }
  }
  assert.equal(exported?.scripts.find(script => script.id === 'imported')?.source.length, 1048577);
  await click('#project-io-close');
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify(project));
  await click('#project-io-submit');
  assert.equal(await js("document.querySelector('#project-io-dialog').open"), false, 'Imported the test project');
  await change('preview-network', 'prompt');
  await click('#export-project');
  assert.equal(await js("document.querySelector('#export-network').value"), 'prompt');
  await change('export-network', 'disallow');
  assert.equal(await js("document.querySelector('#preview-network').value"), 'prompt');
  assert.equal(await js("JSON.parse(document.querySelector('#project-io-textarea').value).scripts[0].id"), 'init');
  assert.equal(await js("document.querySelector('#download-html').hidden"), false);
  await click('#download-html');
  let filename;
  for (let attempt = 0; attempt < 200 && !filename; attempt++) {
    const entry = (await readdir(folder)).find(file => file.endsWith('.html'));
    if (entry && (await readFile(path.join(folder, entry), 'utf8')).endsWith('</html>\n')) filename = entry;
    if (!filename) await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.ok(filename, 'Downloaded the standalone HTML file');
  await call('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const navigation = await call('Page.navigate', { url: pathToFileURL(path.join(folder, filename)).href });
  assert.equal(navigation.errorText, undefined);
  const input = 'document.querySelector(\'[data-control="CheckBox"] input\')';
  let label;
  for (let attempt = 0; attempt < 200 && label !== 'Offline'; attempt++) {
    label = await js(`${input}?.getAttribute('aria-label')`).catch(() => null);
    if (label !== 'Offline') await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.equal(label, 'Offline', await js("JSON.stringify({ url: location.href, title: document.title, ready: document.readyState, scripts: document.scripts.length, movie: !!globalThis.__swoof })"));
  await js(`${input}.click()`);
  assert.equal(await js('globalThis.__swoof.root.testValue'), true, 'The control event runs ActionScript offline');
}
