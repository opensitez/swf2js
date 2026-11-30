import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';
import { OP } from '../transpiler/avm1/avm1-opcodes.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';
import { transpileActionScript } from '../transpiler/actionscript.js';
import { AVM1_RUNTIME_FACTORY_SOURCE } from '../runtime/index.js';
import { generateTimelineEngine, timelineHelpersSource } from '../transpiler/timeline/timeline-codegen.js';
import { TAG } from '../decoder/tag-types.js';

const bytesOf = value => [...new TextEncoder().encode(value), 0];
const action = (op, data) => [op, data.length & 255, data.length >> 8, ...data];
const push = (...values) => action(OP.Push, values.flatMap(value =>
  typeof value === 'string' ? [0, ...bytesOf(value)] : [7, value & 255, (value >>> 8) & 255, (value >>> 16) & 255, value >>> 24]));
const read = name => [...push(name), OP.GetVariable];

function compile(actions, setup = '', environment = {}, options = {}) {
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm1(Uint8Array.of(...actions, OP.End), diagnostics, options);
  expect(diagnostics.all()).toEqual([]);
  const logs = [];
  const { root, script } = runInNewContext(`
    ${AVM1_RUNTIME_STUB}
    ${setup}
    ({ root, script: function () { ${js} } });
  `, {
    console: { log(value) { logs.push(value); } },
    ...environment,
  });
  return { root, run: () => { logs.length = 0; script.call(root); return [...logs]; } };
}

describe('AVM1 loading and host actions', () => {
  it('plays the defining timeline when a callback is invoked on a plain object', () => {
    const body = [OP.Play, ...read('this'), OP.Return];
    const define = action(OP.DefineFunction, [...bytesOf('completed'), 0, 0, body.length, 0]);
    const movie = compile([...define, ...body], '', { SWF_VERSION: 8 });
    let played = 0;
    movie.root.play = () => { played++; };
    movie.run();
    const listener = { completed: movie.root.completed };
    expect(listener.completed()).toBe(listener);
    expect(played).toBe(1);
  });

  it('calls movie-owned AVM1 timers with method receivers and callback arguments', () => {
    const scheduled = new Map();
    let nextId = 0;
    const schedule = repeat => (callback, delay) => {
      const id = ++nextId;
      scheduled.set(id, { callback, delay, repeat });
      return id;
    };
    const clear = id => scheduled.delete(id);
    const movie = compile([
      ...push('intervalId', 7, 100, 'poll'), ...read('watch'),
      ...push(4, 'setInterval'), OP.CallFunction, OP.SetVariable,
      ...push('timeoutId', 3, 20), ...read('done'),
      ...push(3, 'setTimeout'), OP.CallFunction, OP.SetVariable,
    ], `
      root.watch = { value: 0, poll: function (step) { this.value += step; } };
      root.done = function (value) { root.result = value; };
      root.cancel = function () { globals.clearInterval(root.intervalId); globals.clearTimeout(root.timeoutId); };
    `, {
      __swoof_swflib: { packages: { utils: {
        setInterval: schedule(true), clearInterval: clear,
        setTimeout: schedule(false), clearTimeout: clear,
      } } },
    });
    movie.run();
    const { root } = movie;
    const interval = scheduled.get(root.intervalId);
    const timeout = scheduled.get(root.timeoutId);
    expect(interval).toMatchObject({ delay: 100, repeat: true });
    expect(timeout).toMatchObject({ delay: 20, repeat: false });
    interval.callback();
    root.watch.poll = function (step) { this.value += step * 2; };
    interval.callback();
    timeout.callback();
    expect(root.watch.value).toBe(21);
    expect(root.result).toBe(3);
    root.cancel();
    expect(scheduled.size).toBe(0);
  });

  it('clears a movie-owned timer from its unbound function callback', () => {
    const body = [...read('timerId'), ...push(1, 'clearInterval'), OP.CallFunction, OP.Pop];
    const define = action(OP.DefineFunction, [...bytesOf('finishPreload'), 0, 0, body.length, 0]);
    const diagnostics = new DiagnosticsCollector();
    const js = transpileAvm1(Uint8Array.of(...define, ...body, OP.End), diagnostics);
    expect(diagnostics.all()).toEqual([]);
    const callbacks = [];
    const managedClears = [], hostClears = [];
    runInNewContext(`
      ${AVM1_RUNTIME_STUB}
      (function () {
        'use strict';
        ${js}
      }).call(root);
      root.timerId = globals.setInterval(root.finishPreload, 50);
    `, {
      clearInterval(id) { hostClears.push(id); },
      __swoof_swflib: { packages: { utils: {
        setInterval(callback) { callbacks.push(callback); return 17; },
        clearInterval(id) { managedClears.push(id); },
      } } },
    });

    expect(callbacks).toHaveLength(1);
    callbacks[0]();
    expect(managedClears).toEqual([17]);
    expect(hostClears).toEqual([]);
  });

  it('resolves member names and function captures from the pool on the executed branch', () => {
    const pool = name => action(OP.ConstantPool, [1, 0, ...bytesOf(name)]);
    const pooledName = action(OP.Push, [8, 0]);
    const replacement = pool('secondary');
    const body = [...read('this'), ...pooledName, OP.GetMember, OP.Return];
    const define = action(OP.DefineFunction, [...bytesOf('readSelected'), 0, 0, body.length, 0]);
    const movie = compile([
      ...pool('primary'), ...read('skipReplacement'),
      ...action(OP.If, [replacement.length, 0]), ...replacement,
      ...read('this'), ...pooledName, ...push(42), OP.SetMember,
      ...define, ...body,
      ...pool('other'), ...push(0, 'readSelected'), OP.CallFunction, OP.Trace,
    ]);
    movie.root.skipReplacement = true;
    expect(movie.run()).toEqual([42]);
    expect(movie.root.primary).toBe(42);
    expect(movie.root.secondary).toBeUndefined();
    delete movie.root.primary;
    movie.root.skipReplacement = false;
    expect(movie.run()).toEqual([42]);
    expect(movie.root.primary).toBeUndefined();
    expect(movie.root.secondary).toBe(42);
  });

  it('keeps constants already pushed when a later pool replaces their entries', () => {
    const movie = compile([
      ...action(OP.ConstantPool, [1, 0, ...bytesOf('first')]),
      ...action(OP.Push, [8, 0]),
      ...action(OP.ConstantPool, [1, 0, ...bytesOf('second')]),
      OP.Trace, ...action(OP.Push, [8, 0]), OP.Trace,
    ]);
    expect(movie.run()).toEqual(['first', 'second']);
  });

  it('gives AVM1 package lookups the library classes and keeps MovieClip', () => {
    function Font() {}
    function MovieClip() {}
    function BitmapData() {}
    const movie = compile([
      ...push('font'), ...read('flash'), ...push('text'), OP.GetMember, ...push('Font'), OP.GetMember, OP.SetVariable,
      ...push('clip', 'MovieClip'), OP.GetVariable, OP.SetVariable,
    ], '', { __swoof_swflib: { packages: { text: { Font }, display: { MovieClip, BitmapData } } } });
    movie.run();
    expect(movie.root.font).toBe(Font);
    expect(typeof movie.root.clip).toBe('function');
    expect(movie.root.clip).not.toBe(MovieClip);
  });

  it('constructs the AVM1 flash.display.BitmapData through the movie package', () => {
    function BitmapData(width, height) { this.width = width; this.height = height; }
    const movie = compile([
      ...push('bitmap', 12, 8, 2), ...read('flash'),
      ...push('display'), OP.GetMember, ...push('BitmapData'), OP.NewMethod, OP.SetVariable,
    ], '', { __swoof_swflib: { packages: { display: { BitmapData } } } });
    movie.run();
    expect(movie.root.bitmap).toBeInstanceOf(BitmapData);
    expect(movie.root.bitmap).toMatchObject({ width: 8, height: 12 });
  });

  it('loads an HTTP image through MovieClipLoader and exposes ordered events and byte counts', async () => {
    let stream;
    const requests = [], images = [], blobs = [], revoked = [];
    const movie = compile([
      ...push('loader', 0, 'MovieClipLoader'), OP.NewObject, OP.SetVariable,
    ], `
      root.banner = root.createEmptyMovieClip('banner', 3);
      root.events = [];
    `, {
      Blob, AbortController,
      Image: class { constructor() { this.naturalWidth = 4; this.naturalHeight = 5; images.push(this); } },
      URL: {
        createObjectURL(blob) { blobs.push(blob); return 'blob:banner'; },
        revokeObjectURL(url) { revoked.push(url); },
      },
      fetch(url) {
        requests.push(url);
        return Promise.resolve(new Response(new ReadableStream({ start(controller) { stream = controller; } }), {
          headers: { 'Content-Type': 'image/png', 'Content-Length': '4' },
        }));
      },
    });
    movie.run();
    const { loader, banner, events } = movie.root;
    const listener = {
      onLoadStart(clip) { events.push(['start', this === listener, clip === banner]); },
      onLoadProgress(clip, loaded, total) { events.push(['progress', loaded, total, clip.getBytesLoaded()]); },
      onLoadComplete(clip, status) { events.push(['complete', status, clip._width]); },
      onLoadInit(clip) { events.push(['init', clip._width, clip._height]); },
    };
    expect(loader.addListener(listener)).toBe(true);
    expect(loader.addListener(listener)).toBe(false);
    expect(loader.loadClip('https://example.test/banner.png', '/banner')).toBe(true);
    const flush = () => new Promise(resolve => setImmediate(resolve));
    await flush();
    stream.enqueue(Uint8Array.of(1, 2));
    await flush();
    expect(loader.getProgress(banner)).toEqual({ bytesLoaded: 2, bytesTotal: 4 });
    stream.enqueue(Uint8Array.of(3, 4));
    stream.close();
    await flush();
    expect(blobs.map(blob => blob.size)).toEqual([4]);
    expect(images[0].src).toBe('blob:banner');
    images[0].onload();
    expect(events).toEqual([
      ['start', true, true], ['progress', 2, 4, 2], ['progress', 4, 4, 4],
      ['complete', 200, 0], ['init', 4, 5],
    ]);
    expect(revoked).toEqual(['blob:banner']);
    expect(requests).toEqual(['https://example.test/banner.png']);
    expect(loader.removeListener(listener)).toBe(true);
    expect(loader.unloadClip('/banner')).toBe(true);
    expect(loader.getProgress(banner)).toEqual({ bytesLoaded: 0, bytesTotal: 0 });
  });

  it('reports a missing HTTP asset once and suppresses callbacks for a canceled local image', async () => {
    const requests = [], images = [], events = [];
    const movie = compile([], `
      root.loader = new globals.MovieClipLoader();
      root.banner = root.createEmptyMovieClip('banner', 3);
    `, {
      Image: class { constructor() { images.push(this); } },
      URL,
      fetch(url) { requests.push(url); return Promise.resolve(new Response('missing', { status: 404 })); },
    });
    const { loader, banner } = movie.root;
    loader.addListener({
      onLoadStart() { events.push('start'); },
      onLoadInit() { events.push('init'); },
      onLoadError(clip, code, status) { events.push([clip === banner, code, status]); },
    });
    expect(loader.loadClip('https://example.test/banner.png', banner)).toBe(true);
    await new Promise(resolve => setImmediate(resolve));
    expect(events).toEqual([[true, 'URLNotFound', 404]]);
    expect(requests).toHaveLength(1);
    expect(loader.loadClip('https://example.test/stinger.swf?cache=2', banner)).toBe(true);
    await new Promise(resolve => setImmediate(resolve));
    expect(events).toEqual([[true, 'URLNotFound', 404], [true, 'URLNotFound', 0]]);
    expect(requests).toHaveLength(1);
    expect(loader.loadClip('art/local.png', banner)).toBe(true);
    expect(images[0].src).toBe('art/local.png');
    const callback = images[0].onload;
    expect(loader.unloadClip(banner)).toBe(true);
    callback();
    expect(events).toHaveLength(2);
    expect(loader.loadClip('art/another.png', 2)).toBe(true);
    expect(loader.unloadClip('_level2')).toBe(true);
  });

  it('uses AVM1 LoadVars for typed reads, form requests and callbacks', async () => {
    const requests = [];
    const movie = compile([...push('sender', 0, 'LoadVars'), OP.NewObject, OP.SetVariable], `
      root.target = new globals.LoadVars();
      root.events = [];
      root.target.onHTTPStatus = code => root.events.push(['status', code]);
      root.target.onLoad = function (success) { root.events.push(['load', success, this.loaded]); };
    `, {
      URLSearchParams, TextDecoder, AbortController,
      fetch(url, options) {
        requests.push({ url, options });
        return Promise.resolve(new Response('player=Alex+Smith&count=4'));
      },
    });
    movie.run();
    const { sender, target, events } = movie.root;
    sender.key = 'a+b';
    sender.contentType = 'application/custom';
    sender.addRequestHeader(['X-Game', 'swoof']);
    expect(sender.sendAndLoad('/data', target)).toBe(true);
    await new Promise(resolve => setImmediate(resolve));
    expect(requests).toMatchObject([{ url: '/data', options: { method: 'POST', body: 'key=a%2Bb',
      headers: { 'Content-Type': 'application/custom', 'X-Game': 'swoof' } } }]);
    expect(events).toEqual([['status', 200], ['load', true, true]]);
    expect(target).toMatchObject({ player: 'Alex Smith', count: '4' });
    expect(target.getBytesLoaded()).toBe(25);
    expect(target.getBytesTotal()).toBe(25);
    expect(String(sender)).toBe('key=a%2Bb');
  });

  it('reports LoadVars streaming bytes and sends the raw response to an override', async () => {
    let stream;
    const movie = compile([], `
      root.vars = new globals.LoadVars();
      root.events = [];
      root.vars.onHTTPStatus = code => root.events.push(['status', code]);
      root.vars.onData = body => root.events.push(['data', body]);
      root.vars.onLoad = success => root.events.push(['load', success]);
    `, {
      URLSearchParams, TextDecoder,
      fetch() {
        return Promise.resolve(new Response(new ReadableStream({ start(controller) { stream = controller; } }), {
          headers: { 'Content-Length': '8' },
        }));
      },
    });
    const { vars, events } = movie.root;
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const bytes = new TextEncoder().encode('name=猫');
    expect(vars.loaded).toBeUndefined();
    expect(vars.load('data.txt')).toBe(true);
    await flush();
    stream.enqueue(bytes.slice(0, 6));
    await flush();
    expect(vars.getBytesLoaded()).toBe(6);
    expect(vars.getBytesTotal()).toBe(8);
    expect(events).toEqual([['status', 200]]);
    stream.enqueue(bytes.slice(6));
    stream.close();
    await flush();
    expect(vars.getBytesLoaded()).toBe(8);
    expect(events).toEqual([['status', 200], ['data', 'name=猫']]);
    expect(vars.name).toBeUndefined();
  });

  it('constructs emitted AVM1 XML and traverses nodes independently from AVM2 XML', () => {
    const nested = { nodeName: 'entry', nodeType: 1, attributes: [{ name: 'kind', value: 'a&b' }],
      childNodes: [{ nodeType: 3, nodeValue: 'A<B' }] };
    const tree = { nodeName: 'swoof-avm1-xml', childNodes: [
      { nodeType: 3, nodeValue: '   ' }, nested,
      { nodeType: 1, nodeName: 'next', attributes: [], childNodes: [] },
    ] };
    class DOMParser {
      parseFromString(source) {
        expect(source).toBe('<swoof-avm1-xml>   <entry kind="a&amp;b">A&lt;B</entry><next/></swoof-avm1-xml>');
        return { documentElement: tree, getElementsByTagNameNS: () => [] };
      }
    }
    const source = '<?xml version="1.0"?>   <entry kind="a&amp;b">A&lt;B</entry><next/>';
    const movie = compile([...push('doc', source, 1, 'XML'), OP.NewObject, OP.SetVariable], '', { DOMParser });
    movie.run();
    const xml = movie.root.doc;
    expect(xml.firstChild.nodeValue).toBe('   ');
    const entry = xml.firstChild.nextSibling;
    expect(entry.firstChild.nodeValue).toBe('A<B');
    expect(entry.attributes.kind).toBe('a&b');
    expect(entry.parentNode).toBe(xml);
    expect(xml.lastChild.previousSibling).toBe(entry);
    xml.ignoreWhite = true;
    xml.parseXML(source);
    expect(entry.parentNode).toBeNull();
    expect(xml.firstChild.nodeName).toBe('entry');
    xml.lastChild.appendChild(xml.createTextNode('<ok>'));
    expect(String(xml)).toBe('<?xml version="1.0"?><entry kind="a&amp;b">A&lt;B</entry><next>&lt;ok&gt;</next>');
  });

  it('reports XML load status before completion and ignores stale requests', async () => {
    const requests = [];
    class DOMParser {
      parseFromString(body) {
        return { documentElement: { nodeName: 'swoof-avm1-xml', childNodes: [
          { nodeType: 1, nodeName: 'body', attributes: [], childNodes: [{ nodeType: 4, nodeValue: 'content' }] },
        ] }, getElementsByTagNameNS: namespace => !body.includes('valid') && namespace === 'http://www.w3.org/1999/xhtml' ? [{}] : [] };
      }
    }
    const movie = compile([], `
      root.xml = new globals.XML();
      root.events = [];
      root.xml.onHTTPStatus = function (status) { root.events.push(['status', status]); };
      root.xml.onLoad = function (success) { root.events.push(['load', success, this.status, this.loaded]); };
    `, {
      DOMParser, AbortController,
      fetch(url, options) {
        return new Promise(resolve => requests.push({ url, signal: options.signal, resolve }));
      },
    });
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const { xml, events } = movie.root;
    expect(xml.load(undefined)).toBe(false);
    expect(xml.load('prior.xml')).toBe(true);
    await flush();
    expect(xml.load('promo.xml')).toBe(true);
    await flush();
    expect(requests.map(request => request.url)).toEqual(['prior.xml', 'promo.xml']);
    expect(requests[0].signal.aborted).toBe(true);
    requests[0].resolve({ ok: true, status: 200, text: () => 'stale' });
    requests[1].resolve({ ok: true, status: 200, text: () => '<valid/>' });
    await flush();
    expect(events.splice(0)).toEqual([['status', 200], ['load', true, 0, true]]);
    expect(xml.firstChild.firstChild.nodeValue).toBe('content');

    xml.load('missing.xml');
    await flush();
    requests[2].resolve({ ok: false, status: 404 });
    await flush();
    expect(events.splice(0)).toEqual([['status', 404], ['load', false, 0, false]]);
    xml.load('bad.xml');
    await flush();
    requests[3].resolve({ ok: true, status: 200, text: () => '<broken>' });
    await flush();
    expect(events.splice(0)).toEqual([['status', 200], ['load', true, -6, true]]);
    xml.onData = body => events.push(['data', body]);
    xml.load('raw.xml');
    await flush();
    requests[4].resolve({ ok: true, status: 200, text: () => '<valid/>' });
    await flush();
    expect(events).toEqual([['status', 200], ['data', '<valid/>']]);
    expect(xml.loaded).toBe(false);
  });

  it('uses an empty constant-pool property target for the current clip', () => {
    const movie = compile([
      ...action(OP.ConstantPool, [1, 0, 0]),
      ...push('_x'),
      ...action(OP.Push, [8, 0]), ...push(0), OP.GetProperty,
      ...push(5), OP.Add2, OP.SetVariable,
    ], 'root.x = 35;');
    movie.run();
    expect(movie.root.x).toBe(40);
  });

  it.each([false, true])('uses the defining timeline for indexed callback properties (SetTarget = %s)', usesSetTarget => {
    const readProperty = (target, index) => [...push(target, index), OP.GetProperty, OP.Trace];
    const body = [
      ...readProperty('', 20),
      ...readProperty('aim', 0),
      ...(usesSetTarget ? [
        ...action(OP.SetTarget, bytesOf('aim')),
        ...readProperty('', 20),
      ] : []),
      ...push('', 0, 33), OP.SetProperty,
      ...read('this'), OP.Return,
    ];
    const define = action(OP.DefineFunction, [...bytesOf('update'), 0, 0, body.length, 0]);
    const movie = compile([...define, ...body, ...push(0, 'listener'), OP.CallFunction], `
      avm1MouseX = 78;
      root.aim = root.createEmptyMovieClip('aim', 1);
      root.aim.x = 12;
      root.listener = function () {
        var receiver = { x: 9, update: root.update };
        root.sameReceiver = receiver.update() === receiver;
        root.receiverX = receiver.x;
      };
    `, { SWF_VERSION: 8 });
    expect(movie.run()).toEqual(usesSetTarget ? [78, 12, 66] : [78, 12]);
    expect([movie.root.x, movie.root.aim.x]).toEqual(usesSetTarget ? [0, 33] : [33, 12]);
    expect(movie.root.sameReceiver).toBe(true);
    expect(movie.root.receiverX).toBe(9);
  });

  it('routes immediate URLs and GET form operands to the browser and keeps FSCommand on the host bridge', () => {
    const opened = [], commands = [];
    const movie = compile([
      ...action(OP.GetURL, [...bytesOf('instructions.html'), ...bytesOf('')]),
      ...push('submit?game=1#result', '_blank'), ...action(OP.GetURL2, [1]),
      ...push('javascript:alert(1)', '_self'), ...action(OP.GetURL2, [0]),
      ...action(OP.GetURL, [...bytesOf('FSCommand:score'), ...bytesOf('42')]),
    ], "root.player = 'A B';", {
      URLSearchParams,
      window: { open(url, target) { opened.push([url, target]); } },
      __swoof_swflib: { fsCommand(command, args) { commands.push([command, args]); } },
    });
    movie.run();
    expect(opened).toEqual([['instructions.html', '_self'], ['submit?game=1&player=A+B#result', '_blank']]);
    expect(commands).toEqual([['score', '42']]);
  });

  it('submits named clip variables by POST and parses the response before its onData event', async () => {
    const requests = [];
    const movie = compile([
      ...push('profile.txt', '/profile'), ...action(OP.GetURL2, [0xc2]),
    ], `
      root.requestName = 'Joe Á';
      var profile = root.createEmptyMovieClip('profile', 3);
      profile.onData = function () { this.report = this.title + ':' + this.status; };
    `, {
      URLSearchParams,
      async fetch(url, options) {
        requests.push([url, options]);
        return { ok: true, text: async () => 'title=Name+%E2%9C%93&status=a%3Db&__proto__=text' };
      },
    });
    movie.run();
    await new Promise(resolve => setImmediate(resolve));
    expect(requests).toEqual([['profile.txt', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'requestName=Joe+%C3%81',
    }]]);
    expect(movie.root.profile.report).toBe('Name ✓:a=b');
    expect(Object.hasOwn(movie.root.profile, '__proto__')).toBe(false);
  });

  it('waits for the policy check before loading AVM1 variables', async () => {
    const requests = [];
    let finishPolicy;
    const pending = new Promise(resolve => { finishPolicy = resolve; });
    const movie = compile([
      ...push('https://example.test/profile', '/profile'), ...action(OP.GetURL2, [0xc0]),
    ], `root.createEmptyMovieClip('profile', 3);`, {
      System: {
        capabilities: { version: 'MAC 32,0,0,465' },
        security: { _checkPolicyFiles(url) { requests.push('policy:' + url); return pending; } },
      },
      URLSearchParams,
      async fetch(url) { requests.push(url); return { ok: true, text: async () => 'ready=yes' }; },
    });
    movie.run();
    expect(requests).toEqual(['policy:https://example.test/profile']);
    finishPolicy([false]);
    await new Promise(resolve => setImmediate(resolve));
    expect(requests).toEqual(['policy:https://example.test/profile', 'https://example.test/profile']);
    expect(movie.root.profile.ready).toBe('yes');
  });

  it('loads a relative image into a transformed clip, paints it and ignores canceled image results', () => {
    const images = [], draws = [];
    class Image {
      constructor() { images.push(this); }
      naturalWidth = 16;
      naturalHeight = 9;
    }
    const ctx = {
      save() {}, restore() {}, fillRect() {},
      setTransform(...matrix) { this.matrix = matrix.map(value => value || 0); },
      drawImage(image) { draws.push([image.src, this.matrix]); },
    };
    const engine = generateTimelineEngine({ frames: [{ places: [] }], characters: {} }, { frameCount: 1 });
    const movie = compile([
      ...push('art/splash.png', '/container/banner'), ...action(OP.GetURL2, [0x40]),
    ], `
      var STAGE_WIDTH = 120, STAGE_HEIGHT = 100, FRAME_RATE = 24, BACKGROUND = '#000';
      var loaded = {};
      ${engine}
      root.render = function () { timeline.render(); };
      var container = root.createEmptyMovieClip('container', 3);
      container.x = 20;
      var banner = container.createEmptyMovieClip('banner', 4);
      banner.x = 4; banner.y = 7;
    `, { Image, ctx });
    movie.run();
    expect(images[0].src).toBe('art/splash.png');
    images[0].onload();
    movie.root.render();
    expect(draws).toEqual([['art/splash.png', [1, 0, 0, 1, 24, 7]]]);
    const banner = movie.root.container.banner;
    expect([banner._width, banner._height]).toEqual([16, 9]);
    expect(banner.hitTest(25, 8, true)).toBe(true);
    banner.loadMovie('older.png');
    const lateLoad = images[1].onload;
    banner.unloadMovie();
    lateLoad();
    movie.root.render();
    expect(draws).toHaveLength(1);
    expect(banner.hitTest(25, 8, true)).toBe(false);
  });

  it.each([false, true])('calls authored frame actions without entering the frame (shared runtime %s)', shared => {
    const call = operand => [...push(operand), ...action(OP.CallFrame, [])];
    const bytecode = (...ops) => Uint8Array.of(...ops, OP.End);
    const trace = value => bytecode(...push(value), OP.Trace);
    const diagnostics = new DiagnosticsCollector();
    const generated = transpileActionScript([
      { type: 'DoAction', bytecode: bytecode(...call(2), ...call('2'), ...call('/child:work'), ...call('/child:start'), ...call('missing'), ...push('after'), OP.Trace) },
      { type: 'ShowFrame' },
      { type: 'PlaceObject2', name: 'late', characterId: 7, clipActions: [{ eventFlags: 1, bytecode: trace('late onLoad') }] },
      { type: 'DoAction', bytecode: trace('root frame 2') },
      { type: 'ShowFrame' },
      { type: 'DoAction', bytecode: trace('root label 2') },
      { type: 'Sprite', characterId: 7, tags: [
        { code: TAG.ShowFrame },
        { code: TAG.DoAction, data: bytecode(...read('_name'), OP.Trace) },
      ] },
    ], diagnostics, { sharedAvm1Runtime: shared });
    expect(diagnostics.all()).toEqual([]);
    const observed = [];
    const result = runInNewContext(`
      var __swoof_swflib = {
        createAvm1Runtime: ${AVM1_RUNTIME_FACTORY_SOURCE},
        timelineHelpers: ${timelineHelpersSource()},
      };
      var __swoof_root, EXPORT_ASSETS = [];
      var FRAME_SCRIPTS = [], SPRITE_FRAME_SCRIPTS = {}, displayList = {}, spritePlay = {};
      var ensureSpritePlay, runSpriteFrameScripts, FRAMES = [{}, {}, { label: 'run', labels: ['2', 'run'] }];
      var CHARACTERS = { 7: { type: 'sprite', frames: [{}, { label: 'work', labels: ['start', 'work'] }] } };
      ${generated.fullJs}
      var child = _ensureNamedClip('child', 7);
      FRAME_SCRIPTS[0][0].call(root);
      [root.currentFrame, child.currentFrame, 'late' in root];
    `, { console: { log(value) { observed.push(value); } } });
    expect(observed).toEqual(['root frame 2', 'root label 2', 'child', 'child', 'after']);
    expect(result).toEqual([1, 1, false]);
  });

  it('skips whole records under SetTarget, including the body of a skipped function', () => {
    const body = [...push('function body'), OP.Trace, OP.End];
    const definition = action(OP.DefineFunction, [...bytesOf('extra'), 0, 0, body.length, 0]);
    const movie = compile([
      ...action(OP.SetTarget, bytesOf('clip')),
      ...push('lower operand'),
      ...action(OP.WaitForFrame, [4, 0, 3]),
      ...definition, ...body, ...push('loaded branch'), OP.Trace,
      OP.Trace,
    ], `root.framesLoaded = 10;
        var clip = root.createEmptyMovieClip('clip', 1);
        clip.totalFrames = 7; clip.framesLoaded = 2;`);
    expect(movie.run()).toEqual(['lower operand']);
    expect('extra' in movie.root).toBe(false);
    movie.root.clip.framesLoaded = 4;
    expect(movie.run()).toEqual(['loaded branch', 'lower operand']);
    expect(typeof movie.root.extra).toBe('function');
  });

  it('consumes the stack frame and applies the Flash stack-form boundary', () => {
    const movie = compile([
      ...push('lower operand'), ...read('requestedFrame'),
      ...action(OP.WaitForFrame2, [2]),
      ...push('loaded branch'), OP.Trace,
      OP.Trace,
    ], 'root.totalFrames = 8; root.framesLoaded = 3;');
    for (const frame of [5, 16002]) {
      movie.root.requestedFrame = frame;
      expect(movie.run()).toEqual(['lower operand']);
    }
    for (const frame of [4, '4', 'label']) {
      movie.root.requestedFrame = frame;
      expect(movie.run()).toEqual(['loaded branch', 'lower operand']);
    }
  });

  it.each([5, 6, 7])('uses decimal WaitForFrame2 operands in SWF %i', version => {
    const movie = compile([
      ...read('requestedFrame'), ...action(OP.WaitForFrame2, [2]),
      ...push('loaded'), OP.Trace,
    ], 'root.totalFrames = 8; root.framesLoaded = 3;', { SWF_VERSION: version });
    for (const frame of ['5', '+5.', '50e-1', '005', { toString: () => '5' }, 4294967301, -2147483648]) {
      movie.root.requestedFrame = frame;
      expect(movie.run()).toEqual([]);
    }
    for (const frame of ['0x5', '0b101', '0o5', ' 5', '5 ', '5\n', 5.5, '5.5', Infinity, NaN, 'child:5']) {
      movie.root.requestedFrame = frame;
      expect(movie.run()).toEqual(['loaded']);
    }
  });

  it('applies independent immediate and stack frame limits', () => {
    const movie = compile([
      ...action(OP.WaitForFrame, [0x80, 0x3e, 2]), ...push('immediate limit'), OP.Trace,
      ...action(OP.WaitForFrame, [0x81, 0x3e, 2]), ...push('immediate past limit'), OP.Trace,
      ...push(16001), ...action(OP.WaitForFrame2, [2]), ...push('stack limit'), OP.Trace,
      ...push(16002), ...action(OP.WaitForFrame2, [2]), ...push('stack past limit'), OP.Trace,
    ], 'root.totalFrames = 20000; root.framesLoaded = 16000;');
    expect(movie.run()).toEqual(['immediate limit', 'stack limit']);
  });

  it.each([5, 6, 7])('normalizes RandomNumber bounds in SWF %i', version => {
    let draws = 0;
    const math = Object.create(Math);
    math.random = () => { draws++; return 0.9; };
    const movie = compile([...read('maximum'), OP.RandomNumber, OP.Trace], '',
      { SWF_VERSION: version, Math: math }, { useRuntimeNumbers: true });
    for (const value of [undefined, NaN, -Infinity, -10, 0, 0.9, '4suffix']) {
      movie.root.maximum = value;
      expect(movie.run()).toEqual([0]);
    }
    expect(draws).toBe(0);
    for (const [value, upperBound] of [[1.9, 1], ['5.9', 5], [Infinity, 0x7fffffff], [2 ** 40, 0x7fffffff]]) {
      movie.root.maximum = value;
      expect(movie.run()).toEqual([Math.floor(0.9 * upperBound)]);
    }
    movie.root.maximum = '010';
    expect(movie.run()).toEqual([version === 5 ? 9 : 7]);
    expect(draws).toBe(5);
  });

  it.each([5, 7])('uses SWF %i number conversion for native Math.round calls', version => {
    const callRound = [...read('input'), ...push(1), ...read('Math'), ...push('round'), OP.CallMethod, OP.Trace];
    const movie = compile([
      ...callRound,
      ...read('input'), ...push(1), ...read('mathName'), OP.GetVariable,
      ...read('methodName'), OP.CallMethod, OP.Trace,
      ...push('roundFn'), ...read('Math'), ...push('round'), OP.GetMember, OP.SetVariable,
      ...read('input'), ...push(1, 'roundFn'), OP.CallFunction, OP.Trace,
      ...read('Math'), ...push('round'), ...read('overrideRound'), OP.SetMember,
      ...callRound,
    ], `
      root.mathName = 'Math';
      root.methodName = 'round';
      root.overrideRound = function (value) {
        return value === undefined && this === globals.Math ? 'override' : 'coerced';
      };
      root.hostRound = value => Math.round(value);
    `, { SWF_VERSION: version }, { nameSpellings: version < 7 ? new Map() : null });
    const expected = version === 5 ? 0 : NaN;
    expect(movie.run()).toEqual([expected, expected, expected, 'override']);
    expect(movie.root.hostRound(undefined)).toBeNaN();
  });

  it.each([5, 7])('resolves the native isNaN guard in SWF %i', version => {
    const movie = compile([
      ...read('invalid'), ...push(1, 'isNaN'), OP.CallFunction, OP.Trace,
      ...read('missing'), ...push(1, 'isNaN'), OP.CallFunction, OP.Trace,
      ...push('check'), ...read('isNaN'), OP.SetVariable,
      ...push(34, 1, 'check'), OP.CallFunction, OP.Trace,
      ...push('isNaN'), ...read('override'), OP.SetVariable,
      ...push(34, 1, 'isNaN'), OP.CallFunction, OP.Trace,
    ], `
      root.invalid = NaN;
      root.override = function (value) { return this === root && value === 34 ? 'override' : false; };
    `, { SWF_VERSION: version }, { nameSpellings: version < 7 ? new Map() : null });
    expect(movie.run()).toEqual([true, version === 7, false, 'override']);
  });

  it('shares the stage quality across clips and restores best after a toggle', () => {
    const stage = { quality: 'best' };
    const movie = compile([OP.ToggleQuality, ...read('_quality'), OP.Trace, ...read('_highquality'), OP.Trace],
      "root.createEmptyMovieClip('clip', 1);", { __swoof_swflib: { stage } });
    expect(movie.run()).toEqual(['LOW', 0]);
    expect(stage.quality).toBe('low');
    expect(movie.root.clip._quality).toBe('LOW');
    expect(movie.run()).toEqual(['BEST', 2]);
    movie.root.clip._quality = 'MEDIUM';
    expect(stage.quality).toBe('medium');
    movie.root.clip._highquality = 1;
    expect(stage.quality).toBe('high');
  });

  it('registers interfaces and follows inherited interfaces in instanceof and cast', () => {
    const movie = compile([
      ...read('IBase'), ...push(1), ...read('IChild'), OP.Implements,
      ...read('IChild'), ...read('interfaceCount'), ...read('Base'), OP.Implements,
      ...read('object'), ...read('IBase'), OP.InstanceOf, OP.Trace,
      ...read('IChild'), ...read('object'), OP.Cast, OP.Trace,
      ...read('Unrelated'), ...read('object'), OP.Cast, OP.Trace,
    ], `
      root.IBase = function () {};
      root.IChild = function () {};
      root.Unrelated = function () {};
      root.Base = function () {};
      root.interfaceCount = 1;
      function Derived() {}
      Derived.prototype = Object.create(root.Base.prototype);
      root.object = new Derived();
    `);
    expect(movie.run()).toEqual([true, movie.root.object, null]);
  });

  it('passes Flash Lite host arguments in order and enqueues the returned value on the operand stack', () => {
    const calls = [];
    const fsCommand2 = (command, args) => {
      calls.push([command, ...args]);
      return command === 'HostEcho' ? args.join(':') : undefined;
    };
    const movie = compile([
      ...push('lower operand', 'second', 'first', 'HostEcho'), ...read('argumentCount'),
      OP.FSCommand2, OP.Trace, OP.Trace,
      ...push('languageCode', 'GetLanguage', 2), OP.FSCommand2, OP.Trace,
      ...read('languageCode'), OP.Trace,
      ...push('Unknown', 1), OP.FSCommand2, OP.Trace,
    ], 'root.argumentCount = 3;', { __swoof_swflib: { fsCommand2 }, navigator: { language: 'en-US' } });
    expect(movie.run()).toEqual(['first:second', 'lower operand', 0, 'en-US', -1]);
    expect(calls).toEqual([['HostEcho', 'first', 'second'], ['GetLanguage', 'languageCode'], ['Unknown']]);
  });
});
