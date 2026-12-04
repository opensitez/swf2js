import { hasVectorFill } from './vector-style.js';

export function canMask(element) {
  return !!element && (hasVectorFill(element) || element.type === 'symbol');
}

// Mask references are local to a timeline, independent of layer and paint order.
export function maskSources(timeline) {
  return new Set(timeline.elements.map(element => element.maskId).filter(Boolean));
}

/**
 * Mask slots (swooflib-integration.md): Flash swaps a mask by placing another object at its depth
 * with the same clip depth. Returns source id → the objects in its slot (the source included),
 * for imported sources that keep a `clipDepth`.
 */
export function maskSlots(timeline) {
  const slots = new Map();
  for (const id of maskSources(timeline)) {
    const source = timeline.elements.find(element => element.id === id);
    if (source?.clipDepth === undefined || source.depth === undefined) continue;
    slots.set(id, timeline.elements.filter(element => element.depth === source.depth && element.clipDepth === source.clipDepth));
  }
  return slots;
}

export function maskCandidates(timeline, target) {
  const children = new Map();
  for (const element of timeline.elements) {
    if (!element.maskId) continue;
    if (!children.has(element.maskId)) children.set(element.maskId, []);
    children.get(element.maskId).push(element.id);
  }
  const excluded = new Set();
  const pending = [target.id];
  while (pending.length) {
    const id = pending.pop();
    if (excluded.has(id)) continue;
    excluded.add(id);
    for (const child of children.get(id) ?? []) pending.push(child);
  }
  return timeline.elements.filter(item => canMask(item) && !excluded.has(item.id));
}

export function validateMasks(timeline) {
  const byId = new Map(timeline.elements.map(item => [item.id, item]));
  const checked = new Set();
  for (const target of timeline.elements) {
    const seen = new Set();
    let element = target;
    while (element.maskId && !checked.has(element.id)) {
      if (seen.has(element.id)) throw new Error(`Mask cycle in ${timeline.name} at ${element.name}`);
      seen.add(element.id);
      const source = byId.get(element.maskId);
      if (!canMask(source)) {
        throw new Error(`Mask for ${element.name} must reference a symbol or closed vector in the same timeline`);
      }
      element = source;
    }
    for (const id of seen) checked.add(id);
  }
}

export function removeMissingMasks(timeline) {
  const ids = new Set(timeline.elements.map(element => element.id));
  for (const element of timeline.elements) {
    if (element.maskId && !ids.has(element.maskId)) delete element.maskId;
  }
}
