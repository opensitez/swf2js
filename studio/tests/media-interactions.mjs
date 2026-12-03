import assert from 'node:assert/strict';

export async function verifyMedia({ js, click, change, scrub, pixel, exportProject }) {
  const until = async expression => {
    for (let i = 0; i < 150; i++) {
      if (await js(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Timed out: ' + expression);
  };
  const load = async project => {
    await click('#import-project');
    await change('project-io-textarea', JSON.stringify(project));
    await click('#project-io-submit');
    await until("!document.querySelector('#project-io-dialog').open");
  };
  await click('#stop-button');
  await load({ stage: { width: 800, height: 450, frameRate: 24, background: '#000000' },
    scenes: [{ name: 'Local media', durationFrames: 100, elements: [] }] });
  await click('#tab-library');
  await js(`(async () => {
    const canvas = document.createElement('canvas'); canvas.width=80; canvas.height=40;
    const c = canvas.getContext('2d'); c.fillStyle='red'; c.fillRect(0,0,80,40);
    c.fillStyle='blue'; c.fillRect(20,0,40,40);
    const png = await new Promise(done => canvas.toBlob(done, 'image/png'));
    const wav = new ArrayBuffer(44 + 16000), view = new DataView(wav);
    const tag = (pos,s) => [...s].forEach((ch,i) => view.setUint8(pos+i,ch.charCodeAt(0)));
    tag(0,'RIFF'); view.setUint32(4,36+16000,true); tag(8,'WAVE'); tag(12,'fmt ');
    view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
    view.setUint32(24,8000,true); view.setUint32(28,16000,true); view.setUint16(32,2,true);
    view.setUint16(34,16,true); tag(36,'data'); view.setUint32(40,16000,true);
    for(let i=0;i<8000;i++) view.setInt16(44+2*i,Math.sin(i/10)*1000,true);
    const transfer=new DataTransfer();
    transfer.items.add(new File([png],'blocks.png',{type:'image/png'}));
    transfer.items.add(new File([wav],'tone.wav'));
    const input=document.querySelector('#media-files'); input.files=transfer.files; input.dispatchEvent(new Event('change'));
  })()`);
  await until("document.querySelector('#media-library').options.length === 2 && !document.querySelector('#media-import').disabled");
  await click('#media-place');
  assert.deepEqual(await pixel(365, 223), [255, 0, 0, 255]);
  assert.deepEqual(await pixel(401, 223), [0, 0, 255, 255]);
  await js(`{ const field=document.querySelector('[data-property=height]'); field.value=80; field.dispatchEvent(new Event('change',{bubbles:true})); }`);
  assert.deepEqual(await pixel(406, 195), [0, 0, 0, 255]);
  await change('bitmap-fit', 'cover');
  assert.deepEqual(await pixel(365, 195), [0, 0, 255, 255]);
  await change('bitmap-crop-x', 0);
  assert.deepEqual(await pixel(365, 195), [255, 0, 0, 255], 'The crop can be aligned with the left edge');
  await change('bitmap-fit', 'stretch');
  assert.deepEqual(await pixel(365, 195), [255, 0, 0, 255]);
  await scrub(5);
  const audioId = await js("document.querySelector('#media-library').options[1].value");
  await change('media-library', audioId);
  await click('#media-place');
  assert.equal(await js("document.querySelector('#audio-start').value"), '5');
  await change('audio-end', 64);
  await click('#audio-loop');
  const saved = await exportProject();
  assert.equal(saved.assets.length, 2);
  assert.equal(saved.scenes[0].audioClips[0].loop, true);
  const broken = structuredClone(saved);
  broken.assets.find(asset => asset.kind === 'audio').data = 'data:audio/wav;base64,AQ==';
  await click('#import-project');
  await change('project-io-textarea', JSON.stringify(broken));
  await click('#project-io-submit');
  await until("!document.querySelector('#project-io-error').hidden");
  assert.match(await js("document.querySelector('#project-io-error').textContent"), /decode tone.wav/);
  await click('#project-io-close');
  assert.deepEqual(await exportProject(), saved);
  await load(saved);
  assert.deepEqual(await exportProject(), saved);
  assert.deepEqual(await pixel(365, 195), [255, 0, 0, 255]);
  await click('.audio-span');
  assert.equal(await js("document.querySelector('#timeline-audio').value"), saved.scenes[0].audioClips[0].id);
  await js(`{
    const proto=AudioBufferSourceNode.prototype, start=proto.start, stop=proto.stop;
    window.mediaCalls=[];
    proto.start=function(...args){window.mediaCalls.push(['start',args[1],this.loop,this.buffer.duration]);return start.apply(this,args);};
    proto.stop=function(...args){window.mediaCalls.push(args.length ? ['scheduledStop',args[0]] : ['stop']);return stop.apply(this,args);};
    window.restoreMedia=()=>{proto.start=start;proto.stop=stop;};
  }`);
  try {
    await scrub(17);
    assert.deepEqual(await js('mediaCalls'), [], 'Authoring stays silent');
    await click('#play-button');
    let calls = await js('mediaCalls');
    assert.equal(calls[0][0], 'start');
    assert.ok(Math.abs(calls[0][1] - 0.5) < .001 && Math.abs(calls[0][3] - 1) < .001);
    assert.equal(calls[0][2], true);
    await click('#play-button');
    assert.deepEqual(await js('mediaCalls.at(-1)'), ['stop']);
    await click('#stop-button');
    await scrub(60);
    await click('#play-button');
    calls = await js('mediaCalls');
    const resumed = calls.findLast(call => call[0] === 'start');
    assert.ok(Math.abs(resumed[1] - (55 / 24 % 1)) < .001);
    await until("Number(document.querySelector('#playhead').value) > 64");
    assert.deepEqual(await js('mediaCalls.at(-1)'), ['stop']);
    await click('#stop-button');
  } finally { await js('restoreMedia()'); }
  await click('.audio-span');
  await click('#audio-remove');
  await change('media-library', audioId);
  await click('#media-remove');
  assert.equal((await exportProject()).assets.length, 1);
  await click('#undo');
  await click('#undo');
  assert.deepEqual(await exportProject(), saved);
}
