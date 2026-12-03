// SWF placement effects are ordered. Keep the decoder's filter records so both canvas
// renderers receive the same values, including filter flags, strength and pass count.
export const blendModes = ['normal', 'normal', 'layer', 'multiply', 'screen', 'lighten', 'darken',
  'difference', 'add', 'subtract', 'invert', 'alpha', 'erase', 'overlay', 'hardlight'];

export function readPlacementFilters(raw, label) {
  const invalid = () => { throw new Error(`${label} must contain valid placement filters`); };
  if (!Array.isArray(raw) || raw.length > 255) invalid();
  return raw.map(filter => {
    if (!filter || !['blur', 'glow', 'dropShadow', 'bevel', 'gradientGlow', 'gradientBevel', 'convolution', 'colorMatrix'].includes(filter.type)) invalid();
    const result = { type: filter.type };
    const numbers = (...keys) => {
      for (const key of keys) {
        if (!Number.isFinite(filter[key])) invalid();
        result[key] = filter[key];
      }
    };
    const flags = (...keys) => {
      for (const key of keys) {
        if (typeof filter[key] !== 'boolean') invalid();
        result[key] = filter[key];
      }
    };
    const color = value => {
      if (!value || !['r', 'g', 'b', 'a'].every(key => Number.isInteger(value[key]) && value[key] >= 0 && value[key] <= 255)) invalid();
      return { r: value.r, g: value.g, b: value.b, a: value.a };
    };
    if (filter.type === 'colorMatrix' || filter.type === 'convolution') {
      let size = 20;
      if (filter.type === 'convolution') {
        numbers('matrixX', 'matrixY', 'bias', 'divisor');
        if (![filter.matrixX, filter.matrixY].every(n => Number.isInteger(n) && n >= 0 && n <= 255)) invalid();
        size = filter.matrixX * filter.matrixY;
        flags('clamp', 'preserveAlpha');
        result.defaultColor = color(filter.defaultColor);
      }
      if (!Array.isArray(filter.matrix) || filter.matrix.length !== size || !filter.matrix.every(Number.isFinite)) invalid();
      result.matrix = [...filter.matrix];
      return result;
    }
    numbers('blurX', 'blurY', 'passes');
    if (filter.type === 'blur') return result;
    numbers('strength');
    flags('inner', 'knockout', 'compositeSource');
    if (filter.type !== 'glow') numbers('angle', 'distance');
    if (filter.type.startsWith('gradient')) {
      flags('onTop');
      if (!Array.isArray(filter.colors) || filter.colors.length > 255 || !Array.isArray(filter.ratios) ||
          filter.colors.length !== filter.ratios.length || !filter.ratios.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) invalid();
      result.colors = filter.colors.map(color);
      result.ratios = [...filter.ratios];
    } else if (filter.type === 'bevel') {
      flags('onTop');
      result.shadowColor = color(filter.shadowColor);
      result.highlightColor = color(filter.highlightColor);
    } else result.color = color(filter.color);
    return result;
  });
}

// Studio's editable vector effect is applied after any imported placement filters.
export function placementFilters(pose) {
  const filters = pose.filters ?? [];
  const effect = pose.effect;
  if (!effect) return filters;
  const filter = { type: effect.type === 'shadow' ? 'dropShadow' : effect.type, blurX: effect.blurX, blurY: effect.blurY, passes: 1 };
  if (effect.type !== 'blur') {
    const rgb = parseInt(effect.color.slice(1), 16);
    Object.assign(filter, { color: { r: rgb >> 16, g: rgb >> 8 & 255, b: rgb & 255, a: Math.round(effect.alpha * 255) },
      strength: 1, inner: false, knockout: false, compositeSource: true });
    if (effect.type === 'shadow') Object.assign(filter, { angle: effect.angle * Math.PI / 180, distance: effect.distance });
  }
  return [...filters, filter];
}
