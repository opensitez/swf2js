import assert from 'node:assert/strict';

export async function verifyTriggers({ call, click, change, key, drag, js, exportProject }) {
  const fieldId = 'display';
  const insert = (id, x, trigger, extra = {}) => ({ type: 'rectangle', id, name: id, x, y: 190, width: 65, height: 50,
    buttonAction: { type: 'editInput', target: fieldId, operation: 'insert', value: id, trigger, ...extra } });
  const scene = { elements: [
    { type: 'text', id: fieldId, inputText: true, text: '', x: 200, y: 65, width: 320, height: 50 },
    insert('A', 50, 'click'), insert('B', 140, 'keyUp', { key: 'Q' }), insert('T', 235, 'touchTap'),
    insert('S', 325, 'swipe', { direction: 'right' }), insert('C', 420, 'click'),
  ] };
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify({ stage: { width: 480, height: 320, frameRate: 24 }, scenes: [scene] }));
  await click('#project-io-submit');
  await click('.timeline-lane[data-element-id=A] .timeline-lane-label');
  await change('button-trigger', 'keyDown');
  await change('button-key', 'Q');
  const authored = await exportProject();
  const binding = authored.scenes[0].elements.find(el => el.id === 'A').buttonAction;
  assert.deepEqual(binding, { trigger: 'keyDown', key: 'Q', type: 'editInput', target: fieldId, operation: 'insert', value: 'A' });
  await click('#preview-button');
  const value = () => js("document.querySelector('#preview-surface textarea').value");
  const focus = selector => js(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  const dispatch = type => call('Input.dispatchKeyEvent', { type, key: 'q', code: 'KeyQ', windowsVirtualKeyCode: 81 });
  assert.ok(await js("document.activeElement.id === 'stage'"));
  await key('Tab', 'Tab', 9);
  assert.ok(await js("document.activeElement.matches('#preview-surface textarea')"));
  await key('Tab', 'Tab', 9);
  assert.ok(await js("document.activeElement.matches('[data-preview-button=A]')"));
  await focus('#stage');
  await dispatch('keyDown');
  assert.equal(await value(), '');
  await dispatch('keyUp');
  assert.equal(await value(), 'B', 'Uppermost matching action fires on key release');
  await focus('[data-preview-button=A]');
  await dispatch('keyDown');
  assert.equal(await value(), 'BA', 'Focused instance wins when keys match');
  await dispatch('keyUp');
  await focus('#stage');
  await dispatch('keyDown');
  await focus('#preview-surface textarea');
  await dispatch('keyUp');
  await key('q', 'KeyQ', 81, 0, 'q');
  assert.equal(await value(), 'BAq', 'Typing in a field keeps authored shortcuts out');
  await focus('[data-preview-button=C]');
  await key('Enter', 'Enter', 13, 0, '\r');
  assert.equal(await value(), 'BAqC');
  await drag(235, 190);
  assert.equal(await value(), 'BAqC', 'Touch-only action ignores the mouse');

  const coords = await js("(() => { const s = document.querySelector('#stage'); return { rect: s.getBoundingClientRect().toJSON(), width: s.width, height: s.height }; })()");
  const touch = (id, x, y = 190) => ({ id, x: coords.rect.left + x * coords.rect.width / coords.width,
    y: coords.rect.top + y * coords.rect.height / coords.height });
  const send = (type, touchPoints) => call('Input.dispatchTouchEvent', { type, touchPoints });
  await send('touchStart', [touch(1, 235)]);
  await send('touchEnd', []);
  assert.equal(await value(), 'BAqCT');
  await send('touchStart', [touch(1, 325)]);
  await send('touchMove', [touch(1, 240)]);
  await send('touchEnd', []);
  assert.equal(await value(), 'BAqCT');
  await send('touchStart', [touch(1, 325)]);
  await send('touchMove', [touch(1, 410)]);
  await send('touchEnd', []);
  assert.equal(await value(), 'BAqCTS');
  await send('touchStart', [touch(1, 235)]);
  await send('touchCancel', []);
  assert.equal(await value(), 'BAqCTS');
  await send('touchStart', [touch(1, 235), touch(2, 420)]);
  await send('touchEnd', []);
  assert.equal((await value()).length, 'BAqCTS'.length + 2);
  assert.equal((await value()).slice(-2).split('').sort().join(''), 'CT');
  await click('#preview-button');
  assert.deepEqual(await exportProject(), authored);

  // Two instances share a definition and binding, but have independent fields.
  const symbol = { id: 'widget', width: 480, height: 320, elements: [scene.elements[0], {
    ...scene.elements[1], buttonAction: { ...binding },
  }] };
  const instance = (id, x) => ({ id, type: 'symbol', symbolId: 'widget', x, y: 160, width: 240, height: 160 });
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify({ stage: authored.stage, symbols: [symbol],
    scenes: [{ elements: [instance('one', 120), instance('two', 360)] }] }));
  await click('#project-io-submit');
  await click('#preview-button');
  await key('q', 'KeyQ', 81);
  const values = () => js("Array.from(document.querySelectorAll('#preview-surface textarea'), el => el.value)");
  assert.deepEqual(await values(), ['', 'A']);
  await focus('[data-preview-button]');
  await key('q', 'KeyQ', 81);
  assert.deepEqual(await values(), ['A', 'A']);
  await click('#preview-button');
}
