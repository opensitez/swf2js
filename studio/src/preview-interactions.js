import { acceptsPointer, eventKey, isKeyTrigger, matchesRelease } from './interaction-triggers.js';

// Resolve a release against the current display tree. Authored frames can hide
// a button or navigate away while a finger or key is still held.
export function bindPreviewInteractions({ mat, canvas, renderer, active, point, run, feedback }) {
  const pointers = new Map();
  const keys = new Map();
  let hover = null;
  const paint = () => feedback(hover, Array.from(pointers.values()).at(-1)?.id ?? null);
  const at = event => {
    const entry = renderer.buttonAt(point(event));
    return entry && acceptsPointer(entry.element.buttonAction, event.pointerType) ? entry : null;
  };

  mat.addEventListener('pointerdown', event => {
    if (!active() || event.button !== 0) return;
    const entry = at(event);
    if (!entry) return;
    // Keep a field's selection when an overlapping drawn button receives the hit.
    if (event.target.matches('.preview-text-field')) event.preventDefault();
    pointers.set(event.pointerId, { id: entry.id, x: event.clientX, y: event.clientY, travel: 0, pointerType: event.pointerType });
    canvas.setPointerCapture(event.pointerId);
    hover = entry.id;
    paint();
  });
  mat.addEventListener('pointermove', event => {
    if (!active()) return;
    const press = pointers.get(event.pointerId);
    if (press) press.travel = Math.max(press.travel, Math.hypot(event.clientX - press.x, event.clientY - press.y));
    hover = at(event)?.id ?? null;
    paint();
  });
  function release(event, cancelled) {
    const press = pointers.get(event.pointerId);
    if (!press) return;
    pointers.delete(event.pointerId);
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    const hit = !cancelled && active() ? at(event) : null;
    hover = event.pointerType === 'touch' ? null : hit?.id ?? null;
    paint();
    if (!active() || cancelled) return;
    const entry = renderer.previewButton(press.id);
    press.travel = Math.max(press.travel, Math.hypot(event.clientX - press.x, event.clientY - press.y));
    if (entry && matchesRelease(entry.element.buttonAction, press, event, hit?.id === entry.id)) run(entry);
  }
  mat.addEventListener('pointerup', event => release(event, false));
  mat.addEventListener('pointercancel', event => release(event, true));
  canvas.addEventListener('lostpointercapture', event => release(event, true));
  mat.addEventListener('pointerleave', () => {
    if (!active()) return;
    hover = null;
    paint();
  });

  mat.addEventListener('click', event => {
    const id = event.target.dataset.previewButton;
    const entry = active() && id && renderer.previewButton(id);
    if (entry) run(entry);
  });
  mat.addEventListener('keydown', event => {
    if (!active() || event.isComposing || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target.matches('.preview-text-field')) {
      if (event.key !== 'Enter' || event.shiftKey || event.repeat) return;
      const submit = renderer.submitFor(event.target.dataset.elementId);
      if (submit) {
        event.preventDefault();
        run(submit);
      }
      return;
    }
    const key = eventKey(event);
    const focused = event.target.dataset.previewButton;
    // Enter/Space on a focused button retain native button activation.
    const local = focused && renderer.previewButton(focused);
    const localAction = local?.element.buttonAction;
    const localMatch = localAction && isKeyTrigger(localAction.trigger) && localAction.key === key;
    if (focused && !localMatch && ['Space', 'Enter'].includes(key)) return;
    const entry = localMatch ? local : renderer.buttonForKey(key);
    if (!entry) return;
    event.preventDefault();
    if (event.repeat || keys.has(key)) return;
    keys.set(key, entry.id);
    if (entry.element.buttonAction.trigger === 'keyDown') run(entry);
  });
  mat.addEventListener('keyup', event => {
    const key = eventKey(event), id = keys.get(key);
    keys.delete(key);
    if (!id || !active() || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const entry = renderer.previewButton(id);
    const action = entry?.element.buttonAction;
    if (action?.trigger === 'keyUp' && action.key === key) run(entry);
  });
  mat.addEventListener('focusout', () => keys.clear());
  function reset() {
    for (const id of pointers.keys()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    pointers.clear();
    keys.clear();
    hover = null;
  }
  window.addEventListener('blur', () => {
    reset();
    if (active()) paint();
  });
  return { reset };
}
