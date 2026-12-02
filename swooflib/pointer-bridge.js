/**
 * Display-list hooks implemented by the pointer module.
 * The display list calls these; input.js fills them in once pointer state exists.
 */
export const pointerBridge = {
  childRemoved() {},
  maskContains() { return true; },
};
