import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { precompileCompanionSwfs } from '../emitter/embedded-swf.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function movie(version, tags = Buffer.alloc(0)) {
  const bytes = Buffer.concat([Buffer.from([0x46, 0x57, 0x53, version, 0, 0, 0, 0, 8, 0, 0, 24, 1, 0]),
    tags, Buffer.from([64, 0, 0, 0])]);
  bytes.writeUInt32LE(bytes.length, 4);
  return bytes;
}

function casingFrame() {
  const push = (text) => [0x96, text.length + 2, 0, 0, ...Buffer.from(text), 0];
  const actions = Buffer.from([
    ...push('FirstName'), ...push('before'), 0x1d,
    ...push('firstname'), ...push('after'), 0x1d,
    ...push('computedRead'), ...push('FIRST'), ...push('NAME'), 0x21, 0x1c, 0x1d, 0,
  ]);
  const header = Buffer.alloc(6);
  header.writeUInt16LE((12 << 6) | 63);
  header.writeUInt32LE(actions.length, 2);
  return Buffer.concat([header, actions]);
}

function mountExport(bundle, omit, globals = {}, failedScript) {
  const requests = [];
  const outlinedRects = [];
  const rotations = [];
  const ctx = new Proxy({
    strokeRect: (...rect) => outlinedRects.push(rect),
    rotate: angle => rotations.push(angle),
  }, {
    get: (target, property) => typeof target[property] === 'function' ? target[property] : () => {},
  });
  const href = 'https://example.test/host/index.html';
  const sandbox = {
    console, URL, location: new URL(href), atob, setTimeout, clearTimeout,
    addEventListener() {}, removeEventListener() {}, requestAnimationFrame() { return 1; },
    document: {
      baseURI: href,
      querySelector(selector) {
        if (selector !== 'meta[name="swoof-external-resources"]') return null;
        const html = readFileSync(join(bundle, 'index.html'), 'utf8');
        return { content: html.match(/name="swoof-external-resources" content="([^"]*)"/)[1] };
      },
      getElementById() { return null; },
      createElement(tag) { return tag === 'script' ? { remove() {} } : { getContext: () => ctx, style: {} }; },
      head: { appendChild(script) {
        requests.push(script.src);
        if (failedScript && script.src.includes(failedScript)) { script.onerror(); return; }
        sandbox.document.currentScript = script;
        try { runInContext(readFileSync(join(bundle, script.src), 'utf8'), context); }
        finally { sandbox.document.currentScript = null; }
        script.onload();
      } },
    },
    Image: class {
      width = 3;
      set src(url) { requests.push(url); this.onload(); }
    },
    ...globals,
  };
  sandbox.window = sandbox;
  const context = createContext(sandbox);
  // A single converted movie keeps swoof.js in its folder; batch runs share one beside it.
  const player = existsSync(join(bundle, 'swoof.js')) ? 'swoof.js' : '../swoof.js';
  for (const file of [player, 'movie-data.js', ...(!omit ? ['binary-data.js'] : []), 'bundle.js']) {
    runInContext(readFileSync(join(bundle, file), 'utf8'), context);
  }
  return { context, requests, href, sandbox, outlinedRects, rotations };
}

function detachedLoaderTag() {
  const names = ['flash.display', 'flash.net', 'flash.system', '', 'Loader', 'URLRequest', 'ApplicationDomain',
    'currentDomain', 'recordDetachedLoader', 'load', 'grandchild.swf?path=raw'];
  const abc = [16, 0, 46, 0, 0, 0, 0, names.length + 1];
  for (const name of names) abc.push(name.length, ...Buffer.from(name));
  abc.push(5, 0x16, 1, 0x16, 2, 0x16, 3, 0x16, 4, 0); // namespaces, no namespace sets
  const qnames = [[1, 5], [2, 6], [3, 7], [4, 8], [4, 9], [4, 10]];
  abc.push(qnames.length + 1);
  for (const [namespace, name] of qnames) abc.push(7, namespace, name);
  abc.push(1, 0, 0, 0, 0); // script initializer signature
  abc.push(0, 0, 1, 0, 0); // no metadata/classes, one script without traits
  const code = [
    0x60, 1, 0x42, 0, 0xd5,                      // const loader = new Loader()
    0x5d, 5, 0xd1, 0x60, 3, 0x66, 4, 0x4f, 5, 2, // recordDetachedLoader(loader, ApplicationDomain.currentDomain)
    0xd1, 0x60, 2, 0x2c, 11, 0x42, 1, 0x4f, 6, 1, // loader.load(new URLRequest('grandchild.swf?path=raw'))
    0x47,
  ];
  abc.push(1, 0, 3, 2, 0, 0, code.length, ...code, 0, 0);
  const payload = Buffer.from([0, 0, 0, 0, 0, ...abc]); // DoABC flags and empty name
  const header = Buffer.alloc(6);
  header.writeUInt16LE((82 << 6) | 63);
  header.writeUInt32LE(payload.length, 2);
  return Buffer.concat([Buffer.from([0x44, 0x11, 8, 0, 0, 0]), header, payload]); // FileAttributes with AS3 flag
}

it('rejects local traversal, encoded separators, absolute URLs and symlinks outside the movie source tree', async () => {
  const path = mkdtempSync(join(tmpdir(), 'swoof-companion-path-'));
  try {
    const source = join(path, 'source');
    mkdirSync(source);
    const host = join(source, 'host.swf');
    writeFileSync(host, movie(10));
    const outside = join(path, 'outside.swf');
    writeFileSync(outside, movie(11));
    symlinkSync(outside, join(source, 'escape.swf'));
    const diagnostics = new DiagnosticsCollector();
    for (const url of ['../outside.swf', '%2e%2e/outside.swf', 'movies%2fchild.swf',
      'https://example.test/child.swf', '/outside.swf', 'C:\\outside.swf']) {
      await expect(precompileCompanionSwfs(host, [url], diagnostics)).rejects.toThrow(/package-relative/);
    }
    await expect(precompileCompanionSwfs(host, ['escape.swf'], diagnostics)).rejects.toThrow(/outside the source directory/);
    writeFileSync(join(source, 'invalid.swf'), 'not an SWF');
    await expect(precompileCompanionSwfs(host, ['invalid.swf'], diagnostics)).rejects.toThrow(/not a SWF/);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

it.each(['command line', 'archive manifest'])('packages a JavaScript movie factory configured by %s', async mapping => {
  const path = mkdtempSync(join(tmpdir(), 'swoof-companion-factory-'));
  const host = join(path, 'host.swf');
  const factory = join(path, 'offline.js');
  const out = join(path, 'export');
  const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
  const companionUrl = 'https://api.example.test/features.swf';
  try {
    writeFileSync(host, movie(10));
    writeFileSync(factory, `document.currentScript._swoofMovieFactory = () => {
      const clip = new MovieClip();
      clip.isOnline = () => false;
      return clip;
    };`);
    const args = [cli, host, '-o', out];
    if (mapping === 'archive manifest') {
      writeFileSync(join(path, 'host.companions.json'), JSON.stringify({ [companionUrl]: 'offline.js' }));
    } else {
      args.push('--companion-swf', `${companionUrl}=${factory}`);
    }
    const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const { context, requests } = mountExport(join(out, 'host'), true);
    const outcome = await runInContext(`new Promise((resolve, reject) => {
      const loader = new Loader(), info = loader.contentLoaderInfo, events = [];
      for (const type of ['open', 'init', 'complete']) {
        info.addEventListener(type, event => {
          events.push(type);
          if (type === 'complete') resolve({
            events, online: loader.content.isOnline(), url: info.url, bytes: info.bytesTotal,
          });
        });
      }
      info.addEventListener('ioError', event => reject(new Error(event.text)));
      loader.load(new URLRequest(${JSON.stringify(companionUrl + '?version=2')}));
    })`, context);
    expect(outcome).toEqual({
      events: ['open', 'init', 'complete'], online: false, url: companionUrl + '?version=2', bytes: 0,
    });
    expect(requests).toEqual(['assets/companion-features/companion-features.js']);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

it.each(['other/mapped.swf', 'http://ads.example.test/mapped.swf'])(
  'auto-packages siblings and mounts an explicit alias %s without fetching SWFs', async (mappedUrl) => {
  const path = mkdtempSync(join(tmpdir(), 'swoof-companion-local-'));
  const source = join(path, 'source');
  const out = join(path, 'export');
  const host = join(source, 'host.swf');
  const external = join(path, 'elsewhere.swf');
  const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
  try {
    mkdirSync(source);
    const push = value => {
      const data = [0, ...Buffer.from(value), 0];
      return [0x96, data.length, 0, ...data];
    };
    const actionTag = bytecode => {
      const head = Buffer.alloc(6);
      head.writeUInt16LE((12 << 6) | 63);
      head.writeUInt32LE(bytecode.length + 1, 2);
      return Buffer.concat([head, Buffer.from([...bytecode, 0])]);
    };
    const hostActions = actionTag([
      ...push('requested'), ...push('./local%20intro.swf?asset=1'), 0x1d,
      ...push('movieLoader'), 0x96, 5, 0, 7, 0, 0, 0, 0, ...push('MovieClipLoader'), 0x40, 0x1d,
    ]);
    const child = movie(8, Buffer.concat([
      actionTag([...push('another'), ...push('menu.swf'), 0x1d]),
      Buffer.from([64, 0]),
    ]));
    child.writeUInt16LE(12 << 8, 10);
    child.writeUInt16LE(2, 12);
    writeFileSync(host, movie(8, hostActions));
    writeFileSync(join(source, 'local intro.swf'), child);
    writeFileSync(join(source, 'menu.swf'), movie(8));
    writeFileSync(join(source, 'unused.swf'), movie(8));
    writeFileSync(external, movie(11));
    const result = spawnSync(process.execPath, [
      cli, host, '-o', out, '--companion-swf', `${mappedUrl}=${external}`, '--omit-embedded-swf-bytes',
    ], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const bundle = join(out, 'host');
    expect(readdirSync(join(bundle, 'assets')).sort()).toEqual([
      'companion-local-intro', 'companion-mapped', 'companion-menu',
    ]);
    const { context, requests, outlinedRects, rotations } = mountExport(bundle, true);
    expect(requests).toEqual([]);
    const loaded = await runInContext(`(async () => {
      const { root, timeline } = __swoof;
      timeline.enter();
      const holder = root.createEmptyMovieClip('holder', 4);
      const events = [];
      const loader = root.movieLoader;
      function loadLegacy(url, received) {
        return new Promise((resolve, reject) => {
          const listener = {
            onLoadStart() { received.push('start'); },
            onLoadProgress() { received.push('progress'); },
            onLoadComplete() { received.push('complete'); },
            onLoadInit() { received.push('init'); loader.removeListener(listener); resolve(); },
            onLoadError(clip, error) { loader.removeListener(listener); reject(new Error(error)); },
          };
          loader.addListener(listener);
          loader.loadClip(url, holder);
        });
      }
      await loadLegacy(root.requested, events);
      const initial = [holder._currentframe, holder._totalframes, holder.getBytesLoaded()];
      timeline.tick();
      const halfTick = holder._currentframe;
      timeline.tick();
      const advanced = holder._currentframe;
      loader.unloadClip(holder);
      const unloaded = holder._swoofLoadedImage === null;
      const fallbackEvents = [];
      await loadLegacy('https://ads.example.test/unregistered.swf?once=1', fallbackEvents);
      const fallback = [holder._currentframe, holder._totalframes, holder._width, holder._height, holder.getBytesLoaded()];
      for (let tick = 0; tick < 23; tick++) timeline.tick();
      fallback.push(holder._currentframe);
      timeline.tick();
      fallback.push(holder._currentframe);
      timeline.tick();
      fallback.push(holder._currentframe);
      loader.unloadClip(holder);
      const second = new Loader();
      await new Promise((resolve, reject) => {
        second.contentLoaderInfo.addEventListener('complete', resolve);
        second.contentLoaderInfo.addEventListener('ioError', event => reject(new Error(event.text)));
        second.load(new URLRequest(${JSON.stringify(mappedUrl)}));
      });
      return { initial, halfTick, advanced, events, unloaded, fallback, fallbackEvents,
        mappedUrl: second.contentLoaderInfo.url, version: second.contentLoaderInfo.swfVersion };
    })()`, context);
    expect(loaded).toEqual({
      initial: [1, 2, child.length], halfTick: 1, advanced: 2, events: ['start', 'progress', 'complete', 'init'],
      unloaded: true, mappedUrl: new URL(mappedUrl, 'https://example.test/host/index.html').href, version: 11,
      fallback: [1, 2, 28, 20, 0, 1, 2, 2], fallbackEvents: ['start', 'progress', 'complete', 'init'],
    });
    expect(requests).toEqual([
      'assets/companion-local-intro/companion-local-intro.js', 'assets/companion-mapped/companion-mapped.js',
    ]);
    expect(outlinedRects).toEqual([]);
    expect(rotations.every(angle => Math.abs(angle) <= 0.05)).toBe(true);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

it('loads an opt-in blank companion, holds its final frame, and emits no original SWF bytes', async () => {
  const path = mkdtempSync(join(tmpdir(), 'swoof-companion-blank-'));
  const host = join(path, 'host.swf');
  const out = join(path, 'export');
  const url = 'http://ads.example.test/preroll.swf';
  try {
    writeFileSync(host, movie(10));
    const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
    const result = spawnSync(process.execPath, [
      cli, host, '-o', out, '--blank-companion-swf', url,
    ], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const bundle = join(out, 'host');
    expect(readdirSync(bundle)).not.toContain('binary-data.js');
    const { context, requests } = mountExport(bundle, true);
    const loaded = await runInContext(`(async () => {
      const loader = new Loader();
      const info = loader.contentLoaderInfo;
      const events = [];
      for (const type of ['open', 'progress', 'init', 'complete']) {
        info.addEventListener(type, event => events.push(event.type));
      }
      await new Promise((resolve, reject) => {
        info.addEventListener('complete', resolve);
        info.addEventListener('ioError', event => reject(new Error(event.text)));
        loader.load(new URLRequest(${JSON.stringify(url)}));
      });
      const clip = loader.content;
      const timeline = clip._swoofTimeline;
      const initial = [timeline.frame + 1, timeline.playing, clip.totalFrames];
      timeline.tick();
      const next = [timeline.frame + 1, timeline.playing];
      timeline.tick();
      return { events, initial, next, final: timeline.frame + 1, bytes: info.bytes.length };
    })()`, context);
    expect(loaded).toEqual({
      events: ['open', 'progress', 'init', 'complete'], initial: [1, true, 2],
      next: [2, false], final: 2, bytes: 0,
    });
    expect(requests).toEqual(['assets/companion-preroll/companion-preroll.js']);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

it('uses each SWF header for static and computed AVM1 identifier casing', async () => {
  const path = mkdtempSync(join(tmpdir(), 'swoof-companion-casing-'));
  try {
    const host = join(path, 'host.swf');
    const tags = casingFrame();
    writeFileSync(host, movie(7, tags));
    writeFileSync(join(path, 'legacy.swf'), movie(6, tags));
    writeFileSync(join(path, 'strict.swf'), movie(7, tags));
    const out = join(path, 'export');
    const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
    const result = spawnSync(process.execPath, [cli, host, '-o', out, '--companion-swf', 'legacy.swf',
      '--companion-swf', 'strict.swf', '--omit-embedded-swf-bytes'], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const { context } = mountExport(join(out, 'host'), true);
    const values = await runInContext(`(async () => {
      function names(root) {
        const authoredKeys = Object.keys(root).filter(key => key.toLowerCase() === 'firstname');
        return [authoredKeys, root.FirstName, root.firstname, root.computedRead];
      }
      const children = new Map();
      const createEmbedded = __swoof_swflib.createEmbeddedMovieRuntime;
      __swoof_swflib.createEmbeddedMovieRuntime = function (runtime, global, environment, metadata, loadAssets, getBytes, createMovie) {
        return createEmbedded(runtime, global, environment, metadata, loadAssets, getBytes, (embedded, data) => {
          const content = createMovie(embedded, data);
          children.set(data.swfVersion, names(embedded.global.__swoof.root));
          return content;
        });
      };
      function load(url) {
        const loader = new Loader();
        return new Promise((resolve, reject) => {
          loader.contentLoaderInfo.addEventListener('complete', resolve);
          loader.contentLoaderInfo.addEventListener('ioError', event => reject(new Error(event.text)));
          loader.load(new URLRequest(url));
        });
      }
      __swoof.timeline.enter();
      await Promise.all([load('legacy.swf'), load('strict.swf')]);
      return { legacy: children.get(6), strict: children.get(7), host: names(__swoof.root) };
    })()`, context);
    expect(values).toEqual({
      legacy: [['FirstName'], 'after', 'after', 'after'],
      strict: [['FirstName', 'firstname'], 'before', 'after', undefined],
      host: [['FirstName', 'firstname'], 'before', 'after', undefined],
    });
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

it('uses the CLI movie version for string-to-number conversions', () => {
  const path = mkdtempSync(join(tmpdir(), 'swoof-number-versions-'));
  try {
    const values = [
      '', ' ', ' 12', '12 ', '12junk', '077', '-077', '078', '0x1f', '-0x1f', ' 0x1f',
      '0xffffffff', '0x1\n', '0b11', 'Infinity', 'NaN', '1e309', '1e+', '.', '-.5', '1.2.3',
    ];
    const text = value => [0, ...Buffer.from(value), 0];
    const int = value => [7, value, 0, 0, 0];
    const push = (...parts) => {
      const payload = parts.flat();
      return [0x96, payload.length, 0, ...payload];
    };
    const versions = [4, 5, 6, 7];
    const inputs = versions.map(version => {
      const actions = Buffer.from([
        ...values.flatMap((value, index) => [
          ...push(text('op' + index), text(value), version < 5 ? text('1') : int(1)), 0x0c, 0x1d, // Multiply
          ...(version < 5 ? [] : [
            ...push(text('cast' + index), text(value)), 0x4a, 0x1d, // ToNumber
            ...push(text('call' + index), text(value), int(1), text('Number')), 0x3d, 0x1d,
          ]),
        ]),
        ...(version < 5 ? [] : [
          ...push(text('numberDefault'), int(0), text('Number')), 0x3d, 0x1d,
          ...push(text('numberUndefined'), [3], int(1), text('Number')), 0x3d, 0x1d,
          ...push(text('boxed'), text('077'), int(1), text('Number')), 0x40, 0x1d,
        ]), 0,
      ]);
      const header = Buffer.alloc(6);
      header.writeUInt16LE((12 << 6) | 63);
      header.writeUInt32LE(actions.length, 2);
      const file = join(path, `v${version}.swf`);
      writeFileSync(file, movie(version, Buffer.concat([header, actions])));
      return file;
    });
    const out = join(path, 'export');
    const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
    const result = spawnSync(process.execPath, [cli, ...inputs, '-o', out, '--omit-embedded-swf-bytes'], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    for (const version of versions) {
      const { context } = mountExport(join(out, `v${version}`), true);
      const root = runInContext('__swoof.timeline.enter(); __swoof.root;', context);
      const legacy = version === 4;
      const radix = version >= 6;
      const invalid = legacy ? 0 : NaN;
      const expected = [
        invalid, invalid, 12, legacy ? 12 : NaN, legacy ? 12 : NaN, radix ? 63 : 77, radix ? -63 : -77,
        78, radix ? 31 : invalid, legacy ? -0 : NaN, legacy ? 0 : NaN, radix ? -1 : invalid,
        invalid, invalid, invalid, invalid, Infinity, 1, 0, -0.5, legacy ? 1.23 : NaN,
      ];
      expect(values.map((_, i) => root['op' + i])).toEqual(expected);
      if (legacy) continue;
      expect(values.map((_, i) => root['cast' + i])).toEqual(expected);
      expect(values.map((_, i) => root['call' + i])).toEqual(expected);
      expect(root.numberDefault).toBe(0);
      expect(root.numberUndefined).toBe(version >= 7 ? NaN : 0);
      expect(root.boxed.valueOf()).toBe(radix ? 63 : 77);
    }
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

it.each([false, true])('loads a CLI-declared companion URL without an SWF request (omit bytes %s)', async (omit) => {
  const path = mkdtempSync(join(tmpdir(), 'swoof-companion-'));
  try {
    mkdirSync(join(path, 'movies'));
    const host = join(path, 'host.swf');
    writeFileSync(host, movie(10));
    writeFileSync(join(path, 'movies', 'child one.swf'), movie(11));
    writeFileSync(join(path, 'movies', 'child two.swf'), movie(11));
    const out = join(path, 'export');
    const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
    const result = spawnSync(process.execPath, [cli, host, '-o', out, '--companion-swf', 'movies/child%20one.swf',
      '--companion-swf', './movies/child two.swf', ...(omit ? ['--omit-embedded-swf-bytes'] : [])], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const { context, requests, href } = mountExport(join(out, 'host'), omit, {}, 'child-two');
    expect(requests).toEqual([]);
    const loaded = await runInContext(`(async () => {
      function load(url, owner, context) {
        const loader = new Loader();
        owner.addChild(loader);
        const info = loader.contentLoaderInfo;
        const events = [];
        for (const event of ['open', 'progress', 'init', 'complete', 'ioError']) {
          info.addEventListener(event, e => events.push([e.type, e.bytesLoaded ?? info.bytesLoaded, e.bytesTotal ?? info.bytesTotal]));
        }
        return new Promise(resolve => {
          info.addEventListener('complete', () => resolve({ loader, info, events }));
          info.addEventListener('ioError', e => resolve({ loader, info, events, error: e.text }));
          loader.load(new URLRequest(url), context);
        });
      }
      const stage = __swoof_swflib.stage;
      const domain = new ApplicationDomain(ApplicationDomain.currentDomain);
      const selected = new LoaderContext(false, domain);
      selected.allowCodeImport = false;
      const first = await load('./movies/%63hild one.swf?cache=2', stage, selected);
      const override = new LoaderContext();
      override.parameters = { fromContext: 'yes' };
      const second = await load('movies/child%20one.swf?ignored=yes', stage, override);
      const failed = await load('child two.swf', first.loader.content);
      const missing = await load('https://remote.test/movies/child%20one.swf?offline=yes', stage);
      const missingRelative = await load('missing.swf', stage);
      const fallbackClip = missing.loader.content;
      const initialFallbackFrame = fallbackClip.currentFrame;
      stage.frameRate = 60;
      for (let tick = 0; tick < 59; tick++) __swoof_swflib.pulseFrameEvents();
      const beforeLastTick = fallbackClip.currentFrame;
      __swoof_swflib.pulseFrameEvents();
      __swoof_swflib.pulseFrameEvents();
      const image = await load('https://images.example.test/sample.png', stage);
      const cancelled = new Loader();
      let cancelledEvents = 0;
      for (const type of ['progress', 'init', 'complete', 'ioError']) {
        cancelled.contentLoaderInfo.addEventListener(type, () => cancelledEvents++);
      }
      cancelled.load(new URLRequest('movies/child%20one.swf'));
      cancelled.close();
      await new Promise(resolve => setTimeout(resolve, 0));
      const content = first.loader.content;
      first.loader.unloadAndStop();
      return {
        events: first.events, url: first.info.url, loaderUrl: first.info.loaderURL,
        metadata: [first.info.swfVersion, first.info.width, first.info.frameRate, first.info.parameters.cache],
        parameters: second.info.parameters,
        correctDomain: first.info.applicationDomain === domain,
        defaultChildDomain: failed.info.applicationDomain.parentDomain === domain,
        unloaded: !content.parent && first.loader.content === null,
        failure: [failed.info.url, failed.info.loaderURL, failed.events, failed.error],
        missing: {
          events: missing.events, bytes: missing.info.bytes.length, parameter: missing.info.parameters.offline,
          size: [missing.info.width, missing.info.height, fallbackClip.width, fallbackClip.height],
          playback: [initialFallbackFrame, beforeLastTick, fallbackClip.currentFrame, fallbackClip.totalFrames, fallbackClip._playing],
          relativeLoaded: Boolean(missingRelative.loader.content),
        },
        imageWidth: image.loader.content.width, cancelledEvents,
      };
    })()`, context);
    expect(loaded).toMatchObject({
      events: [['open', 0, 18], ['progress', 18, 18], ['init', 18, 18], ['complete', 18, 18]],
      url: 'https://example.test/host/movies/%63hild%20one.swf?cache=2', loaderUrl: href,
      metadata: [11, 1, 24, '2'], correctDomain: true, defaultChildDomain: true, unloaded: true,
      parameters: { fromContext: 'yes' },
      failure: ['https://example.test/host/movies/child%20two.swf', 'https://example.test/host/movies/%63hild%20one.swf?cache=2',
        [['open', 0, 18], ['ioError', 0, 18]], expect.stringContaining('Unable to load compiled embedded SWF')],
      missing: {
        events: [['open', 0, 0], ['progress', 0, 0], ['init', 0, 0], ['complete', 0, 0]],
        bytes: 0, parameter: 'yes', size: [28, 20, 28, 20], playback: [1, 1, 2, 2, false], relativeLoaded: true,
      },
      imageWidth: 1, cancelledEvents: 0,
    });
    expect(loaded.parameters).toEqual({ fromContext: 'yes' });
    expect(requests).toEqual(['assets/companion-child-one/companion-child-one.js',
      'assets/companion-child-two/companion-child-two.js']);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

it('binds a detached Loader constructed by child AVM2 to the companion URL and domain', async () => {
  const path = mkdtempSync(join(tmpdir(), 'swoof-detached-loader-'));
  try {
    mkdirSync(join(path, 'movies'));
    const host = join(path, 'host.swf');
    writeFileSync(host, movie(10));
    writeFileSync(join(path, 'movies', 'child.swf'), movie(11, detachedLoaderTag()));
    writeFileSync(join(path, 'movies', 'grandchild.swf'), movie(12));
    const out = join(path, 'export');
    const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
    const result = spawnSync(process.execPath, [cli, host, '-o', out, '--companion-swf', 'movies/child.swf',
      '--companion-swf', 'movies/grandchild.swf'], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    let nested;
    const { context, requests, sandbox } = mountExport(join(out, 'host'), false, {
      recordDetachedLoader(loader, currentDomain) {
        nested = { loader, currentDomain, initialParent: loader.parent };
        nested.loaded = new Promise((resolve, reject) => {
          loader.contentLoaderInfo.addEventListener('complete', resolve);
          loader.contentLoaderInfo.addEventListener('ioError', event => reject(new Error(event.text)));
        });
      },
    });
    const outer = await runInContext(`new Promise((resolve, reject) => {
      const loader = new Loader();
      const domain = new ApplicationDomain(ApplicationDomain.currentDomain);
      loader.contentLoaderInfo.addEventListener('complete', () => resolve(loader));
      loader.contentLoaderInfo.addEventListener('ioError', event => reject(new Error(event.text)));
      loader.load(new URLRequest('movies/child.swf?owner=true'), new LoaderContext(false, domain));
    })`, context);
    expect(nested?.loader).toBeInstanceOf(sandbox.Loader);
    await nested.loaded;
    const { loader, currentDomain, initialParent } = nested;
    const info = loader.contentLoaderInfo;
    expect(initialParent).toBeNull();
    expect(loader.parent).toBeNull();
    expect(currentDomain).toBe(outer.contentLoaderInfo.applicationDomain);
    expect(info.applicationDomain.parentDomain).toBe(currentDomain);
    expect(info.url).toBe('https://example.test/host/movies/grandchild.swf?path=raw');
    expect(info.loaderURL).toBe('https://example.test/host/movies/child.swf?owner=true');
    expect(info.swfVersion).toBe(12);
    const content = loader.content;
    loader.unloadAndStop();
    expect(content.parent).toBeNull();
    expect(loader.content).toBeNull();
    // Reuse the originating Loader, whose LoaderInfo no longer describes the child.
    outer.load(new sandbox.URLRequest('missing.swf'));
    loader.load(new sandbox.URLRequest('picture.png'));
    expect(loader.content.width).toBe(3);
    expect(info.loaderURL).toBe('https://example.test/host/movies/child.swf?owner=true');
    expect(requests).toEqual(['assets/companion-child/companion-child.js', 'assets/companion-grandchild/companion-grandchild.js',
      'https://example.test/host/movies/picture.png']);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

it('plays an imported StartSound2 through the importing timeline without booting the companion', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'swoof-companion-sound-'));
  function tag(code, body) {
    const header = Buffer.alloc(2);
    header.writeUInt16LE((code << 6) | body.length);
    return Buffer.concat([header, body]);
  }
  const linkage = Buffer.from('library.Chime\0');
  try {
    const host = join(folder, 'host.swf'), out = join(folder, 'export');
    writeFileSync(join(folder, 'lib one.swf'), movie(10, Buffer.concat([
      tag(14, Buffer.from([7, 0, 0x36, 4, 0, 0, 0, 0, 0, 1, 0, 2, 0, 3, 0])),
      tag(76, Buffer.concat([Buffer.from([1, 0, 7, 0]), linkage])),
    ])));
    const imported = tag(71, Buffer.concat([Buffer.from('./lib one.swf\0'), Buffer.from([1, 0, 1, 0, 42, 0]), linkage]));
    const qualified = Buffer.from('library::Chime\0');
    const cue = tag(89, Buffer.concat([qualified, Buffer.from([0x15, 1, 0, 0, 0, 1, 0])]));
    const stop = tag(89, Buffer.concat([qualified, Buffer.from([0x20])]));
    const source = movie(10, Buffer.concat([imported, cue, cue, Buffer.from([64, 0]), stop]));
    source.writeUInt16LE(2, 12);
    writeFileSync(host, source);
    const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
    const result = spawnSync(process.execPath, [cli, host, '-o', out,
      '--omit-embedded-swf-bytes'], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const played = [];
    class Audio {
      addEventListener() {}
      cloneNode() { return Object.assign(new Audio(), { src: this.src }); }
      play() { played.push(this); }
      pause() { this.paused = true; }
    }
    let boot;
    const { context, requests } = mountExport(join(out, 'host'), true, {
      Audio, addEventListener(type, handler) { if (type === 'load') boot = handler; },
    });
    boot();
    await new Promise(setImmediate);
    expect(played).toHaveLength(1);
    expect(played[0].src).toBe('assets/companion-lib-one/sound_7.wav');
    expect(played[0].currentTime).toBeCloseTo(1 / 11025, 7);
    runInContext('__swoof.timeline.gotoAndStop(2)', context);
    expect(played[0].paused).toBe(true);
    expect(requests).toEqual([]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
