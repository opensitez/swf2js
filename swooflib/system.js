import { allowMovieRequest, movieNetworkActive, requestMovieNavigation } from './movie-network.js';
import { asPackages, builtins } from './flash.js';
import { ByteArray, Endian } from './bytearray.js';
import { AsyncErrorEvent, Event, EventDispatcher, HTTPStatusEvent, IOErrorEvent, ProgressEvent, StatusEvent } from './events.js';
import { global } from './host.js';
import { XML } from './xml.js';

// localStorage is shared by an origin. The host gives each movie a separate key prefix.
// Sandboxed previews cannot access localStorage and keep saves for the current playback.
const saveScope = globalThis.document?.querySelector?.('meta[name="swoof-save-id"]')?.content
  || globalThis.location?.pathname || 'movie';
const savePrefix = 'swoof.save.v1.' + JSON.stringify(String(saveScope)) + ':';
const sessionSaves = new Map();

function saveStorage() {
  try { return global.localStorage; } catch { return undefined; }
}

function matchingSaveKeys(storage, url) {
  const keys = storage ? Array.from({ length: storage.length }, (_, index) => storage.key(index)) : [...sessionSaves.keys()];
  return keys.filter(key => key?.startsWith(savePrefix) && (!url || key.slice(savePrefix.length).includes(String(url))));
}

export class SharedObject extends EventDispatcher {
  constructor() { super(); }
}
Object.assign(SharedObject, {
  getLocal: function (name, localPath, secure) {
    const key = savePrefix + JSON.stringify([String(name || 'default'), String(localPath || '')]);
    const storage = saveStorage();
    let data = {};
    try {
      const raw = storage ? storage.getItem(key) : sessionSaves.get(key);
      if (raw) data = JSON.parse(raw) || {};
    } catch {}
    return Object.assign(new SharedObject(), {
      data,
      size: 0,
      fps: 0,
      objectEncoding: 3,
      client: null,
      flush: function () {
        try {
          const raw = JSON.stringify(this.data || {});
          if (storage) storage.setItem(key, raw);
          else sessionSaves.set(key, raw);
          return 'flushed';
        } catch { return 'pending'; }
      },
      clear: function () {
        this.data = {};
        try {
          if (storage) storage.removeItem(key);
          else sessionSaves.delete(key);
        } catch {}
      },
      close: function () {},
      setProperty: function (prop, value) {
        this.data[prop] = value;
      },
    });
  },
  getRemote: function () { return SharedObject.getLocal.apply(SharedObject, arguments); },
  deleteAll: function (url) {
    const storage = saveStorage();
    let removed = 0;
    try {
      for (const key of matchingSaveKeys(storage, url)) {
        if (storage) storage.removeItem(key);
        else sessionSaves.delete(key);
        removed++;
      }
    } catch {}
    return removed;
  },
  getDiskUsage: function (url) {
    const storage = saveStorage();
    let bytes = 0;
    try {
      for (const key of matchingSaveKeys(storage, url)) {
        const raw = storage ? storage.getItem(key) : sessionSaves.get(key);
        bytes += (key.length + (raw || '').length) * 2;
      }
    } catch {}
    return bytes;
  },
});

export var nav = typeof navigator !== 'undefined' ? navigator : {};
export var screenInfo = typeof screen !== 'undefined' ? screen : {};
export var platformInfo = ((nav.userAgentData && nav.userAgentData.platform) || nav.platform || '') +
  ' ' + (nav.userAgent || '');
export var playerPlatform = 'LNX';
if (/Android/i.test(platformInfo)) playerPlatform = 'AND';
else if (/\bWin/i.test(platformInfo)) playerPlatform = 'WIN';
else if (/Mac|iPhone|iPad|iPod/i.test(platformInfo)) playerPlatform = 'MAC';
export var manufacturerOS = { AND: 'Android', WIN: 'Windows', MAC: 'Macintosh', LNX: 'Linux' }[playerPlatform];
export var Capabilities = {
  // Final public Adobe Flash Player release, independent of LoaderInfo.swfVersion.
  get version() { return playerPlatform + ' 32,0,0,465'; },
  get manufacturer() { return 'Adobe ' + manufacturerOS; },
  os: nav.platform || nav.userAgent || 'Unknown',
  playerType: 'StandAlone',
  language: nav.language || 'en',
  isDebugger: false,
  screenResolutionX: screenInfo.width || 0,
  screenResolutionY: screenInfo.height || 0,
};

export function securityHost(value) {
  var raw = String(value == null ? '' : value).trim().toLowerCase();
  if (!raw) return '';
  raw = raw.replace(/^(?:\*\.|\.)/, '');
  try { return new URL(raw.indexOf('://') >= 0 ? raw : 'http://' + raw).hostname.toLowerCase(); }
  catch (_) { return raw.split('/')[0].split(':')[0]; }
}

export function domainMatches(rule, host) {
  rule = String(rule || '').toLowerCase();
  if (rule === '*') return true;
  var wildcard = rule.indexOf('*.') === 0 || rule.indexOf('.') === 0;
  var wanted = securityHost(rule);
  if (!wanted || !host) return false;
  return host === wanted || (wildcard && host.slice(-(wanted.length + 1)) === '.' + wanted);
}

export var currentHost = typeof location !== 'undefined' ? securityHost(location.hostname || location.host) : '';
export var allowedDomains = [];
export var insecureDomains = [];
export var policyFiles = Object.create(null);
export var policyRequests = new Map();
export function resolvePolicyURL(value) {
  try {
    var url = new URL(String(value || '').trim(), global.location?.href);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url;
  } catch (_) { return null; }
}

export function fetchPolicyFile(policy) {
  if (policy.result) return policy.result;
  var url = String(policy.url.href);
  if (!allowMovieRequest(url, 'policy file')) return Promise.resolve(false);
  policy.result = Promise.resolve().then(function () { return fetch(url); }).then(function (response) {
    if (!response.ok) return false;
    return response.text();
  }).then(function (xml) {
    var domains = [];
    if (xml !== false) {
      var re = /<allow-access-from\b[^>]*\bdomain\s*=\s*["']([^"']+)["'][^>]*>/gi;
      var match;
      while ((match = re.exec(xml))) domains.push(match[1].trim().toLowerCase());
    }
    policyFiles[url] = domains;
    return xml !== false;
  }).catch(function () { policyFiles[url] = []; return false; });
  return policy.result;
}
export var Security = {
  domain: currentHost,
  exactSettings: false,
  sandboxType: 'remote',
  _allowedDomains: allowedDomains,
  _insecureDomains: insecureDomains,
  _policyFiles: policyFiles,
  allowDomain: function () {
    for (var i = 0; i < arguments.length; i++) {
      var args = Array.isArray(arguments[i]) ? arguments[i] : [arguments[i]];
      for (var j = 0; j < args.length; j++) {
        var domain = String(args[j] == null ? '' : args[j]).trim().toLowerCase();
        if (domain && allowedDomains.indexOf(domain) < 0) allowedDomains.push(domain);
      }
    }
  },
  allowInsecureDomain: function () {
    for (var i = 0; i < arguments.length; i++) {
      var args = Array.isArray(arguments[i]) ? arguments[i] : [arguments[i]];
      for (var j = 0; j < args.length; j++) {
        var domain = String(args[j] == null ? '' : args[j]).trim().toLowerCase();
        if (domain && insecureDomains.indexOf(domain) < 0) insecureDomains.push(domain);
      }
    }
  },
  isDomainAllowed: function (value, insecure) {
    var host = securityHost(value);
    if (currentHost && host === currentHost) return true;
    var rules = insecure ? insecureDomains.concat(allowedDomains) : allowedDomains;
    for (var i = 0; i < rules.length; i++) if (domainMatches(rules[i], host)) return true;
    return false;
  },
  loadPolicyFile: function (url) {
    if (!String(url || '').trim()) return;
    var target = resolvePolicyURL(url);
    if (target && allowMovieRequest(target.href, 'policy file') && !policyRequests.has(target.href)) {
      policyRequests.set(target.href, { url: target, scope: target.pathname.slice(0, target.pathname.lastIndexOf('/') + 1) });
    }
  },
  _checkPolicyFiles: function (url) {
    var resource = resolvePolicyURL(url);
    if (!resource || typeof fetch !== 'function' || resource.origin === global.location?.origin) return;
    var pending = [];
    for (var policy of policyRequests.values()) {
      if (resource.origin === policy.url.origin && resource.pathname.startsWith(policy.scope)) {
        pending.push(fetchPolicyFile(policy));
      }
    }
    if (pending.length) return Promise.all(pending);
  },
};
export var System = {
  security: Security,
  capabilities: Capabilities,
  setClipboard: function (text) {
    if (movieNetworkActive() && !global.navigator?.userActivation?.isActive) return Promise.resolve(false);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(String(text == null ? '' : text)).catch(function () {});
      }
    } catch (_) {}
    return Promise.resolve(false);
  },
  totalMemory: 0,
};

// ApplicationDomain keeps loaded definitions local while resolving parent
// definitions on demand. The main domain also sees its runtime's packages
// and the AVM2 registry installed by the bundle.
export var avm2DefinitionLookup;
export function assignAvm2DefinitionLookup(lookup) { avm2DefinitionLookup = lookup; }
export function lookupDefinitionPath(root, parts) {
  var value = root;
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i] || value == null || !Object.prototype.hasOwnProperty.call(value, parts[i])) return undefined;
    value = value[parts[i]];
  }
  return value;
}
export var MIN_DOMAIN_MEMORY_LENGTH = 1024;
export var domainMemoryUsers = new WeakMap();

export function changeDomainMemoryUsers(bytes, delta) {
  if (!bytes) return;
  var users = (domainMemoryUsers.get(bytes) || 0) + delta;
  if (users) domainMemoryUsers.set(bytes, users);
  else domainMemoryUsers.delete(bytes);
}

export function checkDomainMemoryLength(bytes, length) {
  if (length < MIN_DOMAIN_MEMORY_LENGTH && domainMemoryUsers.has(bytes)) {
    throw new RangeError('Cannot shrink installed domain memory below ' + MIN_DOMAIN_MEMORY_LENGTH + ' bytes');
  }
}

export class ApplicationDomain {
  constructor(parentDomain) {
    this.parentDomain = parentDomain == null
      ? (ApplicationDomain.currentDomain || null)
      : parentDomain;
    this._domainMemory = null;
    this._domainMemoryScratch = null;
    this._definitions = Object.create(null);
  }

  hasDefinition(name) {
    try { this.getDefinition(name); return true; } catch (_) { return false; }
  }

  getDefinition(name) {
  var qualified = String(name == null ? '' : name).replace(/::/g, '.').replace(/:/g, '.');
  if (Object.prototype.hasOwnProperty.call(this._definitions, qualified)) return this._definitions[qualified];
  if (this.parentDomain && this.parentDomain !== this && this.parentDomain.hasDefinition(qualified)) {
    return this.parentDomain.getDefinition(qualified);
  }
  // Child domains inherit the main domain's runtime and bundle definitions.
  if (this === ApplicationDomain.currentDomain) {
    var parts = qualified.split('.');
    if (parts[0] === 'flash' && parts.length > 1) {
      var packaged = lookupDefinitionPath(asPackages, parts.slice(1));
      if (packaged !== undefined) return packaged;
    }
    if (avm2DefinitionLookup) {
      var registered = avm2DefinitionLookup(qualified);
      if (registered !== undefined) return registered;
    }
    if (Object.prototype.hasOwnProperty.call(builtins, qualified)) return builtins[qualified];
    var value = lookupDefinitionPath(global, parts);
    if (value !== undefined) return value;
  }
  throw new ReferenceError('Definition not found: ' + qualified);
  }

  _registerDefinition(name, definition) {
  var qualified = String(name == null ? '' : name).replace(/::/g, '.').replace(/:/g, '.');
  if (!qualified) throw new TypeError('Definition name must not be empty.');
  // Flash domains do not replace definitions already visible in an ancestor.
  if (this.parentDomain && this.parentDomain !== this && this.parentDomain.hasDefinition(qualified)) {
    return this.parentDomain.getDefinition(qualified);
  }
  if (!Object.prototype.hasOwnProperty.call(this._definitions, qualified)) {
    this._definitions[qualified] = definition;
  }
  return this._definitions[qualified];
  }

  _getDomainMemoryView() {
  if (this._domainMemory) return this._domainMemory._getDomainMemoryView();
  if (!this._domainMemoryScratch) this._domainMemoryScratch = new DataView(new ArrayBuffer(MIN_DOMAIN_MEMORY_LENGTH));
  return this._domainMemoryScratch;
  }
}
Object.defineProperty(ApplicationDomain.prototype, 'domainMemory', {
  enumerable: true,
  get: function () { return this._domainMemory; },
  set: function (memory) {
    if (memory == null) memory = null;
    else {
      if (!(memory instanceof ByteArray)) throw new TypeError('ApplicationDomain.domainMemory must be a ByteArray');
      if (memory.length < MIN_DOMAIN_MEMORY_LENGTH) throw new RangeError('Domain memory requires at least ' + MIN_DOMAIN_MEMORY_LENGTH + ' bytes');
    }
    if (memory === this._domainMemory) return;
    changeDomainMemoryUsers(this._domainMemory, -1);
    this._domainMemory = memory;
    changeDomainMemoryUsers(memory, 1);
  },
});
ApplicationDomain.currentDomain = new ApplicationDomain(null);
Object.defineProperty(ApplicationDomain, 'MIN_DOMAIN_MEMORY_LENGTH', { value: MIN_DOMAIN_MEMORY_LENGTH });

export class LoaderContext {
  constructor(checkPolicyFile, applicationDomain, securityDomain) {
    this.checkPolicyFile = Boolean(checkPolicyFile);
    this.applicationDomain = applicationDomain == null ? null : applicationDomain;
    this.securityDomain = securityDomain == null ? null : securityDomain;
    this._allowCodeImport = true;
    this.parameters = null;
  }

  get allowCodeImport() { return this._allowCodeImport; }
  set allowCodeImport(value) { this._allowCodeImport = Boolean(value); }
  get allowLoadBytesCodeExecution() { return this.allowCodeImport; }
  set allowLoadBytesCodeExecution(value) { this.allowCodeImport = value; }
}

export class URLRequest {
  constructor(url) {
    this.url = url || '';
    this.method = 'GET';
    this.data = null;
    this.contentType = null;
    this.requestHeaders = [];
    this.digest = null;
  }
}

export class URLRequestHeader {
  constructor(name, value) {
    this.name = name == null ? '' : String(name);
    this.value = value == null ? '' : String(value);
  }
}
export class URLVariables {
  constructor(source) {
    if (source != null && String(source) !== '') this.decode(source);
  }

  decode(source) {
    for (var part of String(source).split('&')) {
      var equals = part.indexOf('=');
      if (equals < 0) {
        var error = new Error('Error #2101: URLVariables requires a URL-encoded name/value pair.');
        error.errorID = 2101;
        throw error;
      }
      var name = decodeURIComponent(part.slice(0, equals).replace(/\+/g, ' '));
      var value = decodeURIComponent(part.slice(equals + 1).replace(/\+/g, ' '));
      var current = Object.prototype.hasOwnProperty.call(this, name) ? this[name] : undefined;
      if (Array.isArray(current)) current.push(value);
      else Object.defineProperty(this, name, { configurable: true, enumerable: true, writable: true,
        value: current == null ? value : [current, value] });
    }
  }

  toString() {
    var out = [];
    for (var name of Object.keys(this)) {
      var value = this[name];
      if (typeof value === 'function') continue;
      var key = encodeURIComponent(name) + '=';
      for (var item of Array.isArray(value) ? value : [value]) out.push(key + encodeURIComponent(String(item)));
    }
    return out.join('&');
  }
}
export var localConnectionReceivers = new Map();
export var localConnectionStates = new WeakMap();
export var localConnectionRestricted = new Set(['send', 'connect', 'close', 'allowDomain', 'allowInsecureDomain',
  'client', 'domain', 'onStatus', 'prototype', 'addEventListener', 'removeEventListener', 'dispatchEvent',
  'hasEventListener', 'willTrigger']);

export class LocalConnection extends EventDispatcher {
  constructor() {
    super();
    this.client = this;
    localConnectionStates.set(this, {
      domain: securityHost(global.location && (global.location.hostname || global.location.host)) || 'localhost',
      secure: !!global.location && global.location.protocol === 'https:',
      allowed: [], insecure: [], registration: null, legacy: false,
    });
  }

  connect(value) {
  var name = localConnectionName(value);
  var state = localConnectionStates.get(this);
  if (name.includes(':')) throw localConnectionArgument('A receiving LocalConnection name cannot contain a colon');
  var key = name.startsWith('_') ? name : state.domain + ':' + name;
  if (state.registration || localConnectionReceivers.has(key)) throw localConnectionArgument('LocalConnection name is already in use');
  state.registration = { receiver: this, key: key };
  localConnectionReceivers.set(key, state.registration);
  }

  close() {
  var state = localConnectionStates.get(this);
  if (!state.registration) throw localConnectionArgument('LocalConnection is not connected');
  localConnectionReceivers.delete(state.registration.key);
  state.registration = null;
  }

  allowDomain(...domains) {
  localConnectionStates.get(this).allowed.push(...domains.map(String));
  }

  allowInsecureDomain(...domains) {
  localConnectionStates.get(this).insecure.push(...domains.map(String));
  }

  send(connectionName, methodName, ...args) {
  var name = localConnectionName(connectionName);
  var method = localConnectionName(methodName);
  if (localConnectionRestricted.has(method) || Object.prototype.hasOwnProperty.call(Object.prototype, method)) {
    throw localConnectionArgument('Restricted LocalConnection method ' + method);
  }
  var sender = this;
  var state = localConnectionStates.get(sender);
  var separator = name.indexOf(':');
  var key;
  if (separator >= 0) {
    var host = name.slice(0, separator).toLowerCase();
    var connection = name.slice(separator + 1);
    if (!host || !connection || connection.includes(':')) throw localConnectionArgument('Invalid qualified LocalConnection name');
    key = host + ':' + connection;
  } else key = name.startsWith('_') ? name : state.domain + ':' + name;
  var payload = new ByteArray();
  payload.writeObject(args);
  if (payload.length > 40 * 1024) throw localConnectionArgument('LocalConnection message exceeds 40 KiB');
  payload.position = 0;
  var registration = localConnectionReceivers.get(key);
  setTimeout(function () {
    var level = 'error';
    if (registration && localConnectionReceivers.get(key) === registration) {
      var receiver = registration.receiver;
      var receiverState = localConnectionStates.get(receiver);
      if (state.legacy) level = 'status';
      try {
        if (localConnectionAllows(receiver, state) && localConnectionReceivers.get(key) === registration) {
          var client = receiverState.legacy ? receiver : receiver.client;
          var callback = localConnectionCallback(client, method);
          if (callback) {
            var decoded = payload.readObject();
            level = 'status';
            callback.apply(client, decoded);
          }
        }
      } catch (error) {
        if (!receiverState.legacy) EventDispatcher.prototype.dispatchEvent.call(receiver,
          new AsyncErrorEvent(AsyncErrorEvent.ASYNC_ERROR, false, false, error && error.message, error));
      }
    }
    if (state.legacy) {
      var onStatus = localConnectionCallback(sender, 'onStatus');
      if (onStatus) onStatus.call(sender, { level: level, code: '' });
      else if (typeof System.onStatus === 'function') System.onStatus({ level: level, code: '' });
    } else EventDispatcher.prototype.dispatchEvent.call(sender, new StatusEvent(StatusEvent.STATUS, false, false, '', level));
  }, 0);
  }
}
Object.defineProperty(LocalConnection.prototype, 'domain', { get: function () { return localConnectionStates.get(this).domain; } });

export function localConnectionArgument(message) {
  var error = new Error(message);
  error.name = 'ArgumentError';
  return error;
}

export function localConnectionName(value) {
  if (value == null) throw new TypeError('A LocalConnection name must be non-null');
  var name = String(value);
  if (!name || /[\x00-\x1f\x7f]/.test(name)) throw localConnectionArgument('Invalid LocalConnection name');
  return name;
}

export function localConnectionCallback(client, name) {
  if (client == null || typeof client !== 'object') return null;
  for (var target = client; target && target !== Object.prototype && target !== EventDispatcher.prototype &&
       target !== LocalConnection.prototype && target !== Avm1LocalConnection.prototype; target = Object.getPrototypeOf(target)) {
    var property = Object.getOwnPropertyDescriptor(target, name);
    if (property) return typeof property.value === 'function' ? property.value : null;
  }
  return null;
}

export function localConnectionAllows(receiver, sender) {
  var state = localConnectionStates.get(receiver);
  var insecure = state.secure && !sender.secure;
  if (state.legacy) {
    var policy = localConnectionCallback(receiver, insecure ? 'allowInsecureDomain' : 'allowDomain');
    if (policy) return policy.call(receiver, sender.domain) === true;
  }
  return (!insecure && state.domain === sender.domain) || (insecure ? state.insecure : state.allowed)
    .some(function (rule) { return domainMatches(rule, sender.domain); });
}

export class Avm1LocalConnection extends LocalConnection {
  constructor() {
    super();
    localConnectionStates.get(this).legacy = true;
  }

  connect(name) {
    try { super.connect(name); return true; } catch (_) { return false; }
  }

  send(...args) {
    try { super.send(...args); return true; } catch (_) { return false; }
  }

  close() {
    if (localConnectionStates.get(this).registration) super.close();
  }
}
Object.defineProperty(Avm1LocalConnection.prototype, 'domain', { value: function () { return localConnectionStates.get(this).domain; } });
Avm1LocalConnection.prototype.allowDomain = Avm1LocalConnection.prototype.allowInsecureDomain = undefined;

export var pendingSocketFailures = new WeakMap();
export class Socket extends EventDispatcher {
  constructor(host, port) {
    super();
    this.endian = Endian.BIG_ENDIAN;
    this.objectEncoding = ByteArray.defaultObjectEncoding;
    this.timeout = 20000;
    if (host != null || (port | 0) !== 0) this.connect(host, port);
  }

  connect(host, port) {
  port |= 0;
  if (port < 0 || port > 65535) {
    var error = new Error('Socket port is outside the TCP range');
    error.name = 'SecurityError';
    throw error;
  }
  var previous = pendingSocketFailures.get(this);
  if (previous != null) clearTimeout(previous);
  // The browser host has no raw TCP transport. Deliver the ordinary
  // failure event so ActionScript can continue through its offline path.
  var socket = this;
  var failure = setTimeout(function () {
    if (pendingSocketFailures.get(socket) !== failure) return;
    pendingSocketFailures.delete(socket);
    socket.dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false,
      'Raw TCP sockets are unavailable in this browser.'));
  }, 0);
  pendingSocketFailures.set(socket, failure);
  }

  close() {
  var failure = pendingSocketFailures.get(this);
  if (failure == null) socketNotOpen();
  pendingSocketFailures.delete(this);
  clearTimeout(failure);
  }
}
Object.defineProperties(Socket.prototype, {
  connected: { get: function () { return false; } },
  bytesAvailable: { get: function () { return 0; } },
  bytesPending: { get: function () { return 0; } },
});
export function socketNotOpen() { throw new Error('Socket is not open'); }
for (var socketOperation of [
  'flush', 'readBoolean', 'readByte', 'readBytes', 'readDouble', 'readFloat', 'readInt', 'readMultiByte',
  'readObject', 'readShort', 'readUnsignedByte', 'readUnsignedInt', 'readUnsignedShort', 'readUTF', 'readUTFBytes',
  'writeBoolean', 'writeByte', 'writeBytes', 'writeDouble', 'writeFloat', 'writeInt', 'writeMultiByte',
  'writeObject', 'writeShort', 'writeUnsignedInt', 'writeUTF', 'writeUTFBytes',
]) Socket.prototype[socketOperation] = socketNotOpen;

export class XMLSocket extends EventDispatcher {
  constructor(host = null, port = 0) {
    super();
    this.timeout = 20000;
    if (host != null || port !== 0) this.connect(host, port);
  }

  get connected() { return false; }
  connect(host, port) { Socket.prototype.connect.call(this, host, port); }
  close() { Socket.prototype.close.call(this); }
  send(value) { socketNotOpen(); }
}

export class URLLoaderDataFormat {
  static TEXT = 'text';
  static BINARY = 'binary';
  static VARIABLES = 'variables';
}

export class URLLoader extends EventDispatcher {
  constructor(request) {
    super();
    this.data = null;
    this.dataFormat = URLLoaderDataFormat.TEXT;
    this.bytesLoaded = 0;
    this.bytesTotal = 0;
    this.status = 0;
    this._xhr = null;
    this._loadGeneration = 0;
    if (request != null) this.load(request);
  }
  load(request) {
  this.close();
  var generation = this._loadGeneration;
  this.status = 0;
  this.bytesLoaded = 0;
  this.bytesTotal = 0;
  this.data = null;
  var url = request && request.url;
  var method = String(request?.method || 'GET').toUpperCase();
  var body = null;
  var form = request?.data instanceof URLVariables ||
    (request?.data != null && Object.getPrototypeOf(request.data) === Object.prototype);
  try {
    if (!url) throw new Error('No URL');
    url = String(url);
    body = requestBody(request.data);
    if (method === 'GET' || method === 'HEAD') {
      if (body != null && typeof body !== 'string') throw new Error('Binary data requires a request body');
      url = requestQueryURL(url, body);
      body = null;
    }
  } catch (error) {
    this._deferError(generation, error.message);
    return;
  }
  var self = this;
  if (!allowMovieRequest(url, 'data request')) {
    setTimeout(function () {
      if (self._loadGeneration !== generation) return;
      notifyURLLoader(self, new Event(Event.OPEN));
      if (self._loadGeneration !== generation) return;
      self.status = 200;
      notifyURLLoader(self, new HTTPStatusEvent(HTTPStatusEvent.HTTP_RESPONSE_STATUS, false, false, 200, url));
      if (self._loadGeneration !== generation) return;
      notifyURLLoader(self, new ProgressEvent(ProgressEvent.PROGRESS, false, false, 0, 0));
      if (self._loadGeneration !== generation) return;
      notifyURLLoader(self, new HTTPStatusEvent(HTTPStatusEvent.HTTP_STATUS, false, false, 200, url));
      if (self._loadGeneration !== generation) return;
      self.data = self.dataFormat === URLLoaderDataFormat.BINARY ? new ByteArray()
        : self.dataFormat === URLLoaderDataFormat.VARIABLES ? new URLVariables() : '';
      notifyURLLoader(self, new Event(Event.COMPLETE));
    }, 0);
    return;
  }
  var policy = Security._checkPolicyFiles(url);
  if (policy) {
    policy.then(function () {
      if (self._loadGeneration === generation) self._loadRequest(request, url, method, body, form, generation);
    });
  } else this._loadRequest(request, url, method, body, form, generation);
}
  _deferError(generation, message) {
  var self = this;
  setTimeout(function () {
    if (self._loadGeneration !== generation) return;
    notifyURLLoader(self, new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, message, 2032));
  }, 0);
}
  _loadRequest(request, url, method, body, form, generation) {
  var self = this;
  var xhr, opened = false, responseStatus = null, lastProgress = null;
  var address = responseAddress(url);
  var http = /^https?:/i.test(address);
  function current() { return self._loadGeneration === generation && self._xhr === xhr; }
  function dispatch(event) { notifyURLLoader(self, event); }
  function checkResponse(success) {
    if (!current()) return false;
    var status = xhr.status | 0;
    if (!opened && (success || status >= 200 && status < 300)) {
      opened = true;
      dispatch(new Event(Event.OPEN));
      if (!current()) return false;
    }
    if (status && !responseStatus) {
      self.status = status;
      var headers = String(xhr.getAllResponseHeaders?.() || '').split(/\r?\n/).flatMap(function (line) {
        var colon = line.indexOf(':');
        return colon > 0 ? [new URLRequestHeader(line.slice(0, colon).trim(), line.slice(colon + 1).trim())] : [];
      });
      var responseURL = xhr.responseURL || address;
      responseStatus = { status: status, url: responseURL, headers: headers,
        redirected: responseAddress(responseURL) !== address };
      dispatch(new HTTPStatusEvent(HTTPStatusEvent.HTTP_RESPONSE_STATUS, false, false,
        status, responseURL, headers, responseStatus.redirected));
    }
    return current();
  }
  function progress(loaded, total) {
    self.bytesLoaded = Math.max(lastProgress?.loaded || 0, loaded);
    self.bytesTotal = total;
    if (lastProgress?.loaded === self.bytesLoaded && lastProgress.total === total) return;
    lastProgress = { loaded: self.bytesLoaded, total: total };
    dispatch(new ProgressEvent(ProgressEvent.PROGRESS, false, false, self.bytesLoaded, total));
  }
  function statusEvent() {
    if (!responseStatus && !http) return;
    var details = responseStatus || { status: 0, url: address, headers: [], redirected: false };
    dispatch(new HTTPStatusEvent(HTTPStatusEvent.HTTP_STATUS, false, false,
      details.status, details.url, details.headers, details.redirected));
  }
  function fail(message) {
    if (!current()) return;
    statusEvent();
    if (!current()) return;
    self._xhr = null;
    notifyURLLoader(self, new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, message, 2032));
  }

  try {
    xhr = new XMLHttpRequest();
    this._xhr = xhr;
    xhr.open(method, url, true);
    xhr.responseType = 'arraybuffer';
    var hasContentType = false;
    for (var header of request.requestHeaders || []) {
      if (header?.name == null || typeof xhr.setRequestHeader !== 'function') continue;
      var name = String(header.name);
      if (name.toLowerCase() === 'content-type') hasContentType = true;
      xhr.setRequestHeader(name, String(header.value ?? ''));
    }
    if (body != null && !hasContentType && (request.contentType || form)) {
      xhr.setRequestHeader('Content-Type', request.contentType || 'application/x-www-form-urlencoded; charset=UTF-8');
    }

    xhr.onreadystatechange = function () {
      if (xhr.readyState === 2) checkResponse(false);
    };
    xhr.onprogress = function (event) {
      if (!checkResponse(xhr.status === 0 && !http) || xhr.status >= 400) return;
      progress(Math.max(0, Number(event.loaded) || 0), event.lengthComputable === false ? 0 : Number(event.total) || 0);
    };
    xhr.onload = function (event) {
      var status = xhr.status | 0;
      var success = status >= 200 && status < 300 || status === 0 && !http;
      if (!checkResponse(success)) return;
      if (!success) { fail('HTTP ' + status); return; }

      var bytes = xhrResponseBytes(xhr);
      var loaded = event?.loaded ?? Math.max(lastProgress?.loaded || 0, bytes.length);
      var total = (event?.lengthComputable && event.total) || lastProgress?.total || loaded;
      progress(loaded, total);
      if (!current()) return;

      var data;
      try {
        if (self.dataFormat === URLLoaderDataFormat.BINARY) {
          data = new ByteArray();
          data.length = bytes.length;
          data._getU8().set(bytes);
        } else {
          var text = urlLoaderText(bytes);
          data = self.dataFormat === URLLoaderDataFormat.VARIABLES ? new URLVariables(text) : text;
        }
      } catch (error) { fail(error.message); return; }

      statusEvent();
      if (!current()) return;
      self._xhr = null;
      self.data = data;
      dispatch(new Event(Event.COMPLETE));
    };
    xhr.onerror = function () { fail('Error #2032: Stream Error'); };
    xhr.ontimeout = function () { fail('Error #2032: Request timed out'); };
    xhr.onabort = function () { fail('Error #2032: Request aborted'); };
    xhr.send(body);
  } catch (error) {
    if (this._loadGeneration !== generation) return;
    this._xhr = null;
    this._deferError(generation, error.message);
  }
}
  close() {
  this._loadGeneration++;
  var xhr = this._xhr;
  this._xhr = null;
  if (xhr) {
    try { xhr.abort(); } catch (_) {}
  }
}
}

export function notifyURLLoader(loader, event) {
  try { loader.dispatchEvent(event); } catch (_) {}
}

export function requestBody(data) {
  if (data == null) return null;
  if (data instanceof URLVariables || Object.getPrototypeOf(data) === Object.prototype) {
    return URLVariables.prototype.toString.call(data);
  }
  if (data instanceof ByteArray) return data._getU8().slice();
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return data;
  return String(data);
}

export function requestQueryURL(url, query) {
  if (!query) return url;
  var start = url.indexOf('#');
  var fragment = start < 0 ? '' : url.slice(start);
  var base = start < 0 ? url : url.slice(0, start);
  var separator = !base.includes('?') ? '?' : /[?&]$/.test(base) ? '' : '&';
  return base + separator + query + fragment;
}

export function responseAddress(url) {
  try {
    var absolute = new URL(url, global.location?.href);
    absolute.hash = '';
    return absolute.href;
  } catch (_) { return url.split('#')[0]; }
}

export function xhrResponseBytes(xhr) {
  if (xhr.response instanceof ArrayBuffer) return new Uint8Array(xhr.response);
  if (ArrayBuffer.isView(xhr.response)) return new Uint8Array(xhr.response.buffer, xhr.response.byteOffset, xhr.response.byteLength);
  var text = xhr.response || '';
  try { text = xhr.responseText ?? text; } catch (_) {}
  return new TextEncoder().encode(String(text));
}

export function urlLoaderText(bytes) {
  var encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
    bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding).decode(bytes);
}





export class URLRequestMethod {
  static GET = 'GET';
  static POST = 'POST';
  static PUT = 'PUT';
  static DELETE = 'DELETE';
}

export function navigateToURL(request, windowName) {
  var url = request && (request.url || request);
  if (!url || typeof window === 'undefined') return;
  url = String(url);
  if (movieNetworkActive()) {
    if (String(request.method || '').toUpperCase() === 'POST' && !allowMovieRequest(url, 'form submission')) return;
    requestMovieNavigation(url, href => window.open(href, '_blank', 'noopener,noreferrer'));
    return;
  }
  try {
    window.open(String(url), windowName || '_blank');
  } catch (_) {
    try { window.location.href = String(url); } catch (_) {}
  }
}

export var ExternalInterface = {
  get available() { return !movieNetworkActive() && typeof window !== 'undefined'; },
  active: false,
  objectID: null,
  addCallback: function (name, fn) {
    if (movieNetworkActive() || typeof window === 'undefined' || !name) return;
    window[name] = fn;
    this.active = true;
  },
  call: function (name) {
    if (movieNetworkActive() || typeof window === 'undefined' || !name) return null;
    var fn = window[name];
    if (typeof fn !== 'function') return null;
    var args = Array.prototype.slice.call(arguments, 1);
    try { return fn.apply(window, args); } catch (_) { return null; }
  },
};

export function asInt(v) { return v | 0; }
export function asUint(v) { return v >>> 0; }

export function getDefinitionByName(name) {
  return ApplicationDomain.currentDomain.getDefinition(name);
}

export var qualifiedBuiltinNames = new WeakMap();
export function getQualifiedClassName(value) {
  if (value === null) return 'null';
  if (value === undefined) return 'void';
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) return 'Number';
    if (value >= -2147483648 && value <= 2147483647) return 'int';
    return value > 2147483647 && value <= 4294967295 ? 'uint' : 'Number';
  }
  if (typeof value === 'string') return 'String';
  if (typeof value === 'boolean') return 'Boolean';
  if (value === asInt) return 'int';
  if (value === asUint) return 'uint';
  var ctor = typeof value === 'function' ? value : Object.getPrototypeOf(value)?.constructor;
  if (ctor && Object.prototype.hasOwnProperty.call(ctor, '__swoofQualifiedName')) {
    var name = ctor.__swoofQualifiedName;
    var split = name.lastIndexOf('.');
    return split < 0 ? name : name.slice(0, split) + '::' + name.slice(split + 1);
  }
  if (qualifiedBuiltinNames.has(ctor)) return qualifiedBuiltinNames.get(ctor);
  if (typeof value === 'function') {
    if (value === Object || value === Array || value === String || value === Date ||
        value === Number || value === Boolean || value === RegExp || value === Error) return value.name;
    return 'Function';
  }
  return ctor && ctor.name || 'Object';
}

export function describeType(value) {
  var isClass = typeof value === 'function' && (qualifiedBuiltinNames.has(value) ||
    Object.hasOwn(value, '__swoofQualifiedName') || value === Object || value === Array ||
    value === Number || value === Boolean || value === String || value === Function ||
    value === Date || value === RegExp || value === Error || value === asInt || value === asUint);
  var type = isClass ? value : value == null ? null : Object.getPrototypeOf(value)?.constructor;
  var name = getQualifiedClassName(value);
  function escape(value) {
    return String(value).replace(/[&<"\r\n\t]/g, function (char) {
      return { '&': '&amp;', '<': '&lt;', '"': '&quot;', '\r': '&#xD;', '\n': '&#xA;', '\t': '&#x9;' }[char];
    });
  }
  function tag(name, attrs, content) {
    var attributes = Object.keys(attrs).map(function (key) { return ' ' + key + '="' + escape(attrs[key]) + '"'; }).join('');
    return content ? '<' + name + attributes + '>' + content + '</' + name + '>' : '<' + name + attributes + '/>';
  }
  function reflection(ctor) {
    return ctor && Object.hasOwn(ctor, '__avm2Reflection') ? ctor.__avm2Reflection : null;
  }
  function metadata(annotations) {
    return (annotations || []).map(function (annotation) {
      return tag('metadata', { name: annotation[0] }, annotation[1].map(function (entry) {
        return tag('arg', { key: entry[0], value: entry[1] });
      }).join(''));
    }).join('');
  }
  function parameters(args) {
    return args.map(function (arg, index) {
      return tag('parameter', { index: index + 1, type: arg[0], optional: arg[1] });
    }).join('');
  }
  function members(types, column) {
    var seen = new Map();
    for (var owner of types) {
      for (var [kind, member, memberType, annotations, args] of reflection(owner)?.[column] || []) {
        var existing = seen.get(member);
        if (existing && existing.tag === 'accessor' && (kind === 2 || kind === 3)) {
          if (existing.kind !== kind && existing.attrs.access !== 'readwrite') {
            existing.attrs.access = 'readwrite';
            existing.content += metadata(annotations);
          }
          continue;
        }
        if (existing) continue;
        var attrs = { name: member };
        var content = metadata(annotations);
        var element = kind === 0 ? 'variable' : kind === 6 ? 'constant' : kind === 1 ? 'method' : 'accessor';
        if (kind === 1) {
          attrs.returnType = memberType;
          attrs.declaredBy = getQualifiedClassName(owner);
          content = parameters(args) + content;
        } else {
          attrs.type = memberType;
          if (element === 'accessor') {
            attrs.access = kind === 2 ? 'readonly' : 'writeonly';
            attrs.declaredBy = getQualifiedClassName(owner);
          }
        }
        seen.set(member, { kind: kind, tag: element, attrs: attrs, content: content });
      }
    }
    return Array.from(seen.values(), function (entry) { return tag(entry.tag, entry.attrs, entry.content); }).join('');
  }
  var lineage = [];
  if (type) {
    for (var proto = type.prototype; proto; proto = Object.getPrototypeOf(proto)) {
      if (typeof proto.constructor === 'function') lineage.push(proto.constructor);
    }
  }
  if (type && !lineage.length) lineage.push(type);
  if (type && Object.hasOwn(type, '__avm2InterfaceTraits')) lineage.length = 1;
  var interfaces = new Set();
  function addInterfaces(ctor) {
    if (!Object.hasOwn(ctor, '__avm2Interfaces')) return;
    for (var iface of ctor.__avm2Interfaces) {
      if (interfaces.has(iface)) continue;
      interfaces.add(iface);
      addInterfaces(iface);
    }
  }
  for (var ancestor of lineage) addInterfaces(ancestor);
  var definition = reflection(type);
  var instance = lineage.slice(1).map(function (ancestor) {
    return tag('extendsClass', { type: getQualifiedClassName(ancestor) });
  }).join('');
  instance += Array.from(interfaces, function (iface) {
    return tag('implementsInterface', { type: getQualifiedClassName(iface) });
  }).join('');
  if (isClass && definition?.[1].length) instance += tag('constructor', {}, parameters(definition[1]));
  instance += members(lineage, 2) + metadata(definition?.[4]);
  var attributes = { name: name };
  if (isClass) attributes.base = 'Class';
  else if (lineage[1]) attributes.base = getQualifiedClassName(lineage[1]);
  attributes.isDynamic = isClass || Boolean(type) && (definition ? !(definition[0] & 1) : type === Object || type === Array || type === Function);
  attributes.isFinal = isClass || Boolean(definition?.[0] & 2);
  attributes.isStatic = isClass;
  var classDescription = isClass
    ? tag('extendsClass', { type: 'Class' }) + tag('extendsClass', { type: 'Object' }) +
      members([type], 3) + tag('factory', { type: name }, instance)
    : instance;
  return new XML(tag('type', attributes, classDescription));
}

export function getTimer() {
  return Date.now() & 0x7fffffff;
}

