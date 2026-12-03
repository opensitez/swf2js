import assert from 'node:assert/strict';
import { compileActionScript } from '../../swf2js/compiler/index.js';

// The Actions dialog opens scripts as ActionScript (studiospec/actionscript.md §4).
export async function verifyScriptEditing({ click, change, js, exportProject }) {
  const stage = { width: 800, height: 450, frameRate: 24, background: '#000000' };
  const base64 = bytes => Buffer.from(bytes).toString('base64');
  // A value read, then a statement, then the value used: no ActionScript form.
  const push = text => [0x96, text.length + 2, 0, 0, ...Buffer.from(text), 0];
  const opaque = [...push('v'), 0x1c, ...push('v'), ...push('w'), 0x1d, 0x26, 0];
  const scripts = [
    { id: 'hello', name: 'Hello', language: 'avm1', swfVersion: 8, bytecode: base64(compileActionScript('trace("hi");')) },
    { id: 'opaque', name: 'Opaque', language: 'avm1', swfVersion: 6, bytecode: base64(opaque), source: '/* translated */' },
  ];
  const scene = {
    id: 'main', name: 'Main', durationFrames: 4, elements: [],
    // `hello` also runs on frame 3: an edit on frame 1 must not change frame 3.
    events: [{ trigger: 'frameEnter', frame: 1, actions: [{ type: 'script', script: 'hello' }, { type: 'script', script: 'opaque' }] },
      { trigger: 'frameEnter', frame: 3, actions: [{ type: 'script', script: 'hello' }] }],
  };
  const until = async (expression, message) => {
    for (let tries = 0; tries < 100; tries++) {
      if (await js(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.fail(message);
  };
  const typeCode = code => js(`{ const area = document.querySelector('#script-code');
    area.value = ${JSON.stringify(code)}; area.dispatchEvent(new Event('input')); }`);
  const editButton = index => `#event-actions li:nth-child(${index}) [aria-label^="Edit script"]`;

  await click('#stop-button');
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify({ stage, scenes: [scene], symbols: [], scripts }));
  await click('#project-io-submit');
  await click('.event-marker[data-frame="1"]');
  assert.equal(await js("document.querySelector('#event-editor').open"), true);

  // An imported script: decompiled, checked as it is typed, kept as code once changed.
  await click(editButton(1));
  await until("!document.querySelector('#script-code').readOnly", 'the script loads as ActionScript');
  assert.match(await js("document.querySelector('#script-editor h2').textContent"), /used in 2 places/);
  assert.equal(await js("document.querySelector('#script-code').value"), 'trace("hi");\n');
  await until("document.querySelector('#script-check').textContent === 'No errors.'", 'the script is checked');
  await typeCode('trace("bye"');
  await until("document.querySelector('#script-check').textContent.startsWith('Line 1, column 12')", 'errors show their line and column');
  await typeCode('trace("bye");');
  await until("document.querySelector('#script-check').textContent === 'No errors.'", 'fixed code checks clean');
  await click('#script-done');
  assert.match(await js("document.querySelector('#event-actions li').textContent"), /Hello \(edited\)/);
  // Editing the copy again changes it in place.
  await click(editButton(1));
  await until("!document.querySelector('#script-code').readOnly", 'the edited copy reopens');
  assert.equal(await js("document.querySelector('#script-code').value"), 'trace("bye");');
  assert.doesNotMatch(await js("document.querySelector('#script-editor h2').textContent"), /used in/);
  await click('#script-cancel');

  // Bytecode with no ActionScript form is shown read-only.
  await click(editButton(2));
  await until("document.querySelector('#script-editor-note').textContent.includes(\"can't be shown\")", 'the reason is shown');
  assert.equal(await js("document.querySelector('#script-code').readOnly"), true);
  assert.equal(await js("document.querySelector('#script-code').value"), '/* translated */');
  await click('#script-cancel');

  await click('#event-save');
  const saved = await exportProject();
  const copy = saved.scripts[2];
  assert.deepEqual(saved.scripts, [...scripts,
    { id: copy.id, name: 'Hello', language: 'actionscript', swfVersion: 8, code: 'trace("bye");' }]);
  assert.notEqual(copy.id, 'hello');
  assert.deepEqual(saved.scenes[0].events.map(event => event.actions[0].script), [copy.id, 'hello'], 'only frame 1 runs the edit');
  await click('#undo');
  assert.deepEqual((await exportProject()).scripts, scripts, 'Undo restores the imported bytecode');

  // A new script, in the project's SWF version.
  await click('.event-marker[data-frame="1"]');
  await click('#event-add-script');
  await until("!document.querySelector('#script-code').readOnly", 'a new script opens empty');
  await typeCode('stop();');
  await click('#script-done');
  await click('#event-save');
  const added = await exportProject();
  const created = added.scripts.at(-1);
  assert.deepEqual({ ...created, id: undefined }, { id: undefined, name: 'Main frame 1', language: 'actionscript', swfVersion: 8, code: 'stop();' });
  assert.deepEqual(added.scenes[0].events[0].actions.at(-1), { type: 'script', script: created.id });

  // Leave a project without scripts for the tests that follow.
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify({ stage, scenes: [{ id: 'main', name: 'Main', durationFrames: 4, elements: [] }], symbols: [] }));
  await click('#project-io-submit');
}
