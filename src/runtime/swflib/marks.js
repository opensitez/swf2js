/** Prototype marks. Display code can recognize Sprite and TextLine without importing them. */
export const displayObjectMark = Symbol('displayObject');
export const spriteMark = Symbol('sprite');
export const textLineMark = Symbol('textLine');

export function isDisplayObject(value) {
  return value != null && value[displayObjectMark] === true;
}

export function isSprite(value) {
  return value != null && value[spriteMark] === true;
}

export function isTextLine(value) {
  return value != null && value[textLineMark] === true;
}
