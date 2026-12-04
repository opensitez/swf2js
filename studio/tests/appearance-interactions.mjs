import assert from 'node:assert/strict';

export async function verifyAppearance({ click, change, js, scrub, pixel, drag, exportProject }) {
  async function load(project) {
    await click('#import-project');
    await change('project-io-textarea', JSON.stringify(project));
    await click('#project-io-submit');
  }
  const field = id => js(`document.getElementById(${JSON.stringify(id)}).value`);
  const art = { type: 'rectangle', x: 250, y: 180, width: 80, height: 40, scaleX: 1.5,
    rotation: 90, fill: '#ff0000', strokeWidth: 0, buttonAction: { type: 'gotoFrame', target: 7 },
    keyframes: [{ frame: 1 }, { frame: 7 }] };
  await click('#stop-button');
  const ink = await js(`(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#12ab34';
    ctx.fillRect(0, 0, 1, 1);
    return canvas.toDataURL();
  })()`);
  await load({ stage: { width: 800, height: 450, frameRate: 24, background: '#000000' },
    assets: [{ id: 'ink', kind: 'image', name: 'Ink', data: ink }],
    scenes: [{ name: 'Bitmap line', elements: [{ type: 'path', x: 250, y: 180, width: 100, height: 1,
      points: [{ x: -50, y: 0 }, { x: 50, y: 0 }], strokeWidth: 320.05,
      bitmapStroke: { assetId: 'ink', matrix: { a: 1, d: 1, b: 0, c: 0, tx: 0, ty: 0 }, repeat: true, smoothed: false } }] }] });
  for (let i = 0; i < 100 && await field('scene-name') !== 'Bitmap line'; i++) {
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.deepEqual(await pixel(250, 325), [18, 171, 52, 255], 'The canvas paints the full imported bitmap line width');
  assert.deepEqual(await pixel(250, 345), [0, 0, 0, 255]);
  await load({ stage: { width: 800, height: 450, frameRate: 24, background: '#000000' },
    scenes: [{ elements: [{ type: 'line', x: 250, y: 180, width: 100, height: 20, stroke: '#ff0000', strokeWidth: 12 }] }] });
  await click('.timeline-lane-label');
  await change('stroke-gradient-type', 'linear');
  await change('strokeGradient-endColor', '#0000ff');
  const leftStroke = await pixel(210, 182), rightStroke = await pixel(290, 182);
  assert.ok(leftStroke[0] > 200 && rightStroke[2] > 200, 'Stroke gradient changes color across its path');
  assert.equal((await exportProject()).scenes[0].elements[0].strokeGradient.endColor, '#0000ff');
  await load({ stage: { width: 800, height: 450, frameRate: 24, background: '#000000' },
    scenes: [{ durationFrames: 7, elements: [art] }] });
  await click('.timeline-lane-label');
  await change('gradient-type', 'linear');
  await change('gradient-endColor', '#0000ff');
  const start = await pixel(254, 126), end = await pixel(254, 234);
  assert.ok(start[0] > 225 && start[2] < 30 && end[2] > 225 && end[0] < 30,
    'Gradient follows the scaled and rotated long axis: ' + JSON.stringify({ start, end }));
  await change('gradient-type', 'radial');
  assert.equal(await field('gradient-endColor'), '#0000ff');
  const center = await pixel(251, 181), edge = await pixel(267, 180);
  assert.ok(center[0] > 220 && edge[2] > 205, 'Elliptical radial fill: ' + JSON.stringify({ center, edge }));
  await change('gradient-focus', 0.5);
  assert.ok((await pixel(250, 210))[0] > 230, 'Focal point follows the object rotation');
  await change('effect-type', 'blur');
  await change('effect-blurX', 20);
  await change('effect-blurY', 20);
  await click('#preview-button');
  const blurred = await pixel(273, 180);
  assert.ok(blurred[2] > 5, 'Blur paints beyond the transformed bounds: ' + blurred);
  assert.equal(await js("document.querySelector('#effect-blurX').disabled"), true);
  await click('#preview-button');
  await change('effect-type', 'glow');
  await change('effect-color', '#00ff00');
  await click('#preview-button');
  assert.ok((await pixel(273, 180))[1] > 5, 'Glow extends beyond transformed artwork');
  await click('#preview-button');
  await change('effect-type', 'shadow');
  await change('effect-distance', 30);
  await change('effect-angle', 0);
  await change('effect-blurX', 0);
  await change('effect-blurY', 0);
  await change('effect-alpha', 2);
  assert.equal(await field('effect-alpha'), '1', 'Invalid opacity restores the evaluated value');
  await click('#preview-button');
  assert.deepEqual(await pixel(282, 180), [0, 255, 0, 255]);
  assert.deepEqual(await pixel(303, 180), [0, 0, 0, 255]);
  await drag(282, 180);
  assert.equal(await field('playhead'), '1', 'A painted shadow is outside the button hit area');
  await drag(250, 180);
  assert.equal(await field('playhead'), '7', 'The transformed artwork activates the button');
  await click('#preview-button');
  assert.equal(await field('effect-type'), '', 'The pre-existing plain key retains its style');
  assert.equal(await field('gradient-type'), '');
  await change('gradient-type', 'radial');
  await change('gradient-focus', -0.5);
  await scrub(4);
  assert.equal(await field('gradient-focus'), '0', 'Scrubbing shows the tweened parameter');
  await change('gradient-focus', 0.25);
  assert.equal((await exportProject()).scenes[0].elements[0].keyframes.find(k => k.frame === 4).gradient.focus, 0.25);
  await scrub(1);
  await click('.timeline-lane-label');
  await change('effect-type', '');
  await click('#undo');
  assert.equal(await field('effect-type'), 'shadow');
  await click('#redo');
  assert.equal(await field('effect-type'), '');
  await click('#undo');
  const saved = await exportProject();
  await load(saved);
  assert.deepEqual(await exportProject(), saved);
  await click('#preview-button');
  assert.deepEqual(await pixel(282, 180), [0, 255, 0, 255], 'Reopened projects render the same effect');
}
