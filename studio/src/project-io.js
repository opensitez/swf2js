import { copyCompactRecord, writeCompactGeometry, readCompactGeometry } from './imported-paths.js';
import { readPlacementFilters } from './placement-effects.js';
import { readTrigger } from './interaction-triggers.js';
import { readTransition } from './scene-transition.js';
import { readNumber, readInteger, stageRanges, numericPoseRange, MAX_TIMELINE_FRAMES } from './numeric-fields.js';
import { readColorTransform } from './color-transform.js';
import { imageFits, readAssets, readClips, readSoundInfo } from './media-assets.js';
import { normalizeEvents } from './frame-events.js';
import { validateMasks } from './masks.js';
import { appearanceKinds, hasVectorFill, readAppearance } from './vector-style.js';
import { validateSymbolReferences } from './symbols.js';
import { displayUnits, pruneGroups } from './groups.js';
import { readAvm2Records, readScriptEvents, readScripts, referencedScripts, validateScriptReferences } from './scripts.js';
import { controlDefinitions } from '../../swooflib/control-definitions.js';
import { readControl } from './authored-controls.js';
import { readComponent, readComponentSymbol } from './components.js';
import { POSE_NUMERIC_FIELDS, normalizeSceneLayers, orderedSceneLayers } from './model.js';

export const PROJECT_FORMAT = 'swoof-studio';
export const PROJECT_VERSION = 1;

export const ELEMENT_TYPES = new Set([
  'control',
  'bitmap',
  'symbol',
  'rectangle',
  'roundedRectangle',
  'circle',
  'ellipse',
  'triangle',
  'diamond',
  'pentagon',
  'hexagon',
  'star',
  'line',
  'curve',
  'path',
  'text',
]);

export const TWEEN_TYPES = new Set(['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold']);
export const TEXT_ALIGNS = new Set(['left', 'center', 'right']);
export const ACTION_TYPES = new Set(['gotoScene', 'gotoFrame', 'play', 'stop', 'toggleVisibility', 'editInput', 'script']);
const INPUT_OPERATIONS = new Set(['insert', 'clear', 'backspace', 'evaluate']);

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readBoolean(value, label) {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean`);
  return value;
}

function readHexColor(value, label, fallback) {
  const resolved = value === undefined ? fallback : value;
  if (typeof resolved !== 'string' || !HEX_COLOR_RE.test(resolved)) {
    throw new Error(`${label} must be a 6-digit hex color like #101820`);
  }
  return resolved.toLowerCase();
}

function readNonEmptyString(value, label, maxLength = 128) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value.trim().slice(0, maxLength);
}

function normalizeHandle(value, label) {
  if (value === undefined) return { x: 0, y: 0 };
  if (!isPlainObject(value)) throw new Error(`${label} must be an object`);
  return {
    x: readNumber(value.x, `${label}.x`, -100000, 100000, 0),
    y: readNumber(value.y, `${label}.y`, -100000, 100000, 0),
  };
}

// Extra closed contours of a compound path (holes and islands), filled with the main contour
// using the even-odd rule. Imported from SWF shapes and glyph outlines.
function normalizeSubpaths(raw, label) {
  if (!Array.isArray(raw) || raw.length > 4096) throw new Error(`${label}.subpaths must be an array of contours`);
  return raw.map((points, index) => normalizePathPoints(points, true, `${label}.subpaths[${index}]`));
}

function normalizePathPoints(points, closed, label) {
  if (!Array.isArray(points)) throw new Error(`${label}.points must be an array`);
  const minimum = closed ? 3 : 2;
  if (points.length < minimum) {
    throw new Error(`${label} needs at least ${minimum} path points`);
  }
  return points.map((point, index) => {
    if (!isPlainObject(point)) throw new Error(`${label}.points[${index}] must be an object`);
    return {
      x: readNumber(point.x, `${label}.points[${index}].x`, -100000, 100000),
      y: readNumber(point.y, `${label}.points[${index}].y`, -100000, 100000),
      handleIn: normalizeHandle(point.handleIn, `${label}.points[${index}].handleIn`),
      handleOut: normalizeHandle(point.handleOut, `${label}.points[${index}].handleOut`),
    };
  });
}

function normalizePoseFields(source, basePose, stage, label) {
  const pose = {};
  for (const field of POSE_NUMERIC_FIELDS) {
    pose[field] = readNumber(source[field], `${label}.${field}`, ...numericPoseRange(field, stage), basePose[field]);
  }
  return pose;
}

function normalizeButtonAction(raw, label) {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) throw new Error(`${label}.buttonAction must be an object`);
  if (typeof raw.type !== 'string' || !ACTION_TYPES.has(raw.type)) {
    throw new Error(`${label}.buttonAction.type "${raw.type}" is not supported`);
  }
  if (raw.type === 'script') {
    if (typeof raw.script !== 'string' || !raw.script.trim()) throw new Error(`${label}.buttonAction.script must be a script id`);
    return { ...readTrigger(raw), type: 'script', script: raw.script };
  }
  let target = null;
  if (raw.type === 'gotoScene' || raw.type === 'toggleVisibility' || raw.type === 'editInput') {
    target = typeof raw.target === 'string' && raw.target.trim() ? raw.target.trim() : '';
  } else if (raw.type === 'gotoFrame') {
    target = typeof raw.target === 'number' && Number.isInteger(raw.target) ? raw.target : null;
  }
  const action = { ...readTrigger(raw), type: raw.type, target };
  if (['gotoScene', 'gotoFrame'].includes(raw.type) && readBoolean(raw.play, `${label}.buttonAction.play`)) {
    action.play = true;
  }
  if (raw.type === 'editInput') {
    if (!INPUT_OPERATIONS.has(raw.operation)) throw new Error(`${label}.buttonAction.operation is invalid`);
    action.operation = raw.operation;
    if (raw.operation === 'insert') {
      if (typeof raw.value !== 'string') throw new Error(`${label}.buttonAction.value must be text`);
      action.value = raw.value;
    }
  }
  return action;
}

/**
 * Validate a button's target reference against its owning scene and project.
 */
export function validateButtonAction(action, scene, project) {
  if (!action) return { valid: true, message: '' };
  if (!ACTION_TYPES.has(action.type)) {
    return { valid: false, message: `Unsupported action "${action.type}"` };
  }
  if (action.type === 'script') {
    return project?.scripts?.some(script => script.id === action.script)
      ? { valid: true, message: '' } : { valid: false, message: 'Choose a script for this button' };
  }
  if (action.type === 'play' || action.type === 'stop') {
    return { valid: true, message: '' };
  }
  if (action.type === 'gotoScene') {
    if (!action.target) return { valid: false, message: 'Select a destination scene' };
    const exists = project?.scenes?.some(item => item.id === action.target);
    return exists
      ? { valid: true, message: '' }
      : { valid: false, message: `Scene "${action.target}" does not exist` };
  }
  if (action.type === 'gotoFrame') {
    const max = scene?.durationFrames ?? 1;
    if (!Number.isInteger(action.target) || action.target < 1 || action.target > max) {
      return { valid: false, message: `Target frame must be between 1 and ${max}` };
    }
    return { valid: true, message: '' };
  }
  if (action.type === 'editInput') {
    const exists = scene?.elements?.some(item => item.id === action.target && item.inputText);
    return exists ? { valid: true, message: '' } : { valid: false, message: 'Select an editable text field in this scene' };
  }
  if (action.type === 'toggleVisibility') {
    if (!action.target) return { valid: false, message: 'Select an element to toggle' };
    const exists = scene?.elements?.some(item => item.id === action.target);
    return exists
      ? { valid: true, message: '' }
      : { valid: false, message: `Element "${action.target}" is not in this scene` };
  }
  return { valid: true, message: '' };
}

function normalizeVectorStyle(raw, target, element, label) {
  if (raw.starPoints !== undefined || raw.starRadius !== undefined) {
    if (element.type !== 'star') throw new Error(`${label} requires a star`);
    if (raw.starPoints !== undefined) target.starPoints = readInteger(raw.starPoints, 'Star points', 3, 64);
    if (raw.starRadius !== undefined) target.starRadius = readNumber(raw.starRadius, 'Star inner radius', 1, 99);
  }
  if (raw.cornerRadius !== undefined) {
    if (element.type !== 'roundedRectangle') throw new Error(`${label} requires a rounded rectangle`);
    target.cornerRadius = readNumber(raw.cornerRadius, 'Corner radius', 0, 5000);
  }
  if (raw.erasures !== undefined) {
    if (['text', 'symbol', 'bitmap', 'control'].includes(element.type) || !Array.isArray(raw.erasures)) {
      throw new Error(`${label}.erasures requires vector contours`);
    }
    target.erasures = raw.erasures.map(ring => {
      if (!Array.isArray(ring) || ring.length < 3) throw new Error(`${label} needs a closed eraser contour`);
      return ring.map(p => ({ x: readNumber(p?.x, 'Cut x', -1e8, 1e8), y: readNumber(p?.y, 'Cut y', -1e8, 1e8) }));
    });
  }
  for (const property of Object.keys(appearanceKinds)) {
    if (raw[property] === undefined) continue;
    if (['text', 'symbol', 'bitmap', 'control'].includes(element.type) || (property === 'gradient' && !hasVectorFill(element))) {
      throw new Error(`${label}.${property} is unsupported on this element`);
    }
    target[property] = readAppearance(property, raw[property], `${label}.${property}`);
  }
}

function normalizeKeyframeStyleFields(raw, kfLabel, target) {
  if (raw.fill !== undefined) target.fill = readHexColor(raw.fill, `${kfLabel}.fill`);
  if (raw.stroke !== undefined) target.stroke = readHexColor(raw.stroke, `${kfLabel}.stroke`);
  if (raw.strokeWidth !== undefined) target.strokeWidth = readNumber(raw.strokeWidth, `${kfLabel}.strokeWidth`, ...numericPoseRange('strokeWidth'));
  if (raw.text !== undefined) target.text = String(raw.text);
  if (raw.fontFamily !== undefined) target.fontFamily = readNonEmptyString(raw.fontFamily, `${kfLabel}.fontFamily`);
  if (raw.fontSize !== undefined) target.fontSize = readNumber(raw.fontSize, `${kfLabel}.fontSize`, ...numericPoseRange('fontSize'));
  if (raw.textColor !== undefined) target.textColor = readHexColor(raw.textColor, `${kfLabel}.textColor`);
  if (raw.textAlign !== undefined) {
    if (!TEXT_ALIGNS.has(raw.textAlign)) throw new Error(`${kfLabel}.textAlign "${raw.textAlign}" is not supported`);
    target.textAlign = raw.textAlign;
  }
  if (raw.bold !== undefined) {
    if (typeof raw.bold !== 'boolean') throw new Error(`${kfLabel}.bold must be a boolean`);
    target.bold = raw.bold;
  }
  if (raw.filters !== undefined) target.filters = readPlacementFilters(raw.filters, kfLabel);
  if (raw.blendMode !== undefined) target.blendMode = readInteger(raw.blendMode, kfLabel, 0, 14);
  if (raw.mirror !== undefined) target.mirror = readBoolean(raw.mirror, `${kfLabel}.mirror`);
  if (raw.colorTransform !== undefined) {
    const colorTransform = readColorTransform(raw.colorTransform, `${kfLabel}.colorTransform`);
    if (colorTransform) target.colorTransform = colorTransform;
  }
  return target;
}

function normalizeKeyframes(rawKeyframes, basePose, stage, durationFrames, label, element) {
  if (rawKeyframes === undefined) {
    return [{ frame: 1, ...basePose, tween: 'linear' }];
  }
  if (!Array.isArray(rawKeyframes)) {
    throw new Error(`${label}.keyframes must be an array`);
  }
  if (rawKeyframes.length === 0) {
    return [{ frame: 1, ...basePose, tween: 'linear' }];
  }
  const seenFrames = new Set();
  const keyframes = rawKeyframes.map((raw, index) => {
    const kfLabel = `${label}.keyframes[${index}]`;
    if (!isPlainObject(raw)) throw new Error(`${kfLabel} must be an object`);
    const frame = readInteger(raw.frame, `${kfLabel}.frame`, 1, durationFrames);
    if (seenFrames.has(frame)) {
      throw new Error(`${label} has duplicate keyframe at frame ${frame}`);
    }
    seenFrames.add(frame);
    const tween = raw.tween === undefined ? 'linear' : raw.tween;
    if (!TWEEN_TYPES.has(tween)) {
      throw new Error(`${kfLabel}.tween "${tween}" is not supported`);
    }
    const normalized = {
      frame,
      ...normalizePoseFields(raw, basePose, stage, kfLabel),
      tween,
    };
    if (raw.pointStream !== undefined || raw.contourStreams !== undefined) {
      if (element.type !== 'path') throw new Error(`${kfLabel} geometry requires a path element`);
      readCompactGeometry(raw, normalized, element.closed, kfLabel);
      element.compactGeometry = true;
    }
    if (raw.points !== undefined) {
      if (element.type !== 'path') throw new Error(`${kfLabel}.points requires a path element`);
      normalized.points = normalizePathPoints(raw.points, element.closed, kfLabel);
    }
    if (raw.subpaths !== undefined) {
      if (element.type !== 'path' || !element.closed) throw new Error(`${kfLabel}.subpaths requires a closed path`);
      normalized.subpaths = normalizeSubpaths(raw.subpaths, kfLabel);
    }
    if (readBoolean(raw.blank, `${kfLabel}.blank`)) normalized.blank = true;
    normalizeVectorStyle(raw, normalized, element, kfLabel);
    return normalizeKeyframeStyleFields(raw, kfLabel, normalized);
  });
  return keyframes.sort((a, b) => a.frame - b.frame);
}

function normalizeLayers(rawLayers, sceneLabel, usedLayerIds, allocateId) {
  if (rawLayers === undefined) {
    const id = allocateId('layer');
    usedLayerIds.add(id);
    return [{ id, name: 'Layer 1', visible: true, locked: false, order: 0 }];
  }
  if (!Array.isArray(rawLayers) || rawLayers.length === 0) {
    throw new Error(`${sceneLabel}.layers must be a non-empty array`);
  }
  return rawLayers.map((rawLayer, index) => {
    const label = `${sceneLabel}.layers[${index}]`;
    if (!isPlainObject(rawLayer)) throw new Error(`${label} must be an object`);
    let id;
    if (rawLayer.id === undefined) {
      id = allocateId('layer');
    } else {
      id = readNonEmptyString(rawLayer.id, `${label}.id`);
      if (usedLayerIds.has(id)) throw new Error(`Duplicate layer id "${id}"`);
    }
    usedLayerIds.add(id);
    const name = rawLayer.name === undefined
      ? `Layer ${index + 1}`
      : readNonEmptyString(rawLayer.name, `${label}.name`, 48);
    const visible = rawLayer.visible === undefined ? true : rawLayer.visible;
    if (typeof visible !== 'boolean') throw new Error(`${label}.visible must be a boolean`);
    const locked = rawLayer.locked === undefined ? false : rawLayer.locked;
    if (typeof locked !== 'boolean') throw new Error(`${label}.locked must be a boolean`);
    const order = readInteger(rawLayer.order, `${label}.order`, 0, 10000, index);
    return { id, name, visible, locked, order };
  });
}

// Text field settings kept from SWF import (variable bindings, HTML, editing flags).
function readTextField(raw, label) {
  if (!isPlainObject(raw)) throw new Error(`${label}.field must be an object`);
  const field = {};
  if (raw.variable !== undefined) field.variable = readNonEmptyString(raw.variable, `${label}.field.variable`, 256);
  if (raw.htmlText !== undefined) field.htmlText = String(raw.htmlText);
  if (raw.fontId !== undefined) {
    field.fontId = readInteger(raw.fontId, `${label}.field.fontId`, 1, 65535);
    if (raw.fontLibrary) field.fontLibrary = readNonEmptyString(raw.fontLibrary, `${label}.field.fontLibrary`);
    field.fontFamily = readNonEmptyString(raw.fontFamily, `${label}.field.fontFamily`, 80);
    field.useOutlines = readBoolean(raw.useOutlines, `${label}.field.useOutlines`);
  }
  for (const flag of ['html', 'multiline', 'wordWrap', 'editable', 'selectable', 'password', 'border']) {
    if (raw[flag] !== undefined) field[flag] = readBoolean(raw[flag], `${label}.field.${flag}`);
  }
  if (raw.maxLength !== undefined) field.maxLength = readInteger(raw.maxLength, `${label}.field.maxLength`, 0, 65535);
  return field;
}

function readFrameLabels(raw, durationFrames, label) {
  if (!Array.isArray(raw)) throw new Error(`${label}.labels must be an array`);
  return raw.map((item, index) => {
    if (!isPlainObject(item)) throw new Error(`${label}.labels[${index}] must be an object`);
    return { frame: readInteger(item.frame, `${label}.labels[${index}].frame`, 1, durationFrames),
      name: readNonEmptyString(item.name, `${label}.labels[${index}].name`, 256) };
  });
}

function normalizeElement(raw, index, stage, durationFrames, layerIds, defaultLayerId, usedIds, allocateId) {
  const label = `element[${index}]`;
  if (!isPlainObject(raw)) throw new Error(`${label} must be an object`);
  if (typeof raw.type !== 'string' || !ELEMENT_TYPES.has(raw.type)) {
    throw new Error(`${label}.type "${raw.type}" is not supported`);
  }

  let id;
  if (raw.id === undefined) {
    id = allocateId('element');
  } else {
    id = readNonEmptyString(raw.id, `${label}.id`);
    if (usedIds.has(id)) throw new Error(`Duplicate element id "${id}"`);
  }
  usedIds.add(id);

  const isText = raw.type === 'text';
  const name = raw.name === undefined ? `${raw.type} ${index + 1}` : readNonEmptyString(raw.name, `${label}.name`, 48);
  const control = raw.type === 'control' ? readControl(raw, label) : null;
  const defaultPose = {
    x: stage.width / 2,
    y: stage.height / 2,
    width: control ? controlDefinitions[control.control].width : isText ? 280 : 120,
    height: control ? controlDefinitions[control.control].height : isText ? 72 : 84,
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    skew: 0,
    opacity: 1,
  };
  const pose = normalizePoseFields(raw, defaultPose, stage, label);

  const textAlign = raw.textAlign === undefined ? 'center' : raw.textAlign;
  if (!TEXT_ALIGNS.has(textAlign)) {
    throw new Error(`${label}.textAlign "${textAlign}" is not supported`);
  }
  const bold = raw.bold === undefined ? false : raw.bold;
  if (typeof bold !== 'boolean') {
    throw new Error(`${label}.bold must be a boolean`);
  }

  let layerId = defaultLayerId;
  if (raw.layerId !== undefined) {
    layerId = readNonEmptyString(raw.layerId, `${label}.layerId`);
    if (!layerIds.has(layerId)) {
      throw new Error(`${label}.layerId "${layerId}" does not exist in scene`);
    }
  }

  const element = {
    id,
    name,
    type: raw.type,
    layerId,
    ...pose,
    fill: readHexColor(raw.fill, `${label}.fill`, isText ? '#f4f6fb' : '#56d4ad'),
    stroke: readHexColor(raw.stroke, `${label}.stroke`, isText ? '#f4f6fb' : '#e8f3ef'),
    strokeWidth: readNumber(raw.strokeWidth, `${label}.strokeWidth`, ...numericPoseRange('strokeWidth'), isText ? 0 : 2),
    text: raw.text === undefined ? (isText ? 'Type your text' : '') : String(raw.text),
    fontFamily: raw.fontFamily === undefined ? 'Arial' : readNonEmptyString(raw.fontFamily, `${label}.fontFamily`),
    fontSize: readNumber(raw.fontSize, `${label}.fontSize`, ...numericPoseRange('fontSize'), 32),
    textColor: readHexColor(raw.textColor, `${label}.textColor`, '#f4f6fb'),
    textAlign,
    bold,
    buttonAction: normalizeButtonAction(raw.buttonAction, label),
    keyframes: [],
  };
  if (control) Object.assign(element, control);
  if (raw.depth !== undefined) element.depth = readInteger(raw.depth, `${label}.depth`, -16384, 1048575);
  if (raw.clipDepth !== undefined) element.clipDepth = readInteger(raw.clipDepth, `${label}.clipDepth`, -16384, 1048575);
  if (raw.field !== undefined) {
    if (raw.type !== 'text') throw new Error(`${label}.field requires a text element`);
    element.field = readTextField(raw.field, label);
  }
  if (raw.component !== undefined) {
    if (raw.type !== 'symbol') throw new Error(`${label}.component requires a movie clip`);
    element.component = readComponent(raw.component, label);
  }
  if (raw.scriptEvents !== undefined) {
    if (raw.type !== 'symbol') throw new Error(`${label}.scriptEvents requires a movie clip`);
    const scriptEvents = readScriptEvents(raw.scriptEvents, 'clip', label);
    if (scriptEvents) element.scriptEvents = scriptEvents;
  }

  for (const key of ['bitmapFill', 'bitmapStroke']) {
    if (raw[key] === undefined) continue;
    if (raw.type !== 'path' || (key === 'bitmapFill' && !raw.closed) || !isPlainObject(raw[key])) {
      throw new Error(`${label} has an invalid ${key} path`);
    }
    const { matrix, repeat, smoothed } = raw[key];
    if (!matrix || !['a', 'b', 'c', 'd', 'tx', 'ty'].every(key => Number.isFinite(matrix[key]))) {
      throw new Error(`${label}.${key} requires a finite placement matrix`);
    }
    element[key] = { matrix: { ...matrix }, repeat: readBoolean(repeat, label), smoothed: readBoolean(smoothed, label) };
    if (key === 'bitmapFill') element.assetId = readNonEmptyString(raw.assetId, `${label}.assetId`);
    else element[key].assetId = readNonEmptyString(raw[key].assetId, `${label}.bitmapStroke.assetId`);
  }
  if (raw.type === 'bitmap') {
    element.assetId = readNonEmptyString(raw.assetId, `${label}.assetId`);
    if (raw.smoothed !== undefined) element.smoothed = readBoolean(raw.smoothed, label);
    element.fit = raw.fit ?? 'contain';
    for (const field of ['cropX', 'cropY']) {
      if (raw[field] !== undefined) element[field] = readNumber(raw[field], `${label}.${field}`, 0, 100);
    }
    if (!imageFits.includes(element.fit)) throw new Error('Choose a supported image fit');
    if (raw.crop !== undefined) {
      if (!isPlainObject(raw.crop)) throw new Error(`${label}.crop must be a rectangle`);
      element.crop = {
        x: readNumber(raw.crop.x, `${label}.crop.x`, 0, 100000),
        y: readNumber(raw.crop.y, `${label}.crop.y`, 0, 100000),
        width: readNumber(raw.crop.width, `${label}.crop.width`, 0.001, 100000),
        height: readNumber(raw.crop.height, `${label}.crop.height`, 0.001, 100000),
      };
    }
  }
  if (raw.type === 'symbol') {
    element.symbolId = readNonEmptyString(raw.symbolId, `${label}.symbolId`);
    if (raw.symbolMode !== undefined) {
      if (!['loop', 'once', 'single'].includes(raw.symbolMode)) throw new Error(`${label}.symbolMode is invalid`);
      element.symbolMode = raw.symbolMode;
    }
    if (raw.firstFrame !== undefined) element.firstFrame = readInteger(raw.firstFrame, `${label}.firstFrame`, 1, MAX_TIMELINE_FRAMES);
  }
  if (raw.maskId !== undefined) element.maskId = readNonEmptyString(raw.maskId, `${label}.maskId`);
  if (raw.groupId !== undefined) element.groupId = readNonEmptyString(raw.groupId, `${label}.groupId`);
  const inputText = readBoolean(raw.inputText, `${label}.inputText`);
  if (element.field?.editable ?? inputText) {
    if (!isText || element.buttonAction) throw new Error(`${label}.inputText requires a text field without a button action`);
    element.inputText = true;
  }
  if (raw.type === 'path') {
    const closed = raw.closed === undefined ? false : raw.closed;
    if (typeof closed !== 'boolean') throw new Error(`${label}.closed must be a boolean`);
    element.closed = closed;
    if (raw.pointStream !== undefined || raw.contourStreams !== undefined) element.compactGeometry = true;
    readCompactGeometry(raw, element, closed, label);
    if (raw.pointStream === undefined) element.points = normalizePathPoints(raw.points, closed, label);
    if (raw.subpaths !== undefined) {
      if (!closed) throw new Error(`${label}.subpaths requires a closed path`);
      element.subpaths = normalizeSubpaths(raw.subpaths, label);
    }
  }

  normalizeVectorStyle(raw, element, element, label);
  element.keyframes = normalizeKeyframes(raw.keyframes, pose, stage, durationFrames, label, element);
  return element;
}

export function serializeTimeline(scene, { expandPaths = false } = {}) {
  const layers = orderedSceneLayers(scene);
  const fallbackLayerId = layers[0]?.id;
  return {
    id: scene.id,
    name: scene.name,
    durationFrames: scene.durationFrames,
    startFrame: scene.startFrame ?? 1,
    loop: scene.loop ?? false,
    transition: scene.transition,
    audioClips: scene.audioClips?.length ? scene.audioClips : undefined,
    events: scene.events?.length ? scene.events : undefined,
    scriptEvents: scene.scriptEvents?.length ? structuredClone(scene.scriptEvents) : undefined,
    initScript: scene.initScript,
    initAt: scene.initAt,
    avm2: scene.avm2?.length ? scene.avm2 : undefined,
    labels: scene.labels?.length ? scene.labels.map(item => ({ ...item })) : undefined,
    nativeMorph: scene.nativeMorph,
    compoundShape: scene.compoundShape || undefined,
    origin: scene.origin ? { ...scene.origin } : undefined,
    button: scene.button || undefined,
    scalingGrid: scene.scalingGrid,
    trackAsMenu: scene.trackAsMenu,
    buttonSounds: scene.buttonSounds,
    linkage: scene.linkage,
    component: scene.component ? { ...scene.component } : undefined,
    layers: layers.length > 0
      ? layers.map(layer => ({
          id: layer.id,
          name: layer.name,
          visible: layer.visible !== false,
          locked: Boolean(layer.locked),
          order: layer.order,
        }))
      : undefined,
    elements: scene.elements.map(element => {
      const copy = {
        id: element.id,
        name: element.name,
        type: element.type,
        layerId: element.layerId ?? fallbackLayerId,
        x: element.x,
        y: element.y,
        width: element.width,
        height: element.height,
        scaleX: element.scaleX,
        scaleY: element.scaleY,
        rotation: element.rotation,
        skew: element.skew,
        opacity: element.opacity,
        fill: element.fill,
        stroke: element.stroke,
        strokeWidth: element.strokeWidth,
        text: element.text,
        fontFamily: element.fontFamily,
        fontSize: element.fontSize,
        textColor: element.textColor,
        textAlign: element.textAlign,
        bold: element.bold,
        keyframes: element.keyframes.map(keyframe => {
          if (!element.compactGeometry || expandPaths) return { ...keyframe };
          return copyCompactRecord(keyframe);
        }),
      };
      for (const property of [...Object.keys(appearanceKinds), 'starPoints', 'starRadius', 'cornerRadius', 'erasures']) {
        if (element[property] !== undefined) copy[property] = structuredClone(element[property]);
      }
      if (element.bitmapStroke) copy.bitmapStroke = structuredClone(element.bitmapStroke);
      if (element.bitmapFill) Object.assign(copy, { assetId: element.assetId, bitmapFill: structuredClone(element.bitmapFill) });
      if (element.type === 'bitmap') {
        if (element.smoothed !== undefined) copy.smoothed = element.smoothed;
        Object.assign(copy, { assetId: element.assetId, fit: element.fit, cropX: element.cropX, cropY: element.cropY });
        if (element.crop) copy.crop = { ...element.crop };
      }
      if (element.type === 'symbol') {
        copy.symbolId = element.symbolId;
        if (element.symbolMode) copy.symbolMode = element.symbolMode;
        if (element.firstFrame !== undefined) copy.firstFrame = element.firstFrame;
      }
      if (element.maskId) copy.maskId = element.maskId;
      if (element.groupId) copy.groupId = element.groupId;
      if (element.inputText) copy.inputText = true;
      if (element.buttonAction) {
        copy.buttonAction = { ...element.buttonAction };
      }
      if (element.scriptEvents?.length) copy.scriptEvents = structuredClone(element.scriptEvents);
      if (element.type === 'control') {
        copy.control = element.control;
        copy.parameters = structuredClone(element.parameters);
        if (element.variable) copy.variable = element.variable;
      }
      if (element.component) copy.component = structuredClone(element.component);
      if (element.depth !== undefined) copy.depth = element.depth;
      if (element.clipDepth !== undefined) copy.clipDepth = element.clipDepth;
      if (element.field) copy.field = { ...element.field };
      if (element.type === 'path') {
        copy.closed = Boolean(element.closed);
        if (element.compactGeometry && !expandPaths) {
          return writeCompactGeometry(element, copy);
        }
        copy.points = element.points.map(point => ({
          x: point.x,
          y: point.y,
          handleIn: { x: point.handleIn.x, y: point.handleIn.y },
          handleOut: { x: point.handleOut.x, y: point.handleOut.y },
        }));
        if (element.subpaths?.length) copy.subpaths = structuredClone(element.subpaths);
      }
      return copy;
    }),
  };
}

/**
 * Collect the current editor project in the portable Studio document format.
 */
export function projectDocument(project) {
  const payload = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    stage: {
      width: project.stage.width,
      height: project.stage.height,
      frameRate: project.stage.frameRate,
      background: project.stage.background,
    },
    scenes: project.scenes.map(scene => serializeTimeline(scene)),
  };
  if (project.assets?.length) payload.assets = project.assets;
  if (project.symbols?.length) {
    payload.symbols = project.symbols.map(symbol => ({
      ...serializeTimeline(symbol), width: symbol.width, height: symbol.height,
    }));
  }
  // Scripts nothing refers to any more (their object or frame was deleted) are not saved.
  const used = referencedScripts(project);
  const scripts = (project.scripts ?? []).filter(script => used.has(script.id));
  if (scripts.length) payload.scripts = scripts;
  return payload;
}

export function serializeProject(project, indent = 2) {
  return JSON.stringify(projectDocument(project), null, indent);
}

/**
 * Parse and validate an animation JSON string into a normalized project object.
 */
export function parseProjectJson(jsonText) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    throw new Error('Paste animation JSON before importing');
  }
  let raw;
  try {
    raw = JSON.parse(jsonText);
  } catch (error) {
    throw new Error(`Invalid JSON: ${error.message}`);
  }
  if (!isPlainObject(raw)) {
    throw new Error('Animation JSON must be an object');
  }
  if (raw.format !== undefined && raw.format !== PROJECT_FORMAT) {
    throw new Error(`Unsupported project format "${raw.format}"`);
  }
  if (raw.version !== undefined && raw.version !== PROJECT_VERSION) {
    throw new Error(`Unsupported project version "${raw.version}"`);
  }
  if (!isPlainObject(raw.stage)) {
    throw new Error('Missing stage configuration');
  }
  if (!Array.isArray(raw.scenes) || raw.scenes.length === 0) {
    throw new Error('Project must include at least one scene');
  }

  const stage = {
    width: readInteger(raw.stage.width, 'stage.width', ...stageRanges.width),
    height: readInteger(raw.stage.height, 'stage.height', ...stageRanges.height),
    frameRate: readNumber(raw.stage.frameRate, 'stage.frameRate', ...stageRanges.frameRate),
    background: readHexColor(raw.stage.background, 'stage.background', '#101820'),
  };

  let syntheticCounter = 0;
  const usedSceneIds = new Set();
  const usedLayerIds = new Set();
  const usedElementIds = new Set();
  const explicitIds = new Set();
  const rawSymbols = raw.symbols === undefined ? [] : raw.symbols;
  if (!Array.isArray(rawSymbols)) throw new Error('symbols must be an array');
  for (const scene of [...raw.scenes, ...rawSymbols]) {
    for (const group of [[scene], scene?.layers, scene?.elements]) {
      if (!Array.isArray(group)) continue;
      for (const item of group) {
        if (typeof item?.id === 'string') explicitIds.add(item.id.trim());
      }
    }
  }
  const allocateId = prefix => {
    let id;
    do {
      id = `${prefix}-imported-${++syntheticCounter}`;
    } while (explicitIds.has(id));
    return id;
  };

  const assets = readAssets(raw.assets === undefined ? [] : raw.assets);
  const scripts = readScripts(raw.scripts);

  function normalizeTimeline(rawScene, index, isSymbol) {
    const label = `${isSymbol ? 'symbols' : 'scenes'}[${index}]`;
    if (!isPlainObject(rawScene)) throw new Error(`${label} must be an object`);
    let id;
    if (rawScene.id === undefined) {
      id = allocateId(isSymbol ? 'symbol' : 'scene');
    } else {
      id = readNonEmptyString(rawScene.id, `${label}.id`);
      if (usedSceneIds.has(id)) throw new Error(`Duplicate ${isSymbol ? 'symbol or scene' : 'scene'} id "${id}"`);
    }
    usedSceneIds.add(id);

    const name = rawScene.name === undefined
      ? `${isSymbol ? 'Symbol' : 'Scene'} ${index + 1}`
      : readNonEmptyString(rawScene.name, `${label}.name`, 48);
    const durationFrames = readInteger(rawScene.durationFrames, `${label}.durationFrames`, 1, MAX_TIMELINE_FRAMES, 120);
    const startFrame = readInteger(rawScene.startFrame, `${label}.startFrame`, 1, durationFrames, 1);
    const loop = readBoolean(rawScene.loop, `${label}.loop`);
    const layers = normalizeLayers(rawScene.layers, label, usedLayerIds, allocateId);
    const ordered = [...layers].sort((a, b) => a.order - b.order);
    const layerIds = new Set(ordered.map(layer => layer.id));
    const defaultLayerId = ordered[0].id;
    if (!Array.isArray(rawScene.elements)) {
      throw new Error(`${label}.elements must be an array`);
    }
    const dimensions = isSymbol ? {
      width: readInteger(rawScene.width, `${label}.width`, ...stageRanges.width, 320),
      height: readInteger(rawScene.height, `${label}.height`, ...stageRanges.height, 200),
    } : stage;
    const elements = rawScene.elements.map((rawElement, elementIndex) =>
      normalizeElement(rawElement, elementIndex, dimensions, durationFrames, layerIds, defaultLayerId, usedElementIds, allocateId),
    );
    const scene = { id, name, durationFrames, startFrame, loop, layers, elements };
    for (const item of elements) {
      if (item.bitmapStroke && !assets.some(asset => asset.kind === 'image' && asset.id === item.bitmapStroke.assetId)) {
        throw new Error(`Missing stroke image for ${item.name}`);
      }
      if ((item.type === 'bitmap' || item.bitmapFill) && !assets.some(asset => asset.kind === 'image' && asset.id === item.assetId)) {
        throw new Error(`Missing image for ${item.name}`);
      }
    }
    if (rawScene.transition !== undefined) {
      if (isSymbol) throw new Error('Only movie scenes can have an entry transition');
      scene.transition = readTransition(rawScene.transition);
    }
    if (rawScene.audioClips !== undefined) {
      const clips = readClips(rawScene.audioClips, scene, assets);
      if (clips.length) scene.audioClips = clips;
    }
    if (rawScene.events !== undefined) scene.events = rawScene.events;
    if (rawScene.avm2 !== undefined) scene.avm2 = readAvm2Records(rawScene.avm2, durationFrames, label);
    if (rawScene.labels !== undefined) {
      const labels = readFrameLabels(rawScene.labels, durationFrames, label);
      if (labels.length) scene.labels = labels;
    }
    if (isSymbol) Object.assign(scene, dimensions);
    if (isSymbol && rawScene.compoundShape !== undefined) scene.compoundShape = readBoolean(rawScene.compoundShape, `${label}.compoundShape`);
    if (isSymbol && rawScene.nativeMorph !== undefined) {
      const m = rawScene.nativeMorph;
      if (!m || typeof m.source !== 'string' || !m.source || ![1, 2].includes(m.version) ||
          !Number.isInteger(m.ratio) || m.ratio < 0 || m.ratio > 65535 || !/^[a-f0-9]{64}$/.test(m.fingerprint) ||
          !Array.isArray(m.bitmaps) || m.bitmaps.some(item => !Number.isInteger(item?.id) || typeof item.asset !== 'string'))
        throw new Error('Invalid Flash morph artwork');
      scene.nativeMorph = { source: m.source, version: m.version, ratio: m.ratio, fingerprint: m.fingerprint,
        bitmaps: m.bitmaps.map(({ id, asset }) => ({ id, asset })) };
    }
    if (isSymbol && rawScene.origin !== undefined) {
      if (!isPlainObject(rawScene.origin)) throw new Error(`${label}.origin must be a point`);
      scene.origin = { x: readNumber(rawScene.origin.x, `${label}.origin.x`, -1e6, 1e6, 0), y: readNumber(rawScene.origin.y, `${label}.origin.y`, -1e6, 1e6, 0) };
    }
    if (isSymbol && rawScene.button !== undefined) scene.button = readBoolean(rawScene.button, `${label}.button`);
    if (rawScene.scalingGrid !== undefined) {
      if (!isSymbol || !isPlainObject(rawScene.scalingGrid)) throw new Error(`${label}.scalingGrid requires a symbol rectangle`);
      const grid = rawScene.scalingGrid;
      const limit = (2 ** 30 - 1) / 20; // SWF RECT holds up to 31 signed bits in twips.
      scene.scalingGrid = {
        x: readNumber(grid.x, 'scalingGrid.x', -limit - .05, limit),
        y: readNumber(grid.y, 'scalingGrid.y', -limit - .05, limit),
        w: readNumber(grid.w, 'scalingGrid.w', .05, limit - grid.x),
        h: readNumber(grid.h, 'scalingGrid.h', .05, limit - grid.y),
      };
    }
    if (rawScene.trackAsMenu !== undefined) {
      if (!scene.button) throw new Error(`${label}.trackAsMenu requires a button symbol`);
      scene.trackAsMenu = readBoolean(rawScene.trackAsMenu, label);
    }
    if (rawScene.buttonSounds !== undefined) {
      if (!scene.button || !isPlainObject(rawScene.buttonSounds)) throw new Error('Button transition sounds require a button symbol');
      scene.buttonSounds = {};
      for (const [transition, cue] of Object.entries(rawScene.buttonSounds)) {
        if (!['overUpToIdle', 'idleToOverUp', 'overUpToOverDown', 'overDownToOverUp'].includes(transition) ||
          !assets.some(asset => asset.kind === 'audio' && asset.id === cue?.assetId)) throw new Error('Invalid button transition sound');
        scene.buttonSounds[transition] = { assetId: cue.assetId, soundInfo: readSoundInfo(cue.soundInfo) };
      }
    }
    // Linkage name scripts use to create the symbol (attachMovie).
    if (isSymbol && rawScene.linkage !== undefined) scene.linkage = readNonEmptyString(rawScene.linkage, `${label}.linkage`, 256);
    if (isSymbol && rawScene.component !== undefined) scene.component = readComponentSymbol(rawScene.component, label);
    if (rawScene.scriptEvents !== undefined || rawScene.initScript !== undefined) {
      if (!isSymbol) throw new Error(`${label}: only symbols can carry button or initialization scripts`);
      const scriptEvents = readScriptEvents(rawScene.scriptEvents, 'button', label);
      if (scriptEvents) scene.scriptEvents = scriptEvents;
      if (rawScene.initScript !== undefined) scene.initScript = readNonEmptyString(rawScene.initScript, `${label}.initScript`);
    }
    if (rawScene.initAt !== undefined) {
      const anchor = rawScene.initAt;
      if (!scene.initScript || !isSymbol || !isPlainObject(anchor)) throw new Error(`${label}.initAt requires a symbol initialization script`);
      const owner = scenes.find(item => item.id === anchor.scene);
      if (!owner) throw new Error(`${label}.initAt requires an existing scene`);
      scene.initAt = { scene: owner.id, frame: readInteger(anchor.frame, `${label}.initAt.frame`, 1, owner.durationFrames) };
    }
    // A display group belongs to one layer and occupies one stacking slot.
    const groupLayers = new Map();
    for (const element of elements) {
      if (!element.groupId) continue;
      const layer = groupLayers.get(element.groupId);
      if (layer && layer !== element.layerId) throw new Error(`${label}: group "${element.groupId}" crosses layers`);
      groupLayers.set(element.groupId, element.layerId);
    }
    if (groupLayers.size) {
      for (const layerId of new Set(groupLayers.values())) {
        const order = displayUnits(scene.elements.filter(item => item.layerId === layerId)).flat();
        let slot = 0;
        scene.elements = scene.elements.map(item => item.layerId === layerId ? order[slot++] : item);
      }
      pruneGroups(scene);
    }
    normalizeSceneLayers(scene);
    validateMasks(scene);
    return scene;
  }
  const scenes = raw.scenes.map((item, i) => normalizeTimeline(item, i, false));
  const project = { stage, scenes };
  if (assets.length) project.assets = assets;
  if (scripts.length) project.scripts = scripts;
  if (rawSymbols.length) project.symbols = rawSymbols.map((item, i) => normalizeTimeline(item, i, true));
  for (const timeline of [...scenes, ...(project.symbols ?? [])]) {
    if (timeline.events === undefined) continue;
    const events = normalizeEvents(timeline.events, timeline, project);
    if (events.length) timeline.events = events;
    else delete timeline.events;
  }
  validateSymbolReferences(project);
  validateScriptReferences(project);
  return project;
}

/**
 * Compute the highest numeric suffix across scene, layer, and element IDs so new IDs do not collide.
 */
export function nextIdSequenceForProject(project) {
  let maxId = 0;
  const check = id => {
    const match = typeof id === 'string' ? /-(\d+)$/.exec(id) : null;
    if (match) maxId = Math.max(maxId, Number(match[1]));
  };
  for (const scene of [...project.scenes, ...(project.symbols ?? [])]) {
    check(scene.id);
    for (const layer of scene.layers || []) {
      check(layer.id);
    }
    for (const element of scene.elements) {
      check(element.id);
      check(element.groupId);
    }
  }
  return maxId;
}
