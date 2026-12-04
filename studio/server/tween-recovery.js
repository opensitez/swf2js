// Tween recovery for SWF import. A SWF stores the result of Flash's tweens: a placement on every
// frame. The import first records one hold keyframe per change; this pass merges runs of them
// into the Studio tween (linear or eased) that reproduces every frame of the run, so a motion
// tween imports as two keyframes and a tween span, as it was authored, instead of one keyframe
// per frame. A run is merged only when every frame matches the original within rounding error.
import { poseAt } from '../src/model.js';
import { COLOR_TRANSFORM_FIELDS } from '../src/color-transform.js';

const EASES = ['easeOut', 'easeIn', 'easeInOut'];
const EASE_ATTEMPTS = 3;
// Largest difference per field that still counts as the same frame: SWF positions are in twips
// (1/20 px) and scales are 16.16 fixed point, so decomposed values carry small rounding errors.
const TOLERANCE = { x: 0.05, y: 0.05, width: 0.05, height: 0.05, scaleX: 0.002, scaleY: 0.002, rotation: 0.1, skew: 0.1, opacity: 1 / 255 };
const NUMERIC = Object.keys(TOLERANCE);
const MULTIPLIER_TOLERANCE = 1 / 255;
const OFFSET_TOLERANCE = 0.5;
// Runs are checked frame by frame; this bounds the work on very long holds.
const MAX_RUN_FRAMES = 2400;

function sameColorTransform(a, b) {
  if (!a || !b) return !a && !b;
  return COLOR_TRANSFORM_FIELDS.every(field => Math.abs(a[field] - b[field]) <= (field.endsWith('Multiplier') ? MULTIPLIER_TOLERANCE : OFFSET_TOLERANCE));
}

function samePose(a, b) {
  for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (field === 'frame') continue;
    const tolerance = TOLERANCE[field];
    if (tolerance !== undefined) {
      if (!(Math.abs(a[field] - b[field]) <= tolerance)) return false;
    } else if (field === 'colorTransform') {
      if (!sameColorTransform(a[field], b[field])) return false;
    } else if (a[field] !== b[field] && JSON.stringify(a[field]) !== JSON.stringify(b[field])) {
      return false;
    }
  }
  return true;
}

/**
 * Merge an element's per-change hold keyframes into tweens. `keyframes` must be sorted, every
 * key a hold; blank keys stay as they are. Returns new keyframes.
 */
export function recoverTweens(element) {
  const keys = element.keyframes;
  if (keys.length < 3) return keys;
  const target = keys.map(key => poseAt({ ...element, keyframes: [key] }, key.frame));
  // The original pose at a frame: the last key at or before it (all keys hold).
  const original = (from, frame) => {
    let index = from;
    while (index + 1 < keys.length && keys[index + 1].frame <= frame) index++;
    return target[index];
  };
  const fits = (i, j, tween) => {
    const candidate = { ...element, keyframes: [{ ...keys[i], tween }, keys[j]] };
    for (let frame = keys[i].frame + 1; frame < keys[j].frame; frame++) {
      if (!samePose(poseAt(candidate, frame), original(i, frame))) return false;
    }
    return true;
  };

  // The last key of the run from i in which every numeric field keeps moving the same way (or
  // stays): an eased tween can only span such a run, and only fits over the whole of it.
  const monotoneEnd = i => {
    const direction = {};
    let j = i;
    while (j + 1 < keys.length && !keys[j + 1].blank && keys[j + 1].frame - keys[i].frame <= MAX_RUN_FRAMES) {
      let turns = false;
      for (const field of NUMERIC) {
        const delta = target[j + 1][field] - target[j][field];
        if (Math.abs(delta) <= TOLERANCE[field]) continue;
        const sign = Math.sign(delta);
        if (direction[field] && direction[field] !== sign) turns = true;
        direction[field] = sign;
      }
      if (turns) break;
      j++;
    }
    return j;
  };

  const result = [];
  let i = 0;
  while (i < keys.length - 1) {
    // Two adjacent changes are a one-frame step either way; they stay holds.
    let best = { j: i + 1, tween: 'hold' };
    if (!keys[i].blank && !keys[i + 1].blank) {
      // Linear: any part of a linear tween is linear, so extend key by key.
      for (let j = i + 2; j < keys.length; j++) {
        if (keys[j].blank || keys[j].frame - keys[i].frame > MAX_RUN_FRAMES || !fits(i, j, 'linear')) break;
        best = { j, tween: 'linear' };
      }
      // Eased: try the whole monotone run (and a few keys short of it, for a run that ends in
      // a separate step), longest first.
      const end = monotoneEnd(i);
      for (let j = end; j > Math.max(best.j, i + 1) && j > end - EASE_ATTEMPTS; j--) {
        const tween = EASES.find(name => fits(i, j, name));
        if (tween) { best = { j, tween }; break; }
      }
    }
    result.push({ ...keys[i], tween: best.tween });
    i = best.j;
  }
  result.push(keys.at(-1));
  return result;
}
