let onCursorFlagChange = function () {};
export function setCursorFlagChange(fn) { onCursorFlagChange = fn; }

export function cursorFlag(field, fallback) {
  return {
    get: function () { return this[field] ?? fallback; },
    set: function (value) {
      this[field] = !!value;
      onCursorFlagChange(this);
    },
  };
}
