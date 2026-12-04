// Controls are MovieClip instances in scripted Preview. Exercise both ActionScript-facing
// properties/listeners and the native widget, including the first frame before it is painted.
import assert from 'node:assert/strict';
import { convertSwf } from '../server/swf-import.js';
import { exportProjectSwf } from '../server/swf-export.js';
import { CONTROL_KINDS, controlDefinitions } from '../../swooflib/control-definitions.js';

export async function verifyScriptedControls({ js, click, change, key, game }) {
  const stage = { width: 800, height: 600, frameRate: 12, background: '#ffffff' };
  const elements = CONTROL_KINDS.map((control, index) => {
    const { width, height } = controlDefinitions[control];
    const name = control[0].toLowerCase() + control.slice(1);
    return { type: 'control', control, id: name, name, width, height, x: 80 + index % 5 * 160, y: 50 + Math.floor(index / 5) * 110,
      ...(control === 'CheckBox' && { variable: 'checked' }),
      ...(control === 'RadioButton' && { parameters: { data: 'first', selected: true } }) };
  });
  elements.push({ ...elements.find(element => element.control === 'RadioButton'), id: 'second', name: 'second',
    x: 140, y: 540, parameters: { data: 'second' } });
  const instance = { id: 'nested', name: 'nested', type: 'symbol', symbolId: 'radioPanel', x: 340, y: 540, width: 140, height: 26 };
  const project = {
    stage,
    symbols: [{ id: 'radioPanel', width: 160, height: 120, elements: [
      { ...elements.find(element => element.control === 'RadioButton'), id: 'nestedRadio', x: 80, y: 60, parameters: { data: 'nested', selected: true } },
    ] }],
    scenes: [{ id: 'scene', name: 'Controls', durationFrames: 2, elements: [...elements, instance],
      events: [{ trigger: 'frameEnter', frame: 1, actions: [{ type: 'script', script: 'setup' }] },
        { trigger: 'click', source: 'checkBox', actions: [{ type: 'script', script: 'changed' }] }] }],
    scripts: [{ id: 'setup', name: 'Set up controls', language: 'actionscript', swfVersion: 8,
      code: 'stop(); checkBox.selected = true; checkBox.label = "Sound"; checkBox.addEventListener("click", function(e) { _root.heard = e.target.getValue(); });' },
    { id: 'changed', name: 'Checkbox clicked', language: 'actionscript', swfVersion: 8,
      code: 'textInput.text = "Clicked";' }],
  };
  async function load(project) {
    await click('#import-project');
    await change('project-io-textarea', JSON.stringify(project));
    await click('#project-io-submit');
    assert.ok(await js('document.querySelector("#project-io-error").hidden'), await js('document.querySelector("#project-io-error").textContent'));
  }
  await load(project);
  assert.equal(await js("document.querySelector('#preview-network').value"), 'disallow');
  await change('preview-network', 'prompt');
  await click('#preview-button');
  let prompted = false;
  for (let i = 0; i < 200 && !prompted; i++) {
    prompted = await game("document.querySelector('#external-prompt')?.open").catch(() => false);
    if (!prompted) await new Promise(resolve => setTimeout(resolve, 35));
  }
  assert.ok(prompted, 'Preview asks before starting the movie');
  assert.equal(await game('typeof globalThis.__swoof'), 'undefined');
  await game("document.querySelector('#external-prompt [value=disallow]').click()");
  await change('preview-network', 'disallow');
  let ready;
  for (let i = 0; i < 200; i++) {
    ready = await game('document.querySelectorAll("[data-control]").length').catch(() => 0);
    if (ready === elements.length + 1) break;
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  assert.equal(ready, elements.length + 1, 'each authored control mounts inside the scripted movie');
  const checkbox = 'document.querySelector(\'[data-control="CheckBox"] input\')';
  assert.deepEqual(await game(`[${checkbox}.checked, ${checkbox}.getAttribute("aria-label"), __swoof.root.checked]`), [true, 'Sound', true]);
  await game(`${checkbox}.click()`);
  assert.deepEqual(await game('[__swoof.root.checked, __swoof.root.heard, document.querySelector(\'[data-control="TextInput"] input\').value]'), [false, false, 'Clicked']);
  await game('__swoof.root.checked = true');
  assert.equal(await game('__swoof.root.checkBox.getValue()'), true, 'script variable writes update the control');
  await game(`${checkbox}.focus()`);
  await key(' ', 'Space', 32, 0, ' ');
  assert.equal(await game('__swoof.root.checked'), false, 'Space toggles the focused checkbox');
  await game("document.querySelector('[data-control=RadioButton] input').focus()");
  await key('ArrowRight', 'ArrowRight', 39);
  assert.deepEqual(await game('[__swoof.root.radioButton.selected, __swoof.root.second.selected, __swoof.root.radioGroup.selectedData]'),
    [false, true, 'second'], 'arrow keys select within the timeline radio group');
  assert.equal(await game('__swoof.root.nested.radioGroup.selectedData'), 'nested', 'a nested radio group keeps its own selection');
  await game('__swoof.root.radioGroup.selectedData = "first"');
  assert.deepEqual(await game('[__swoof.root.radioButton.selected, __swoof.root.second.selected, __swoof.root.second.selectedData]'), [true, false, 'first']);
  await game(`__swoof.root.comboBox.rowCount = 2;
    document.querySelector('[data-control="ComboBox"] [role="combobox"]').click();`);
  assert.deepEqual(await game(`(() => { const list = document.querySelector('[data-control="ComboBox"] select');
    return [list.matches(':popover-open'), list.size, list.options.length]; })()`), [true, 2, 3]);
  await game(`document.querySelector('[data-control="ComboBox"] select').hidePopover();
    __swoof.root.dateField.dayNames = ['Su','Mo','Tu','We','Th','Fr','Sa'];
    __swoof.root.dateField.firstDayOfWeek = 1;
    document.querySelector('[data-control="DateField"] [aria-haspopup="dialog"]').click();`);
  assert.deepEqual(await game(`[...document.querySelector('[data-control="DateField"] [role="dialog"]').querySelectorAll('span')]
    .filter(span => span.style.gridRow === '2').map(span => span.textContent)`), ['Mo','Tu','We','Th','Fr','Sa','Su']);
  await game(`document.querySelector('[data-control="DateField"] [role="dialog"] [aria-pressed]').click();`);
  assert.match(await game('__swoof.root.dateField.selectedDate'), /^\d{4}-\d{2}-01$/);
  await game('__swoof.root.comboBox.selectedIndex = 2');
  assert.equal(await game('__swoof.root.comboBox.getValue()'), 'Item 3');
  await game('window.firstControl = __swoof.root.comboBox; __swoof.root.gotoAndStop(2)');
  assert.deepEqual(await game('[__swoof.root._currentframe, firstControl === __swoof.root.comboBox, __swoof.root.comboBox.selectedIndex]'),
    [2, true, 2], 'exposed controls keep their state across frames');
  await click('#stop-button');
  const { bytes } = await exportProjectSwf(project);
  const { project: reopened } = await convertSwf(bytes, { name: 'Published controls', idPrefix: 'roundtrip' });
  await load(reopened);
  await click('#preview-button');
  for (let i = 0; i < 200; ++i) {
    if (await game('typeof globalThis.__swoof?.root?.checkBox?.getValue === "function"').catch(() => false)) break;
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  assert.deepEqual(await game('[__swoof.root.checkBox.selected, __swoof.root.comboBox.getValue()]'), [true, 'Item 1']);
  await game('__swoof.root.checkBox.__surface.part2.onRelease()');
  assert.deepEqual(await game('[__swoof.root.checkBox.selected, __swoof.root.heard, __swoof.root.checked, __swoof.root.textInput.text]'),
    [false, false, false, 'Clicked'], 'published SWF dispatches an authored control event on its owning timeline');
  await click('#stop-button');
  await load({ stage, scenes: [{ id: 'scene', name: 'Scene', durationFrames: 4, elements: [] }] });
}
