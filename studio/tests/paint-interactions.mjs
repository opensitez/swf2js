import assert from 'node:assert/strict';

export async function verifyPaintTools({ click, change, drag, js, pixel, exportProject, scrub }) {
  const load = async project => {
    await click('#import-project');
    await change('project-io-textarea', JSON.stringify(project));
    await click('#project-io-submit');
  };
  const tool = async (menu, name) => {
    await click('.' + menu + '-tools summary');
    await click('[data-tool="' + name + '"]');
  };
  const project = { stage: { width: 800, height: 450, frameRate: 24, background: '#ffffff' },
    scenes: [{ name: 'Paint', durationFrames: 4, elements: [] }] };
  await load(project);
  await tool('shape', 'star');
  await drag(110, 60, 220, 160);
  await change('star-points', '8');
  await change('star-radius', '70');
  await tool('shape', 'roundedRectangle');
  await drag(290, 100, 430, 210);
  await change('corner-radius', '30');
  await tool('paint', 'bucket');
  await change('paint-color', '#ee3311', 'input');
  await drag(360, 155);
  assert.deepEqual(await pixel(365, 155), [238, 51, 17, 255]);
  await tool('paint', 'ink');
  await change('paint-color', '#1122cc', 'input');
  await change('paint-size', '12');
  await drag(360, 155);
  await tool('paint', 'eyedropper');
  await drag(360, 155);
  assert.equal(await js("document.querySelector('#paint-color').value"), '#ee3311');
  await drag(165, 110);
  await change('gradient-type', 'linear');
  await tool('paint', 'gradientTransform');
  await drag(165, 110, 190, 120);
  await tool('paint', 'pencil');
  await drag(100, 240, 180, 270);
  await tool('paint', 'brush');
  await drag(100, 310, 220, 310);
  assert.deepEqual(await pixel(148, 310), [238, 51, 17, 255]);
  await scrub(2);
  await tool('paint', 'eraser');
  await drag(148, 290, 148, 330);
  assert.deepEqual(await pixel(148, 310), [255, 255, 255, 255]);
  assert.deepEqual(await pixel(170, 310), [238, 51, 17, 255]);
  await click('#undo');
  assert.deepEqual(await pixel(148, 310), [238, 51, 17, 255]);
  await click('#redo');
  const saved = await exportProject();
  const [star, rectangle, pencil, brush] = saved.scenes[0].elements;
  assert.deepEqual([star.starPoints, star.starRadius], [8, 70]);
  assert.ok(star.gradient.matrix.a > 0);
  assert.deepEqual([rectangle.cornerRadius, rectangle.strokeWidth, rectangle.stroke], [30, 12, '#1122cc']);
  assert.equal(pencil.closed, false);
  assert.equal(brush.closed, true);
  assert.ok(brush.keyframes.find(k => k.frame === 2).erasures.length);
  await load(saved);
  await scrub(1);
  assert.deepEqual(await pixel(148, 310), [238, 51, 17, 255]);
  await scrub(2);
  assert.deepEqual(await pixel(148, 310), [255, 255, 255, 255]);
}
