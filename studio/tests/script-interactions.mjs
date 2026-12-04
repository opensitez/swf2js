import assert from 'node:assert/strict';
import { compileActionScript } from '../../swf2js/compiler/index.js';

// The Actions dialog opens scripts as ActionScript (studiospec/actionscript.md §4).
export async function verifyScriptEditing({ click, change, js, key, exportProject, game }) {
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
  const until = async (expression, message, evaluate = js) => {
    for (let tries = 0; tries < 100; tries++) {
      if (await evaluate(expression)) return;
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

  const scriptsProject = { stage, scripts: [scripts[0]], scenes: [{ id: 'main', durationFrames: 2, elements: [
    { id: 'art', name: 'starButton', type: 'star', x: 100, y: 100 },
    { id: 'clip', name: 'clip', type: 'symbol', symbolId: 'panel', x: 300, y: 100,
      scriptEvents: [{ on: ['load'], script: 'hello' }] },
    { id: 'btn', name: 'button', type: 'symbol', symbolId: 'buttonDef', x: 450, y: 100 },
  ] }], symbols: [{ id: 'panel', name: 'Panel', elements: [] }, { id: 'buttonDef', name: 'Button', button: true,
    elements: [{ id: 'skin', type: 'ellipse' }], scriptEvents: [{ on: ['rollOver', 'keyPress'], key: 32, script: 'hello' }] }] };
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify(scriptsProject));
  await click('#project-io-submit');
  const editCode = async code => {
    await until("document.querySelector('#script-editor').open && !document.querySelector('#script-code').readOnly", 'code editor opens');
    await typeCode(code);
    await click('#script-done');
  };
  await click('[data-focus-key="object:art"]');
  await click('#element-is-button');
  await change('button-trigger', 'keyDown');
  await change('button-key', 'A');
  await change('button-action-type', 'script');
  await editCode('_root.artRan = 7;');
  await click('[data-focus-key="object:clip"]');
  await click('#instance-scripts');
  await click('#handler-list button');
  await editCode('_root.clipRan = 1;');
  await click('#handler-save');
  await change('symbol-library', 'panel');
  await click('#symbol-scripts');
  await click('#handler-add-init');
  await editCode('_root.initRan = 2;');
  await click('#handler-save');
  await change('symbol-library', 'buttonDef');
  await click('#symbol-scripts');
  await click('#handler-list button');
  await editCode('_root.buttonRan = 3;');
  await click('#handler-save');
  const scripted = await exportProject();
  assert.deepEqual(scripted.symbols[1].scriptEvents[0].on, ['rollOver', 'keyPress']);
  assert.equal(scripted.symbols[1].scriptEvents[0].key, 32);
  assert.notEqual(scripted.symbols[1].scriptEvents[0].script, scripted.scenes[0].elements[1].scriptEvents[0].script);
  await click('#preview-button');
  await until('globalThis.__swoof?.root?.clipRan === 1', 'edited clip handler runs in Preview', game);
  assert.equal(await game('__swoof.root.initRan'), 2);
  await js("document.querySelector('#swf-player').focus()");
  await key('a', 'KeyA', 65);
  await key(' ', 'Space', 32);
  assert.deepEqual(await game("[__swoof.root.artRan, __swoof.root.buttonRan]"), [7, 3]);
  await click('#stop-button');

  const faulty = { id: 'fault', name: 'Player controller', language: 'actionscript', swfVersion: 8,
    code: 'trace(hero);\ntrace(' };
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify({ stage, scripts: [faulty], scenes: [{ id: 'main', durationFrames: 2,
    elements: [{ id: 'player', name: 'hero', type: 'rectangle' }],
    events: [{ trigger: 'frameEnter', frame: 1, actions: [{ type: 'script', script: 'fault' }] }] }] }));
  await click('#project-io-submit');
  await click('[data-focus-key="object:player"]');
  await change('element-name', 'runner');
  assert.match(await js("document.querySelector('#status-message').textContent"), /Player controller refers to hero/);
  await click('#undo');
  await click('[data-focus-key="object:player"]');
  await click('#delete-element');
  assert.match(await js("document.querySelector('#status-message').textContent"), /Player controller refers to hero/);
  await click('#preview-button');
  await until("!document.querySelector('#preview-error-script').hidden", 'Preview offers to open the faulty script');
  await click('#preview-error-script');
  assert.equal(await js("document.querySelector('#script-code').selectionStart"), faulty.code.length);
  await click('#script-cancel');
  for (const format of ['swf', 'html']) {
    await click('#export-project');
    await click('#download-' + format);
    await until("!document.querySelector('#export-error-script').hidden", format + ' export locates its compile error');
    await click('#export-error-script');
    assert.equal(await js("document.querySelector('#script-editor h2').textContent"), faulty.name);
    assert.equal(await js("document.querySelector('#script-code').selectionStart"), faulty.code.length);
    if (format === 'swf') await click('#script-cancel');
  }
  const classSource = 'class game.Player { function score() { return 33; } }\nifFrameLoaded(1) _root.result = new game.Player().score();';
  await js(`{ const transfer = new DataTransfer(); transfer.items.add(new File([${JSON.stringify(classSource)}], 'Player.as'));
    const input = document.querySelector('#script-source-file'); input.files = transfer.files; input.dispatchEvent(new Event('change')); }`);
  await until("document.querySelector('#script-check').textContent === 'No errors.'", 'class file checks successfully');
  await click('#script-done');
  await click('#preview-button');
  await until('globalThis.__swoof?.root?.result === 33', 'the class loaded from a file runs in Preview', game);
  await click('#stop-button');

  // Leave a project without scripts for the tests that follow.
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify({ stage, scenes: [{ id: 'main', name: 'Main', durationFrames: 4, elements: [] }], symbols: [] }));
  await click('#project-io-submit');
}
