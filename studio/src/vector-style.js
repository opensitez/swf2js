import { Matrix } from '../../swooflib/geom.js';

const gradients = {
  linear: { label: 'Linear gradient', fields: ['endColor', 'angle'] },
  radial: { label: 'Radial gradient', fields: ['endColor', 'focus'] },
};

// Each kind lists the parameters persisted in project JSON and shown in Properties.
export const appearanceKinds = {
  gradient: gradients,
  strokeGradient: gradients,
  effect: {
    blur: { label: 'Blur', fields: ['blurX', 'blurY'] },
    glow: { label: 'Glow', fields: ['blurX', 'blurY', 'color', 'alpha'] },
    shadow: { label: 'Drop shadow', fields: ['blurX', 'blurY', 'color', 'alpha', 'distance', 'angle'] },
  },
};

export const appearanceFields = {
  endColor: { label: 'End color', value: '#ffffff' },
  angle: { label: 'Angle (°)', value: 0, min: -360, max: 360 },
  focus: { label: 'Focal point', value: 0, min: -1, max: 1 },
  blurX: { label: 'Blur X (px)', value: 8, min: 0, max: 255 },
  blurY: { label: 'Blur Y (px)', value: 8, min: 0, max: 255 },
  color: { label: 'Color', value: '#ffffff' },
  alpha: { label: 'Opacity', value: 1, min: 0, max: 1 },
  distance: { label: 'Distance (px)', value: 8, min: 0, max: 255 },
};

export function hasVectorFill(element) {
  return !['text', 'symbol', 'bitmap', 'control', 'line', 'curve'].includes(element.type) &&
    (element.type !== 'path' || element.closed);
}

export function readAppearance(property, raw, label = property) {
  if (raw === null) return null;
  const kinds = appearanceKinds[property];
  if (typeof raw !== 'object' || typeof raw.type !== 'string' || !Object.hasOwn(kinds, raw.type)) {
    throw new Error(`${label} has an unsupported type`);
  }
  const result = { type: raw.type };
  for (const name of kinds[raw.type].fields) {
    const field = appearanceFields[name];
    let fallback = field.value;
    if (raw.type === 'shadow' && name === 'color') fallback = '#000000';
    if (raw.type === 'shadow' && name === 'angle') fallback = 45;
    let value = raw[name] === undefined ? fallback : raw[name];
    if (typeof fallback === 'string') {
      if (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value)) {
        throw new Error(`${label}.${name} must be a 6-digit hex color`);
      }
      value = value.toLowerCase();
    } else if (!Number.isFinite(value) || value < field.min || value > field.max) {
      throw new Error(`${label}.${name} must be between ${field.min} and ${field.max}`);
    }
    result[name] = value;
  }
  if (kinds === gradients && raw.stops !== undefined) result.stops = readGradientStops(raw.stops, `${label}.stops`);
  if (kinds === gradients && raw.matrix !== undefined) {
    const matrix = raw.matrix;
    if (typeof matrix !== 'object' || matrix === null || ['a', 'b', 'c', 'd', 'tx', 'ty'].some(key => !Number.isFinite(matrix[key]) || Math.abs(matrix[key]) > 1e4)) {
      throw new Error(`${label}.matrix must hold numbers a, b, c, d, tx, ty`);
    }
    result.matrix = { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, tx: matrix.tx, ty: matrix.ty };
  }
  if (kinds === gradients) {
    for (const [name, values] of [['spreadMethod', ['pad', 'reflect', 'repeat']], ['interpolationMethod', ['rgb', 'linearRGB']]]) {
      if (raw[name] === undefined) continue;
      if (!values.includes(raw[name])) throw new Error(`${label}.${name} is invalid`);
      result[name] = raw[name];
    }
  }
  return result;
}

// Optional color stops kept from imported art: ratio 0–1, color, and alpha per stop. The first
// and last colors follow the gradient's start and end colors, so editing those stays visible.
function readGradientStops(raw, label) {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 15) throw new Error(`${label} must list 2–15 stops`);
  let previous = 0;
  return raw.map((stop, index) => {
    const at = `${label}[${index}]`;
    if (typeof stop !== 'object' || stop === null) throw new Error(`${at} must be an object`);
    if (!Number.isFinite(stop.ratio) || stop.ratio < previous || stop.ratio > 1) throw new Error(`${at}.ratio must be 0–1, in order`);
    previous = stop.ratio;
    if (typeof stop.color !== 'string' || !/^#[\da-f]{6}$/i.test(stop.color)) throw new Error(`${at}.color must be a 6-digit hex color`);
    const alpha = stop.alpha ?? 1;
    if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) throw new Error(`${at}.alpha must be between 0 and 1`);
    return { ratio: stop.ratio, color: stop.color.toLowerCase(), alpha };
  });
}

/**
 * Gradient placement for `pose` in Flash's convention (the ±819.2 gradient square mapped into the
 * object's own space), or null for Studio's default box. `gradient.matrix` (kept from imported
 * art) is relative to the object's box: a, c, tx scale with its width; b, d, ty with its height.
 */
export function gradientPlacement(pose) {
  const m = pose.gradient?.matrix;
  if (!m) return null;
  const w = pose.width, h = pose.height;
  return { a: m.a * w / 819.2, b: m.b * h / 819.2, c: m.c * w / 819.2, d: m.d * h / 819.2, tx: m.tx * w, ty: m.ty * h };
}

/** Colors, alphas, and ratios (0–255) for a gradient fill at `pose`. */
export function gradientStops(pose) {
  const gradient = pose.gradient;
  const stops = gradient.stops ?? [{ ratio: 0, color: pose.fill, alpha: 1 }, { ratio: 1, color: gradient.endColor, alpha: 1 }];
  const last = stops.length - 1;
  return {
    colors: stops.map((stop, index) => parseInt((index === 0 ? pose.fill : index === last ? gradient.endColor : stop.color).slice(1), 16)),
    alphas: stops.map(stop => stop.alpha),
    ratios: stops.map(stop => Math.round(stop.ratio * 255)),
  };
}


export function beginVectorFill(graphics, pose, asLine = false) {
  const start = parseInt(pose.fill.slice(1), 16);
  const gradient = pose.gradient;
  if (!gradient) return graphics.beginFill(start);
  const placed = gradientPlacement(pose);
  const box = placed ? new Matrix(placed.a, placed.b, placed.c, placed.d, placed.tx, placed.ty) : new Matrix();
  if (!placed && gradient.type === 'linear') {
    const angle = gradient.angle * Math.PI / 180;
    const span = pose.width * Math.abs(Math.cos(angle)) + pose.height * Math.abs(Math.sin(angle));
    box.createGradientBox(span, span, angle, -span / 2, -span / 2);
  } else if (!placed) {
    box.createGradientBox(pose.width, pose.height, 0, -pose.width / 2, -pose.height / 2);
  }
  const { colors, alphas, ratios } = gradientStops(pose);
  const method = asLine ? 'lineGradientStyle' : 'beginGradientFill';
  graphics[method](gradient.type, colors, alphas, ratios, box, gradient.spreadMethod, gradient.interpolationMethod, gradient.focus ?? 0);
}

// Older projects omit these shape options. Their defaults reproduce the original geometry.
export function shapePropertyValue(property, pose) {
  if (pose[property] !== undefined) return pose[property];
  if (property === 'starPoints') return 5;
  if (property === 'starRadius') return 100 * .42 / .88;
  if (property === 'cornerRadius') return Math.min(10, pose.width * .075, pose.height * .075);
}
