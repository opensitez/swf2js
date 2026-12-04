import { MAX_TIMELINE_FRAMES } from './numeric-fields.js';
import { ensureKeyframe, isElementLocked, poseAt, visibleAt } from './model.js';

export function startTrack(element, frame) {
  const key = { ...structuredClone(poseAt(element, frame)), frame, tween: 'linear' };
  element.keyframes = frame === 1 ? [key] : [{ ...structuredClone(key), frame: 1, blank: true }, key];
}

export function editTrack(scene, element, frame, operation) {
  if (!element) throw new Error('Select an object track');
  if (isElementLocked(scene, element)) throw new Error('Unlock the layer to edit its track');
  const keys = element.keyframes;
  const index = keys.findIndex(key => key.frame === frame);
  if (operation === 'duplicate') {
    if (index < 0) throw new Error('Select a keyframe to duplicate');
    if (frame >= MAX_TIMELINE_FRAMES) throw new Error(`A scene can contain up to ${MAX_TIMELINE_FRAMES} frames`);
    if (keys.some(key => key.frame === frame + 1)) throw new Error('The next frame already has a keyframe');
    if (frame === scene.durationFrames) scene.durationFrames += 1;
    keys.splice(index + 1, 0, { ...structuredClone(keys[index]), frame: frame + 1 });
    return frame + 1;
  }
  if (operation === 'removeKey') {
    if (index < 0) throw new Error('Select a keyframe to remove');
    if (keys.length === 1) {
      keys[0] = { ...keys[0], frame: 1, blank: true };
      return frame;
    }
    const [removed] = keys.splice(index, 1);
    // Before its first authored appearance a track remains blank.
    if (index === 0 && !removed.blank && keys[0].frame > 1) keys.unshift({ ...structuredClone(keys[0]), frame: 1, blank: true });
  } else {
    const key = ensureKeyframe(element, frame);
    if (operation === 'blank') key.blank = true;
    else delete key.blank;
  }
  return frame;
}

export function keyLayer(scene, layer, frame, blank) {
  if (!layer || layer.locked) throw new Error('Choose an unlocked layer');
  for (const element of scene.elements) {
    if (element.layerId !== layer.id || !visibleAt(element, frame)) continue;
    editTrack(scene, element, frame, blank ? 'blank' : 'key');
  }
}

function instanceFrameReferences(project, timeline) {
  if (!project?.symbols?.includes(timeline)) return [];
  return [...project.scenes, ...project.symbols].flatMap(owner => owner.elements
    .filter(item => item.symbolId === timeline.id && item.firstFrame !== undefined)
    .map(item => ({ owner, item })));
}

export function resizeScene(scene, duration, project) {
  if (!Number.isInteger(duration) || duration < 1 || duration > MAX_TIMELINE_FRAMES) {
    throw new Error(`Scene duration must be between 1 and ${MAX_TIMELINE_FRAMES} frames`);
  }
  if (scene.audioClips?.some(clip => clip.end > duration)) throw new Error('Shorten the audio clips before reducing the timeline duration');
  for (const event of scene.events ?? []) {
    if (event.frame > duration || event.actions.some(action => action.type === 'gotoFrame' && action.target > duration)) {
      throw new Error('Move the frame event or its destination before shortening the timeline');
    }
  }
  for (const element of scene.elements) {
    const key = element.keyframes.find(key => key.frame > duration);
    if (key) throw new Error(`${element.name} has a keyframe at frame ${key.frame}. Remove it before shortening the scene.`);
    const action = element.buttonAction;
    if (action?.type === 'gotoFrame' && action.target <= scene.durationFrames && action.target > duration) {
      throw new Error(`${element.name} targets frame ${action.target}. Change its target before shortening the scene.`);
    }
  }
  for (const { item } of instanceFrameReferences(project, scene)) {
    if (item.firstFrame > duration) throw new Error(`${item.name} starts at frame ${item.firstFrame}. Change its first frame before shortening the symbol.`);
  }
  for (const symbol of project?.symbols ?? []) {
    if (symbol.initAt?.scene === scene.id) symbol.initAt.frame = Math.min(symbol.initAt.frame, duration);
  }
  scene.durationFrames = duration;
  for (const record of scene.avm2 ?? []) record.frame = Math.min(record.frame, duration);
  scene.startFrame = Math.min(scene.startFrame ?? 1, duration);
}

// Insert after the playhead or remove its current frame across the whole scene.
// Navigation targets follow the same content; a deleted destination uses its successor.
export function editSceneFrame(scene, frame, insert, project) {
  const duration = scene.durationFrames + (insert ? 1 : -1);
  if (duration < 1 || duration > MAX_TIMELINE_FRAMES) throw new Error(`Scenes must have between 1 and ${MAX_TIMELINE_FRAMES} frames`);
  const shift = position => {
    if (position > frame) return position + (insert ? 1 : -1);
    return Math.min(position, duration);
  };
  for (const element of scene.elements) {
    if (!isElementLocked(scene, element)) continue;
    const changesKeys = element.keyframes.some(key => insert ? key.frame > frame : key.frame >= frame);
    const action = element.buttonAction;
    if (changesKeys || (action?.type === 'gotoFrame' && shift(action.target) !== action.target)) {
      throw new Error('Unlock the affected layers before shifting scene frames');
    }
  }
  const references = instanceFrameReferences(project, scene);
  for (const { owner, item } of references) {
    if (isElementLocked(owner, item) && shift(item.firstFrame) !== item.firstFrame) {
      throw new Error(`Unlock the layer containing ${item.name} before shifting its first frame`);
    }
  }
  for (const { item } of references) item.firstFrame = shift(item.firstFrame);
  for (const symbol of project?.symbols ?? []) {
    if (symbol.initAt?.scene === scene.id) symbol.initAt.frame = shift(symbol.initAt.frame);
  }
  for (const element of scene.elements) {
    const keys = element.keyframes;
    if (!insert) {
      const index = keys.findIndex(key => key.frame === frame);
      if (index >= 0) {
        if (frame < scene.durationFrames && keys[index + 1]?.frame !== frame + 1) {
          const successor = { ...keys[index], ...structuredClone(poseAt(element, frame + 1)), frame: frame + 1 };
          keys.splice(index, 1, successor);
        } else {
          keys.splice(index, 1);
        }
        if (!keys.length || (index === 0 && keys[0].frame > frame + 1)) {
          keys.unshift({ ...structuredClone(poseAt(element, 1)), frame: 1, blank: true, tween: 'hold' });
        }
      }
    }
    for (const key of keys) key.frame = shift(key.frame);
    const action = element.buttonAction;
    if (action?.type === 'gotoFrame' && Number.isInteger(action.target)) action.target = shift(action.target);
  }
  scene.durationFrames = duration;
  for (const record of scene.avm2 ?? []) record.frame = shift(record.frame);
  if (scene.events) {
    scene.events = scene.events.filter(event => insert || event.frame !== frame);
    for (const event of scene.events) {
      if (event.frame !== undefined) event.frame = shift(event.frame);
      for (const action of event.actions) if (action.type === 'gotoFrame') action.target = shift(action.target);
    }
    if (!scene.events.length) delete scene.events;
  }
  if (scene.audioClips) {
    scene.audioClips = scene.audioClips.filter(clip => insert || clip.start !== frame || clip.end !== frame);
    for (const clip of scene.audioClips) {
      clip.start = shift(clip.start);
      clip.end = !insert && clip.end === frame ? frame - 1 : shift(clip.end);
    }
    if (!scene.audioClips.length) delete scene.audioClips;
  }
  scene.startFrame = shift(scene.startFrame ?? 1);
  return insert ? frame + 1 : Math.min(frame, duration);
}
