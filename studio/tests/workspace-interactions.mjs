import assert from 'node:assert/strict';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

// Use hit-tested browser clicks here. Hidden controls in closed docks or
// controls covered by the stage should fail these checks.
export async function verifyWorkspace({ call, js, click, change, key, drag, exportProject, profile }) {
  async function pointer(type, point, buttons = 0) {
    await call('Input.dispatchMouseEvent', { type, ...point, button: 'left', buttons, clickCount: 1 });
  }
  async function clickVisible(selector) {
    const point = await js(`(() => {
      const e = document.querySelector(${JSON.stringify(selector)});
      e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = e.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      return e.contains(document.elementFromPoint(x,y)) && !e.disabled ? {x,y} : null;
    })()`);
    assert.ok(point, 'Reachable control: ' + selector);
    await pointer('mousePressed', point, 1);
    await pointer('mouseReleased', point);
  }
  async function size(width, height) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  }
  async function bounds(selector) {
    return js(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);
  }
  const frame = () => js("Number(document.querySelector('#playhead').value)");
  const stageWidth = () => js("document.querySelector('#stage').getBoundingClientRect().width");
  await size(1280, 800);
  await click('#stop-button');
  const testProject = { stage: { width: 800, height: 450, frameRate: 24 }, scenes: [{
    name: 'Workspace check', durationFrames: 120, elements: [
      { id: 'tiny', type: 'rectangle', x: 210, y: 170, width: 12, height: 12,
        keyframes: [{ frame: 1 }, { frame: 101, x: 610 }] },
    ],
  }] };
  await clickVisible('#import-project');
  await change('project-io-textarea', JSON.stringify(testProject));
  await clickVisible('#project-io-submit');

  const rulerImage = () => js("document.querySelector('#ruler-x').toDataURL()");
  assert.ok((await bounds('#ruler-x')).height >= 15);
  const ungridded = await js("document.querySelector('#stage').toDataURL()");
  await clickVisible('#stage-grid');
  assert.ok(await js("document.querySelector('.stage-mat').classList.contains('show-grid')"));
  assert.equal(await js("document.querySelector('#stage').toDataURL()"), ungridded);
  await clickVisible('#preview-button');
  assert.ok(await js("document.querySelector('#stage-grid').disabled && !document.querySelector('.stage-mat').classList.contains('show-grid')"));
  await key('Escape', 'Escape', 27);
  assert.ok(await js("document.querySelector('.stage-mat').classList.contains('show-grid')"));
  await clickVisible('#stage-grid');
  await clickVisible('.layer-fold');
  assert.ok(await js("document.querySelector('.layer-tracks').hidden"));
  assert.equal(await js("document.querySelectorAll('.layer-overview i').length"), 2);
  await clickVisible('.layer-lock');
  assert.ok(await js("document.querySelector('.layer-tracks').hidden"));
  await clickVisible('.layer-unlock');
  await clickVisible('.layer-fold');
  assert.ok(await js("document.querySelector('.timeline-lane-label').checkVisibility()"));
  const stage = await bounds('#stage'), timeline = await bounds('.timeline-panel');
  assert.ok(stage.width > 650 && stage.bottom < timeline.top && timeline.bottom <= 801);
  await drag(210, 170);
  await drag(210, 170, 225, 180);
  let element = (await exportProject()).scenes[0].elements[0];
  assert.equal(element.keyframes[0].x, 225);
  assert.equal(element.keyframes[0].scaleX, 1);
  await js("document.querySelector('#stage').focus()");
  await key('ArrowRight', 'ArrowRight', 39, 8);
  assert.equal(await js("Number(document.querySelector('[data-property=x]').value)"), 235);

  const track = await bounds('.timeline-lane-track');
  const onTrack = f => ({ x: track.left + (f - 1) * track.width / 119, y: track.top + track.height / 2 });
  await pointer('mousePressed', onTrack(24), 1);
  await pointer('mouseMoved', onTrack(35), 1);
  await pointer('mouseReleased', onTrack(35));
  assert.equal(await frame(), 35);
  await drag(363, 177);
  assert.equal(await js("document.querySelectorAll('.keyframe-marker').length"), 2);
  await js("document.querySelector('#playhead').focus()");
  await key('F6', 'F6', 117);
  assert.equal(await js("document.querySelectorAll('.keyframe-marker[data-frame=\"35\"]').length"), 1);
  await key('.', 'Period', 190);
  await key('F7', 'F7', 118);
  assert.equal(await js("document.querySelectorAll('.blank-key[data-frame=\"36\"]').length"), 1);
  await key(',', 'Comma', 188);
  assert.equal(await frame(), 35);
  await change('timeline-scale', '16');
  assert.ok(await js("document.querySelector('.timeline-track-wrap').scrollWidth > document.querySelector('.timeline-track-wrap').clientWidth * 1.5"));
  await change('frame-number', 107);
  assert.equal(await frame(), 107);
  assert.ok(await js("document.querySelector('.timeline-track-wrap').scrollLeft > 0"));
  await change('frame-number', '');
  assert.equal(await frame(), 107);
  assert.equal(await js("document.querySelector('#frame-number').value"), '107');
  await change('timeline-scale', 'fit');
  await js("document.querySelector('#stage').focus()");
  await key(' ', 'Space', 32);
  assert.equal(await js("document.querySelector('#preview-button').getAttribute('aria-pressed')"), 'true');
  await key(' ', 'Space', 32);
  const paused = await frame();
  await key('Escape', 'Escape', 27);
  assert.equal(await frame(), paused);
  assert.equal(await js("document.querySelector('#preview-button').getAttribute('aria-pressed')"), 'false');

  const wheel = async (x, y, deltaY) => {
    await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
    await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  };
  const fitStage = await bounds('#stage');
  const anchor = { x: Math.round(fitStage.left + fitStage.width * .28), y: Math.round(fitStage.top + fitStage.height * .7) };
  async function checkAnchor(before) {
    const rect = await bounds('#stage');
    const x = (anchor.x - before.left) / before.width;
    const y = (anchor.y - before.top) / before.height;
    assert.ok(Math.abs(rect.left + rect.width * x - anchor.x) < 2, 'Horizontal zoom anchor');
    assert.ok(Math.abs(rect.top + rect.height * y - anchor.y) < 2, 'Vertical zoom anchor');
    return rect.width;
  }
  await wheel(anchor.x, anchor.y, -110);
  assert.ok(await checkAnchor(fitStage) > fitStage.width);
  const wheelIn = await bounds('#stage');
  await wheel(anchor.x, anchor.y, 240);
  assert.ok(await checkAnchor(wheelIn) < fitStage.width);
  const zoomAfterWheel = await js("document.querySelector('#stage-zoom').value");
  assert.ok(Math.abs(Number(zoomAfterWheel) * 800 - await stageWidth()) < 1);
  for (const selector of ['.timeline-heading', '#properties-panel']) {
    const rect = await bounds(selector);
    await wheel(rect.left + 10, rect.top + 10, 120);
    assert.equal(await js("document.querySelector('#stage-zoom').value"), zoomAfterWheel);
  }
  const beforeMax = await bounds('#stage');
  await wheel(anchor.x, anchor.y, -5000);
  assert.ok(Math.abs(await checkAnchor(beforeMax) - 6400) < 1, 'Maximum wheel zoom');
  const beforeMin = await bounds('#stage');
  await wheel(anchor.x, anchor.y, 5000);
  assert.ok(Math.abs(await checkAnchor(beforeMin) - 80) < 1, 'Minimum wheel zoom');
  await change('stage-zoom', 'fit');
  assert.ok(Math.abs(await stageWidth() - fitStage.width) < 1, 'Fit restores the original scale');
  await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const fitRuler = await rulerImage();
  await change('stage-zoom', '2');
  assert.ok(Math.abs(await stageWidth() - 1600) < 2);
  await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  assert.notEqual(await rulerImage(), fitRuler);
  const magnified = await rulerImage();
  await js("document.querySelector('.stage-viewport').scrollBy({left:60});");
  await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  assert.notEqual(await rulerImage(), magnified);
  await change('stage-zoom', 'fit');
  const before = await bounds('.timeline-panel');
  await js("document.querySelector('#timeline-divider').focus()");
  await key('ArrowUp', 'ArrowUp', 38);
  assert.ok((await bounds('.timeline-panel')).height >= before.height + 15);

  await clickVisible('#add-layer');
  assert.deepEqual(await js("[...document.querySelectorAll('.layer-entry')].map(row => row.querySelectorAll('.timeline-lane').length)"), [0, 1]);
  assert.equal(await js("document.querySelector('#element-form').hidden"), true);
  await clickVisible('#tab-objects');
  await clickVisible('.element-entry');
  assert.equal(await js("document.querySelector('.layer-entry.is-active .layer-select-btn').textContent"), 'Layer 1');
  await clickVisible('#tab-library');
  assert.equal(await js("document.querySelector('#library-panel').hidden"), false);
  await clickVisible('#tab-properties');

  await size(390, 844);
  assert.equal((await bounds('#ruler-x')).width, 0);
  assert.ok((await bounds('#stage')).width > 240 && (await bounds('.timeline-panel')).bottom <= 845);
  assert.equal(await js("document.documentElement.scrollWidth <= innerWidth"), true);
  await clickVisible('#toggle-dock');
  await clickVisible('#tab-objects');
  assert.equal(await js("document.querySelector('#objects-panel').hidden"), false);
  await key('Escape', 'Escape', 27);
  assert.equal(await js("document.querySelector('#toggle-dock').getAttribute('aria-expanded')"), 'false');
  await clickVisible('#browse-examples');
  await clickVisible('[data-example="04-kinetic-poster.json"]');
  for (let i = 0; i < 100 && await js("document.querySelector('#project-io-dialog').open"); i++) {
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.equal(await js("document.querySelector('#project-io-dialog').open"), false);
  assert.notEqual(await js("document.querySelector('#stage-scene-name').textContent"), 'Workspace check');

  const folder = path.join(profile, 'downloads');
  await mkdir(folder);
  await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });
  await clickVisible('#export-project');
  const exported = await js("document.querySelector('#project-io-textarea').value");
  await clickVisible('#download-project');
  const file = path.join(folder, 'swoof-project.json');
  let downloaded;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      downloaded = await readFile(file, 'utf8');
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  }
  assert.equal(downloaded, exported);
  // The same dialog exports the project as a SWF, built on the server.
  await clickVisible('#download-swf');
  let swf;
  for (let attempt = 0; attempt < 200 && !swf; attempt++) {
    const name = (await readdir(folder)).find(entry => entry.endsWith('.swf'));
    if (name) swf = await readFile(path.join(folder, name)).catch(() => null);
    if (!swf?.length) { swf = null; await new Promise(resolve => setTimeout(resolve, 30)); }
  }
  assert.equal(swf.subarray(0, 3).toString(), 'CWS');
  assert.match(await js("document.querySelector('#status-message').textContent"), /Exported .*\.swf \(SWF 8\)/);
  await clickVisible('#project-io-close');
  await clickVisible('#import-project');
  const { root } = await call('DOM.getDocument');
  const { nodeId } = await call('DOM.querySelector', { nodeId: root.nodeId, selector: '#project-file' });
  await call('DOM.setFileInputFiles', { nodeId, files: [file] });
  for (let i = 0; i < 100 && await js("document.querySelector('#project-io-dialog').open"); i++) {
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.equal(await js("document.querySelector('#project-io-dialog').open"), false);
  assert.deepEqual(await exportProject(), JSON.parse(exported));
}
