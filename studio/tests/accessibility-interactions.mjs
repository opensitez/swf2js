import assert from 'node:assert/strict';

export async function verifyAccessibility({ call, js, key, click, change, scrub, exportProject }) {
  const focus = selector => js(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  const focused = selector => js(`document.activeElement.matches(${JSON.stringify(selector)})`);
  const tab = () => key('Tab', 'Tab', 9);
  const enter = () => key('Enter', 'Enter', 13, 0, '\r');
  const escape = () => key('Escape', 'Escape', 27);
  const tree = async () => (await call('Accessibility.getFullAXTree')).nodes.filter(node => !node.ignored);
  const property = (node, name) => node.properties?.find(prop => prop.name === name)?.value.value;
  async function checkNames() {
    const roles = new Set(['button', 'tab', 'textbox', 'spinbutton', 'slider', 'combobox', 'checkbox',
      'DisclosureTriangle', 'ColorWell', 'dialog', 'toolbar', 'separator']);
    const unnamed = (await tree()).filter(node => roles.has(node.role.value) && !node.name?.value?.trim());
    const details = [];
    for (const node of unnamed) {
      const { node: dom } = await call('DOM.describeNode', { backendNodeId: node.backendDOMNodeId });
      details.push([node.role.value, dom.nodeName, dom.attributes]);
    }
    assert.deepEqual(details, [], 'Exposed editor controls need accessible names');
  }
  async function size(width, height) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  }
  await size(1280, 800);
  await call('Accessibility.enable');
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify({ stage: { width: 800, height: 450, frameRate: 24 },
    scenes: [{ id: 'scene', elements: [{ id: 'box', type: 'rectangle', x: 90 }] }] }));
  await click('#project-io-submit');
  await focus('#preview-button');
  await tab();
  assert.ok(await focused('.toolbar [tabindex="0"]'));
  await key('Home', 'Home', 36);
  assert.ok(await focused('[data-tool=select]'));
  await key('ArrowDown', 'ArrowDown', 40);
  assert.ok(await focused('[data-tool=scale]'));
  await enter();
  assert.equal(await js("document.querySelector('#stage').dataset.tool"), 'scale');
  await key('End', 'End', 35);
  await enter();
  await tab();
  assert.ok(await focused('.shape-tools [data-tool=rectangle]'));
  await enter();
  assert.ok(await focused('.shape-tools summary'));
  assert.equal(await js("document.querySelector('.shape-tools').open"), false);
  assert.equal(await js("document.querySelector('#stage').dataset.tool"), 'rectangle');
  await tab();
  assert.ok(await focused('#scene-switcher summary'));
  await enter();
  await focus('.scene-entry');
  await enter();
  assert.ok(await focused('#scene-switcher summary'));

  await focus('#stage');
  for (const [letter, tool] of Object.entries({ s: 'scale', r: 'rotate', m: 'rectangle', o: 'ellipse',
    g: 'polygon', l: 'line', p: 'pen', t: 'text', v: 'select' })) {
    const upper = letter.toUpperCase();
    await key(letter, 'Key' + upper, upper.charCodeAt(0));
    assert.equal(await js("document.querySelector('#stage').dataset.tool"), tool);
    assert.equal(await js(`document.querySelector('[aria-keyshortcuts="${upper}"]').getAttribute('aria-pressed')`), 'true');
  }

  await focus('.layer-select-btn');
  await key('F2', 'F2', 113);
  assert.ok(await focused('.layer-rename-input'));
  await key('p', 'KeyP', 80, 0, 'p');
  assert.equal(await js("document.querySelector('#stage').dataset.tool"), 'select');
  await enter();
  assert.ok(await focused('.layer-select-btn'));
  assert.equal(await js('document.activeElement.textContent'), 'p');
  await focus('.layer-lock');
  await enter();
  assert.ok(await focused('.layer-unlock'));
  await enter();

  await click('#tab-objects');
  await focus('.element-entry');
  await enter();
  assert.ok(await focused('.element-entry[aria-pressed=true]'));
  await click('#tab-properties');
  await checkNames();
  await scrub(5);
  const original = await exportProject();
  await js("const x = document.querySelector('[data-property=x]'); x.focus(); x.value = ''; x.dispatchEvent(new Event('change', { bubbles: true }));");
  assert.equal(await js("document.querySelector('[data-property=x]').valueAsNumber"), 90);
  const alert = (await tree()).find(node => node.role.value === 'alert' && property(node, 'live') === 'assertive');
  assert.ok(alert);
  const nodes = await tree();
  assert.ok(nodes.some(node => node.parentId === alert.nodeId && /finite number/.test(node.name?.value)));
  assert.deepEqual(await exportProject(), original);
  await focus('#stage');
  await key('o', 'KeyO', 79);
  const announced = await tree();
  const status = announced.find(node => node.role.value === 'status' && property(node, 'live') === 'polite' &&
    announced.some(child => child.parentId === node.nodeId && child.name?.value.includes('ellipse')));
  assert.ok(status);
  await focus('#frame-edit');
  await change('frame-edit', 'events');
  await focus('#event-add');
  await enter();
  assert.ok(await focused('#event-actions select'));
  await checkNames();
  await focus('#event-actions button[aria-label="Remove action"]');
  await enter();
  assert.ok(await focused('#event-add'));
  await escape();
  assert.ok(await focused('#frame-edit'));
  await click('#preview-button');
  await focus('#tab-properties');
  await escape();
  assert.equal(await js("document.querySelector('#preview-button').getAttribute('aria-pressed')"), 'false');

  for (const [width, height] of [[320, 568], [640, 360]]) {
    await size(width, height);
    assert.ok(await js('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight'));
    await focus('#toggle-dock');
    await enter();
    assert.ok(await focused('[role=tab][aria-selected=true]'));
    await key('End', 'End', 35);
    assert.ok(await focused('#tab-library'));
    await checkNames();
    await tab();
    assert.ok(await focused('#library-panel *'));
    assert.ok(await js('(() => { const r = document.activeElement.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; })()'));
    await escape();
    assert.ok(await focused('#toggle-dock'));
    await focus('#import-project');
    await enter();
    await checkNames();
    await tab();
    assert.ok(await focused('#project-io-dialog *'));
    await escape();
    assert.ok(await focused('#import-project'));
  }
  await size(1280, 800);
}
