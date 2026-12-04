export function readNumber(value, label, min, max, fallback) {
  const resolved = value === undefined ? fallback : value;
  if (typeof resolved !== 'number' || !Number.isFinite(resolved)) {
    throw new Error(`${label} must be a finite number`);
  }
  if (resolved < min || resolved > max) {
    throw new Error(`${label} must be between ${min} and ${max}`);
  }
  return resolved;
}

export function readInteger(value, label, min, max, fallback) {
  const resolved = value === undefined ? fallback : value;
  if (typeof resolved !== 'number' || !Number.isInteger(resolved)) {
    throw new Error(`${label} must be an integer`);
  }
  if (resolved < min || resolved > max) {
    throw new Error(`${label} must be between ${min} and ${max}`);
  }
  return resolved;
}

// Positions may lie far off the stage: Flash movies park art and covers there, and scripts
// move it in. The bound matches path point coordinates.
export const POSITION_LIMIT = 100000;
// SWF headers and DefineSprite both store the timeline frame count as UI16.
export const MAX_TIMELINE_FRAMES = 0xffff;

export function numericPoseRange(property) {
  if (property === 'x' || property === 'y') return [-POSITION_LIMIT, POSITION_LIMIT];
  return staticRanges[property];
}
const staticRanges = {
  width: [1, 10000],
  height: [1, 10000],
  scaleX: [0.01, 100],
  scaleY: [0.01, 100],
  rotation: [-36000, 36000],
  skew: [-85, 85],
  opacity: [0, 1],
  strokeWidth: [0, 3276.75],
  fontSize: [6, 240],
};

// Flash stores frames per second in an unsigned 8.8 fixed-point header field.
export const stageRanges = { width: [160, 2400], height: [120, 1600], frameRate: [1 / 256, 65535 / 256] };
