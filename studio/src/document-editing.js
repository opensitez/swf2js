import { ensureKeyframe, isElementLocked } from './model.js';
import { appearanceKinds, shapePropertyValue } from './vector-style.js';
import { numericPoseRange, readInteger, readNumber, stageRanges } from './numeric-fields.js';
import { objectAction, removeEventTargets } from './frame-events.js';
import { pruneGroups } from './groups.js';
import { removeMissingMasks } from './masks.js';

export function setPoseAtFrame(element, frame, property, value) {
  for (const existing of element.keyframes) {
    if (existing[property] === undefined) {
      if (property === 'erasures') existing.erasures = element.erasures ?? [];
      else if (['starPoints', 'starRadius', 'cornerRadius'].includes(property)) {
        existing[property] = element[property] ?? shapePropertyValue(property, { ...element, ...existing });
      } else existing[property] = Object.hasOwn(appearanceKinds, property) ? element[property] ?? null : element[property];
    }
  }
  const keyframe = ensureKeyframe(element, frame);
  keyframe[property] = value;
  if (frame === 1 || element.keyframes.length <= 1) {
    element[property] = value;
  }
}

export function setNumericPoseAtFrame(element, frame, property, value, stage) {
  readNumber(value, property, ...numericPoseRange(property, stage));
  setPoseAtFrame(element, frame, property, value);
}

export function setStageNumber(project, timeline, property, value) {
  const read = property === 'frameRate' ? readNumber : readInteger;
  read(value, property, ...stageRanges[property]);
  const symbol = project.symbols?.includes(timeline);
  const target = symbol && property !== 'frameRate' ? timeline : project.stage;
  target[property] = value;
}

export function setStartFrame(scene, value) {
  scene.startFrame = readInteger(value, 'Start frame', 1, scene.durationFrames);
}

export function removeObjects(scene, ids) {
  const removed = new Set(ids);
  if (scene.elements.some(el => removed.has(el.id) && isElementLocked(scene, el))) {
    throw new Error('Unlock the layer before deleting these objects');
  }
  removeEventTargets(scene, removed, objectAction, true);
  scene.elements = scene.elements.filter(el => !removed.has(el.id));
  pruneGroups(scene);
  removeMissingMasks(scene);
}

export function removeProjectScene(project, id) {
  if (project.scenes.length <= 1) throw new Error('A movie must keep at least one scene');
  const index = project.scenes.findIndex(scene => scene.id === id);
  if (index < 0) throw new Error('Choose an existing scene');
  const removedIds = new Set([id]);
  for (const owner of [...project.scenes, ...(project.symbols ?? [])]) {
    removeEventTargets(owner, removedIds, type => type === 'gotoScene');
  }
  for (const symbol of project.symbols ?? []) {
    if (symbol.initAt?.scene === id) delete symbol.initAt;
  }
  const [removed] = project.scenes.splice(index, 1);
  // The original class dictionary belongs to the entire movie, including later scenes.
  for (const record of removed.avm2 ?? []) {
    if (record.library) (project.scenes[0].avm2 ??= []).unshift({ ...record, frame: 1 });
  }
  return { removed, next: project.scenes[Math.max(0, index - 1)] };
}
