import assert from 'node:assert/strict';

export async function verifyTheme({ call, js, change, exportProject }) {
  const paint = () => js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const background = selector => js(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backgroundColor`);
  const scheme = () => js('getComputedStyle(document.documentElement).colorScheme');
  const system = async value => {
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    await paint();
  };
  await system('dark');
  assert.equal(await js("document.querySelector('#editor-theme').value"), 'system');
  assert.equal(await scheme(), 'dark');
  const project = await exportProject();
  await js("window.stageBeforeTheme = document.querySelector('#stage').toDataURL()");
  const surfaces = ['.topbar', '.tool-rail', '.stage-viewport', '.side-dock', '.timeline-panel',
    '#stage-width', '#project-io-dialog', '#event-editor'];
  const colors = await Promise.all(surfaces.map(background));
  await system('light');
  assert.equal(await scheme(), 'light');
  for (const [index, selector] of surfaces.entries()) {
    assert.notEqual(await background(selector), colors[index], selector + ' follows the active theme');
  }
  await change('editor-theme', 'dark');
  await system('dark');
  await system('light');
  assert.equal(await scheme(), 'dark', 'An explicit theme takes priority over the system');
  assert.deepEqual(await exportProject(), project);
  assert.equal(await js("document.querySelector('#stage').toDataURL() === window.stageBeforeTheme"), true);
  await change('editor-theme', 'light');
  await system('dark');
  const before = await js('performance.timeOrigin');
  await call('Page.reload');
  for (let i = 0; i < 100; i++) {
    if (await js(`performance.timeOrigin !== ${before} && document.readyState === 'complete'`)) break;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.notEqual(await js('performance.timeOrigin'), before);
  assert.equal(await scheme(), 'light');
  assert.equal(await js("document.querySelector('#editor-theme').value"), 'light');
  await change('editor-theme', 'system');
  assert.equal(await scheme(), 'dark');
  for (const width of [320, 390, 600, 1280]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
    await paint();
    assert.equal(await js(`(() => {
      const control = document.querySelector('#editor-theme'), r = control.getBoundingClientRect();
      return document.documentElement.scrollWidth <= innerWidth && r.width >= 24 &&
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === control &&
        document.querySelector('#preview-button').getBoundingClientRect().right <= innerWidth;
    })()`), true, 'Theme and preview controls fit at ' + width + 'px');
  }
}
