import { verifyPaintTools } from './paint-interactions.mjs';
import { verifyControls } from './control-interactions.mjs';
import { verifyExternalResources } from './external-resources.mjs';
import { verifyHtmlExport } from './html-export.mjs';
import { verifyTriggers } from './trigger-interactions.mjs';
import { verifySceneTransitions } from './transition-interactions.mjs';
import { verifyAccessibility } from './accessibility-interactions.mjs';
import { verifyMedia } from './media-interactions.mjs';
import { verifyFrameEvents } from './event-interactions.mjs';
import { verifyMasks } from './mask-interactions.mjs';
import { verifyScriptedControls } from './scripted-control-interactions.mjs';
import { verifyTextFields } from './text-field-interactions.mjs';
import { verifyScriptEditing } from './script-interactions.mjs';
// Run with node studio/tests/timeline-browser.mjs. Set CHROME_BIN for a custom Chromium installation.
import { verifyAppearance } from './appearance-interactions.mjs';
import { verifyTheme } from './theme-interactions.mjs';
import { verifyProjects } from './project-interactions.mjs';
import { verifyWorkspace } from './workspace-interactions.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createStudioServer } from '../server.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const chrome = process.env.CHROME_BIN || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser',
].find(existsSync);
assert.ok(chrome, 'Set CHROME_BIN to a Chrome or Chromium executable');
const projectsDir = await mkdtemp(path.join(tmpdir(), 'studio-projects-'));
const server = createStudioServer({ root, projectsDir });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const profile = await mkdtemp(path.join(tmpdir(), 'studio-timeline-'));
const proc = spawn(chrome, ['--headless', '--disable-gpu', '--no-first-run', '--window-size=1600,1100',
  '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore','ignore','ignore','pipe','pipe'] });
const exited = once(proc, 'exit');
const pending = new Map();
const errors = [];
const dialogs = [];
const frameContexts = new Map();
const childSessions = new Map();
let sequence = 0;
let sessionId;
let buffer = '';
proc.stdio[4].setEncoding('utf8').on('data', chunk => {
  buffer += chunk;
  let boundary;
  while ((boundary = buffer.indexOf('\0')) >= 0) {
    const msg = JSON.parse(buffer.slice(0, boundary));
    buffer = buffer.slice(boundary + 1);
    if (msg.method === 'Target.detachedFromTarget') {
      for (const [target, session] of childSessions) {
        if (session === msg.params.sessionId) childSessions.delete(target);
      }
    }
    if (msg.method === 'Runtime.executionContextCreated') {
      const { id, auxData } = msg.params.context;
      if (auxData?.isDefault) frameContexts.set(auxData.frameId, id);
    }
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails);
    // Accept discard confirmations and unload warnings, recording them for assertions.
    if (msg.method === 'Page.javascriptDialogOpening') {
      dialogs.push(msg.params);
      proc.stdio[3].write(JSON.stringify({ id: ++sequence, method: 'Page.handleJavaScriptDialog',
        params: { accept: true }, sessionId: msg.sessionId }) + '\0');
    }
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  }
});
function call(method, params = {}, targetSession = sessionId) {
  const id = ++sequence;
  const trace = new Error(method);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out during ${method}`)), 8000);
    pending.set(id, msg => {
      clearTimeout(timeout);
      if (msg.error) {
        trace.message += ': ' + msg.error.message + ' ' + (params.expression ?? '').slice(0, 64);
        reject(trace);
      }
      else resolve(msg.result);
    });
    proc.stdio[3].write(JSON.stringify({ id, method, params, sessionId: targetSession ?? undefined }) + '\0');
  });
}
async function game(expression) {
  const { frameTree } = await call('Page.getFrameTree');
  const frame = frameTree.childFrames?.find(child => child.frame.url.includes('/api/preview/'))?.frame;
  const contextId = frame && frameContexts.get(frame.id);
  let result;
  if (contextId) {
    result = await call('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true });
  } else {
    const { targetInfos } = await call('Target.getTargets', {}, null);
    const target = targetInfos.find(info => info.type === 'iframe' && info.url.includes('/api/preview/'));
    if (!target) return undefined;
    if (!childSessions.has(target.targetId)) {
      const { sessionId: child } = await call('Target.attachToTarget', { targetId: target.targetId, flatten: true }, null);
      childSessions.set(target.targetId, child);
    }
    result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, childSessions.get(target.targetId));
  }
  assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
  return result.result.value;
}
async function js(expression) {
  const result = await call('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true });
  assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
  return result.result.value;
}
const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
const change = (id, value, event = 'change') => js(`{
  const input = document.getElementById(${JSON.stringify(id)});
  input.value = ${JSON.stringify(value)};
  input.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles:true }));
}`);
const scrub = frame => change('playhead', frame, 'input');
const edit = op => change('frame-edit', op);
async function key(key, code, virtualKey, modifiers = 0, text = '') {
  const event = { key, code, windowsVirtualKeyCode: virtualKey, modifiers };
  await call('Input.dispatchKeyEvent', { ...event, type: 'keyDown', text });
  await call('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
}
async function drag(x1, y1, x2 = x1, y2 = y1, modifiers = 0) {
  const rect = await js("(() => { const c = document.querySelector('#stage'); return { ...c.getBoundingClientRect().toJSON(), w: c.width, h: c.height }; })()");
  const mouse = (type, x, y, buttons) => call('Input.dispatchMouseEvent', {type,
    x:rect.x + x * rect.width/rect.w, y:rect.y + y * rect.height/rect.h, button:'left', buttons, modifiers, clickCount:1});
  await mouse('mousePressed', x1, y1, 1);
  await mouse('mouseMoved', x2, y2, 1);
  await mouse('mouseReleased', x2, y2, 0);
}
async function doubleClickStage(x, y) {
  const point = await js(`(() => {
    const c = document.querySelector('#stage'), r = c.getBoundingClientRect();
    return { x: r.x + ${x} * r.width / c.width, y: r.y + ${y} * r.height / c.height };
  })()`);
  for (const clickCount of [1, 2]) {
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount });
  }
}
const pixel = (x = 200, y = 200) => js(`Array.from(document.querySelector('#stage').getContext('2d').getImageData(${x},${y},1,1).data)`);
async function exportProject() {
  await click('#export-project');
  const json = await js("document.querySelector('#project-io-textarea').value");
  await click('#project-io-close');
  return JSON.parse(json);
}

try {
  const {targetInfos} = await call('Target.getTargets');
  const targetId = targetInfos.find(item => item.type === 'page').targetId;
  ({ sessionId } = await call('Target.attachToTarget', { targetId, flatten:true }));
  await call('Runtime.enable');
  await call('Page.enable');
  await call('Page.navigate', { url:`http://127.0.0.1:${server.address().port}/` });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await js("document.querySelector('#stage')?.dataset.tool === 'select'")) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  // Preview plays by default; these checks inspect still frames, so open Preview paused.
  // The autoplay check below turns it back on.
  await js("localStorage.setItem('swoof-studio.preview-autoplay', 'off')");
  // Studio imports the Swoof keyboard listeners before it needs a runtime stage.
  assert.equal(await js("import('./swooflib/stage.js').then(m => m.stageSingleton === null)"), true);
  await key('m', 'KeyM', 77);
  assert.equal(await js("document.querySelector('#stage').dataset.tool"), 'rectangle');
  await key('v', 'KeyV', 86);
  await key('Tab', 'Tab', 9);
  assert.equal(await js('document.activeElement !== document.body'), true);
  assert.deepEqual(errors, []);
  const background = await pixel();
  await scrub(20);
  await click('[data-tool="rectangle"]');
  await drag(150, 160, 250, 240);
  assert.equal(await js("document.querySelector('#playhead').value"), '20');
  const fill = await pixel();
  assert.notDeepEqual(fill, background);
  await scrub(19);
  assert.deepEqual(await pixel(), background);
  await scrub(20);
  await edit('duplicate');
  await edit('removeKey');
  await click('#undo');
  assert.equal(await js("document.querySelectorAll('.keyframe-marker').length"), 3);
  await click('#redo');
  assert.equal(await js("document.querySelectorAll('.keyframe-marker').length"), 2);
  await scrub(24);
  await edit('blank');
  assert.deepEqual(await pixel(), background);
  await scrub(26);
  await click('#add-keyframe');
  assert.deepEqual(await pixel(), fill);
  await change('scene-duration', 10);
  assert.equal(await js("document.querySelector('#scene-duration').value"), '120');
  assert.match(await js("document.querySelector('#status-message').textContent"), /keyframe/);
  await edit('insertFrame');
  await edit('removeFrame');
  const original = await exportProject();
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify(original));
  await click('#project-io-submit');
  assert.deepEqual(await exportProject(), original);
  await scrub(19);
  assert.deepEqual(await pixel(), background);
  await scrub(20);
  assert.deepEqual(await pixel(), fill);

  await click('.layer-entry.is-active [title="Hide layer"]');
  assert.deepEqual(await pixel(), background);
  await click('.layer-entry.is-active [title="Show layer"]');
  assert.deepEqual(await pixel(), fill);
  await click('.timeline-lane-label');
  await click('.layer-entry.is-active [title="Lock layer"]');
  assert.equal(await js("document.querySelector('#add-keyframe').disabled"), true);
  await click('.layer-entry.is-active [title="Unlock layer"]');

  // Selecting the first object's lane switches the drawing layer as well.
  await click('#add-layer');
  await click('.timeline-lane-label');
  await click('[data-tool="ellipse"]');
  await drag(325, 200);
  let scene = (await exportProject()).scenes[0];
  assert.equal(scene.elements[0].layerId, scene.elements[1].layerId);
  await edit('layerBlank');
  assert.deepEqual(await pixel(), background);
  await click('#undo');
  assert.deepEqual(await pixel(), fill);

  await click('[data-tool="text"]');
  await drag(520, 290);
  await change('text-edit-input', 'Hello', 'input');
  await click('#text-edit-done');
  assert.equal((await exportProject()).scenes[0].elements.at(-1).keyframes.at(-1).text, 'Hello');
  await click('#undo');
  assert.notEqual((await exportProject()).scenes[0].elements.at(-1).keyframes.at(-1).text, 'Hello');
  await click('#redo');
  await click('[data-tool="pen"]');
  await drag(150, 300); await drag(250, 330); await click('#finish-path');
  scene = (await exportProject()).scenes[0];
  assert.equal(scene.elements.at(-1).type, 'path');
  await click('#undo');
  assert.equal((await exportProject()).scenes[0].elements.length, scene.elements.length - 1);
  await click('#redo');
  await scrub(30);
  await click('[data-tool="pen"]');
  await drag(150, 300, 165, 315);
  const pathKeys = (await exportProject()).scenes[0].elements.at(-1).keyframes;
  assert.notDeepEqual(pathKeys.find(k => k.frame === 30).points, pathKeys.find(k => k.frame === 20).points);
  await click('#undo');
  assert.equal((await exportProject()).scenes[0].elements.at(-1).keyframes.at(-1).frame, 20);
  await click('#add-scene'); await click('#undo');
  assert.equal((await exportProject()).scenes.length, 1);
  await click('#redo');
  assert.equal((await exportProject()).scenes.length, 2);
  // Scrubbing cannot fire the button; the authored hotspot appears from frame 20.
  await click('.scene-entry');
  await scrub(20);
  await click('.timeline-lane-label');
  await click('[data-tool="select"]');
  await drag(200, 200, 230, 200);
  assert.equal((await exportProject()).scenes[0].elements[0].keyframes.find(k => k.frame === 20).x, 230);
  await click('#undo');
  // Preview starts playback, as Flash's Test Movie does.
  await js("localStorage.removeItem('swoof-studio.preview-autoplay')");
  await scrub(1);
  await click('#preview-button');
  assert.equal(await js("document.querySelector('#play-button').textContent"), 'Pause');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.ok(Number(await js("document.querySelector('#playhead').value")) > 1, 'Preview plays');
  await click('#preview-button');
  await js("localStorage.setItem('swoof-studio.preview-autoplay', 'off')");
  await scrub(20);
  await click('#element-is-button');
  await click('#preview-button');
  await drag(200, 200);
  assert.equal(await js("document.querySelector('#stage-scene-name').textContent"), 'Scene 1');
  await click('#stop-button');
  await scrub(20);
  await click('#play-button');
  await click('#play-button');
  await drag(200, 200);
  assert.equal(await js("document.querySelector('#stage-scene-name').textContent"), 'Scene 2');
  await click('#stop-button');
  await click('#import-project');
  const rect = { type: 'rectangle', width: 80, height: 60, y: 200 };
  await change('project-io-textarea', JSON.stringify({
    stage: { width: 800, height: 450, frameRate: 24 },
    scenes: [{ durationFrames: 20, elements: [
      { ...rect, id: 'red', x: 200, fill: '#ff0000', keyframes: [{ frame: 1 }, { frame: 20, x: 240 }] },
      { ...rect, id: 'blue', x: 230, fill: '#0000ff' },
      { ...rect, id: 'button', x: 340, buttonAction: { type: 'gotoFrame', target: 10 } },
      { type: 'text', id: 'input', x: 520, y: 200, width: 100, height: 60, inputText: true, text: '' },
    ] }],
  }));
  await click('#project-io-submit');
  await click('[data-tool="select"]');
  assert.deepEqual(await pixel(), [0, 0, 255, 255]);
  await drag(178, 200);
  await drag(340, 200, 340, 200, 8);
  assert.equal(await js("document.querySelector('#group-objects').disabled"), false);
  await key('g', 'KeyG', 71, 2);
  assert.equal(await js("document.querySelectorAll('.group-member').length"), 2);
  assert.deepEqual(await pixel(), [255, 0, 0, 255]);
  await click('#lower-objects');
  assert.deepEqual(await pixel(), [0, 0, 255, 255]);
  await click('#raise-objects');
  assert.deepEqual(await pixel(), [255, 0, 0, 255]);
  await drag(200, 200, 220, 210);
  const grouped = await exportProject();
  const members = grouped.scenes[0].elements.filter(e => e.groupId);
  assert.deepEqual(members.map(e => [e.id, e.x, e.y]), [['red', 220, 210], ['button', 360, 210]]);
  assert.equal(members[0].keyframes.at(-1).x, 260);
  assert.equal(members[0].groupId, members[1].groupId);
  await drag(400, 210, 455, 210);
  const scaled = (await exportProject()).scenes[0].elements.filter(e => e.groupId);
  assert.ok(scaled.every(e => Math.abs(e.scaleX - 1.5) < 0.02 && e.scaleX === e.scaleY));
  await click('#undo');
  assert.deepEqual(await exportProject(), grouped);
  const unit = await js("800 / document.querySelector('#stage').getBoundingClientRect().width");
  const radius = 30 + 24 * unit;
  await drag(290, 210 - radius, 290 + radius, 210);
  const rotated = (await exportProject()).scenes[0].elements.filter(e => e.groupId);
  assert.ok(rotated.every(e => Math.abs(e.rotation - 90) < 1));
  await click('#undo');
  await click('#ungroup-objects');
  assert.equal(await js("document.querySelectorAll('.group-member').length"), 0);
  await click('#undo');
  assert.deepEqual(await exportProject(), grouped);
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify(grouped));
  await click('#project-io-submit');
  assert.deepEqual(await exportProject(), grouped);
  await click('.group-entry');

  // Add the input to the group and exercise both types of interactive child.
  await js("Array.from(document.querySelectorAll('.element-entry')).find(el => el.textContent.includes('text 4')).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))");
  await click('#group-objects');
  assert.equal(await js("document.querySelectorAll('.group-member').length"), 3);
  await click('#preview-button');
  await drag(520, 200);
  await key('m', 'KeyM', 77, 0, 'm');
  assert.equal(await js('document.activeElement.value'), 'm');
  await drag(360, 210);
  assert.equal(await js("document.querySelector('#playhead').value"), '10');
  assert.equal(await js("document.querySelector('[data-element-id=input]').value"), 'm');

  await click('#stop-button');
  await click('#add-scene');
  await click('#new-symbol');
  await change('scene-name', 'Pulse');
  await change('scene-duration', 2);
  await click('[data-tool="rectangle"]');
  await drag(135, 75, 185, 125);
  await scrub(2);
  await click('#add-keyframe');
  await js(`{ const field = document.querySelector('[data-property=fill]');
    field.value = '#ff0000'; field.dispatchEvent(new Event('change', { bubbles: true })); }`);
  await click('#leave-symbol');
  await click('#place-symbol');
  await drag(400, 225, 200, 225);
  await scrub(2);
  await click('#place-symbol');
  const sceneWithInstances = (await exportProject()).scenes.at(-1);
  assert.equal(sceneWithInstances.elements.length, 2);
  assert.equal(sceneWithInstances.elements[0].symbolId, sceneWithInstances.elements[1].symbolId);
  assert.deepEqual(await pixel(200, 225), [255, 0, 0, 255]);
  assert.deepEqual(await pixel(400, 225), fill);
  await scrub(3);
  assert.deepEqual(await pixel(200, 225), fill);
  assert.deepEqual(await pixel(400, 225), [255, 0, 0, 255]);
  await click('#edit-symbol');
  assert.equal(await js("document.querySelector('#place-symbol').disabled"), true);
  await click('.timeline-lane-label');
  await js(`{ const field = document.querySelector('[data-property=fill]');
    field.value = '#0000ff'; field.dispatchEvent(new Event('change', { bubbles: true })); }`);
  await click('#leave-symbol');
  assert.deepEqual(await pixel(200, 225), [0, 0, 255, 255]);
  await scrub(2);
  assert.deepEqual(await pixel(400, 225), [0, 0, 255, 255]);
  await click('#undo');
  assert.equal(await js("document.querySelector('#stage-scene-name').textContent"), 'Pulse');
  assert.deepEqual(await pixel(160, 100), fill);
  await click('#redo');
  assert.deepEqual(await pixel(400, 225), [0, 0, 255, 255]);
  await js("Array.from(document.querySelectorAll('.timeline-lane-label')).at(-1).click()");
  await change('instance-mode', 'single');
  await change('instance-first', 2);
  assert.deepEqual(await pixel(400, 225), [255, 0, 0, 255]);
  await scrub(5);
  assert.deepEqual(await pixel(400, 225), [255, 0, 0, 255]);
  await scrub(2);

  // Nest Pulse in another definition and verify the displayed pixels and round trip.
  await click('#new-symbol');
  await change('scene-name', 'Pair');
  await change('symbol-library', sceneWithInstances.elements[0].symbolId);
  await click('#place-symbol');
  await click('#leave-symbol');
  await click('#place-symbol');
  await drag(400, 225, 600, 225);
  assert.deepEqual(await pixel(600, 225), [0, 0, 255, 255]);
  await scrub(3);
  assert.deepEqual(await pixel(600, 225), [255, 0, 0, 255]);
  await doubleClickStage(600, 225);
  assert.equal(await js("document.querySelector('#stage-scene-name').textContent"), 'Pair');
  await doubleClickStage(160, 100);
  assert.equal(await js("document.querySelector('#stage-scene-name').textContent"), 'Pulse');
  await click('#leave-symbol');
  assert.equal(await js("document.querySelector('#stage-scene-name').textContent"), 'Pair');
  await click('#leave-symbol');
  assert.equal(await js("document.querySelector('#playhead').value"), '3');
  const nestedProject = await exportProject();
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify(nestedProject));
  await click('#project-io-submit');
  assert.deepEqual(await exportProject(), nestedProject);

  // Each instance owns its native input and the button that targets it.
  const widget = { id: 'widget', width: 200, height: 120, durationFrames: 2, elements: [
    { type: 'rectangle', x: 100, y: 20, width: 18, height: 18,
      keyframes: [{ frame: 1, fill: '#ff0000' }, { frame: 2, fill: '#0000ff' }] },
    { type: 'text', id: 'value', x: 60, y: 60, width: 80, height: 40, inputText: true, text: '' },
    { type: 'rectangle', id: 'add', x: 155, y: 60, width: 60, height: 40,
      buttonAction: { type: 'editInput', operation: 'insert', value: 'X', target: 'value' } },
    { type: 'rectangle', x: 40, y: 100, width: 40, height: 20, buttonAction: { type: 'gotoFrame', target: 2 } },
  ] };
  const placed = { type: 'symbol', symbolId: 'widget', y: 200, width: 200, height: 120 };
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify({ stage: nestedProject.stage, symbols: [widget],
    scenes: [{ elements: [{ ...placed, x: 200 }, { ...placed, x: 550, rotation: 90 }] }] }));
  await click('#project-io-submit');
  await click('#preview-button');
  await drag(255, 200);
  await drag(550, 255);
  await drag(550, 255);
  assert.deepEqual(await js("Array.from(document.querySelectorAll('#preview-surface textarea'), field => field.value)"), ['X', 'XX']);
  await drag(550, 160);
  assert.equal(await js('document.activeElement.value'), 'XX');
  assert.deepEqual(await pixel(200, 160), [255, 0, 0, 255]);
  await drag(140, 240);
  assert.deepEqual(await pixel(200, 160), [0, 0, 255, 255]);
  assert.equal(await js("document.querySelector('#playhead').value"), '1');

  await js(`(async () => {
    const { installStage } = await import('./swooflib/stage.js');
    const { Sprite } = await import('./swooflib/graphics.js');
    const stage = installStage();
    const child = new Sprite();
    stage.addChild(child);
    stage.focus = child;
    window.receivedKeys = [];
    for (const type of ['keyDown', 'keyUp']) {
      child.addEventListener(type, e => window.receivedKeys.push([e.type, e.keyCode]));
    }
  })()`);
  await key('a', 'KeyA', 65);
  assert.deepEqual(await js('window.receivedKeys'), [['keyDown', 65], ['keyUp', 65]]);
  await verifyPaintTools({ click, change, drag, js, pixel, exportProject, scrub });
  await verifyControls({ click, change, key, drag, js, exportProject });
  await verifyTriggers({ call, click, change, key, drag, js, exportProject });
  await verifyAppearance({ click, change, js, scrub, pixel, drag, exportProject });
  await verifyMasks({ click, change, js, scrub, pixel, drag, exportProject });
  await verifySceneTransitions({ call, js, click, change, drag, pixel, exportProject });
  await verifyFrameEvents({ click, change, js, scrub, pixel, exportProject });
  await verifyScriptedControls({ game, js, click, change, key });
  await verifyTextFields({ click, change, js, key, exportProject });
  await verifyScriptEditing({ game, click, change, js, key, exportProject });
  const network = { latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
  await call('Network.emulateNetworkConditions', { ...network, offline: true });
  try {
    await verifyMedia({ js, click, change, scrub, pixel, exportProject });
  } finally {
    await call('Network.emulateNetworkConditions', { ...network, offline: false });
  }
  await verifyWorkspace({ call, js, click, change, key, drag, exportProject, profile });
  await verifyAccessibility({ call, js, click, change, key, scrub, exportProject });
  await verifyTheme({ call, js, change, exportProject });
  await verifyProjects({ game, call, js, click, change, key, dialogs });
  await verifyHtmlExport({ call, js, click, change, profile });
  await verifyExternalResources({ call, js, studio: 'http://127.0.0.1:' + server.address().port, profile });
  assert.deepEqual(errors, []);
  console.log('Passed local image and audio assets, workspace themes, timeline actions, event authoring, nested vector and input masks, gradients and effects, desktop and mobile workspace, authoring, nested symbols, timeline, grouping, preview interactions, keyboard focus, accessible control names, live announcements and JSON round trip in Chromium.');
} finally {
  proc.kill();
  await exited;
  server.close();
  await rm(profile, {recursive:true, force:true, maxRetries:3});
  await rm(projectsDir, {recursive:true, force:true, maxRetries:3});
}
