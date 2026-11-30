/**
 * Call a base constructor on an existing instance (`.call(this)` for
 * function bases). Class bases cannot use `.call`, so Reflect.construct
 * runs and own fields are copied onto `self`.
 */
export function applySuper(Base, self, args) {
  if (typeof Base !== 'function') return self;
  var prototype = Base.prototype;
  var writable = prototype && Object.getOwnPropertyDescriptor(Base, 'prototype');
  var argv = args || [];
  if (!writable || writable.writable) {
    Base.apply(self, argv);
    return self;
  }
  var created = Reflect.construct(Base, argv);
  if (!(self instanceof Base)) Object.setPrototypeOf(self, prototype);
  var keys = Reflect.ownKeys(created);
  for (var i = 0; i < keys.length; i++) {
    Object.defineProperty(self, keys[i], Object.getOwnPropertyDescriptor(created, keys[i]));
  }
  return self;
}
