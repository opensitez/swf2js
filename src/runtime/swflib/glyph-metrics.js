/** Font 3 outlines live in 1024 em × 20 twips. */
export function fontOutlineScale(font, fontSize) {
  return fontSize / (1024 * (font.version === 3 ? 20 : 1));
}

/** DefineText glyph advances are twips. */
export function defineTextAdvancePixels(advance) {
  return (Number(advance) || 0) / 20;
}

/** Font layout advances are in em units. `scale` is fontOutlineScale. */
export function layoutAdvancePixels(advance, scale) {
  return (Number(advance) || 0) * scale;
}
