import assert from 'node:assert/strict';

export async function verifySceneTransitions({ call, js, click, change, drag, pixel, exportProject }) {
  const stage = { width: 800, height: 450, background: '#101010', frameRate: 10 };
  const art = { type: 'rectangle', x: 120, y: 120, width: 80, height: 80, strokeWidth: 0 };
  const intro = { id: 'intro', name: 'Intro', elements: [
    { ...art, id: 'go', fill: '#ff0000', buttonAction: { type: 'gotoScene', target: 'end' } },
    { type: 'text', id: 'source-field', x: 320, y: 120, text: 'Original', inputText: true },
  ] };
  const end = { id: 'end', name: 'End', startFrame: 3, durationFrames: 12, elements: [
    { ...art, id: 'target', fill: '#0000ff', buttonAction: { type: 'gotoFrame', target: 9 } },
  ], events: [{ trigger: 'frameEnter', frame: 3, actions: [{ type: 'gotoFrame', target: 5 }] }] };
  async function load(scenes) {
    await click('#import-project');
    await change('project-io-textarea', JSON.stringify({ stage, scenes }));
    await click('#project-io-submit');
    assert.equal(await js("document.querySelector('#project-io-dialog').open"), false);
  }
  // Read the composited screen pixel, including both the outgoing snapshot and the incoming live stage.
  async function painted() {
    const clip = await js(`(() => { const r = document.querySelector('#stage').getBoundingClientRect();
      return { x: Math.floor(r.x + 120*r.width/800), y: Math.floor(r.y + 140*r.height/450), width: 1, height: 1, scale: 1 }; })()`);
    const { data } = await call('Page.captureScreenshot', { format: 'png', clip });
    return js(`(async () => { const img = new Image(); img.src = 'data:image/png;base64,${data}'; await img.decode();
      const c = document.createElement('canvas'), ctx = c.getContext('2d'); ctx.drawImage(img,0,0);
      return Array.from(ctx.getImageData(0,0,1,1).data); })()`);
  }
  const at = () => js("Number(document.getElementById('playhead').value)");
  const active = () => js("document.querySelector('.stage-mat').inert");
  await load([intro, end]);
  await click('.scene-entry:last-child');
  await change('scene-transition-type', 'crossfade');
  await change('scene-transition-duration', '4');
  await change('scene-transition-easing', 'easeIn');
  const authored = await exportProject();
  assert.deepEqual(authored.scenes[1].transition, { type: 'crossfade', durationFrames: 4, easing: 'easeIn' });
  await change('scene-transition-duration', '0');
  assert.deepEqual(await exportProject(), authored);
  await click('#undo');
  assert.equal(await js("document.getElementById('scene-transition-easing').value"), 'linear');
  await click('#redo');
  await click('.scene-entry:first-child');
  await js(`{ const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
    const callbacks = new Map(); let sequence = 0, clock = 0;
    window.requestAnimationFrame = cb => { callbacks.set(++sequence, cb); return sequence; };
    window.cancelAnimationFrame = id => callbacks.delete(id);
    window.stepTransition = ms => { clock += ms; const queued = [...callbacks.values()]; callbacks.clear(); queued.forEach(cb => cb(clock)); };
    window.restoreTransitionClock = () => { window.requestAnimationFrame = request; window.cancelAnimationFrame = cancel; }; }`);
  try {
    await click('#preview-button');
    await js(`{ const input = document.querySelector('#preview-surface textarea'); input.value = 'Edited';
      input.dispatchEvent(new Event('input')); }`);
    await drag(120,120);
    assert.ok(await active());
    assert.equal(await at(), 3);
    assert.equal(await js("document.querySelector('.scene-transition textarea').value"), 'Edited');
    await js('stepTransition(0); stepTransition(200)');
    const from = await js("Array.from(document.querySelector('.scene-transition-frame > canvas').getContext('2d').getImageData(120,140,1,1).data)");
    const to = await pixel(120,140);
    const mixed = await painted();
    assert.notDeepEqual(from, to);
    assert.ok(mixed.every((channel, i) => Math.abs(channel - (from[i] * .75 + to[i] * .25)) <= 2),
      'Eased crossfade blends the painted outgoing and incoming colors');
    await drag(120,120);
    assert.equal(await at(), 3);
    await js('stepTransition(200)');
    assert.equal(await active(), false);
    assert.equal(await at(), 5, 'Destination entry actions run after the blend');
    await drag(120,120);
    assert.equal(await at(), 9);
    await click('#preview-button');
    assert.deepEqual(await exportProject(), authored);

    const entry = { ...intro, events: [{ trigger: 'timelineStart', actions: [{ type: 'gotoScene', target: 'end', play: true }] }] };
    await load([entry, { ...end, events: [], transition: { type: 'wipe', easing: 'linear', durationFrames: 4 } }]);
    await click('#play-button');
    assert.ok(await active());
    await js('stepTransition(0); stepTransition(200)');
    assert.equal(await at(), 3);
    assert.deepEqual(await painted(), await pixel(120,140), 'The wipe reveals the left half of the destination');
    await js('stepTransition(200); stepTransition(0); stepTransition(100)');
    assert.equal(await at(), 4, 'Playback starts at the destination after the transition completes');
    await click('#stop-button');
    await click('#preview-button');
    assert.ok(await active());
    await click('#stop-button');
    await js('stepTransition(1000)');
    assert.equal(await active(), false);
    assert.equal(await js("document.getElementById('stage-scene-name').textContent"), 'Intro');
    assert.deepEqual(await pixel(120,120), [255,0,0,255]);
  } finally {
    await js('restoreTransitionClock()');
  }
}
