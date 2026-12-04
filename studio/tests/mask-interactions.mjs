import assert from 'node:assert/strict';

export async function verifyMasks({ click, change, js, scrub, pixel, drag, exportProject }) {
  const stage = { width: 800, height: 450, frameRate: 24, background: '#000000' };
  const black = [0, 0, 0, 255], red = [255, 0, 0, 255], blue = [0, 0, 255, 255];
  async function load(project) {
    await click('#import-project');
    await change('project-io-textarea', JSON.stringify(project));
    await click('#project-io-submit');
  }
  const track = id => click(`.timeline-lane[data-element-id="${id}"] .timeline-lane-label`);
  const box = (id, x, y, width, height, extra) =>
    ({ id, name: id, type: 'rectangle', strokeWidth: 0, x, y, width, height, ...extra });
  await click('#stop-button');
  await load({ stage, scenes: [{ durationFrames: 4,
    layers: [{ id: 'art', name: 'Art' }, { id: 'guides', name: 'Masks' }],
    elements: [
      box('target', 200, 180, 200, 130, { fill: '#ff0000', buttonAction: { type: 'gotoFrame', target: 3 } }),
      box('overlay', 230, 185, 10, 10, { fill: '#0000ff' }),
      box('ellipse', 200, 180, 120, 100, { type: 'ellipse', layerId: 'guides' }),
      box('window', 212, 180, 64, 140, { layerId: 'guides',
        keyframes: [{ frame: 1 }, { frame: 3, blank: true }, { frame: 4, x: 250 }] }),
    ] }] });
  await track('target');
  await click('[aria-label="Lock layer · Art"]');
  assert.equal(await js("document.querySelector('#mask-source').disabled"), true);
  await click('[aria-label="Unlock layer · Art"]');
  await change('mask-source', 'ellipse');
  await track('ellipse');
  await change('mask-source', 'window');
  assert.equal(await js("document.querySelector('#mask-source option[value=target]') === null"), true);
  assert.match(await js("document.querySelector('#mask-usage').textContent"), /Mask for target/);
  const saved = await exportProject();
  await load(saved);
  assert.deepEqual(await exportProject(), saved);
  await click('#preview-button');
  assert.deepEqual(await pixel(200, 180), red);
  assert.deepEqual(await pixel(230, 185), blue, 'Unmasked sibling retains its stacking position');
  assert.deepEqual(await pixel(165, 180), black, 'Outer mask clips the inner ellipse');
  assert.deepEqual(await pixel(240, 223), black, 'Ellipse cuts off the corner inside the outer mask');
  await drag(165, 180);
  await drag(240, 223);
  assert.equal(await js("document.querySelector('#playhead').value"), '1');
  await drag(204, 182);
  assert.equal(await js("document.querySelector('#playhead').value"), '3');
  assert.deepEqual(await pixel(204, 182), black, 'A blank mask frame hides its targets');
  await click('#preview-button');
  await scrub(4);
  assert.deepEqual(await pixel(204, 182), black);
  assert.deepEqual(await pixel(250, 182), red, 'Mask takes its keyed position');
  await scrub(1);
  await click('[aria-label="Move layer down · Masks"]');
  assert.deepEqual(await pixel(165, 180), black);
  assert.deepEqual(await pixel(230, 185), blue);
  await click('[aria-label="Hide layer · Masks"]');
  assert.deepEqual(await pixel(204, 182), black);
  await click('[aria-label="Show layer · Masks"]');
  await track('window');
  await drag(205, 174, 215, 174);
  assert.equal((await exportProject()).scenes[0].elements.find(item => item.id === 'window').keyframes[0].x, 222);
  await click('#undo');
  await click('#delete-element');
  assert.deepEqual(await pixel(165, 180), red);
  await click('#undo');
  await track('target');
  assert.deepEqual(await pixel(165, 180), black);
  await change('mask-source', '');
  assert.equal((await exportProject()).scenes[0].elements.find(item => item.id === 'target').maskId, undefined);

  // Two targets share a closed path. A preview action controls its visibility.
  await load({ stage, scenes: [{ durationFrames: 2, elements: [
    box('under', 200, 180, 120, 120, { fill: '#ff0000', maskId: 'triangle' }),
    box('over', 200, 155, 120, 60, { fill: '#0000ff', maskId: 'triangle' }),
    box('triangle', 200, 180, 100, 100, { type: 'path', closed: true,
      points: [{ x: -50, y: -50 }, { x: 50, y: -50 }, { x: -50, y: 50 }],
      strokeWidth: 20, effect: { type: 'glow' }, opacity: 0 }),
    box('switch', 350, 180, 40, 30, { buttonAction: { type: 'toggleVisibility', target: 'triangle' } }),
  ] }] });
  await click('#preview-button');
  assert.deepEqual(await pixel(180, 160), blue);
  assert.deepEqual(await pixel(165, 195), red);
  assert.deepEqual(await pixel(209, 185), black, 'Mask stroke and glow do not extend the filled path');
  await drag(350, 180);
  assert.deepEqual(await pixel(180, 160), black);
  assert.deepEqual(await pixel(165, 195), black);
  await drag(350, 180);
  assert.deepEqual(await pixel(180, 160), blue);
  await click('#stop-button');

  // A rotated symbol's native field and upper canvas share its outer mask and a local mask.
  const shape = box('circle', 100, 60, 100, 100, { type: 'circle' });
  const widget = { id: 'widget', name: 'Widget', width: 200, height: 120, elements: [
    box('base', 100, 60, 140, 90, { fill: '#ff0000', maskId: 'circle' }),
    box('field', 100, 60, 140, 90, { type: 'text', inputText: true, maskId: 'circle', text: 'Type' }),
    box('stripe', 100, 60, 24, 100, { fill: '#0000ff', maskId: 'circle' }), shape,
  ] };
  await load({ stage, symbols: [widget], scenes: [{ elements: [
    box('placed', 450, 230, 200, 120, { type: 'symbol', symbolId: 'widget', rotation: 90, maskId: 'outer' }),
    box('outer', 475, 230, 60, 110),
  ] }] });
  await click('#preview-button');
  const fieldAt = (x, y) => js(`(() => {
    const stage = document.querySelector('#stage'), r = stage.getBoundingClientRect();
    return document.elementFromPoint(r.x + ${x} * r.width / stage.width, r.y + ${y} * r.height / stage.height)?.tagName;
  })()`);
  assert.equal(await fieldAt(455, 232), 'TEXTAREA', 'Intersection admits native input');
  assert.notEqual(await fieldAt(425, 230), 'TEXTAREA', 'Ancestor mask clips native pointer input');
  assert.notEqual(await fieldAt(490, 270), 'TEXTAREA', 'Local circle clips native pointer input');
  await drag(455, 232);
  assert.equal(await js('document.activeElement.tagName'), 'TEXTAREA');
  assert.deepEqual(await pixel(455, 232), red);
  assert.deepEqual(await pixel(425, 230), black);
  const above = (x, y) => js(`Array.from(document.querySelector('#preview-surface canvas').getContext('2d').getImageData(${x},${y},1,1).data)`);
  assert.deepEqual(await above(455, 232), blue);
  assert.equal((await above(425, 230))[3], 0, 'Canvas above native input also inherits clipping');

  // Imported masks swapped at one depth (a mask slot) keep clipping, as in Flash: the target
  // links to the first, a symbol takes over on frame 2 (its line does not clip), and with
  // nothing at the depth on frame 3 the target shows unmasked.
  if (await js("document.querySelector('#preview-button').getAttribute('aria-pressed')") === 'true') await click('#preview-button');
  // Drawn at 200 × 200 and placed at half size: the circle is 60 px wide on stage.
  const blob = { id: 'blob', name: 'Blob', width: 200, height: 200, elements: [
    box('dot', 100, 100, 120, 120, { type: 'circle' }),
    box('rule', 100, 190, 200, 1, { type: 'line', strokeWidth: 10, stroke: '#ffffff' }),
  ] };
  await load({ stage, symbols: [blob], scenes: [{ durationFrames: 3, elements: [
    box('slotA', 300, 225, 100, 100, { depth: 3, clipDepth: 5, keyframes: [{ frame: 1 }, { frame: 2, blank: true }] }),
    box('slotB', 500, 225, 100, 100, { type: 'symbol', symbolId: 'blob', depth: 3, clipDepth: 5,
      keyframes: [{ frame: 1, blank: true }, { frame: 2 }, { frame: 3, blank: true }] }),
    box('body', 400, 225, 300, 200, { fill: '#ff0000', depth: 4, maskId: 'slotA' }),
  ] }] });
  await scrub(1);
  assert.deepEqual(await pixel(500, 225), black);
  await scrub(2);
  assert.deepEqual(await pixel(300, 225), black, 'The swapped-in mask replaces the first');
  assert.deepEqual(await pixel(500, 225), red, 'A symbol in the slot clips by its filled shapes');
  assert.deepEqual(await pixel(470, 197), black, 'Inside the symbol box, outside its circle');
  assert.deepEqual(await pixel(500, 270), black, 'A line in a symbol mask does not clip');
  await scrub(3);
  assert.deepEqual(await pixel(300, 225), red, 'Nothing in the slot: unmasked, as in Flash');
  assert.deepEqual(await pixel(500, 225), red);
  await load({ stage, symbols: [blob], scenes: [{ elements: [
    box('onlyMask', 500, 225, 100, 100, { type: 'symbol', symbolId: 'blob', depth: 3, clipDepth: 5 }),
    box('body', 400, 225, 300, 200, { fill: '#ff0000', depth: 4, maskId: 'onlyMask' }),
  ] }] });
  assert.deepEqual(await pixel(500, 225), red);
  assert.deepEqual(await pixel(300, 225), black, 'A sprite can be the sole mask at its depth');
}
