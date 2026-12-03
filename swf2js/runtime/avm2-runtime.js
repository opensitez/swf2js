/**
 * Create AVM2 state for one generated movie. The function is serialized into
 * swflib.js and standalone output, so dependencies stay inside the factory.
 */
export function createAvm2Runtime(globalThis, swflib) {
  'use strict';

  var _classes = (swflib && swflib.builtins)
    ? Object.assign(Object.create(null), swflib.builtins)
    : {};
  var _avm2PublicTextField = _classes.TextField;
  var _avm2MovieCharacters = globalThis.__swoof?.characters;
  if (_avm2PublicTextField && _avm2MovieCharacters && typeof swflib?.createMovieTextField === 'function') {
    var movieTextField = swflib.createMovieTextField(_avm2MovieCharacters, _avm2PublicTextField);
    _classes.TextField = movieTextField;
    _classes['flash.text.TextField'] = movieTextField;
    _classes['flash.text::TextField'] = movieTextField;
  }
  var _avm2FontDescription = _classes.FontDescription;
  var _avm2MovieFontLookup = globalThis.__swoof?.fontLookup;
  var _avm2TimerFunctions = Object.create(null);
  var _avm2HostTimers = Object.create(null);
  var _avm2UtilsPackage = swflib && swflib.packages && swflib.packages.utils;
  for (var _avm2TimerName of ['setInterval', 'setTimeout', 'clearInterval', 'clearTimeout']) {
    var _avm2TimerFunction = _avm2UtilsPackage && _avm2UtilsPackage[_avm2TimerName];
    if (typeof _avm2TimerFunction === 'function') {
      _avm2TimerFunctions[_avm2TimerName] = _avm2TimerFunctions['flash.utils.' + _avm2TimerName] = _avm2TimerFunction;
      _avm2HostTimers[_avm2TimerName] = globalThis[_avm2TimerName];
    }
  }
  if (_avm2UtilsPackage?.Proxy) _classes['flash.utils.Proxy'] = _avm2UtilsPackage.Proxy;
  if (_classes.Vector) _classes['__AS3__.vec.Vector'] = _classes.Vector;
  // A leftover `flash.filters.GlowFilter` lookup is the same class as `swoof.filters.GlowFilter`.
  // The qualified name is stored beside the short name so a bracket read of the original
  // string still finds the catalog class.
  _aliasSwoofPackages(swflib && swflib.packages, '');
  var _avm2Int = _classes.int || (_classes.int = function int(value) { return value | 0; });
  var _avm2Uint = _classes.uint || (_classes.uint = function uint(value) { return value >>> 0; });
  var _avm2ClassMarker = globalThis.Symbol.for('swoof.avm2Class');
  var _avm2BuiltinClassTypes = new globalThis.Set([
    globalThis.Object, globalThis.Function, globalThis.Array, globalThis.Boolean, globalThis.Number,
    globalThis.String, globalThis.Date, globalThis.RegExp, globalThis.Error, globalThis.EvalError,
    globalThis.RangeError, globalThis.ReferenceError, globalThis.SyntaxError, globalThis.TypeError, globalThis.URIError,
    _avm2Int, _avm2Uint, _classes.Vector, _classes.XML, _classes.XMLList,
  ]);
  var _avm2XmlPrototype = _classes.XML?.prototype;
  var _avm2XmlListPrototype = _classes.XMLList?.prototype;
  for (var _avm2RuntimeClass of [Class, Namespace, QName]) _markAvm2Class(_avm2RuntimeClass);
  _classes.trace = function trace() {
    if (globalThis.console && typeof globalThis.console.log === 'function') {
      globalThis.console.log.apply(globalThis.console, arguments);
    }
  };
  var _avm2ClassLexicalTraits = new globalThis.WeakMap();
  var _avm2EmptyLexicalTraits = new globalThis.Set();
  var _avm2GlobalSlotNames = Object.create(null);
  var _avm2ScriptScopeObjects = Object.create(null);
  var _avm2SuperFrames = [];
  var _avm2InstanceDefaults = new globalThis.WeakMap();
  var _avm2StagedInstances = new globalThis.WeakMap();

  function _avm2SuperParent(owner, target) {
    var parent = _avm2SuperFrames[_avm2SuperFrames.length - 1];
    return parent && parent.target === target && parent.base === owner ? parent : null;
  }

  function _initializeAvm2Instance(receiver, owner, target) {
    var parent = _avm2SuperParent(owner, target);
    if (parent && _avm2StagedInstances.has(parent.values)) {
      _applyAvm2Super(receiver, owner, target, parent);
      return;
    }
    for (var [key, value] of _avm2InstanceDefaults.get(owner) || []) receiver[key] = value;
    if (parent) _applyAvm2Super(receiver, owner, target, parent);
  }

  function _createAvm2PreSuper(owner, target) {
    var parent = _avm2SuperParent(owner, target);
    if (parent && _avm2StagedInstances.has(parent.values)) return parent.values;

    var values = Object.create(null);
    var constructors = [];
    for (var type = target; typeof type === 'function'; type = Object.getPrototypeOf(type)) {
      constructors.unshift(type);
    }
    for (var type of constructors) {
      for (var [key, value] of _avm2InstanceDefaults.get(type) || []) values[key] = value;
    }
    _avm2StagedInstances.set(values, { type: target, receiver: null });
    return values;
  }

  function _beginAvm2Super(owner, target, values, args) {
    var frame = {
      target: target,
      base: Object.getPrototypeOf(owner),
      parent: _avm2SuperParent(owner, target),
      values: values,
      args: args,
      applied: false,
    };
    _avm2SuperFrames.push(frame);
    return frame;
  }

  function _endAvm2Super(frame) {
    if (frame && _avm2SuperFrames[_avm2SuperFrames.length - 1] === frame) _avm2SuperFrames.pop();
  }

  // The earliest compiled base with a real receiver can expose all staged
  // derived properties before its ActionScript body calls an override.
  function _applyAvm2Super(receiver, owner, target, frame) {
    frame = frame || _avm2SuperParent(owner, target);
    while (frame && !frame.applied) {
      var values = frame.values;
      var staged = _avm2StagedInstances.get(values);
      if (!staged || !staged.receiver) {
        Object.assign(receiver, values);
        // Slot writes can create bookkeeping that Object.assign does not copy.
        for (var key of ['__slots', '__avm2ConstSlotsWritten']) {
          var descriptor = Object.getOwnPropertyDescriptor(values, key);
          if (descriptor) {
            var existing = Object.getOwnPropertyDescriptor(receiver, key);
            if (existing) Object.assign(existing.value, descriptor.value);
            else Object.defineProperty(receiver, key, descriptor);
          }
        }
        if (staged) staged.receiver = receiver;
      }
      frame.applied = true;
      frame = frame.parent;
    }
  }

  // Linked frame children must be available to the authored constructor.
  function _bindAvm2Symbol(instance) {
    if (typeof globalThis.__swoof_bindAs3SymbolInstance === 'function') {
      globalThis.__swoof_bindAs3SymbolInstance(instance);
    }
  }

  var _avm2DispatchIds = new WeakMap();
  function _markAvm2Class(type) {
    // Class values can cross movie runtimes within the same bundle.
    Object.defineProperty(type, _avm2ClassMarker, { value: true });
  }

  function _inheritAvm2Accessor(prototype, key) {
    var own = Object.getOwnPropertyDescriptor(prototype, key);
    if (!own || 'value' in own || (own.get && own.set)) return;
    for (var base = Object.getPrototypeOf(prototype); base; base = Object.getPrototypeOf(base)) {
      var inherited = Object.getOwnPropertyDescriptor(base, key);
      if (!inherited) continue;
      // ABC overrides each accessor separately. A JS accessor descriptor shadows both.
      var get = own.get || inherited.get, set = own.set || inherited.set;
      if (get !== own.get || set !== own.set) {
        Object.defineProperty(prototype, key, { ...own, get: get, set: set });
      }
      return;
    }
  }

  function _registerAvm2Class(type, classTable, classIndex, name, traits = {}) {
    _markAvm2Class(type);
    if (traits.definitionKey) Object.defineProperty(type, 'name', { value: name, configurable: true });
    if (traits.instanceValues) _avm2InstanceDefaults.set(type, traits.instanceValues);
    for (var [key, value] of traits.staticValues || []) {
      if (key === 'name') {
        // AS3 static fields can use the otherwise read-only JS class name.
        Object.defineProperty(type, key, { value: value, writable: true, configurable: true });
      } else {
        type[key] = value;
      }
    }
    _avm2ClassLexicalTraits.set(type, traits.lexical ? new globalThis.Set(traits.lexical) : _avm2EmptyLexicalTraits);
    var base = Object.getPrototypeOf(type) || {};
    type.__avm2InstanceSlots = Object.assign(Object.create(base.__avm2InstanceSlots || null), traits.instanceSlotNames);
    type.__avm2StaticSlots = traits.staticSlotNames || {};
    type.__avm2InstanceConstSlots = Object.assign(Object.create(base.__avm2InstanceConstSlots || null), traits.instanceConstSlots);
    type.__avm2StaticConstSlots = traits.staticConstSlots || {};
    var dispatch = Object.create(base.__avm2DispatchMethods || null);
    var baseDispatchIds = _avm2DispatchIds.get(base);
    var qualifiedIds = Object.create(baseDispatchIds?.qualified || null);
    var protectedIds = Object.create(baseDispatchIds?.protected || null);
    var automatic = Object.create(baseDispatchIds?.automatic || null);
    var automaticSlots = Object.create(baseDispatchIds?.automaticSlots || null);
    var automaticProtectedSlots = Object.create(baseDispatchIds?.automaticProtectedSlots || null);
    // Adobe's Object contributes three instance methods. callmethod encodes
    // the vtable offset plus one. Other native bases lack a known layout here.
    var next = baseDispatchIds?.next ?? (traits.objectDispatchBase ? 4 : null);
    for (var [id, method, traitName, protectedName, overrides, kind = 1] of traits.dispatch || []) {
      if (next != null) {
        var slot = protectedName
          ? (overrides || kind !== 1 ? automaticProtectedSlots[protectedName] : null)
          : automaticSlots[traitName];
        if (slot == null) {
          slot = next;
          next += kind === 1 ? 1 : 2;
        }
        automaticSlots[traitName] = slot;
        if (protectedName) automaticProtectedSlots[protectedName] = slot;
        if (kind === 1) automatic[slot] = type.prototype[method];
      }
      if (kind !== 1) {
        // Protected namespace families are linked separately after registration.
        if (!protectedName) _inheritAvm2Accessor(type.prototype, method);
        continue;
      }
      if (protectedName) {
        // Each class has its own protected namespace. Follow the declared
        // override family through its superclass rather than comparing QNames.
        id = id || (overrides ? protectedIds[protectedName] : 0);
        protectedIds[protectedName] = id || 0;
      } else {
        id = id || (overrides !== false ? qualifiedIds[traitName] : 0);
      }
      if (!id) continue;
      dispatch[id] = type.prototype[method];
      qualifiedIds[traitName] = id;
    }
    type.__avm2DispatchMethods = dispatch;
    _avm2DispatchIds.set(type, {
      qualified: qualifiedIds, protected: protectedIds, automatic, automaticSlots, automaticProtectedSlots, next,
    });
    classTable[classIndex] = type;
    var qualifiedName = traits.namespace ? traits.namespace + '.' + name : name;
    type.__swoofQualifiedName = qualifiedName;
    if (traits.reflection) Object.defineProperty(type, '__avm2Reflection', { value: traits.reflection });
    type.__swoofDynamic = !traits.sealed;
    _classes[traits.definitionKey || qualifiedName] = type;
    if (traits.propertyKey && !Object.prototype.hasOwnProperty.call(_classes, traits.propertyKey)) {
      _classes[traits.propertyKey] = type;
    }
    if (!traits.definitionKey && !Object.prototype.hasOwnProperty.call(_classes, name)) _classes[name] = type;
  }

  function _registerAvm2Methods(type, table, methods) {
    for (var [index, name, isStatic] of methods) {
      table[index] = _avm2MethodEntry(isStatic ? type : type.prototype, name, true);
    }
  }

  var _avm2NamespaceKeys = globalThis.Symbol.for('swoof.avm2NamespaceKeys');
  var _avm2NamespaceKind = globalThis.Symbol.for('swoof.avm2NamespaceKind');
  var _avm2QNameNamespace = globalThis.Symbol.for('swoof.avm2QNameNamespace');
  var _avm2NamespaceConstants = new globalThis.Map();

  function Namespace(prefix, uri) {
    if (!(this instanceof Namespace)) return Reflect.construct(Namespace, Array.from(arguments));
    var copied = arguments.length === 1 && prefix && prefix[_avm2NamespaceKeys];
    if (copied) {
      this.prefix = prefix.prefix;
      this.uri = prefix.uri;
    } else {
      var source = arguments.length > 1 ? uri : prefix;
      this.uri = source && _avm2QNameNamespace in Object(source) ? (source.uri ?? '')
        : arguments.length ? String(source) : '';
      this.prefix = arguments.length > 1 ? prefix == null ? undefined : String(prefix)
        : this.uri ? undefined : '';
      if (!this.uri && this.prefix !== '') throw new TypeError('Empty namespace URI requires an empty prefix');
    }
    var hash = 0x811c9dc5;
    for (var i = 0; i < this.uri.length; i++) hash = Math.imul(hash ^ this.uri.charCodeAt(i), 0x01000193);
    var publicKey = this.uri === 'http://adobe.com/AS3/2006/builtin' ? '' : this.uri + '.';
    var keys = this.uri ? ['__avm2ns_8_uri_' + (hash >>> 0).toString(16) + '_', publicKey] : [''];
    Object.defineProperty(this, _avm2NamespaceKeys, { value: copied || keys });
    Object.defineProperty(this, _avm2NamespaceKind, { value: copied ? prefix[_avm2NamespaceKind] : 0x08 });
    Object.freeze(this);
  }
  Namespace.prototype.toString = function () { return this.uri; };

  function QName(namespace, name) {
    if (!(this instanceof QName)) return Reflect.construct(QName, Array.from(arguments));
    if (arguments.length === 1 && namespace && _avm2QNameNamespace in Object(namespace)) {
      this.localName = namespace.localName;
      namespace = namespace[_avm2QNameNamespace];
    } else if (arguments.length < 2) {
      this.localName = arguments.length ? String(namespace) : '';
      namespace = Namespace();
    } else {
      this.localName = name && _avm2QNameNamespace in Object(name) ? name.localName : String(name);
      if (namespace !== null && !(namespace && namespace[_avm2NamespaceKeys])) {
        namespace = namespace === undefined ? Namespace() : Namespace(namespace);
      }
    }
    this.uri = namespace === null ? null : namespace.uri;
    Object.defineProperty(this, _avm2QNameNamespace, { value: namespace });
    Object.freeze(this);
  }
  QName.prototype.toString = function () { return this.uri === '' ? this.localName : (this.uri ?? '*') + '::' + this.localName; };
  _classes.Namespace = Namespace;
  _classes.QName = QName;

  function _avm2NamespaceConstant(uri, prefixes, kind = 0x08) {
    if (kind === 0x16) kind = 0x08; // Namespace and PackageNamespace are both public.
    var id = JSON.stringify([uri, prefixes, kind]);
    if (_avm2NamespaceConstants.has(id)) return _avm2NamespaceConstants.get(id);
    var value = Object.create(Namespace.prototype);
    value.uri = uri;
    value.prefix = uri ? undefined : '';
    Object.defineProperty(value, _avm2NamespaceKeys, { value: prefixes });
    Object.defineProperty(value, _avm2NamespaceKind, { value: kind });
    Object.freeze(value);
    _avm2NamespaceConstants.set(id, value);
    return value;
  }

  function _avm2Equals(left, right) {
    if (left === right) return true;
    var leftKind = left?.[_avm2NamespaceKind];
    var rightKind = right?.[_avm2NamespaceKind];
    if (leftKind !== undefined || rightKind !== undefined) {
      return leftKind === rightKind && leftKind !== 0x05 && left.uri === right.uri;
    }
    return left == right;
  }

  function _avm2RuntimeKeys(namespace, name, prefixes) {
    if (name && _avm2QNameNamespace in Object(name)) {
      namespace = name[_avm2QNameNamespace];
      name = name.localName;
      if (namespace === null) throw new TypeError('Wildcard runtime QName property access is unsupported');
      prefixes = null;
    }
    if (!prefixes) {
      prefixes = namespace && namespace[_avm2NamespaceKeys];
      if (!prefixes) throw new TypeError('Runtime namespace operand must be a Namespace');
    }
    var local = String(name);
    return prefixes.map(function (prefix) { return prefix + local; });
  }

  function _avm2E4XProperty(receiver, operation, attribute, namespace, name, uris, value, defaultXmlNamespace) {
    if (!receiver || typeof receiver._swoofXmlProperty !== 'function') {
      throw new TypeError('XML selector requires XML or XMLList');
    }
    var prefix;
    var explicit = Boolean(namespace);
    if (name && _avm2QNameNamespace in Object(name)) {
      explicit = true;
      namespace = name[_avm2QNameNamespace];
      uris = namespace === null ? [null] : null;
      name = name.localName;
    }
    if (!uris) {
      if (!namespace || !namespace[_avm2NamespaceKeys]) throw new TypeError('Runtime XML namespace must be a Namespace');
      uris = [namespace.uri];
      prefix = namespace.prefix;
    }
    name = String(name);
    if (!attribute && name.startsWith('@')) {
      attribute = true;
      name = name.slice(1);
    }
    if (!attribute && !explicit && name !== '*' && defaultXmlNamespace !== undefined &&
        uris.includes('') && !uris.includes(null)) uris = [defaultXmlNamespace];
    return receiver._swoofXmlProperty(operation, { name: name, uris: uris, attribute: attribute, prefix: prefix }, value);
  }

  function _avm2GetLexicalXmlAttribute(scopes, attribute, namespace, name, uris) {
    for (var index = scopes.length - 1; index >= 0; index--) {
      var scope = scopes[index];
      if (typeof scope?._swoofXmlProperty === 'function') {
        return _avm2E4XProperty(scope, 'get', attribute, namespace, name, uris);
      }
    }
    throw new ReferenceError('XML attribute ' + name + ' was not found');
  }

  function _avm2UsesPublicArrayIndex(receiver, operands) {
    var name = operands[1];
    return Array.isArray(receiver) && operands[0] == null && operands[2]?.includes('') &&
      (typeof name === 'number' || typeof name === 'string') && /^(0|[1-9]\d*)$/.test(name) &&
      Number(name) < 0xffffffff;
  }

  function _avm2GetLateProperty(receiver, operands, xmlUris, defaultXmlNamespace) {
    var name = operands[1];
    if (_avm2IsDictionaryKey(receiver, operands)) return receiver.get(name);
    if (_avm2UsesPublicArrayIndex(receiver, operands)) return receiver[name];
    if (receiver && typeof receiver._swoofXmlProperty === 'function' && !((typeof name === 'string' || typeof name === 'number') && /^\d+$/.test(name))) {
      return _avm2E4XProperty(receiver, 'get', false, operands[0], name, xmlUris, undefined, defaultXmlNamespace);
    }
    return _avm2GetProperty(receiver, '', _avm2RuntimeKeys(...operands));
  }

  function _avm2DeleteLateProperty(receiver, operands, xmlUris, defaultXmlNamespace) {
    var name = operands[1];
    if (_avm2IsDictionaryKey(receiver, operands)) { receiver.delete(name); return true; }
    if (_avm2UsesPublicArrayIndex(receiver, operands)) return delete receiver[name];
    if (receiver && typeof receiver._swoofXmlProperty === 'function' && !((typeof name === 'string' || typeof name === 'number') && /^\d+$/.test(name))) {
      return _avm2E4XProperty(receiver, 'delete', false, operands[0], name, xmlUris, undefined, defaultXmlNamespace);
    }
    return _avm2DeleteProperty(receiver, '', _avm2RuntimeKeys(...operands));
  }

  function _avm2NamedXmlProperty(receiver, operation, name, keys, localName, xmlUris, defaultXmlNamespace, value) {
    if (receiver && typeof receiver._swoofXmlProperty === 'function' && !/^\d+$/.test(localName)) {
      return _avm2E4XProperty(receiver, operation, false, null, localName, xmlUris, value, defaultXmlNamespace);
    }
    if (operation === 'get') return _avm2GetProperty(receiver, name, keys);
    if (operation === 'delete') return keys ? _avm2DeleteProperty(receiver, name, keys) : delete receiver[name];
    if (keys) return _avm2SetProperty(receiver, name, value, keys);
    return receiver[name] = value;
  }

  function _avm2XmlConstructorArgs(ctor, args, defaultXmlNamespace) {
    if (!defaultXmlNamespace) return args;
    var builtins = swflib && swflib.builtins;
    if (builtins && (ctor === builtins.XML || ctor === builtins.XMLList)) return [args[0], defaultXmlNamespace];
    if (ctor === QName && args.length === 1 && !(args[0] && _avm2QNameNamespace in Object(args[0]))) {
      return [Namespace(defaultXmlNamespace), args[0]];
    }
    if (ctor === QName && args.length > 1 && args[0] === undefined) {
      return [Namespace(defaultXmlNamespace), args[1]];
    }
    return args;
  }

  function _avm2Construct(ctor, args, defaultXmlNamespace) {
    return Reflect.construct(ctor, _avm2XmlConstructorArgs(ctor, args, defaultXmlNamespace));
  }

  function _avm2SetLateProperty(receiver, operands, value, xmlUris, defaultXmlNamespace) {
    var name = operands[1];
    if (_avm2IsDictionaryKey(receiver, operands)) return receiver.set(name, value);
    if (_avm2UsesPublicArrayIndex(receiver, operands)) return receiver[name] = value;
    if (receiver && typeof receiver._swoofSetXmlIndex === 'function' &&
        (typeof name === 'number' || typeof name === 'string') && /^(0|[1-9]\d*)$/.test(name)) {
      return receiver._swoofSetXmlIndex(Number(name), value);
    }
    if (arguments.length > 3 && receiver && typeof receiver._swoofXmlProperty === 'function' &&
        !((typeof name === 'string' || typeof name === 'number') && /^\d+$/.test(name))) {
      return _avm2E4XProperty(receiver, 'set', false, operands[0], name, xmlUris, value, defaultXmlNamespace);
    }
    var qname = name && _avm2QNameNamespace in Object(name);
    if (!qname) name = String(name);
    var keys = _avm2RuntimeKeys(operands[0], name, operands[2]);
    return _avm2SetProperty(receiver, qname ? name.localName : name, value, keys);
  }

  function _avm2CallLateProperty(receiver, operands, args, lexical, defaultXmlNamespace) {
    if (_avm2IsDictionaryKey(receiver, operands)) {
      return _avm2Call(receiver.get(operands[1]), lexical ? null : receiver, args, defaultXmlNamespace);
    }
    var keys = _avm2RuntimeKeys(...operands);
    return _avm2CallProperty(receiver, keys[0], args, keys, lexical, defaultXmlNamespace);
  }

  function _avm2ConstructLateProperty(receiver, operands, args, defaultXmlNamespace) {
    if (_avm2IsDictionaryKey(receiver, operands)) {
      return _avm2Construct(receiver.get(operands[1]), args, defaultXmlNamespace);
    }
    var keys = _avm2RuntimeKeys(...operands);
    return _avm2Construct(_avm2GetProperty(receiver, keys[0], keys), args, defaultXmlNamespace);
  }

  function _createAvm2NamespaceKeys(prefixSets, entries) {
    var cache = new Array(entries.length);
    function lookup(index) {
      if (cache[index]) return cache[index];
      var [set, name] = entries[index];
      return cache[index] = prefixSets[set].map(function (prefix) { return prefix + name; });
    }
    lookup.prefixes = function (index) { return prefixSets[index]; };
    return lookup;
  }

  var _avm2ClassScopes = new globalThis.WeakMap();

  function _captureAvm2ClassScopes(type, scopes, defaultXmlNamespace) {
    if (typeof type === 'function') _avm2ClassScopes.set(type, { captured: scopes, defaultXmlNamespace: defaultXmlNamespace, cache: new globalThis.Map() });
    return type;
  }

  function _avm2ClassDefaultXmlNamespace(type) {
    return _avm2ClassScopes.get(type)?.defaultXmlNamespace;
  }

  function _avm2ClassParent(type) {
    var parent = Object.getPrototypeOf(type);
    if (typeof parent === 'function' && parent !== globalThis.Function.prototype) return parent;
    // Native display shims can link instance prototypes without linking their
    // JavaScript constructors.
    var prototype = type.prototype && Object.getPrototypeOf(type.prototype);
    return prototype && prototype.constructor;
  }

  function _getAvm2OuterScopes(type, scriptScope, depth, instance) {
    if (!depth) return [];
    if (typeof type !== 'function') return [scriptScope].concat(new Array(depth - 1));
    var state = _avm2ClassScopes.get(type);
    if (!state) _avm2ClassScopes.set(type, state = { captured: null, cache: new globalThis.Map() });
    var key = depth * 2 + (instance ? 1 : 0);
    if (state.cache.has(key)) return state.cache.get(key);

    var scopes;
    if (state.captured) {
      scopes = state.captured.slice();
      if (instance) scopes.push(type);
      scopes.length = depth;
    } else {
      // Class initializers are queued before script initialization. Until the
      // corresponding newclass executes, infer the usual class scope layout.
      var types = instance ? [type] : [];
      var visited = new globalThis.Set([type]);
      for (var parent = _avm2ClassParent(type); typeof parent === 'function' && !visited.has(parent); parent = _avm2ClassParent(parent)) {
        visited.add(parent);
        types.push(parent);
      }
      types = types.slice(0, depth - 1).reverse();
      scopes = [scriptScope].concat(new Array(depth - 1 - types.length), types);
    }
    state.cache.set(key, scopes);
    return scopes;
  }

  function _scriptScopeKey(abcId, scopeId) { return String(abcId) + ':' + String(scopeId); }

  function _createAvm2ScriptScope(abcId, scopeId, parent, scopeCount) {
    var key = _scriptScopeKey(abcId, scopeId);
    var scope = scopeCount <= 1 ? (parent || globalThis) : Object.create(parent || globalThis);
    _avm2ScriptScopeObjects[key] = scope;
    return scope;
  }

  function _createAvm2ScriptScopes(abcId, scripts) {
    var scopes = [];
    var parent = globalThis;
    for (var i = 0; i < scripts.length; i++) {
      parent = _createAvm2ScriptScope(abcId, i, parent, scripts.length);
      scopes.push(parent);
    }
    for (var i = 0; i < scripts.length; i++) {
      var scope = scopes[i];
      for (var trait of scripts[i]) {
        if (typeof trait === 'string') _seedScriptTrait(scope, trait);
        else {
          var name = trait[0];
          _seedScriptTrait(scope, name, trait[4]);
          if (trait.length === 5 && name !== trait[3]) {
            _seedScriptTrait(scope, trait[3], trait[4]);
            _classes[trait[3]] = trait[4];
          }
          if (trait[1]) _registerGlobalSlot(abcId, i, trait[1], trait[2] === 4 ? trait[3] || name : name, trait[2], scope);
        }
      }
    }
    return scopes;
  }

  var _avm2ScriptMethodScopes = new Map();
  function _registerAvm2ScriptMethod(scope, name, method, qualifiedName) {
    var bound = method.bind(scope);
    _seedScriptTrait(scope, name, bound);
    if (qualifiedName) _seedScriptTrait(scope, qualifiedName, bound);
    _avm2ScriptMethodScopes.set(qualifiedName || name, scope);
  }

  function _registerGlobalSlot(abcId, scopeId, slotId, name, kind, scope) {
    // Retain the previous helper signature for out-of-tree generated bundles.
    if (arguments.length <= 4) {
      kind = name; name = slotId; slotId = scopeId; scopeId = 0;
    }
    var key = _scriptScopeKey(abcId, scopeId);
    var slots = _avm2GlobalSlotNames[key] || (_avm2GlobalSlotNames[key] = Object.create(null));
    slots[slotId] = { name: name, kind: kind };
    if (scope) _avm2ScriptScopeObjects[key] = scope;
  }

  function _getGlobalSlot(abcId, scopeId, slotId) {
    if (slotId === undefined) { slotId = scopeId; scopeId = 0; }
    var key = _scriptScopeKey(abcId, scopeId);
    var slots = _avm2GlobalSlotNames[key];
    var entry = slots && slots[slotId];
    if (!entry) return globalThis.__slots && globalThis.__slots[slotId];
    var scope = _avm2ScriptScopeObjects[key] || globalThis;
    if (entry.kind === 4) {
      var type = entry.name in scope ? scope[entry.name] : _getlex(entry.name);
      if (type !== undefined) return type;
    }
    return scope[entry.name];
  }

  function _setGlobalSlot(abcId, scopeId, slotId, value) {
    if (arguments.length === 3) { value = slotId; slotId = scopeId; scopeId = 0; }
    var key = _scriptScopeKey(abcId, scopeId);
    var slots = _avm2GlobalSlotNames[key];
    var entry = slots && slots[slotId];
    var scope = _avm2ScriptScopeObjects[key] || globalThis;
    if (entry) scope[entry.name] = value;
    else {
      if (!globalThis.__slots) globalThis.__slots = [];
      globalThis.__slots[slotId] = value;
    }
    return value;
  }

  var _avm2VectorTypeCache = new WeakMap();
  var _avm2ClassInitializers = [];
  var _avm2ScriptInitializers = [];
  var _avm2PendingInterfaces = [];

  function _queueAvm2ClassInitializer(initializer) { _avm2ClassInitializers.push(initializer); }
  function _queueAvm2ScriptInitializer(initializer) { _avm2ScriptInitializers.push(initializer); }
  function _runAvm2Initializers() {
    _linkAvm2Interfaces();
    var classInitializers = _avm2ClassInitializers.splice(0);
    var scriptInitializers = _avm2ScriptInitializers.splice(0);
    for (var i = 0; i < classInitializers.length; i++) classInitializers[i]();
    for (var j = 0; j < scriptInitializers.length; j++) scriptInitializers[j]();
  }

  var _avm2ProtectedTraits = globalThis.Symbol.for('swoof.avm2ProtectedTraits');

  function _ownAvm2ProtectedTraits(prototype) {
    return prototype && Object.prototype.hasOwnProperty.call(prototype, _avm2ProtectedTraits)
      ? prototype[_avm2ProtectedTraits] : null;
  }

  function _defineAvm2ProtectedSlot(prototype, key) {
    // A slot lives on the instance. A prototype descriptor makes inherited
    // namespace aliases and lexical super share that one storage location.
    Object.defineProperty(prototype, key, {
      configurable: true,
      get: function () {
        var slot = Object.getOwnPropertyDescriptor(this, key);
        return slot && slot.value;
      },
      set: function (value) {
        Object.defineProperty(this, key, { value: value, writable: true, enumerable: true, configurable: true });
      },
    });
  }

  function _registerAvm2ProtectedTraits(type, prefix, declared, slots = []) {
    var prototype = type.prototype;
    var parent = Object.getPrototypeOf(prototype);
    var inherited = _ownAvm2ProtectedTraits(parent);
    var members = new globalThis.Map();
    var overrides = new globalThis.Map(declared);
    for (var slot of slots) _defineAvm2ProtectedSlot(prototype, prefix + slot);
    var names = new globalThis.Set([...overrides.keys(), ...slots, ...(inherited ? inherited.members.keys() : [])]);
    for (var name of names) {
      var key = prefix + name;
      var own = Object.getOwnPropertyDescriptor(prototype, key);
      var aliases = inherited && inherited.members.get(name);
      var bindsInherited = false;
      if (aliases) {
        var base = Object.getOwnPropertyDescriptor(parent, inherited.prefix + name);
        var accessor = own && !('value' in own) && !('value' in base);
        if (!own) {
          Object.defineProperty(prototype, key, base);
        } else if (accessor) {
          // A subclass can introduce one accessor while retaining the other.
          own = { get: own.get || base.get, set: own.set || base.set, configurable: true };
          Object.defineProperty(prototype, key, own);
        }
        if (own && (overrides.get(name) || accessor)) {
          for (var alias of aliases) {
            if (alias !== key) Object.defineProperty(prototype, alias, own);
          }
        }
        bindsInherited = !own || overrides.get(name) || accessor;
      }
      members.set(name, bindsInherited ? [key, ...aliases.filter(alias => alias !== key)] : [key]);
    }
    Object.defineProperty(prototype, _avm2ProtectedTraits, { value: { prefix, members } });
  }

  function _avm2SuperKey(type, name, candidates) {
    var prototype = type.prototype;
    var parent = Object.getPrototypeOf(prototype);
    var own = _ownAvm2ProtectedTraits(prototype);
    var inherited = _ownAvm2ProtectedTraits(parent);
    for (var key of candidates || [name]) {
      if (key in parent) return key;
      if (own && inherited && key.startsWith(own.prefix)) {
        var local = key.slice(own.prefix.length);
        if (inherited.members.has(local)) return inherited.prefix + local;
      }
    }
    return name;
  }

  function _registerAvm2Interfaces(type, interfaceNames, traits) {
    if (traits) Object.defineProperty(type, '__avm2InterfaceTraits', { value: traits });
    if (interfaceNames.length) _avm2PendingInterfaces.push({ type: type, names: interfaceNames });
  }

  function _ownAvm2Interfaces(type) {
    return type && Object.prototype.hasOwnProperty.call(type, '__avm2Interfaces') ? type.__avm2Interfaces : [];
  }

  function _resolveAvm2Interface(name) {
    var type = _getDefinition(name);
    if (type == null) {
      var domain = swflib?.builtins?.ApplicationDomain?.currentDomain;
      try { type = domain?.getDefinition(name); } catch (_) {}
    }
    return type && Object.prototype.hasOwnProperty.call(type, '__avm2InterfaceTraits') ? type : null;
  }

  function _collectAvm2Interfaces(type, result) {
    if (result.has(type)) return;
    result.add(type);
    for (var parent of _ownAvm2Interfaces(type)) _collectAvm2Interfaces(parent, result);
  }

  function _linkAvm2Interfaces() {
    var pending = _avm2PendingInterfaces.splice(0);
    // Resolve all edges before walking interface inheritance, including declarations in later ABCs.
    for (var spec of pending) {
      var types = spec.names.map(_resolveAvm2Interface).filter(Boolean);
      Object.defineProperty(spec.type, '__avm2Interfaces', { value: types });
    }
    for (var spec of pending) {
      if (Object.prototype.hasOwnProperty.call(spec.type, '__avm2InterfaceTraits')) continue;
      var interfaces = new Set();
      for (var type of _ownAvm2Interfaces(spec.type)) _collectAvm2Interfaces(type, interfaces);
      var prototype = spec.type.prototype;
      for (var type of interfaces) {
        for (var [qualifiedName, publicName, access] of type.__avm2InterfaceTraits) {
          if (qualifiedName === publicName || qualifiedName in prototype) continue;
          _defineAvm2InterfaceAlias(prototype, qualifiedName, publicName, access);
        }
      }
    }
  }

  function _defineAvm2InterfaceAlias(prototype, qualifiedName, publicName, access) {
    var descriptor = { configurable: true };
    // Resolve on the receiver so inherited aliases call overrides in subclasses.
    if (access & 1) descriptor.get = function () { return this[publicName]; };
    if (access & 2) descriptor.set = function (value) { this[publicName] = value; };
    Object.defineProperty(prototype, qualifiedName, descriptor);
  }

  function _implementsAvm2Interface(value, interfaceType) {
    var interfaces = new Set();
    for (var prototype = Object.getPrototypeOf(Object(value)); prototype; prototype = Object.getPrototypeOf(prototype)) {
      var type = Object.prototype.hasOwnProperty.call(prototype, 'constructor') && prototype.constructor;
      for (var implemented of _ownAvm2Interfaces(type)) _collectAvm2Interfaces(implemented, interfaces);
      if (interfaces.has(interfaceType)) return true;
    }
    return false;
  }

  // The cache belongs to the emitted method so closures also retain identity
  // when a loaded movie reads a method from its parent application domain.
  var _avm2MethodClosureCache = Symbol.for('swoof.avm2MethodClosures');
  function _avm2MarkMethod(method) {
    if (typeof method === 'function' && !method[_avm2MethodClosureCache]) {
      Object.defineProperty(method, _avm2MethodClosureCache, { value: true, writable: true });
    }
  }
  function _avm2BindMethod(receiver, value) {
    if (typeof value !== 'function') return value;
    var cache = value[_avm2MethodClosureCache];
    if (!cache) return value;
    if (cache === true) value[_avm2MethodClosureCache] = cache = new WeakMap();
    var closure = cache.get(receiver);
    if (!closure) {
      closure = Function.prototype.bind.call(value, receiver);
      cache.set(receiver, closure);
    }
    return closure;
  }

  var _avm2ArraySortFlags = { CASEINSENSITIVE: 1, DESCENDING: 2, UNIQUESORT: 4, RETURNINDEXEDARRAY: 8, NUMERIC: 16 };
  var _avm2ArraySortOnKey = new Namespace('http://adobe.com/AS3/2006/builtin')[_avm2NamespaceKeys][0] + 'sortOn';
  _avm2MarkMethod(_avm2ArraySortOn);

  function _avm2ArrayProperty(target, key) {
    if (target === globalThis.Array && Object.hasOwn(_avm2ArraySortFlags, key)) return _avm2ArraySortFlags[key];
    if ((key === 'sortOn' || key === _avm2ArraySortOnKey) &&
        Array.isArray(target) && !Object.hasOwn(target, '__swoofVectorType')) return _avm2ArraySortOn;
  }

  function _avm2ArraySortOn(fieldName, options) {
    var fields = Array.isArray(fieldName) ? fieldName.map(String) : [String(fieldName)];
    if (!fields.length) return;
    var flags = _avm2ArraySortFlags;
    var orders = Array.isArray(options)
      ? fields.map(function (_, index) { return options.length === fields.length ? options[index] | 0 : 0; })
      : fields.map(function () { return options | 0; });
    var slots = [], entries = [];
    for (var property of Object.getOwnPropertyNames(this)) {
      var index = property >>> 0;
      if (String(index) !== property || index >= this.length) continue;
      var value = this[index];
      var keys = fields.map(function (field, index) {
        var key = value?.[field];
        if (key === undefined) return undefined;
        if (orders[index] & flags.NUMERIC) {
          var numeric = Number(key);
          return Number.isNaN(numeric) ? undefined : numeric;
        }
        var text = String(key);
        return orders[index] & flags.CASEINSENSITIVE ? text.toLowerCase() : text;
      });
      slots.push(index);
      entries.push({ index: index, value: value, keys: keys });
    }
    function compare(left, right) {
      for (var i = 0; i < fields.length; i++) {
        var a = left.keys[i], b = right.keys[i];
        if (a === b) continue;
        if (a === undefined || b === undefined) return a === undefined ? 1 : -1;
        var direction = orders[i] & flags.DESCENDING ? -1 : 1;
        return (a < b ? -1 : 1) * direction;
      }
      return 0;
    }
    entries.sort(compare);
    if (orders[0] & flags.UNIQUESORT) {
      for (var i = 1; i < entries.length; i++) {
        if (compare(entries[i - 1], entries[i]) === 0) return 0;
      }
    }
    if (orders[0] & flags.RETURNINDEXEDARRAY) return entries.map(function (entry) { return entry.index; });
    for (var i = 0; i < entries.length; i++) this[i] = entries[i].value;
    for (var slot of slots) {
      if (slot >= entries.length) delete this[slot];
    }
  }

  function _avm2GetProperty(object, name, namespaceKeys) {
    if (object == null) throw new TypeError('Cannot read property ' + String(name) + ' of ' + object);
    var target = Object(object);
    if (typeof target._swoofXmlProperty === 'function' && (!namespaceKeys || namespaceKeys.includes(name)) &&
        !/^\d+$/.test(name)) {
      return _avm2E4XProperty(target, 'get', false, null, name, ['']);
    }
    if (!namespaceKeys) return _avm2BindMethod(target, _avm2ReadProperty(target, name));
    for (var i = 0; i < namespaceKeys.length; i++) {
      var key = namespaceKeys[i];
      if (_avm2PropertyExists(target, key)) return _avm2BindMethod(target, _avm2ReadProperty(target, key));
    }
    return undefined;
  }

  function _avm2GetMethod(object, name, namespaceKeys) {
    if (object == null) throw new TypeError('Cannot read property ' + String(name) + ' of ' + object);
    var target = Object(object);
    // Namespace sets can include same-named, uninitialized slots. For a call
    // opcode, prefer an actual method trait over those placeholders, then try
    // the ordinary public method emitted for public ActionScript traits.
    for (var i = 0; i < namespaceKeys.length; i++) {
      var key = namespaceKeys[i];
      if (_avm2PropertyExists(target, key)) {
        var value = _avm2ReadProperty(target, key);
        if (typeof value === 'function') return _avm2BindMethod(target, value);
      }
    }
    return _avm2GetProperty(target, name, namespaceKeys);
  }

  function _avm2SetProperty(object, name, value, namespaceKeys) {
    if (object == null) throw new TypeError('Cannot set property ' + String(name) + ' of ' + object);
    var target = Object(object);
    // A new dynamic member is public when the namespace set permits it.
    var key = !namespaceKeys.length || namespaceKeys.includes(name) ? name : namespaceKeys[0];
    for (var i = 0; i < namespaceKeys.length; i++) {
      if (_avm2PropertyExists(target, namespaceKeys[i])) { key = namespaceKeys[i]; break; }
    }
    target[key] = value;
    return value;
  }

  function _avm2DeleteProperty(object, name, namespaceKeys) {
    if (object == null) throw new TypeError('Cannot delete property ' + String(name) + ' of ' + object);
    var target = Object(object), key = namespaceKeys.length ? namespaceKeys[0] : name;
    for (var i = 0; i < namespaceKeys.length; i++) {
      if (_avm2PropertyExists(target, namespaceKeys[i])) { key = namespaceKeys[i]; break; }
    }
    return delete target[key];
  }

  function _hasAvm2Property(object, name, namespaceKeys) {
    if (object == null) return false;
    var target = Object(object);
    if (name === 'name' && typeof target._swoofXmlName === 'function' &&
        (!namespaceKeys || namespaceKeys.includes(name))) return true;
    if (!namespaceKeys) return _avm2PropertyExists(target, name);
    for (var i = 0; i < namespaceKeys.length; i++) {
      if (_avm2PropertyExists(target, namespaceKeys[i])) return true;
    }
    return false;
  }

  function _isAvm2StaticProtectedKey(key) {
    return typeof key === 'string' && key.startsWith('__avm2ns_26_');
  }

  function _avm2ErrorStackTrace() {
    if (typeof this.stack !== 'string') return null;
    var trace = [Error.prototype.toString.call(this)];
    for (var line of this.stack.split('\n')) {
      // Keep function names in release-player traces. Browser stacks also
      // include local paths, source locations and eval details.
      var frame = /^\s*at ([\w.$<> ]+) \(/.exec(line) || /^([\w.$<> ]+)@/.exec(line);
      if (frame) trace.push('    at ' + frame[1] + '()');
    }
    return trace.join('\n');
  }
  _avm2MarkMethod(_avm2ErrorStackTrace);

  function _avm2BuiltinProperty(target, key) {
    if (key === 'getStackTrace' && target instanceof globalThis.Error) return _avm2ErrorStackTrace;
    return _avm2ArrayProperty(target, key);
  }

  function _aliasSwoofPackages(node, prefix) {
    if (!node || typeof node !== 'object') return;
    for (var key in node) {
      if (!Object.prototype.hasOwnProperty.call(node, key) || node[key] == null) continue;
      var value = node[key];
      var path = prefix ? prefix + '.' + key : key;
      if (typeof value === 'function' || typeof value === 'object') _aliasSwoofName(path, value);
      if (value && typeof value === 'object') _aliasSwoofPackages(value, path);
    }
  }

  function _aliasSwoofName(path, value) {
    var names = ['flash.' + path, 'swoof.' + path];
    var dot = path.lastIndexOf('.');
    if (dot > 0) {
      var head = path.slice(0, dot), tail = path.slice(dot + 1);
      names.push('flash.' + head + '::' + tail, 'swoof.' + head + '::' + tail);
    }
    for (var i = 0; i < names.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(_classes, names[i])) _classes[names[i]] = value;
    }
  }

  function _readAliasedPackage(key) {
    if (typeof key !== 'string') return undefined;
    var normalized = key.replace(/::/g, '.');
    var source = normalized.startsWith('flash.') ? normalized.slice(6)
      : normalized.startsWith('swoof.') ? normalized.slice(6) : '';
    if (!source) return undefined;
    var pkg = swflib && swflib.packages;
    var parts = source.split('.');
    for (var i = 0; i < parts.length && pkg != null; i++) pkg = pkg[parts[i]];
    return pkg == null ? undefined : pkg;
  }

  function _avm2ReadProperty(target, key) {
    if (target === _avm2FontDescription && key === 'isFontCompatible' && _avm2MovieFontLookup) {
      return _avm2MovieFontLookup.isFontCompatible;
    }
    if (typeof target === 'function' && _isAvm2StaticProtectedKey(key) &&
        !Object.prototype.hasOwnProperty.call(target, key)) return undefined;
    var builtin = _avm2BuiltinProperty(target, key);
    if (builtin !== undefined && !(key in target)) return builtin;
    if (key in target) return target[key];
    var aliased = _readAliasedPackage(key);
    return aliased !== undefined ? aliased : target[key];
  }

  function _avm2PropertyExists(target, key) {
    return typeof target === 'function' && _isAvm2StaticProtectedKey(key)
      ? Object.prototype.hasOwnProperty.call(target, key)
      : key in target || _avm2BuiltinProperty(target, key) !== undefined;
  }

  function _avm2StaticProtectedOwner(type, name, namespaceKeys) {
    var keys = (namespaceKeys || [name]).filter(_isAvm2StaticProtectedKey);
    if (!keys.length) return null;
    for (var owner = type; typeof owner === 'function'; owner = Object.getPrototypeOf(owner)) {
      if (keys.some(function (key) { return Object.prototype.hasOwnProperty.call(owner, key); })) return owner;
    }
    return null;
  }

  function _hasAvm2ScopeProperty(scope, name, namespaceKeys) {
    var traits = typeof scope === 'function' && _avm2ClassLexicalTraits.get(scope);
    if (!traits) return _hasAvm2Property(scope, name, namespaceKeys);
    // Class scopes contain declared statics. JS constructor fields such as
    // length and name must not shadow an outer ActionScript variable.
    return namespaceKeys ? namespaceKeys.some(function (key) { return traits.has(key); }) : traits.has(name);
  }

  function _hasAvm2LexicalProperty(scope, name, namespaceKeys, ambientTimer) {
    if (!ambientTimer || !scope || (scope !== globalThis && !Object.prototype.isPrototypeOf.call(globalThis, scope))) {
      return _hasAvm2ScopeProperty(scope, name, namespaceKeys);
    }
    return (namespaceKeys || [name]).some(function (key) {
      if (key !== ambientTimer) return _hasAvm2Property(scope, key);
      // An imported Flash timer can be shadowed by a declared AVM2 member,
      // but the public candidate on the browser global is a different API.
      for (var owner = scope; owner && owner !== globalThis; owner = Object.getPrototypeOf(owner)) {
        if (Object.prototype.hasOwnProperty.call(owner, key)) return true;
      }
      return Object.prototype.hasOwnProperty.call(globalThis, key) && globalThis[key] !== _avm2HostTimers[key];
    });
  }

  function _findProp(name, obj, scopes, strict, globalOnly, lexicalClass, namespaceKeys, scriptScope) {
    var scopeList = scopes || [];
    var timerName = _avm2TimerFunctions[name] && _resolveAs3Name(name);
    var qualifiedTimer = timerName && 'flash.utils.' + timerName;
    var ambientTimer = timerName && (name === qualifiedTimer || (namespaceKeys && namespaceKeys.includes(qualifiedTimer))) ? timerName : null;
    if (!globalOnly) {
      for (var i = scopeList.length - 1; i >= 0; i--) {
        var scope = scopeList[i];
        if (_hasAvm2LexicalProperty(scope, name, namespaceKeys, ambientTimer)) return scope;
      }
      if (_hasAvm2LexicalProperty(obj, name, namespaceKeys, ambientTimer)) return obj;
      var ownTraits = lexicalClass && _avm2ClassLexicalTraits.get(lexicalClass);
      if (ownTraits && (namespaceKeys ? namespaceKeys.some(function (key) { return ownTraits.has(key); }) : ownTraits.has(name))) return lexicalClass;
      var staticOwner = lexicalClass && _avm2StaticProtectedOwner(lexicalClass, name, namespaceKeys);
      if (staticOwner) return staticOwner;
      if (_hasAvm2LexicalProperty(scriptScope, name, namespaceKeys, ambientTimer)) return scriptScope;
    }
    if (ambientTimer) {
      return _hasAvm2LexicalProperty(globalThis, name, namespaceKeys, ambientTimer) ? globalThis : _avm2TimerFunctions;
    }
    if (_hasAvm2Property(globalThis, name, namespaceKeys)) return globalThis;
    for (var key of namespaceKeys || [name]) {
      var scriptOwner = _avm2ScriptMethodScopes.get(key);
      if (scriptOwner) return scriptOwner;
    }
    if (_hasAvm2Property(_classes, name, namespaceKeys)) return _classes;
    // Qualified Flash built-ins (for example flash.events.EventDispatcher and
    // flash.utils.Timer) are exposed through the package tree and registered in
    // _classes by their short name. findpropstrict must resolve their scope
    // without throwing before the emitted package-aware getlex fallback runs.
    var shortName = _resolveAs3Name(name);
    if (shortName !== name && shortName in _classes) return _classes;
    if (strict) throw new ReferenceError('Property ' + String(name) + ' was not found');
    return globalThis;
  }

  function _isAvm2VectorType(type) {
    if (typeof type !== 'function') return false;
    return type === _classes['__AS3__.vec.Vector'] || type === globalThis.Vector ||
      (type.name === 'Vector' && !type.__swoofQualifiedName) || type.__swoofVector === true;
  }

  function _vectorElementDefault(type) {
    if (_avm2VectorPrimitiveName(type)) {
      if (type === globalThis.Number) return NaN;
      return 0;
    }
    if (type === globalThis.Boolean) return false;
    return null;
  }

  function _avm2VectorPrimitiveName(type) {
    if (type === _avm2Int) return 'int';
    if (type === _avm2Uint) return 'uint';
    if (type === globalThis.Number) return 'Number';
    // Standalone callers can provide a primitive shim.
    return typeof type === 'function' && !type.__swoofQualifiedName &&
      (type.name === 'int' || type.name === 'uint') ? type.name : null;
  }

  function _coerceVectorElement(value, type) {
    var name = _avm2VectorPrimitiveName(type);
    if (value == null && !name && type !== globalThis.Boolean) return null;
    if (name === 'int') return Number(value) | 0;
    if (name === 'uint') return Number(value) >>> 0;
    if (type === Number) return Number(value);
    if (type === Boolean) return Boolean(value);
    if (type === String) return value == null ? null : String(value);
    if (type === Object || type == null) return value;
    if (_isType(value, type)) return value;
    throw new TypeError('Value does not match Vector element type ' + (name || String(type)));
  }

  function _matchesAvm2Vector(value, elementType) {
    if (!Array.isArray(value)) return false;
    if (Object.prototype.hasOwnProperty.call(value, '__swoofVectorElementClass')) {
      return value.__swoofVectorElementClass === elementType;
    }
    // Native/base and AMF vectors use the storage tags instead.
    var tag = value.__swoofVectorType;
    if (elementType === _avm2Int) return tag === 'int';
    if (elementType === _avm2Uint) return tag === 'uint';
    if (elementType === globalThis.Number) return tag === 'Number';
    return elementType === null && tag === 'Object' && value.__swoofVectorTypeName === 'Object';
  }

  function _applyType(type, typeArgs) {
    if (!_isAvm2VectorType(type) || !typeArgs || typeArgs.length === 0) return type;
    // swflib's Vector factory returns arrays; align the factory's prototype with
    // those array values so instances satisfy both base and specialized checks.
    if (type.prototype !== Array.prototype) {
      try { type.prototype = Array.prototype; } catch (_) {}
    }
    var elementType = typeArgs[0] ?? null;
    var specializations = _avm2VectorTypeCache.get(type);
    if (!specializations) _avm2VectorTypeCache.set(type, specializations = new Map());
    if (specializations.has(elementType)) return specializations.get(elementType);
    var SpecializedVector = function VectorSpecialization(length, fixed) {
      var count = length == null ? 0 : Number(length) | 0;
      if (count < 0) throw new RangeError('Vector length must not be negative');
      var initial = _vectorElementDefault(elementType);
      var values = new Array(count);
      for (var i = 0; i < count; i++) values[i] = initial;
      values.fixed = Boolean(fixed);
      var rawElementName = elementType === Object ? 'Object' : (typeof elementType === 'function' ? elementType.name : 'Object');
      var vectorElementName = _avm2VectorPrimitiveName(elementType) || 'Object';
      var vectorTypeName = elementType === Object ? 'Object' : (elementType && elementType.__swoofQualifiedName) || rawElementName || 'Object';
      Object.defineProperty(values, '__swoofVectorElementClass', { value: elementType });
      Object.defineProperty(values, '__swoofVectorType', { value: vectorElementName, writable: true, configurable: true, enumerable: false });
      Object.defineProperty(values, '__swoofVectorTypeName', { value: vectorTypeName, writable: true, configurable: true, enumerable: false });
      return new Proxy(values, {
        set: function (target, key, value) {
          if (key === 'length') {
            var newLength = Number(value) >>> 0;
            if (target.fixed && newLength !== target.length) throw new RangeError('Cannot change the length of a fixed Vector');
            return Reflect.set(target, key, newLength, target);
          }
          if (typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key)) {
            var index = Number(key);
            if (target.fixed && index >= target.length) throw new RangeError('Cannot extend a fixed Vector');
            if (index >= target.length) {
              var oldLength = target.length;
              target.length = index + 1;
              for (var j = oldLength; j < index; j++) target[j] = _vectorElementDefault(elementType);
            }
            value = _coerceVectorElement(value, elementType);
          }
          return Reflect.set(target, key, value, target);
        },
      });
    };
    Object.defineProperty(SpecializedVector, 'name', { value: 'Vector', configurable: true });
    Object.defineProperty(SpecializedVector, globalThis.Symbol.hasInstance, {
      value: function (value) { return _matchesAvm2Vector(value, elementType); },
    });
    // The implementation values are real arrays, so their Array prototype is
    // also the specialization prototype for AVM2 Vector type checks.
    SpecializedVector.prototype = Array.prototype;
    _markAvm2Class(SpecializedVector);
    specializations.set(elementType, SpecializedVector);
    return SpecializedVector;
  }

  function _seedScriptTrait(scope, name, value) {
    if (arguments.length === 1) { name = scope; scope = globalThis; }
    var existing = Object.getOwnPropertyDescriptor(scope, name);
    if (existing) {
      if (value !== undefined && existing.writable && existing.value === undefined) scope[name] = value;
      return;
    }
    Object.defineProperty(scope, name, { value: value, writable: true, enumerable: true, configurable: true });
  }

  function _stubClass(name) {
    function AS3Stub() {}
    AS3Stub.displayName = name;
    AS3Stub.prototype = {};
    _markAvm2Class(AS3Stub);
    return AS3Stub;
  }

  /** AS3 Class type — functions count as classes for `x instanceof Class`. */
  function Class(value) {
    if (arguments.length !== 1) throw new TypeError('Class coercion requires one argument');
    return _coerceType(value, Class, 'Class');
  }
  Object.defineProperty(Class, Symbol.hasInstance, {
    value: function (v) { return typeof v === 'function'; },
  });
  try { globalThis.Class = Class; } catch (_) {}
  _classes.Class = Class;

  function _resolveAs3Name(name) {
    if (typeof name !== 'string') return name;
    // flash.events.Event / flash.events::Event → Event
    var n = name.replace(/::/g, '.').split('.').pop();
    return n || name;
  }

  function _swoofPackage(read, redirect) {
    try {
      var resolved = read();
      if (resolved != null) return resolved;
    } catch (_) {}
    return redirect();
  }

  function _getlex(name) {
    if (typeof name === 'string') {
      // AS3 undefined/null/NaN lex — never stub these as classes
      if (name === 'undefined' || name === 'void') return undefined;
      if (name === 'null') return null;
      if (name === 'NaN') return NaN;
      if (name === 'Infinity') return Infinity;
      if (name === 'TextField' && movieTextField && globalThis.TextField === _avm2PublicTextField) return _classes.TextField;
      if (name.startsWith('flash.utils') || name.startsWith('swoof.utils')) {
        var timer = _avm2TimerFunctions[name.replace('::', '.').replace(/^swoof\./, 'flash.')];
        if (timer) return timer;
      }
      // Timeline/instance props wrongly emitted as getlex — prefer document class / root
      if (name === 'root' || name === 'currentFrame' || name === 'totalFrames' ||
          name === 'framesLoaded' || name === 'currentLabel' || name === 'currentLabels' ||
          name === 'scenes' || name === 'currentScene') {
        try {
          var swoof = globalThis.__swoof;
          var main = swoof && swoof.main;
          if (name === 'root') return main || (swoof && swoof.root) || null;
          if (main && main[name] != null) return main[name];
          if (swoof && swoof.root && swoof.root[name] != null) return swoof.root[name];
          if (swoof && swoof.timeline && name === 'currentFrame') {
            return (swoof.timeline.frame | 0) + 1;
          }
        } catch (_) {}
      }
      var short = _resolveAs3Name(name);
      if (name in globalThis && globalThis[name] != null) return globalThis[name];
      if (name in _classes && _classes[name] != null) return _classes[name];
      if (short in globalThis && globalThis[short] != null) return globalThis[short];
      if (short in _classes && _classes[short] != null) return _classes[short];
      // flash.events.Event via packages
      try {
        if (swflib && swflib.packages) {
          var parts = name.replace(/::/g, '.').split('.');
            if ((parts[0] === 'flash' || parts[0] === 'swoof') && parts.length >= 2) {
            var pkg = swflib.packages;
            for (var i = 1; i < parts.length; i++) {
              if (!pkg) break;
              pkg = pkg[parts[i]];
            }
            if (pkg != null) return pkg;
          }
        }
      } catch (_) {}
      // Missing flash.* types — stub so document-class constructors can finish
      var stub = _stubClass(short);
      try { globalThis[short] = stub; } catch (_) {}
      _classes[short] = stub;
      return stub;
    }
    return Object;
  }

  function _getlexScoped(name, receiver, scopes, lexicalClass, namespaceKeys, scriptScope, exactType, definitionKey) {
    var host = _findProp(name, receiver, scopes, false, false, lexicalClass, namespaceKeys, scriptScope);
    if (definitionKey && host === _classes) return _getDefinition(definitionKey);
    if (_hasAvm2Property(host, name, namespaceKeys)) {
      var scopedValue = _avm2GetProperty(host, name, namespaceKeys);
      if (scopedValue !== undefined || (!exactType && !definitionKey && host !== globalThis)) return scopedValue;
      // Script class names are predeclared on globalThis before class emission.
      // Their placeholder is undefined, while the actual class lives in _classes.
      // Let that registered definition fill the placeholder; explicit null still
      // shadows outer/global values as normal.
    }
    if (definitionKey) return _getDefinition(definitionKey);
    if (exactType) return _avm2GetProperty(_classes, name, namespaceKeys);
    return _getlex(name);
  }

  function _avm2NamespacedConstructor(receiver, propertyKey, definitionKey) {
    return receiver === _classes ? _getDefinition(definitionKey) : _avm2GetProperty(receiver, propertyKey);
  }

  function _getDefinition(name) {
    if (Object.prototype.hasOwnProperty.call(_classes, name)) return _classes[name];
  }
  if (swflib && typeof swflib.setAvm2DefinitionLookup === 'function') {
    swflib.setAvm2DefinitionLookup(_getDefinition);
  }

  function getDefinitionByName(name) {
    return _getlex(String(name));
  }
  try { globalThis.getDefinitionByName = getDefinitionByName; } catch (_) {}

  function _avm2MethodEntry(owner, key, markMethod) {
    if (markMethod) _avm2MarkMethod(owner[key]);
    return [owner, key];
  }

  function _callStatic(methodTable, methodIdx, recv, args) {
    if (recv == null) throw new TypeError('Cannot call static method on null or undefined');
    var entry = methodTable && methodTable[methodIdx];
    if (typeof entry === 'function') return entry(recv, args);
    if (!Array.isArray(entry)) return undefined;
    // Look up the property on the declaring object for each call. Inherited
    // static methods or accessor-backed slot replacements must stay visible.
    var fn = entry[0] && entry[0][entry[1]];
    return typeof fn === 'function' ? fn.apply(recv, args) : undefined;
  }

  function _createAvm2ExecutionBudget() {
    var remaining = 100000;
    return function () {
      if (--remaining < 0) throw new Error('AVM2 execution limit exceeded');
    };
  }

  function _callMethodById(receiver, dispatchId, args) {
    if (receiver == null) throw new TypeError('Cannot call method on null or undefined');
    var prototype = Object.getPrototypeOf(Object(receiver));
    var ctor = prototype && prototype.constructor;
    var table = ctor && ctor.__avm2DispatchMethods;
    var fn = table?.[dispatchId] || _avm2DispatchIds.get(ctor)?.automatic?.[dispatchId];
    if (typeof fn !== 'function') return undefined;
    return fn.apply(receiver, args);
  }

  function _callSuperById(receiver, dispatchId, args, owner) {
    if (receiver == null) throw new TypeError('Cannot call super method on null or undefined');
    if (!owner) {
      var prototype = Object.getPrototypeOf(Object(receiver));
      owner = prototype && prototype.constructor;
    }
    var superClass = owner && Object.getPrototypeOf(owner);
    var table = superClass && superClass.__avm2DispatchMethods;
    var fn = table?.[dispatchId] || _avm2DispatchIds.get(superClass)?.automatic?.[dispatchId];
    if (typeof fn !== 'function') return undefined;
    return fn.apply(receiver, args);
  }

  var _avm2ActivationSlots = new WeakMap();
  function _registerAvm2ActivationSlots(object, slots) {
    _avm2ActivationSlots.set(object, slots);
  }

  function _createAvm2Activation(traits) {
    var activation = Object.create(null);
    var slots = Object.create(null);
    for (var [slot, name, value] of traits) {
      activation[name] = value;
      slots[slot] = name;
    }
    _registerAvm2ActivationSlots(activation, slots);
    return activation;
  }

  function _avm2IsDictionary(object) {
    var dictionary = swflib && swflib.builtins && swflib.builtins.Dictionary;
    return typeof dictionary === 'function' && object instanceof dictionary;
  }

  function _avm2IsDictionaryKey(receiver, operands) {
    if (!_avm2IsDictionary(receiver)) return false;
    var name = operands[1];
    if (name && _avm2QNameNamespace in Object(name)) return false;
    var namespace = operands[0];
    var prefixes = operands[2] || (namespace && namespace[_avm2NamespaceKeys]);
    return !!prefixes && prefixes.includes('');
  }

  function _avm2In(key, object) {
    return _avm2IsDictionary(object) ? object.hasOwnProperty(key) : key in object;
  }

  function _avm2HasNext(index, object) {
    index |= 0;
    if (_avm2IsDictionary(object)) return object._swoofNextIndex(Math.max(index, 0));
    return index < Object.keys(object || {}).length ? index + 1 : 0;
  }

  function _avm2NextName(object, index) {
    if (_avm2IsDictionary(object)) return object._swoofNextName(index | 0);
    return Object.keys(object || {})[(index | 0) - 1];
  }

  function _avm2NextValue(object, index) {
    if (_avm2IsDictionary(object)) return object._swoofNextValue(index | 0);
    return Object.values(object || {})[(index | 0) - 1];
  }

  function _slotMap(obj) {
    if (obj == null) throw new TypeError('Cannot access slot on null or undefined');
    var staged = _avm2StagedInstances.get(obj);
    if (staged && staged.receiver) obj = staged.receiver;
    var isClass = typeof obj === 'function';
    var prototype = isClass ? null : Object.getPrototypeOf(Object(obj));
    var ctor = staged ? staged.type : isClass ? obj : prototype && prototype.constructor;
    return {
      owner: obj,
      ctor: ctor,
      map: _avm2ActivationSlots.get(obj) || (ctor && ctor[isClass ? '__avm2StaticSlots' : '__avm2InstanceSlots']),
      constMap: ctor && ctor[isClass ? '__avm2StaticConstSlots' : '__avm2InstanceConstSlots'],
      dynamic: !ctor || ctor.__swoofDynamic !== false,
      className: ctor && (ctor.__swoofQualifiedName || ctor.name) || 'Object',
    };
  }

  function _getSlot(obj, slotId) {
    var slot = _slotMap(obj);
    if (!Number.isInteger(slotId) || slotId <= 0) throw new ReferenceError('Invalid AVM2 slot ID ' + slotId + ' on ' + slot.className);
    var name = slot.map && slot.map[slotId];
    if (name != null) return slot.owner[name];
    if (!slot.dynamic) throw new ReferenceError('Unknown AVM2 slot ID ' + slotId + ' on sealed ' + slot.className);
    return slot.owner.__slots && slot.owner.__slots[slotId];
  }

  function _setSlot(obj, slotId, value, initializing) {
    var slot = _slotMap(obj);
    if (!Number.isInteger(slotId) || slotId <= 0) throw new ReferenceError('Invalid AVM2 slot ID ' + slotId + ' on ' + slot.className);
    var name = slot.map && slot.map[slotId];
    if (name != null) {
      if (slot.constMap && slot.constMap[slotId]) {
        if (!initializing) throw new TypeError('Cannot assign to constant AVM2 slot ' + name);
        var written = slot.owner.__avm2ConstSlotsWritten;
        if (!written) Object.defineProperty(slot.owner, '__avm2ConstSlotsWritten', { value: Object.create(null), configurable: true });
        written = slot.owner.__avm2ConstSlotsWritten;
        if (written[slotId]) throw new TypeError('Cannot initialize constant AVM2 slot ' + name + ' more than once');
        written[slotId] = true;
      }
      slot.owner[name] = value;
    } else {
      if (!slot.dynamic) throw new ReferenceError('Unknown AVM2 slot ID ' + slotId + ' on sealed ' + slot.className);
      if (!Object.prototype.hasOwnProperty.call(slot.owner, '__slots')) {
        Object.defineProperty(slot.owner, '__slots', { value: [], writable: true, configurable: true, enumerable: false });
      }
      slot.owner.__slots[slotId] = value;
    }
    return value;
  }

  function _requireAvm2Class(type) {
    if (typeof type !== 'function' || type.prototype == null) {
      throw new TypeError('Right-hand operand of AVM2 is/as must be a class');
    }
    return type;
  }

  function _avm2TypeOf(value) {
    var type = typeof value;
    if (type === 'function') {
      return Object.hasOwn(value, _avm2ClassMarker) || _avm2BuiltinClassTypes.has(value) ||
        swflib?.qualifiedAvm2BuiltinName?.(value) ? 'object' : 'function';
    }
    if (type === 'object' && value !== null) {
      var prototype = Object.getPrototypeOf(value);
      if (prototype === _avm2XmlPrototype || prototype === _avm2XmlListPrototype) return 'xml';
    }
    return type;
  }

  function _avm2Call(fn, receiver, args, defaultXmlNamespace) {
    if (typeof fn === 'function') {
      var name = Object.hasOwn(fn, '__swoofQualifiedName') ? fn.__swoofQualifiedName
        : swflib?.qualifiedAvm2BuiltinName?.(fn) || (Object.hasOwn(fn, '__avm2InterfaceTraits') ? fn.name : null);
      if (name) {
        if (args.length !== 1) throw new TypeError(name + ' coercion requires one argument');
        return _coerceType(args[0], fn, name);
      }
    }
    return Reflect.apply(fn, receiver, _avm2XmlConstructorArgs(fn, args, defaultXmlNamespace));
  }

  function _avm2CallProperty(receiver, name, args, namespaceKeys, lexical, defaultXmlNamespace) {
    if (name === 'name' && typeof receiver?._swoofXmlName === 'function' &&
        (!namespaceKeys || namespaceKeys.includes(name))) {
      var nodeName = receiver._swoofXmlName();
      return nodeName ? new QName(nodeName[0], nodeName[1]) : null;
    }
    if (typeof receiver?._swoofXmlNamespace === 'function' &&
        (namespaceKeys ? namespaceKeys.includes('namespace') : name === 'namespace')) {
      var namespace = receiver._swoofXmlNamespace(...args);
      return namespace ? new Namespace(namespace[0], namespace[1]) : namespace;
    }
    if (typeof receiver?._swoofXmlNamespaces === 'function') {
      var declarations = namespaceKeys ? namespaceKeys.includes('namespaceDeclarations') : name === 'namespaceDeclarations';
      var inScope = namespaceKeys ? namespaceKeys.includes('inScopeNamespaces') : name === 'inScopeNamespaces';
      if (declarations || inScope) {
        return receiver._swoofXmlNamespaces(declarations).map(function ([prefix, uri]) {
          return new Namespace(prefix, uri);
        });
      }
    }
    if (typeof receiver?._swoofMutateXmlNamespace === 'function') {
      var add = namespaceKeys ? namespaceKeys.includes('addNamespace') : name === 'addNamespace';
      var remove = namespaceKeys ? namespaceKeys.includes('removeNamespace') : name === 'removeNamespace';
      if (add || remove) {
        var value = args[0];
        var operand = value?.[_avm2NamespaceKeys] ? value : new Namespace(value);
        return receiver._swoofMutateXmlNamespace(add, operand.prefix, operand.uri);
      }
    }
    var callable = namespaceKeys ? _avm2GetMethod(receiver, name, namespaceKeys)
      : lexical ? _avm2GetProperty(receiver, name)
        : _avm2ReadProperty(receiver, name);
    return _avm2Call(callable, lexical ? null : receiver, args, defaultXmlNamespace);
  }

  function _asType(value, type) {
    if (value == null) return null;
    if (type === globalThis.Object) return value;
    if (type === _avm2Int) return typeof value === 'number' && (value | 0) === value ? value : null;
    if (type === _avm2Uint) return typeof value === 'number' && (value >>> 0) === value ? value : null;
    if (type === globalThis.String) return typeof value === 'string' || value instanceof type ? value : null;
    if (type === globalThis.Number) return typeof value === 'number' || value instanceof type ? value : null;
    if (type === globalThis.Boolean) return typeof value === 'boolean' || value instanceof type ? value : null;
    if (typeof type !== 'function') return null;
    if (Object.prototype.hasOwnProperty.call(type, '__avm2InterfaceTraits')) {
      return _implementsAvm2Interface(value, type) ? value : null;
    }
    try { return value instanceof type ? value : null; } catch (_) { return null; }
  }

  function _isType(value, type) { return _asType(value, type) !== null; }

  function _convertObject(value) {
    if (value == null) throw new TypeError('Cannot convert ' + value + ' to object');
    return value;
  }

  function _coerceString(value) { return value == null ? null : globalThis.String(value); }

  function _coerceType(value, type, typeName) {
    if (typeName === '*' || typeName == null || typeName === '') return value;
    if (type === _avm2Int) return globalThis.Number(value) | 0;
    if (type === _avm2Uint) return globalThis.Number(value) >>> 0;
    if (type === globalThis.Number) return globalThis.Number(value);
    if (type === globalThis.String) return _coerceString(value);
    if (type === globalThis.Boolean) return globalThis.Boolean(value);
    if (value == null) return null;
    var result = _asType(value, type);
    if (result !== null) return result;
    throw new TypeError('Cannot coerce ' + (value && value.constructor && value.constructor.name || typeof value) + ' to ' + typeName);
  }

  // Every compiled method closes over its defining movie's domain. The
  // embedded movie runtime supplies a child-local ApplicationDomain class.
  var _owningDomain = swflib?.builtins?.ApplicationDomain?.currentDomain;
  if (typeof _owningDomain?._getDomainMemoryView !== 'function') _owningDomain = null;
  var _standaloneMemoryView = _owningDomain ? null : new DataView(new ArrayBuffer(1024));

  function _setDomainMemory(memory) {
    if (_owningDomain) {
      _owningDomain.domainMemory = memory;
      return memory;
    }
    if (memory == null) {
      _standaloneMemoryView = new DataView(new ArrayBuffer(1024));
      return memory;
    }
    if (memory instanceof ArrayBuffer) {
      _standaloneMemoryView = new DataView(memory);
      return memory;
    }
    if (ArrayBuffer.isView(memory)) {
      _standaloneMemoryView = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
      return memory;
    }
    if (memory && typeof memory._getU8 === 'function') {
      var bytes = memory._getU8();
      if (ArrayBuffer.isView(bytes)) {
        _standaloneMemoryView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        return memory;
      }
    }
    if (memory && memory.buffer instanceof ArrayBuffer) {
      var offset = Number(memory.byteOffset) || 0;
      var length = memory.byteLength == null ? memory.buffer.byteLength - offset : Number(memory.byteLength);
      _standaloneMemoryView = new DataView(memory.buffer, offset, length);
      return memory;
    }
    throw new TypeError('ApplicationDomain.domainMemory must expose an ArrayBuffer');
  }
  try { globalThis.__swoof_setDomainMemory = _setDomainMemory; } catch (_) {}

  function _memAddress(index, width, view) {
    if (index < 0 || index + width > view.byteLength) {
      throw new RangeError('Domain memory access out of bounds');
    }
    return index;
  }

  function _memRead(op, addr) {
    var index = Number(addr) | 0;
    var view = _owningDomain ? _owningDomain._getDomainMemoryView() : _standaloneMemoryView;
    switch (op) {
      case 0x35: return view.getUint8(_memAddress(index, 1, view));
      case 0x36: return view.getUint16(_memAddress(index, 2, view), true);
      case 0x37: return view.getInt32(_memAddress(index, 4, view), true);
      case 0x38: return view.getFloat32(_memAddress(index, 4, view), true);
      case 0x39: return view.getFloat64(_memAddress(index, 8, view), true);
      default: throw new Error('Unknown AVM2 domain memory load opcode 0x' + Number(op).toString(16));
    }
  }

  function _memWrite(op, addr, val) {
    var value = Number(val);
    var index = Number(addr) | 0;
    var view = _owningDomain ? _owningDomain._getDomainMemoryView() : _standaloneMemoryView;
    switch (op) {
      case 0x3a: view.setInt8(_memAddress(index, 1, view), value); return;
      case 0x3b: view.setInt16(_memAddress(index, 2, view), value, true); return;
      case 0x3c: view.setInt32(_memAddress(index, 4, view), value, true); return;
      case 0x3d: view.setFloat32(_memAddress(index, 4, view), value, true); return;
      case 0x3e: view.setFloat64(_memAddress(index, 8, view), value, true); return;
      default: throw new Error('Unknown AVM2 domain memory store opcode 0x' + Number(op).toString(16));
    }
  }

  function _signExtend(value, bits) {
    var shift = 32 - bits;
    return (Number(value) << shift) >> shift;
  }

  return {
    _classes, _avm2ClassLexicalTraits, _avm2ScriptScopeObjects,
    _beginAvm2Super, _endAvm2Super, _applyAvm2Super, _createAvm2PreSuper, _initializeAvm2Instance,
    _bindAvm2Symbol, _registerAvm2Class, _registerAvm2Methods, _createAvm2NamespaceKeys, _avm2NamespaceConstant, _avm2Equals, _avm2RuntimeKeys, _avm2E4XProperty, _avm2GetLexicalXmlAttribute, _avm2NamedXmlProperty, _avm2Construct, _avm2ClassDefaultXmlNamespace, _avm2GetLateProperty, _avm2DeleteLateProperty, _avm2SetLateProperty, _avm2CallLateProperty, _avm2ConstructLateProperty,
    _createAvm2ScriptScope, _createAvm2ScriptScopes, _captureAvm2ClassScopes, _getAvm2OuterScopes, _registerAvm2ScriptMethod, _registerGlobalSlot, _getGlobalSlot, _setGlobalSlot,
    _queueAvm2ClassInitializer, _queueAvm2ScriptInitializer, _runAvm2Initializers,
    _registerAvm2Interfaces, _registerAvm2ProtectedTraits, _avm2SuperKey, _avm2Call, _avm2CallProperty,
    _avm2MarkMethod, _avm2BindMethod, _avm2GetProperty, _avm2GetMethod, _avm2SetProperty, _avm2DeleteProperty, _findProp,
    _applyType, _seedScriptTrait, _swoofPackage, _getlex, _getlexScoped, _getDefinition, _avm2NamespacedConstructor,
    _avm2MethodEntry, _callStatic, _callMethodById, _callSuperById, _createAvm2ExecutionBudget,
    _registerAvm2ActivationSlots, _createAvm2Activation, _getSlot, _setSlot,
    _avm2HasNext, _avm2NextName, _avm2NextValue, _avm2In,
    _requireAvm2Class, _avm2TypeOf, _asType, _isType, _convertObject, _coerceString, _coerceType,
    _setDomainMemory, _memRead, _memWrite, _signExtend
  };
}

const bindings = `
_classes, _avm2ClassLexicalTraits, _avm2ScriptScopeObjects,
_beginAvm2Super, _endAvm2Super, _applyAvm2Super, _createAvm2PreSuper, _initializeAvm2Instance,
_bindAvm2Symbol, _registerAvm2Class, _registerAvm2Methods, _createAvm2NamespaceKeys, _avm2NamespaceConstant, _avm2Equals, _avm2RuntimeKeys, _avm2E4XProperty, _avm2GetLexicalXmlAttribute, _avm2NamedXmlProperty, _avm2Construct, _avm2ClassDefaultXmlNamespace, _avm2GetLateProperty, _avm2DeleteLateProperty, _avm2SetLateProperty, _avm2CallLateProperty, _avm2ConstructLateProperty,
_createAvm2ScriptScope, _createAvm2ScriptScopes, _captureAvm2ClassScopes, _getAvm2OuterScopes, _registerAvm2ScriptMethod, _registerGlobalSlot, _getGlobalSlot, _setGlobalSlot,
_queueAvm2ClassInitializer, _queueAvm2ScriptInitializer, _runAvm2Initializers,
_registerAvm2Interfaces, _registerAvm2ProtectedTraits, _avm2SuperKey, _avm2Call, _avm2CallProperty,
_avm2MarkMethod, _avm2BindMethod, _avm2GetProperty, _avm2GetMethod, _avm2SetProperty, _avm2DeleteProperty, _findProp,
_applyType, _seedScriptTrait, _swoofPackage, _getlex, _getlexScoped, _getDefinition, _avm2NamespacedConstructor,
_avm2MethodEntry, _callStatic, _callMethodById, _callSuperById, _createAvm2ExecutionBudget,
_registerAvm2ActivationSlots, _createAvm2Activation, _getSlot, _setSlot,
_avm2HasNext, _avm2NextName, _avm2NextValue, _avm2In,
_requireAvm2Class, _avm2TypeOf, _asType, _isType, _convertObject, _coerceString, _coerceType,
_setDomainMemory, _memRead, _memWrite, _signExtend
`;

export const AVM2_RUNTIME_BOOTSTRAP = `// AVM2 helpers for this movie
var {${bindings}} = __swoof_swflib.createAvm2Runtime(globalThis, __swoof_swflib);`;

export const AVM2_RUNTIME_STUB = `// Standalone AVM2 helpers for this movie
var {${bindings}} = (${createAvm2Runtime.toString()})(globalThis,
  typeof __swoof_swflib === 'undefined' ? undefined : __swoof_swflib);`;
