/**
 * flash.utils.Dictionary — identity-keyed map with optional weak object keys.
 * Constructed as a class; instances are Proxies so `dict[key]` and AVM2
 * property ops share the same storage as `.get` / `.set`.
 */
export class Dictionary {
  constructor(weakKeys = false) {
    const strong = new Map();
    let weak = weakKeys ? new WeakMap() : null;
    // Numeric cursor shared by hasnext / nextname / nextvalue. Deleted
    // positions are never reused while an enumeration might still hold them.
    const entries = new Map();
    let lastIndex = 0;
    const registry = weak && typeof WeakRef === 'function' && typeof FinalizationRegistry === 'function'
      ? new FinalizationRegistry((entry) => {
        if (entries.get(entry.index) === entry) entries.delete(entry.index);
      })
      : null;

    const table = (key) =>
      weak && key !== null && (typeof key === 'object' || typeof key === 'function') ? weak : strong;

    const entryKey = (entry) => (entry.ref ? entry.ref.deref() : entry.key);

    const nextIndex = (index) => {
      if (!entries.size) return 0;
      while (index < lastIndex) {
        const entry = entries.get(++index);
        if (entry && (!entry.ref || entry.ref.deref() !== undefined)) return index;
      }
      return 0;
    };

    const api = {
      get(k) { return table(k).get(k)?.value; },
      set(k, v) {
        const map = table(k);
        const previous = map.get(k);
        if (previous) previous.value = v;
        else {
          const entry = map === strong
            ? { key: k }
            : typeof WeakRef === 'function' ? { ref: new WeakRef(k) } : null;
          if (entry) {
            entry.index = ++lastIndex;
            entries.set(entry.index, entry);
            if (registry && entry.ref) registry.register(k, entry, entry);
          }
          map.set(k, { entry, value: v });
        }
        return v;
      },
      delete(k) {
        const map = table(k);
        const record = map.get(k);
        if (record?.entry) {
          if (registry && record.entry.ref) registry.unregister(record.entry);
          entries.delete(record.entry.index);
        }
        return map.delete(k);
      },
      clear() {
        if (registry) for (const entry of entries.values()) if (entry.ref) registry.unregister(entry);
        entries.clear();
        strong.clear();
        if (weak) weak = new WeakMap();
      },
      hasOwnProperty(k) { return table(k).has(k); },
    };

    Object.defineProperties(api, {
      weakKeys: { value: !!weakKeys, enumerable: true, configurable: true },
      __swoofDictionary: { value: true },
      _swoofNextIndex: { value: nextIndex },
      _swoofNextName: {
        value(index) {
          const entry = entries.get(index);
          return entry && entryKey(entry);
        },
      },
      _swoofNextValue: {
        value(index) {
          const entry = entries.get(index);
          if (!entry) return undefined;
          const key = entryKey(entry);
          return entry.ref && key === undefined ? undefined : api.get(key);
        },
      },
      _getEntries: {
        value() {
          const result = [];
          for (let index = nextIndex(0); index; index = nextIndex(index)) {
            const key = entryKey(entries.get(index));
            result.push([key, api.get(key)]);
          }
          return result;
        },
      },
    });

    Object.setPrototypeOf(api, Dictionary.prototype);
    return new Proxy(api, {
      get(t, p) {
        if (p in t) return t[p];
        return api.get(p);
      },
      set(t, p, v) {
        if (p in t && typeof t[p] === 'function') return true;
        api.set(p, v);
        return true;
      },
      has(t, p) { return p in t || api.hasOwnProperty(p); },
      deleteProperty(t, p) {
        const descriptor = Object.getOwnPropertyDescriptor(t, p);
        if (descriptor && !descriptor.configurable) return false;
        api.delete(p);
        return true;
      },
    });
  }
}
