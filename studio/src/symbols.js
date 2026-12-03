import { advancePlayhead } from './playback.js';

export function advanceSymbol(instance, definition, frame, steps) {
  if (instance.symbolMode === 'single') return frame;
  const startFrame = instance.firstFrame ?? definition.startFrame;
  const loop = instance.symbolMode ? instance.symbolMode === 'loop' : definition.loop;
  return advancePlayhead({ durationFrames: definition.durationFrames, startFrame, loop }, frame, steps).frame;
}

// The local clock starts on placement and restarts after a blank exposure.
// Ordinary transform keys keep the same clock.
export function symbolPlacementFrame(instance, frame) {
  let first = 1;
  let blank = false;
  for (const key of instance.keyframes) {
    if (key.frame > frame) break;
    if (blank && !key.blank) first = key.frame;
    blank = Boolean(key.blank);
  }
  return first;
}

export function symbolFrame(instance, definition, frame, first = symbolPlacementFrame(instance, frame)) {
  const startFrame = instance.firstFrame ?? definition.startFrame;
  return advanceSymbol(instance, definition, startFrame, frame - first);
}

export function referencesSymbol(definitions, definition, targetId, seen = new Set()) {
  if (definition.id === targetId) return true;
  if (seen.has(definition.id)) return false;
  seen.add(definition.id);
  return definition.elements.some(element => {
    if (element.type !== 'symbol') return false;
    const child = definitions.get(element.symbolId);
    return child && referencesSymbol(definitions, child, targetId, seen);
  });
}

export function validateSymbolReferences(project) {
  const definitions = new Map((project.symbols ?? []).map(item => [item.id, item]));
  const checked = new Set();
  const visiting = new Set();
  function visit(timeline) {
    if (checked.has(timeline)) return;
    if (visiting.has(timeline)) throw new Error('A symbol cannot contain itself, including through another symbol');
    visiting.add(timeline);
    for (const item of timeline.elements) {
      if (item.type !== 'symbol') continue;
      const child = definitions.get(item.symbolId);
      if (!child) throw new Error(`Unknown symbol "${item.symbolId}" for ${item.name}`);
      if (item.firstFrame > child.durationFrames) throw new Error(`${item.name} starts beyond the duration of ${child.name}`);
      visit(child);
    }
    visiting.delete(timeline);
    checked.add(timeline);
  }
  for (const timeline of [...definitions.values(), ...project.scenes]) visit(timeline);
}

export function scopedId(scope, id) {
  return scope.length || id.startsWith('[') ? JSON.stringify([...scope, id]) : id;
}
