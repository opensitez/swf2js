import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function verifyExternalResources({ call, js, studio, profile }) {
  const seen = [];
  let hostedExport;
  const remote = createServer((req, res) => {
    if (req.url === '/game.html') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      res.end(hostedExport);
      return;
    }
    if (req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    seen.push([req.method, req.url]);
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    res.end('answer=yes');
  });
  remote.listen(0, '127.0.0.1');
  await once(remote, 'listening');
  const origin = 'http://127.0.0.1:' + remote.address().port;
  const project = {
    stage: { width: 320, height: 240, frameRate: 12, background: '#ffffff' },
    scenes: [{ id: 'main', durationFrames: 1, elements: [], events: [
      { trigger: 'frameEnter', frame: 1, actions: [{ type: 'script', script: 'boot' }] },
    ] }],
    scripts: [{ id: 'boot', language: 'actionscript', swfVersion: 8,
      code: 'stop(); var vars = new LoadVars(); vars.onData = function(body) { _root.reply = body; }; vars.load("' + origin + '/boot");' }],
  };
  async function until(expression) {
    for (let i = 0; i < 150; i++) {
      if (await js(expression).catch(() => false)) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail('Timed out waiting for ' + expression);
  }
  try {
    await call('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    for (const [mode, choice] of [[undefined], ['allow'], ['prompt', 'disallow'], ['prompt', 'allow']]) {
      seen.length = 0;
      const standalone = mode === 'prompt';
      const allowed = (choice ?? mode) === 'allow';
      const movie = structuredClone(project);
      movie.scripts[0].code += ' getURL("' + origin + '/first-link", "_blank");';
      if (!allowed) movie.scripts[0].code += ' var sound = new Sound(); sound.onLoad = function(ok) { _root.audioReady = ok; }; sound.onSoundComplete = function() { _root.audioDone = true; }; sound.loadSound("' + origin + '/stream.mp3", true);';
      const response = await fetch(studio + (standalone ? '/api/export/html' : '/api/preview'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: movie, externalResources: mode }),
      });
      assert.ok(response.ok);
      let url;
      if (standalone) {
        const file = path.join(profile, 'prompt-' + choice + '.html');
        await writeFile(file, new Uint8Array(await response.arrayBuffer()));
        url = pathToFileURL(file).href;
      } else url = studio + (await response.json()).url;
      await call('Page.navigate', { url });
      if (choice) {
        await until("document.querySelector('#external-prompt')?.open");
        assert.equal(await js("typeof globalThis.__swoof"), 'undefined');
        assert.deepEqual(seen, []);
        await js('document.querySelector("#external-prompt [value=' + choice + ']").click()');
      }
      await until("typeof globalThis.__swoof?.root.reply === 'string'");
      assert.equal(await js('__swoof.root.reply'), allowed ? 'answer=yes' : '');
      const data = await js(`(async () => {
        const req = new URLRequest(${JSON.stringify(origin + '/post')});
        req.method = 'POST';
        req.data = 'probe=1';
        const data = new URLLoader();
        const done = new Promise((resolve, reject) => {
          data.addEventListener('complete', () => resolve([data.status, data.data]));
          data.addEventListener('ioError', e => reject(new Error(e.text)));
        });
        data.load(req);
        return done;
      })()`);
      assert.deepEqual(data, [200, allowed ? 'answer=yes' : '']);
      if (!allowed) {
        await until('__swoof.root.audioReady && __swoof.root.audioDone');
        const placeholders = await js(`(async () => {
          const base = ${JSON.stringify(origin)};
          async function load(path) {
            const loader = new Loader();
            const done = new Promise(resolve => loader.contentLoaderInfo.addEventListener('complete', resolve));
            loader.load(new URLRequest(base + path));
            await done;
            return loader.content;
          }
          const picture = await load('/pixel.png');
          const movie = await load('/ad.swf');
          const sound = new Sound();
          const ready = new Promise(resolve => sound.addEventListener('complete', resolve));
          sound.load(new URLRequest(base + '/music.mp3'));
          await ready;
          const channel = sound.play();
          await new Promise(resolve => channel.addEventListener('soundComplete', resolve));
          return [picture.width, picture.height, picture.bitmapData.getPixel32(0, 0), movie.totalFrames];
        })()`);
        assert.deepEqual(placeholders, [1, 1, 0, 2]);
        assert.deepEqual(seen, []);
      } else assert.deepEqual(seen, [['GET', '/boot'], ['POST', '/post']]);
      const dialog = "document.querySelector('#movie-link-prompt')";
      const navigate = pathname => '__swoof_swflib.builtins.navigateToURL(new URLRequest(' + JSON.stringify(origin + pathname) + '))';
      await until(dialog + '?.open');
      await js(navigate('/while-pending'));
      assert.equal(await js(dialog + ".querySelector('bdi').textContent"), origin + '/first-link');
      await js(dialog + ".querySelector('[value=allow]').click()"); // Scripted clicks cannot grant permission.
      assert.equal(await js(dialog + '.open'), true);
      const approveLinks = mode === undefined || choice === 'allow';
      const point = await js(`(() => { const box = ${dialog}.querySelector('[value=${approveLinks ? 'allow' : 'block'}]').getBoundingClientRect();
        return {x:box.x + box.width/2, y:box.y + box.height/2}; })()`);
      if (mode === 'allow') {
        await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      } else {
        for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', {
          type, ...point, button: 'left', clickCount: 1,
        });
      }
      await until('!' + dialog);
      await call('Runtime.evaluate', { expression: navigate('/next-link'), userGesture: true });
      if (approveLinks) {
        for (let i = 0; i < 100 && !seen.some(([, url]) => url === '/next-link'); i++) {
          await new Promise(resolve => setTimeout(resolve, 20));
        }
      }
      assert.deepEqual(seen.filter(([, url]) => url.includes('link') || url === '/while-pending')
        .map(([, url]) => url).sort(), approveLinks ? ['/first-link', '/next-link'] : []);
      assert.equal(await js(dialog + '?.open === true'), false);
      if (!standalone) {
        assert.equal(await js("['camera','microphone','geolocation','display-capture','clipboard-read','payment','usb'].every(feature => !document.featurePolicy.allowsFeature(feature))"), true);
        const local = await js(`(async () => {
          const loader = new URLLoader();
          const complete = new Promise(resolve => loader.addEventListener('complete', () => resolve(loader.data.length)));
          loader.load(new URLRequest('./movie-data.js'));
          return complete;
        })()`);
        assert.ok(local > 0, 'packaged movie data remains accessible');
      }
    }
    async function openGame(projectId) {
      const response = await fetch(studio + '/api/export/html', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project, projectId }),
      });
      assert.ok(response.ok);
      hostedExport = await response.text();
      await call('Page.navigate', { url: origin + '/game.html' });
      await until('!!globalThis.__swoof?.root');
    }
    await openGame('save-test-one');
    await js("localStorage.setItem('swoof.so.slot', JSON.stringify({score:99}));");
    const save = "SharedObject.getLocal('slot')";
    assert.equal(await js(save + '.data.score'), undefined);
    await js("let slot = " + save + "; slot.data.score = 7; slot.flush()");
    await openGame('save-test-two');
    assert.equal(await js(save + '.data.score'), undefined);
    assert.equal(await js('SharedObject.getDiskUsage()'), 0);
    await js("let slot = " + save + "; slot.data.score = 2; slot.flush()");
    assert.equal(await js('SharedObject.deleteAll()'), 1);
    assert.equal(await js("JSON.parse(localStorage.getItem('swoof.so.slot')).score"), 99);
    await openGame('save-test-one');
    assert.equal(await js(save + '.data.score'), 7);
    await js("window.testCopies = []; Object.defineProperty(navigator, 'clipboard', { value: {writeText: async value => testCopies.push(value)} });");
    await js("System.setClipboard('background')");
    assert.deepEqual(await js('testCopies'), []);
    await call('Runtime.evaluate', { expression: "System.setClipboard('clicked')", userGesture: true });
    assert.deepEqual(await js('testCopies'), ['clicked']);
  } finally { remote.close(); }
}
