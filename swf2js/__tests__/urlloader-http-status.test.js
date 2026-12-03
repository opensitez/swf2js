import { afterEach, describe, expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

const oldXHR = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest');
afterEach(() => {
  if (oldXHR) Object.defineProperty(globalThis, 'XMLHttpRequest', oldXHR);
  else delete globalThis.XMLHttpRequest;
});

function installXHR(status, responseURL = 'https://example.test/data') {
  let instance;
  globalThis.XMLHttpRequest = class {
    constructor() { instance = this; this.responseURL = responseURL; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader() {}
    getAllResponseHeaders() { return 'content-type: text/plain\r\nx-test: ok\r\n'; }
    send() {
      this.status = status;
      this.responseText = 'payload';
      this.onload();
    }
    abort() {}
  };
  return () => instance;
}

function makeRuntime() {
  return new Function(`${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)();
}

function controlledRequests() {
  const requests = [];
  globalThis.XMLHttpRequest = class {
    status = 0;
    requestHeaders = [];
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(name, value) { this.requestHeaders.push([name, value]); }
    send(body) { this.body = body; requests.push(this); }
    abort() { this.aborted = true; this.onabort(); }
    getAllResponseHeaders() { return 'x-load: test\r\ncontent-type: application/octet-stream\r\n'; }
    headers(status, url) {
      this.status = status;
      this.responseURL = url;
      this.readyState = 2;
      this.onreadystatechange();
    }
    finish(bytes) {
      this.readyState = 4;
      this.response = bytes.buffer;
      this.onload({ loaded: bytes.length, lengthComputable: false });
    }
  };
  return requests;
}

describe('URLLoader HTTP status events', () => {
  it('publishes response status and headers before complete', () => {
    const getXHR = installXHR(200);
    const { builtins } = makeRuntime();
    const loader = new builtins.URLLoader();
    const order = [];
    let statusEvent;
    loader.addEventListener(builtins.HTTPStatusEvent.HTTP_STATUS, (event) => { order.push('status'); statusEvent = event; });
    loader.addEventListener(builtins.Event.COMPLETE, () => order.push('complete'));

    loader.load(new builtins.URLRequest('https://example.test/data'));
    expect(order).toEqual(['status', 'complete']);
    expect(loader.status).toBe(200);
    expect(statusEvent).toMatchObject({ status: 200, responseURL: 'https://example.test/data', redirected: false });
    expect(statusEvent.responseHeaders).toEqual([
      { name: 'content-type', value: 'text/plain' }, { name: 'x-test', value: 'ok' },
    ]);
    expect(getXHR().method).toBe('GET');
  });

  it('dispatches HTTPStatusEvent before the error event for a failed response', () => {
    installXHR(404, 'https://example.test/missing');
    const { builtins } = makeRuntime();
    const loader = new builtins.URLLoader();
    const order = [];
    loader.addEventListener(builtins.HTTPStatusEvent.HTTP_STATUS, (event) => order.push(`status:${event.status}`));
    loader.addEventListener(builtins.IOErrorEvent.IO_ERROR, () => order.push('error'));

    loader.load(new builtins.URLRequest('https://example.test/missing'));
    expect(loader.status).toBe(404);
    expect(order).toEqual(['status:404', 'error']);
  });

  it('starts a constructor request, reports interim bytes and returns the requested binary format', () => {
    const requests = controlledRequests();
    const { builtins } = makeRuntime();
    const { Event, HTTPStatusEvent, ProgressEvent, URLLoader, URLLoaderDataFormat, URLRequest, URLRequestHeader, URLVariables, ByteArray } = builtins;
    const request = new URLRequest('https://example.test/data?version=2#section');
    request.data = new URLVariables('word=A+B&word=C%2BD');
    request.requestHeaders = [new URLRequestHeader('Accept', 'application/octet-stream')];
    const loader = new URLLoader(request);
    const [xhr] = requests;
    const order = [];
    loader.dataFormat = URLLoaderDataFormat.BINARY;
    loader.addEventListener(Event.OPEN, () => order.push('open'));
    loader.addEventListener(HTTPStatusEvent.HTTP_RESPONSE_STATUS, event => {
      expect(event.redirected).toBe(false);
      expect(event.responseHeaders[0]).toBeInstanceOf(URLRequestHeader);
      order.push('headers');
    });
    loader.addEventListener(ProgressEvent.PROGRESS, event => {
      expect(loader.data).toBeNull();
      expect(event.bytesLoaded).toBe(loader.bytesLoaded);
      expect(event.bytesTotal).toBe(loader.bytesTotal);
      order.push([event.bytesLoaded, event.bytesTotal]);
    });
    loader.addEventListener(HTTPStatusEvent.HTTP_STATUS, () => order.push('status'));
    loader.addEventListener(Event.COMPLETE, () => order.push('complete'));

    expect(xhr.url).toBe('https://example.test/data?version=2&word=A%20B&word=C%2BD#section');
    expect(xhr.requestHeaders).toEqual([['Accept', 'application/octet-stream']]);
    expect(xhr.body).toBeNull();
    xhr.headers(200, xhr.url.split('#')[0]);
    xhr.onprogress({ loaded: 2, total: 0, lengthComputable: false });
    xhr.finish(Uint8Array.of(0, 128, 255));

    expect(order).toEqual(['open', 'headers', [2, 0], [3, 3], 'status', 'complete']);
    expect(loader.data).toBeInstanceOf(ByteArray);
    expect(loader.data.position).toBe(0);
    expect(Array.from(loader.data._getU8())).toEqual([0, 128, 255]);
  });

  it('allows a header handler to replace its request and discards stale callbacks', () => {
    const requests = controlledRequests();
    const { Event, HTTPStatusEvent, IOErrorEvent, URLLoader, URLRequest } = makeRuntime().builtins;
    const loader = new URLLoader();
    const completed = [], errors = [];
    loader.addEventListener(HTTPStatusEvent.HTTP_RESPONSE_STATUS, event => {
      if (event.responseURL.endsWith('/old')) loader.load(new URLRequest('https://example.test/new'));
    });
    loader.addEventListener(Event.COMPLETE, () => completed.push(loader.data));
    loader.addEventListener(IOErrorEvent.IO_ERROR, event => errors.push(event.errorID));
    loader.load(new URLRequest('https://example.test/old'));
    const [old] = requests;
    old.headers(200, 'https://example.test/old');
    expect(old.aborted).toBe(true);
    old.finish(new TextEncoder().encode('stale'));
    const replacement = requests[1];
    replacement.headers(200, 'https://example.test/new');
    replacement.finish(Uint8Array.of(0xff, 0xfe, 0x61, 0x00));
    expect(completed).toEqual(['a']);
    expect(errors).toEqual([]);
  });

  it('reports genuine failures and leaves data empty on a failed reload', () => {
    const requests = controlledRequests();
    const { Event, HTTPStatusEvent, IOErrorEvent, URLLoader, URLLoaderDataFormat, URLRequest } = makeRuntime().builtins;
    const loader = new URLLoader();
    const events = [];
    loader.addEventListener(Event.COMPLETE, () => events.push(['complete', loader.data]));
    loader.addEventListener(HTTPStatusEvent.HTTP_STATUS, event => events.push(['status', event.status]));
    loader.addEventListener(IOErrorEvent.IO_ERROR, event => events.push(['error', event.errorID, loader.data]));
    loader.load(new URLRequest('https://example.test/success'));
    requests[0].headers(200, 'https://example.test/success');
    requests[0].finish(new TextEncoder().encode('ready'));
    loader.load(new URLRequest('https://example.test/offline'));
    requests[1].onerror();
    requests[1].ontimeout();
    loader.dataFormat = URLLoaderDataFormat.VARIABLES;
    loader.load(new URLRequest('https://example.test/invalid'));
    requests[2].headers(200, 'https://example.test/invalid');
    requests[2].finish(new TextEncoder().encode('missingEquals'));
    expect(events).toEqual([
      ['status', 200], ['complete', 'ready'], ['status', 0], ['error', 2032, null], ['status', 200], ['error', 2032, null],
    ]);
  });

  it('preserves repeated URLVariables names, plus escapes and equals signs within values', () => {
    const { URLVariables } = makeRuntime().builtins;
    const vars = new URLVariables('user=A+B&user=C%2BD&token=x=y&__proto__=value');
    vars.decode('user=last&blank=');
    expect(vars).toMatchObject({ user: ['A B', 'C+D', 'last'], token: 'x=y', blank: '' });
    expect(Object.getPrototypeOf(vars)).toBe(URLVariables.prototype);
    expect(Object.getOwnPropertyDescriptor(vars, '__proto__')?.value).toBe('value');
    expect(vars.toString()).toBe('user=A%20B&user=C%2BD&user=last&token=x%3Dy&__proto__=value&blank=');
    expect(() => vars.decode('broken')).toThrow('Error #2101');
  });

  it('waits for a shared policy attempt and discards requests closed before it settles', async () => {
    const requests = [];
    let finishPolicy;
    const policyResponse = new Promise(resolve => { finishPolicy = resolve; });
    const fetch = (url) => { requests.push(url); return policyResponse; };
    class XHR {
      open(_method, url) { this.url = url; }
      send() {
        requests.push(this.url);
        this.status = 200;
        this.responseText = 'ready';
        this.onload();
      }
    }
    class Image {
      set src(url) { requests.push(url); }
    }
    class Audio {
      set src(url) { this.url = url; requests.push(url); }
      cloneNode() { return this; }
      play() { requests.push('play:' + this.url); }
      addEventListener() {}
    }
    const { builtins } = new Function('fetch', 'XMLHttpRequest', 'Image', 'Audio', `${SWFLIB_SOURCE}\nreturn __swoof_swflib;`)(
      fetch, XHR, Image, Audio,
    );
    const { Event, Loader, Security, Sound, URLLoader, URLRequest } = builtins;
    const base = 'https://example.test/';
    Security.loadPolicyFile(base + 'crossdomain.xml');
    const loader = new URLLoader(), canceled = new URLLoader();
    const image = new Loader(), canceledImage = new Loader();
    const sound = new Sound();
    const complete = new Promise(resolve => loader.addEventListener(Event.COMPLETE, resolve));
    canceled.load(new URLRequest(base + 'old'));
    canceled.close();
    canceledImage.load(new URLRequest(base + 'old.png'), { checkPolicyFile: true });
    canceledImage.close();
    loader.load(new URLRequest(base + 'data'));
    image.load(new URLRequest(base + 'image.png'), { checkPolicyFile: true });
    sound.load(new URLRequest(base + 'sound.mp3'), { checkPolicyFile: true });
    sound.play().stop();
    sound.play();
    await Promise.resolve();
    expect(requests).toEqual([base + 'crossdomain.xml']);
    finishPolicy({ ok: false, status: 404 });
    await complete;
    await Promise.resolve();
    expect(loader.data).toBe('ready');
    expect(requests).toEqual([
      base + 'crossdomain.xml', base + 'data', base + 'image.png', base + 'sound.mp3', 'play:' + base + 'sound.mp3',
    ]);
  });
});
