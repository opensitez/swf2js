import { applyEasing } from './model.js';
import { readInteger } from './numeric-fields.js';

export function readTransition(raw) {
  if (raw === undefined) return;
  if (!raw || !['crossfade', 'wipe'].includes(raw.type)) throw new Error('Choose a supported scene transition');
  const durationFrames = readInteger(raw.durationFrames, 'Transition duration', 1, 600);
  if (!['linear', 'easeIn', 'easeOut', 'easeInOut'].includes(raw.easing)) throw new Error('Choose a supported transition easing');
  return { type: raw.type, durationFrames, easing: raw.easing };
}

export function transitionProgress(transition, elapsedMs, fps) {
  const frame = Math.floor(Math.max(0, elapsedMs) * fps / 1000);
  return applyEasing(transition.easing, Math.min(1, frame / transition.durationFrames));
}

// A preview can interleave native fields with canvas strips. Capture all of them
// before navigating so the outgoing image includes the user's current field values.
function captureStage(canvas, surface) {
  const frame = document.createElement('div');
  frame.className = 'scene-transition-frame';
  frame.style.width = canvas.width + 'px';
  frame.style.height = canvas.height + 'px';
  const base = document.createElement('canvas');
  base.width = canvas.width;
  base.height = canvas.height;
  base.getContext('2d').drawImage(canvas, 0, 0);
  const copy = surface.cloneNode(true);
  copy.removeAttribute('id');
  copy.style.transform = 'none';
  const strips = [...surface.querySelectorAll('canvas')];
  [...copy.querySelectorAll('canvas')].forEach((strip, index) => strip.getContext('2d').drawImage(strips[index], 0, 0));
  const fields = [...surface.querySelectorAll('textarea,input')];
  [...copy.querySelectorAll('textarea,input')].forEach((field, i) => {
    field.removeAttribute('data-element-id');
    field.value = fields[i].value;
  });
  // The incoming scene creates clip paths with the same IDs as the live surface.
  for (const clip of copy.querySelectorAll('[id]')) clip.id = 'outgoing-' + clip.id;
  for (const node of copy.querySelectorAll('[clip-path]')) {
    node.setAttribute('clip-path', node.getAttribute('clip-path').replace('#studio-input-clip-', '#outgoing-studio-input-clip-'));
  }
  for (const field of copy.querySelectorAll('.preview-text-field')) {
    if (field.style.clipPath) field.style.clipPath = field.style.clipPath.replace('#studio-input-clip-', '#outgoing-studio-input-clip-');
  }
  frame.append(base, copy);
  return frame;
}

export function createSceneTransition(canvas, surface, onFinish) {
  const mat = canvas.parentElement;
  let overlay;
  let request;
  let resize;
  let restoreFocus;
  function cancel() {
    if (!overlay) return;
    cancelAnimationFrame(request);
    resize.disconnect();
    overlay.remove();
    overlay = null;
    mat.inert = false;
  }

  function begin(settings, fps) {
    cancel();
    const frame = captureStage(canvas, surface);
    overlay = document.createElement('div');
    overlay.className = 'scene-transition';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.append(frame);
    restoreFocus = mat.contains(document.activeElement);
    mat.inert = true;
    mat.append(overlay);
    const fit = () => {
      frame.style.transform = `scale(${mat.clientWidth / frame.offsetWidth}, ${mat.clientHeight / frame.offsetHeight})`;
    };
    fit();
    resize = new ResizeObserver(fit);
    resize.observe(mat);
    let start;
    function tick(now) {
      start ??= now;
      const progress = transitionProgress(settings, now - start, fps);
      if (progress === 1) {
        cancel();
        if (restoreFocus && document.activeElement === document.body) canvas.focus({ preventScroll: true });
        onFinish();
      } else {
        if (settings.type === 'crossfade') overlay.style.opacity = String(1 - progress);
        else overlay.style.clipPath = `inset(0 0 0 ${progress * 100}%)`;
        request = requestAnimationFrame(tick);
      }
    }
    request = requestAnimationFrame(tick);
  }
  return { begin, cancel, get active() { return Boolean(overlay); } };
}

export function createTransitionInspector({ current, locked, commit, report }) {
  const group = document.querySelector('#scene-transition-fields');
  const type = group.querySelector('#scene-transition-type');
  const timing = group.querySelector('.field-row');
  const duration = group.querySelector('#scene-transition-duration');
  const easing = group.querySelector('#scene-transition-easing');
  function render() {
    const scene = current();
    group.hidden = !scene;
    if (!scene) return;
    type.value = scene.transition?.type ?? '';
    duration.value = scene.transition?.durationFrames ?? 12;
    easing.value = scene.transition?.easing ?? 'linear';
    timing.hidden = !scene.transition;
    for (const field of [type, duration, easing]) field.disabled = locked();
  }
  group.addEventListener('change', () => {
    const scene = current();
    if (!scene || locked()) return;
    try {
      if (type.value) scene.transition = readTransition({ type: type.value, durationFrames: duration.valueAsNumber, easing: easing.value });
      else delete scene.transition;
      commit();
    } catch (error) {
      render();
      report(error.message, true);
    }
  });
  return { render };
}
