  /** flash.utils.Dictionary with identity-preserving access through the AVM2 runtime. */
  function Dictionary(weakKeys) {
    var strong = new Map();
    var weak = weakKeys ? new WeakMap() : null;
    // A numeric cursor is shared by hasnext, nextname and nextvalue. Deleted
    // positions are never reused while an enumeration might still hold them.
    var entries = new Map();
    var lastIndex = 0;
    var registry = weak && typeof WeakRef === 'function' && typeof FinalizationRegistry === 'function'
      ? new FinalizationRegistry(function (entry) {
        if (entries.get(entry.index) === entry) entries.delete(entry.index);
      }) : null;
    function table(key) {
      return weak && key !== null && (typeof key === 'object' || typeof key === 'function') ? weak : strong;
    }
    function entryKey(entry) { return entry.ref ? entry.ref.deref() : entry.key; }
    function nextIndex(index) {
      if (!entries.size) return 0;
      while (index < lastIndex) {
        var entry = entries.get(++index);
        if (entry && (!entry.ref || entry.ref.deref() !== undefined)) return index;
      }
      return 0;
    }
    var api = {
      get: function (k) { return table(k).get(k)?.value; },
      set: function (k, v) {
        var map = table(k);
        var previous = map.get(k);
        if (previous) previous.value = v;
        else {
          var entry = map === strong ? { key: k } : typeof WeakRef === 'function' ? { ref: new WeakRef(k) } : null;
          if (entry) {
            entry.index = ++lastIndex;
            entries.set(entry.index, entry);
            if (registry && entry.ref) registry.register(k, entry, entry);
          }
          // Values for weak keys must also stay behind the WeakMap barrier.
          map.set(k, { entry: entry, value: v });
        }
        return v;
      },
      delete: function (k) {
        var map = table(k);
        var record = map.get(k);
        if (record && record.entry) {
          if (registry && record.entry.ref) registry.unregister(record.entry);
          entries.delete(record.entry.index);
        }
        return map.delete(k);
      },
      clear: function () {
        if (registry) for (var entry of entries.values()) if (entry.ref) registry.unregister(entry);
        entries.clear();
        strong.clear();
        if (weak) weak = new WeakMap();
      },
      hasOwnProperty: function (k) { return table(k).has(k); },
    };
    Object.defineProperties(api, {
      weakKeys: { value: !!weakKeys, enumerable: true, configurable: true },
      __swoofDictionary: { value: true },
      _swoofNextIndex: { value: nextIndex },
      _swoofNextName: { value: function (index) { var entry = entries.get(index); return entry && entryKey(entry); } },
      _swoofNextValue: { value: function (index) {
        var entry = entries.get(index);
        if (!entry) return undefined;
        var key = entryKey(entry);
        return entry.ref && key === undefined ? undefined : api.get(key);
      } },
      _getEntries: { value: function () {
        var result = [];
        for (var index = nextIndex(0); index; index = nextIndex(index)) {
          var key = entryKey(entries.get(index));
          result.push([key, api.get(key)]);
        }
        return result;
      } },
    });
    try { Object.setPrototypeOf(api, Dictionary.prototype); } catch (_) {}
    return new Proxy(api, {
      get: function (t, p) {
        if (p in t) return t[p];
        return api.get(p);
      },
      set: function (t, p, v) {
        if (p in t && typeof t[p] === 'function') return true;
        api.set(p, v);
        return true;
      },
      has: function (t, p) { return p in t || api.hasOwnProperty(p); },
      deleteProperty: function (t, p) {
        var descriptor = Object.getOwnPropertyDescriptor(t, p);
        if (descriptor && !descriptor.configurable) return false;
        api.delete(p);
        return true;
      },
    });
  }

