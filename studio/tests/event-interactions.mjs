import assert from 'node:assert/strict';

export async function verifyFrameEvents({ click, change, js, scrub, pixel, exportProject }) {
  const stage = { width: 800, height: 450, frameRate: 24, background: '#000000' };
  const box = { id: 'box', name: 'Box', type: 'rectangle', x: 200, y: 200, width: 60, height: 60, fill: '#ff0000', strokeWidth: 0 };
  const scene = { id: 'intro', name: 'Intro', durationFrames: 12, elements: [box] };
  const enter = (frame, ...actions) => ({ trigger: 'frameEnter', frame, actions });
  const red = [255, 0, 0, 255], black = [0, 0, 0, 255];
  const frame = () => js("Number(document.querySelector('#playhead').value)");
  const paused = () => js("document.querySelector('#play-button').textContent === 'Play'");
  async function load(scenes, symbols = []) {
    await click('#stop-button');
    await click('#import-project');
    await change('project-io-textarea', JSON.stringify({ stage, scenes, symbols }));
    await click('#project-io-submit');
    assert.equal(await js("document.querySelector('#project-io-dialog').open"), false);
  }
  const action = (idx, type) => js(`{ const node = document.querySelectorAll('#event-actions li')[${idx}].querySelector('select');
    node.value = ${JSON.stringify(type)}; node.dispatchEvent(new Event('change')); }`);
  await load([scene]);
  await click('.timeline-lane[data-element-id=box] .timeline-lane-label');
  await scrub(3);
  await change('frame-edit', 'events');
  await click('#event-add');
  await action(0, 'gotoFrame');
  await js("{const n = document.querySelector('#event-actions input'); n.value=42; n.dispatchEvent(new Event('input'));}");
  await click('#event-save');
  assert.match(await js("document.querySelector('#event-editor [role=alert]').textContent"), /between 1 and 12/);
  await action(0, 'hide');
  await click('#event-add');
  await change('event-trigger', 'timelineStart');
  await click('#event-add');
  await action(0, 'play');
  await click('#event-save');
  const authored = await exportProject();
  await click('#delete-element');
  const deleted = await exportProject();
  assert.deepEqual(deleted.scenes[0].events[1].actions, [{ type: 'stop' }]);
  await click('#undo');
  assert.deepEqual(await exportProject(), authored);
  assert.deepEqual(authored.scenes[0].events, [{ trigger: 'timelineStart', actions: [{ type: 'play' }] },
    enter(3, { type: 'hide', target: 'box' }, { type: 'stop' })]);
  await click('#undo');
  assert.equal(await js("document.querySelectorAll('.event-marker').length"), 0);
  await click('#redo');
  await click('.event-marker[data-frame="3"]');
  assert.equal(await js("document.querySelector('#event-editor').open"), true);
  await click('#event-actions li:last-child [aria-label="Move action up"]');
  assert.equal(await js("document.querySelector('#event-actions select').value"), 'stop');
  await click('#event-actions [aria-label="Remove action"]');
  await click('#event-cancel');
  assert.deepEqual(await exportProject(), authored, 'Cancel discards reordering and removals');
  await scrub(1);
  await scrub(3);
  assert.deepEqual(await pixel(), red, 'Scrubbing across an action never executes it');

  // Advance animation callbacks deterministically, including a five-frame catch-up tick.
  await js(`{ const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
    const pending = new Map(); let seq = 0, now = 0;
    window.requestAnimationFrame = cb => { pending.set(++seq, cb); return seq; };
    window.cancelAnimationFrame = id => pending.delete(id);
    window.advanceStudio = ms => { now += ms; const callbacks = [...pending.values()]; pending.clear(); for (const cb of callbacks) cb(now); };
    window.restoreStudioTime = () => { window.requestAnimationFrame = request; window.cancelAnimationFrame = cancel; }; }`);
  try {
    await click('#preview-button');
    assert.equal(await paused(), false);
    await js('advanceStudio(0); advanceStudio(220)');
    assert.equal(await frame(), 3, 'Catch-up runs the intermediate stop');
    assert.equal(await paused(), true);
    assert.deepEqual(await pixel(), black);
    await click('#play-button');
    await js('advanceStudio(0); advanceStudio(44)');
    assert.equal(await frame(), 4, 'Resuming a stopped frame does not run its actions again');
    await click('#stop-button');
    assert.deepEqual(await pixel(), red);
    assert.deepEqual(await exportProject(), authored);

    await load([{ ...scene, durationFrames: 2, loop: true,
      events: [enter(1, { type: 'toggleVisibility', target: 'box' })] }]);
    await click('#play-button');
    assert.deepEqual(await pixel(), black);
    await js('advanceStudio(0); advanceStudio(85)');
    assert.equal(await frame(), 1);
    assert.deepEqual(await pixel(), red, 'The loop re-enters frame 1');

    await load([{ ...scene, events: [enter(1, { type: 'gotoScene', target: 'end', play: true })] },
      { id: 'end', name: 'End', durationFrames: 8, elements: [], events: [
        enter(2, { type: 'gotoFrame', target: 6 }), enter(6, { type: 'stop' })] }]);
    await click('.timeline-lane[data-element-id=box] .timeline-lane-label');
    await click('#preview-button');
    await js('advanceStudio(0); advanceStudio(90)');
    assert.equal(await js("document.querySelector('#stage-scene-name').textContent"), 'End');
    assert.equal(await frame(), 6);
    assert.equal(await paused(), true);
    await click('#preview-button');
    assert.equal(await js("document.querySelector('#stage-scene-name').textContent"), 'Intro');
    assert.equal(await js("document.querySelector('.timeline-lane[data-element-id=box] button').getAttribute('aria-pressed')"), 'true');

    const symbol = { id: 'widget', name: 'Widget', width: 200, height: 120, durationFrames: 5,
      elements: [{ ...box, x: 100, y: 60 }], events: [enter(2, { type: 'hide', target: 'box' }, { type: 'stop' })] };
    const placed = { type: 'symbol', symbolId: 'widget', width: 200, height: 120, y: 200 };
    await load([{ ...scene, elements: [{ ...placed, x: 200 }, { ...placed, x: 500, symbolMode: 'single' }] }], [symbol]);
    await click('#play-button');
    await js('advanceStudio(0); advanceStudio(135)');
    assert.equal(await frame(), 4);
    assert.deepEqual(await pixel(200, 200), black);
    assert.deepEqual(await pixel(500, 200), red, 'Instance events only affect their own objects');

    await load([{ ...scene, events: [enter(1, { type: 'gotoFrame', target: 2 }), enter(2, { type: 'gotoFrame', target: 1 })] }]);
    await click('#preview-button');
    assert.equal(await paused(), true);
    assert.match(await js("document.querySelector('#status-message').textContent"), /circular frame actions/);
    await click('#stop-button');
  } finally {
    await js('restoreStudioTime()');
  }
}
