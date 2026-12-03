// Color transforms: per-channel multipliers and offsets, as Flash's ColorTransform (tints,
// brightness, recoloring). Opacity stays the separate `opacity` pose field. A keyframe without
// one shows the object's own colors.
export const COLOR_TRANSFORM_FIELDS = ['redMultiplier', 'greenMultiplier', 'blueMultiplier', 'redOffset', 'greenOffset', 'blueOffset'];
const IDENTITY = { redMultiplier: 1, greenMultiplier: 1, blueMultiplier: 1, redOffset: 0, greenOffset: 0, blueOffset: 0 };

function isMultiplier(name) {
  return name.endsWith('Multiplier');
}

/** Validate a color transform; returns null for one that changes nothing. */
export function readColorTransform(raw, label) {
  if (raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label} must be an object`);
  const result = {};
  for (const name of COLOR_TRANSFORM_FIELDS) {
    const value = raw[name] ?? IDENTITY[name];
    const [min, max] = isMultiplier(name) ? [-128, 128] : [-512, 512];
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${label}.${name} must be between ${min} and ${max}`);
    result[name] = value;
  }
  return isIdentityColorTransform(result) ? null : result;
}

export function isIdentityColorTransform(transform) {
  return !transform || COLOR_TRANSFORM_FIELDS.every(name => transform[name] === IDENTITY[name]);
}

/** Blend two transforms (either may be absent, meaning no change) at `t`. */
export function lerpColorTransform(a, b, t) {
  if (!a && !b) return undefined;
  const result = {};
  for (const name of COLOR_TRANSFORM_FIELDS) {
    const from = a?.[name] ?? IDENTITY[name], to = b?.[name] ?? IDENTITY[name];
    result[name] = from + (to - from) * t;
  }
  return isIdentityColorTransform(result) ? undefined : result;
}
