import { objectAction, removeEventTargets } from './frame-events.js';
import { removeMissingMasks } from './masks.js';
import { appearanceKinds, hasVectorFill } from './vector-style.js';
import { groupMembers } from './groups.js';
import { lerpColorTransform } from './color-transform.js';

export const POSE_NUMERIC_FIELDS = [
  'x',
  'y',
  'width',
  'height',
  'scaleX',
  'scaleY',
  'rotation',
  'skew',
  'opacity',
];

export const STYLE_NUMERIC_FIELDS = ['strokeWidth', 'fontSize'];
export const STYLE_COLOR_FIELDS = ['fill', 'stroke', 'textColor'];
export const STYLE_DISCRETE_FIELDS = ['text', 'fontFamily', 'textAlign', 'bold'];
export const ALL_STYLE_FIELDS = [
  ...STYLE_COLOR_FIELDS,
  ...STYLE_NUMERIC_FIELDS,
  ...STYLE_DISCRETE_FIELDS,
];

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

export function applyEasing(type, progress) {
  if (type === 'easeIn') return progress * progress;
  if (type === 'easeOut') return 1 - (1 - progress) ** 2;
  if (type === 'easeInOut') {
    return progress < 0.5
      ? 2 * progress * progress
      : 1 - ((-2 * progress + 2) ** 2) / 2;
  }
  if (type === 'hold') return 0;
  return progress;
}

export function lerpHexColor(fromHex, toHex, t) {
  if (!HEX_COLOR_RE.test(fromHex || '') || !HEX_COLOR_RE.test(toHex || '')) {
    return t >= 1 ? toHex : fromHex;
  }
  if (t <= 0) return fromHex.toLowerCase();
  if (t >= 1) return toHex.toLowerCase();
  const a = Number.parseInt(fromHex.slice(1), 16);
  const b = Number.parseInt(toHex.slice(1), 16);
  const lerpChannel = (c1, c2) => Math.max(0, Math.min(255, Math.round(c1 + (c2 - c1) * t)));
  const r = lerpChannel((a >> 16) & 0xff, (b >> 16) & 0xff);
  const g = lerpChannel((a >> 8) & 0xff, (b >> 8) & 0xff);
  const bl = lerpChannel(a & 0xff, b & 0xff);
  return `#${((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1)}`;
}

function readKeyframeValue(keyframe, element, field) {
  return keyframe[field] !== undefined ? keyframe[field] : element[field];
}

function copyGeometrySettings(pose, key, element) {
  for (const field of ['starPoints', 'starRadius', 'cornerRadius', 'erasures']) {
    const value = readKeyframeValue(key, element, field);
    if (value !== undefined) pose[field] = value;
  }
}

function buildKeyframePose(keyframe, element) {
  const pose = { frame: keyframe.frame };
  copyGeometrySettings(pose, keyframe, element);
  if (keyframe.filters) pose.filters = keyframe.filters;
  if (keyframe.blendMode) pose.blendMode = keyframe.blendMode;
  if (element.type === 'path') {
    pose.points = keyframe.points ?? element.points;
    const subpaths = keyframe.subpaths ?? element.subpaths;
    if (subpaths) pose.subpaths = subpaths;
  }
  for (const field of POSE_NUMERIC_FIELDS) {
    pose[field] = readKeyframeValue(keyframe, element, field);
  }
  for (const field of ALL_STYLE_FIELDS) {
    pose[field] = readKeyframeValue(keyframe, element, field);
  }
  // `mirror` flips an object across its own horizontal axis before scale and rotation (SWF art
  // placed with a negative scale); with rotation 180° that is a left–right flip. Set only when true.
  if (readKeyframeValue(keyframe, element, 'mirror')) pose.mirror = true;
  const colorTransform = readKeyframeValue(keyframe, element, 'colorTransform');
  if (colorTransform) pose.colorTransform = colorTransform;
  for (const field of Object.keys(appearanceKinds)) {
    const value = readKeyframeValue(keyframe, element, field);
    if (value !== undefined) pose[field] = value;
  }
  return pose;
}

function supportedStyleSet(element) {
  if (element.type === 'text') {
    return new Set(['text', 'fontFamily', 'fontSize', 'textColor', 'textAlign', 'bold']);
  }
  const labelFields = ['fontSize', 'textColor'];
  return hasVectorFill(element) || element.type === 'symbol'
    ? new Set(['fill', 'stroke', 'strokeWidth', ...labelFields])
    : new Set(['stroke', 'strokeWidth', ...labelFields]);
}

// Project loading and timeline editing keep exposure keys in frame order.
function keyIndexAt(keys, frame) {
  let low = 0, high = keys.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (keys[mid].frame <= frame) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low - 1);
}

/**
 * Evaluate an element's transform and appearance properties at a 1-based frame.
 */
export function poseAt(element, frame, keys = [...(element.keyframes || [])].sort((a, b) => a.frame - b.frame)) {
  if (keys.length === 0) {
    return buildKeyframePose({ frame }, element);
  }

  if (frame <= keys[0].frame) return buildKeyframePose(keys[0], element);
  if (frame >= keys[keys.length - 1].frame) return buildKeyframePose(keys[keys.length - 1], element);

  const index = keyIndexAt(keys, frame);
  const from = keys[index];
  const to = keys[index + 1];
  if (frame === from.frame || from.blank || to.blank) return buildKeyframePose(from, element);
  const supported = supportedStyleSet(element);

  const span = to.frame - from.frame;
  const rawT = span > 0 ? (frame - from.frame) / span : 1;
  const tween = from.tween || 'linear';
  const t = applyEasing(tween, rawT);
  const discreteStep = tween === 'hold' ? 0 : rawT;

  const pose = { frame };
  copyGeometrySettings(pose, from, element);
  if (from.filters) pose.filters = from.filters;
  if (from.blendMode) pose.blendMode = from.blendMode;
  if (element.type === 'path') {
    pose.points = from.points ?? element.points;
    const subpaths = from.subpaths ?? element.subpaths;
    if (subpaths) pose.subpaths = subpaths;
  }
  for (const field of POSE_NUMERIC_FIELDS) {
    const a = readKeyframeValue(from, element, field);
    const b = readKeyframeValue(to, element, field);
    pose[field] = a + (b - a) * t;
  }

  for (const field of STYLE_COLOR_FIELDS) {
    const a = readKeyframeValue(from, element, field);
    const b = readKeyframeValue(to, element, field);
    const bothSupported = supported.has(field) && from[field] !== undefined && to[field] !== undefined;
    pose[field] = bothSupported ? lerpHexColor(a, b, t) : (discreteStep >= 1 ? b : a);
  }

  for (const field of STYLE_NUMERIC_FIELDS) {
    const a = readKeyframeValue(from, element, field);
    const b = readKeyframeValue(to, element, field);
    const bothSupported = supported.has(field) && typeof from[field] === 'number' && typeof to[field] === 'number';
    pose[field] = bothSupported ? a + (b - a) * t : (discreteStep >= 1 ? b : a);
  }

  for (const field of STYLE_DISCRETE_FIELDS) {
    const a = readKeyframeValue(from, element, field);
    const b = readKeyframeValue(to, element, field);
    pose[field] = discreteStep >= 1 ? b : a;
  }
  if (readKeyframeValue(discreteStep >= 1 ? to : from, element, 'mirror')) pose.mirror = true;
  const colorTransform = tween === 'hold'
    ? readKeyframeValue(from, element, 'colorTransform')
    : lerpColorTransform(readKeyframeValue(from, element, 'colorTransform'), readKeyframeValue(to, element, 'colorTransform'), t);
  if (colorTransform) pose.colorTransform = colorTransform;

  for (const field of Object.keys(appearanceKinds)) {
    const a = readKeyframeValue(from, element, field);
    const b = readKeyframeValue(to, element, field);
    if (a === undefined) continue;
    if (!a || a.type !== b?.type || t === 0) {
      pose[field] = a;
      continue;
    }
    const value = { type: a.type };
    for (const name of appearanceKinds[field][a.type].fields) {
      value[name] = typeof a[name] === 'number'
        ? a[name] + (b[name] - a[name]) * t
        : lerpHexColor(a[name], b[name], t);
    }
    if (a.stops) value.stops = a.stops;
    if (a.matrix) value.matrix = a.matrix;
    if (a.spreadMethod) value.spreadMethod = a.spreadMethod;
    if (a.interpolationMethod) value.interpolationMethod = a.interpolationMethod;
    pose[field] = value;
  }
  return pose;
}

/**
 * Ensure a keyframe exists at `frame`, capturing the current evaluated pose and style.
 */
export function ensureKeyframe(element, frame) {
  let keyframe = element.keyframes.find(item => item.frame === frame);
  if (!keyframe) {
    keyframe = { ...structuredClone(poseAt(element, frame)), frame, tween: 'linear' };
    element.keyframes.push(keyframe);
    element.keyframes.sort((a, b) => a.frame - b.frame);
  }
  return keyframe;
}

export function visibleAt(element, frame) {
  const keys = element.keyframes;
  const key = keys[keyIndexAt(keys, frame)];
  return !key?.blank;
}

export function matrixComponents(pose) {
  if (pose.matrix) return pose.matrix;
  const rotation = (pose.rotation * Math.PI) / 180;
  const skew = (pose.skew * Math.PI) / 180;
  const flip = pose.mirror ? -1 : 1;
  return {
    a: Math.cos(rotation) * pose.scaleX,
    b: Math.sin(rotation) * pose.scaleX,
    c: -Math.sin(rotation + skew) * pose.scaleY * flip,
    d: Math.cos(rotation + skew) * pose.scaleY * flip,
  };
}

export function selectionBounds(scene, members, frame) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const element of members) {
    if (!visibleAt(element, frame) || findElementLayer(scene, element)?.visible === false) continue;
    const pose = poseAt(element, frame);
    for (const x of [-pose.width / 2, pose.width / 2]) {
      for (const y of [-pose.height / 2, pose.height / 2]) {
        const point = pointToWorld({ x, y }, pose);
        left = Math.min(left, point.x);
        right = Math.max(right, point.x);
        top = Math.min(top, point.y);
        bottom = Math.max(bottom, point.y);
      }
    }
  }
  if (left === Infinity) return null;
  return { x:(left + right) / 2, y:(top + bottom) / 2, width:right-left, height:bottom-top,
    scaleX:1, scaleY:1, rotation:0, skew:0 };
}

export function pointToLocal(point, pose) {
  const { a, b, c, d } = matrixComponents(pose);
  const determinant = a * d - b * c;
  if (Math.abs(determinant) < 1e-8) return { x: 0, y: 0 };
  const x = point.x - pose.x;
  const y = point.y - pose.y;
  return {
    x: (d * x - c * y) / determinant,
    y: (-b * x + a * y) / determinant,
  };
}

export function pointToWorld(point, pose) {
  const { a, b, c, d } = matrixComponents(pose);
  return {
    x: pose.x + a * point.x + c * point.y,
    y: pose.y + b * point.x + d * point.y,
  };
}

/**
 * Return scene layers sorted bottom-to-top by stacking order.
 */
export function orderedSceneLayers(scene) {
  return [...(scene?.layers || [])].sort((a, b) => a.order - b.order);
}

/**
 * Normalize layer ordering and ensure every element belongs to a valid layer.
 */
export function normalizeSceneLayers(scene, makeLayerId) {
  if (!Array.isArray(scene.layers) || scene.layers.length === 0) {
    scene.layers = [{
      id: makeLayerId ? makeLayerId('layer') : 'layer-1',
      name: 'Layer 1',
      visible: true,
      locked: false,
      order: 0,
    }];
  }
  scene.layers = orderedSceneLayers(scene).map((layer, index) => ({
    ...layer,
    order: index,
    visible: layer.visible !== false,
    locked: Boolean(layer.locked),
  }));
  const validIds = new Set(scene.layers.map(layer => layer.id));
  const fallbackId = scene.layers[0].id;
  for (const element of scene.elements || []) {
    if (!validIds.has(element.layerId)) {
      element.layerId = fallbackId;
    }
  }
  return scene.layers;
}

/**
 * Return scene elements in stage draw order (bottom layer to top layer).
 */
export function orderedSceneElements(scene, { includeHidden = true, frame } = {}) {
  if (!scene) return [];
  const layers = orderedSceneLayers(scene);
  if (layers.length === 0) return (scene.elements || []).filter(element => frame == null || visibleAt(element, frame));

  const layerRank = new Map();
  const visibleMap = new Map();
  layers.forEach((layer, index) => {
    layerRank.set(layer.id, index);
    visibleMap.set(layer.id, layer.visible !== false);
  });

  return scene.elements
    .map((element, index) => ({ element, index }))
    .filter(({ element }) => (includeHidden || visibleMap.get(element.layerId) !== false) &&
      (frame == null || visibleAt(element, frame)))
    .sort((a, b) => {
      const rankDiff = (layerRank.get(a.element.layerId) ?? 0) - (layerRank.get(b.element.layerId) ?? 0);
      return rankDiff !== 0 ? rankDiff : a.index - b.index;
    })
    .map(({ element }) => element);
}

export function findElementLayer(scene, element) {
  if (!scene || !element) return null;
  return scene.layers?.find(layer => layer.id === element.layerId) ?? null;
}

export function isElementLocked(scene, element) {
  return Boolean(findElementLayer(scene, element)?.locked);
}

export function addLayerToScene(scene, id, name) {
  const resolvedName = typeof name === 'string' && name.trim()
    ? name.trim().slice(0, 48)
    : `Layer ${(scene.layers?.length ?? 0) + 1}`;
  const layer = {
    id,
    name: resolvedName,
    visible: true,
    locked: false,
    order: scene.layers.length,
  };
  scene.layers.push(layer);
  normalizeSceneLayers(scene);
  return layer;
}

export function renameSceneLayer(scene, layerId, name) {
  const trimmed = typeof name === 'string' ? name.trim().slice(0, 48) : '';
  if (!trimmed) throw new Error('Layer name cannot be empty');
  const layer = scene.layers.find(item => item.id === layerId);
  if (!layer) throw new Error(`Layer "${layerId}" does not exist`);
  layer.name = trimmed;
  return layer;
}

export function reorderSceneLayer(scene, layerId, direction) {
  const ordered = orderedSceneLayers(scene);
  const index = ordered.findIndex(layer => layer.id === layerId);
  if (index < 0) throw new Error(`Layer "${layerId}" does not exist`);
  const targetIndex = direction === 'up' ? index + 1 : index - 1;
  if (targetIndex < 0 || targetIndex >= ordered.length) return false;
  [ordered[index], ordered[targetIndex]] = [ordered[targetIndex], ordered[index]];
  ordered.forEach((layer, idx) => {
    layer.order = idx;
  });
  scene.layers = ordered;
  return true;
}

export function removeSceneLayer(scene, layerId, disposition = null) {
  if (!scene.layers || scene.layers.length <= 1) {
    throw new Error('A scene must keep at least one layer');
  }
  const exists = scene.layers.some(layer => layer.id === layerId);
  if (!exists) throw new Error(`Layer "${layerId}" does not exist`);

  const members = scene.elements.filter(element => element.layerId === layerId);
  if (members.length > 0) {
    if (disposition === 'delete') {
      removeEventTargets(scene, new Set(members.map(item => item.id)), objectAction, true);
      scene.elements = scene.elements.filter(element => element.layerId !== layerId);
      removeMissingMasks(scene);
    } else if (disposition && typeof disposition.moveToLayerId === 'string') {
      const targetId = disposition.moveToLayerId;
      if (targetId === layerId || !scene.layers.some(layer => layer.id === targetId)) {
        throw new Error('Choose a different destination layer for the remaining elements');
      }
      const moving = new Set(members);
      scene.elements = [...scene.elements.filter(item => !moving.has(item)), ...members];
      members.forEach(element => {
        element.layerId = targetId;
      });
    } else {
      throw new Error(`Layer has ${members.length} element${members.length === 1 ? '' : 's'}; specify a move or delete disposition`);
    }
  }

  scene.layers = scene.layers.filter(layer => layer.id !== layerId);
  normalizeSceneLayers(scene);
}

export function moveElementToLayer(scene, elementId, targetLayerId) {
  const element = scene?.elements.find(item => item.id === elementId);
  if (!element) throw new Error(`Element "${elementId}" does not exist`);
  const layer = scene.layers.find(item => item.id === targetLayerId);
  if (!layer) throw new Error(`Layer "${targetLayerId}" does not exist`);
  if (layer.locked || isElementLocked(scene, element)) throw new Error('Unlock the source and destination layers first');
  if (element.layerId !== targetLayerId) {
    const members = groupMembers(scene, element);
    for (const member of members) member.layerId = targetLayerId;
    const moving = new Set(members);
    scene.elements = [...scene.elements.filter(item => !moving.has(item)), ...members];
  }
  return element;
}
