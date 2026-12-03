import assert from 'node:assert/strict';
import { controlDefinitions, CONTROL_KINDS } from '../../swooflib/control-definitions.js';

export async function verifyControls({ click, change, key, drag, js, exportProject }) {
  const load = async project => {
    await click('#import-project');
    await change('project-io-textarea', JSON.stringify(project));
    await click('#project-io-submit');
    assert.equal(await js("document.querySelector('#project-io-dialog').open"), false);
  };
  await load({ stage: { width: 800, height: 450, background: '#ffffff', frameRate: 12 },
    scenes: [{ id: 'controls', name: 'Controls', durationFrames: 12, elements: [] }] });
  assert.deepEqual(await js("[...document.querySelectorAll('.control-tools [data-tool]')].map(el => el.dataset.tool)"), CONTROL_KINDS);
  // Use every toolbar tool. The same placement also tests DOM stacking in Preview.
  for (const kind of CONTROL_KINDS.filter(kind => kind !== 'CheckBox').concat('CheckBox')) {
    if (kind === 'CheckBox') {
      await js("document.querySelector('.control-tools summary').focus()");
      await key('Enter', 'Enter', 13, 0, '\r');
      await key('Tab', 'Tab', 9);
      await key('Tab', 'Tab', 9);
      assert.equal(await js('document.activeElement.dataset.tool'), 'CheckBox');
      await key('Enter', 'Enter', 13, 0, '\r');
    } else {
      await click('.control-tools summary');
      assert.equal(await js("document.querySelector('.control-tools').open"), true);
      await click(`[data-tool="${kind}"]`);
    }
    if (kind === 'Slider') await drag(150, 120, 410, 158);
    else await drag(180, 200);
    assert.equal(await js("document.querySelector('#element-type').textContent"), controlDefinitions[kind].label);
  }
  const label = '[data-parameter="label"]';
  await js(`{const field = document.querySelector('${label}'); field.value = 'Sound effects'; field.dispatchEvent(new Event('change', { bubbles: true }));}`);
  await change('control-variable', 'soundEnabled');
  await click('#control-actions'); await click('#event-add');
  await js(`{const type = document.querySelector('#event-actions select'); type.value = 'gotoFrame'; type.dispatchEvent(new Event('change'));
    const frame = document.querySelector('#event-actions input'); frame.value = '7'; frame.dispatchEvent(new Event('input'));}`);
  await click('#event-save');
  const project = await exportProject(), scene = project.scenes[0];
  assert.equal(scene.elements.length, CONTROL_KINDS.length);
  const checkbox = scene.elements.find(item => item.control === 'CheckBox');
  assert.equal(checkbox.parameters.label, 'Sound effects');
  assert.equal(checkbox.variable, 'soundEnabled');
  assert.equal(checkbox.width, controlDefinitions.CheckBox.width);
  assert.ok(Math.abs(scene.elements.find(item => item.control === 'Slider').width - 260) < 0.1);
  assert.deepEqual(scene.events, [{ source: checkbox.id, trigger: 'click', actions: [{ type: 'gotoFrame', target: 7 }] }]);
  await load(project);
  assert.deepEqual(await exportProject(), project);
  await click('#preview-button');
  const surface = '#preview-surface', check = surface + ' input[type="checkbox"]';
  assert.equal(await js(`document.querySelectorAll('${surface} [data-control]').length`), CONTROL_KINDS.length);
  assert.equal(await js(`document.querySelector('${check}').getAttribute('aria-label')`), 'Sound effects');
  await js(`document.querySelector('${check}').focus()`);
  await key(' ', 'Space', 32, 0, ' ');
  assert.equal(await js("document.querySelector('#playhead').value"), '7');
  assert.equal(await js(`document.querySelector('${check}').checked`), true);
  assert.equal(await js(`document.activeElement === document.querySelector('${check}')`), true);
  await click('#stop-button');
  assert.deepEqual(await exportProject(), project);
}
