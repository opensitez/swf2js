/** The canvas or image a BitmapData currently shows. No dependency on the renderer. */
export function bitmapDisplayImage(data) {
  return data && (data._lockedDisplayImage || data._canvas || data._img);
}
