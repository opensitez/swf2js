// Keyboard bindings use KeyboardEvent.key so the shortcut follows the user's layout.
export const bindingKeys = ['Enter', 'Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'];
export const swipeDirections = ['left', 'right', 'up', 'down'];
export function isKeyTrigger(trigger) {
  return trigger === 'keyDown' || trigger === 'keyUp';
}

export function readTrigger(raw) {
  const trigger = raw.trigger === undefined ? 'click' : raw.trigger;
  if (isKeyTrigger(trigger)) {
    if (!bindingKeys.includes(raw.key)) throw new Error('Choose a supported preview key');
    return { trigger, key: raw.key };
  }
  if (trigger === 'swipe') {
    if (!swipeDirections.includes(raw.direction)) throw new Error('Choose a swipe direction');
    return { trigger, direction: raw.direction };
  }
  if (trigger === 'click' || trigger === 'touchTap') return { trigger };
  throw new Error(`Unsupported button trigger "${trigger}"`);
}

export function eventKey(event) {
  if (event.key === ' ') return 'Space';
  return event.key.length === 1 ? event.key.toUpperCase() : event.key;
}

export function acceptsPointer(action, pointerType) {
  return action.trigger === 'click' || (pointerType === 'touch' && ['touchTap', 'swipe'].includes(action.trigger));
}

export function matchesRelease(action, press, event, sameTarget) {
  if (!acceptsPointer(action, event.pointerType) || press.pointerType !== event.pointerType) return false;
  if (action.trigger === 'click') return sameTarget;
  if (action.trigger === 'touchTap') return sameTarget && press.travel <= 12;
  const dx = event.clientX - press.x, dy = event.clientY - press.y;
  const horizontal = ['right', 'left'].includes(action.direction);
  const distance = horizontal ? dx : dy;
  const perpendicular = horizontal ? dy : dx;
  const sign = ['right', 'down'].includes(action.direction) ? 1 : -1;
  return sign * distance >= 28 && Math.abs(distance) > Math.abs(perpendicular);
}
