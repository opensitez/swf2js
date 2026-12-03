import { evaluateArithmetic } from './arithmetic.js';
import { matrixComponents } from './model.js';

// Keep native text controls alive across frames so focus, selection and IME
// composition survive playback. Canvas strips above them preserve layer order.
export function createPreviewSurface(surface) {
  const nodes = new Map();
  const values = new Map();
  const used = new Set();
  const calculated = new Set();
  const svgNS = 'http://www.w3.org/2000/svg';
  const clipLibrary = document.createElementNS(svgNS, 'svg');
  clipLibrary.setAttribute('width', '0');
  clipLibrary.setAttribute('height', '0');
  clipLibrary.setAttribute('aria-hidden', 'true');
  surface.append(clipLibrary);
  let stageWidth = 0;
  let stageHeight = 0;

  function fit() {
    if (!stageWidth) return;
    const parent = surface.parentElement;
    surface.style.transform = `scale(${parent.clientWidth / stageWidth}, ${parent.clientHeight / stageHeight})`;
  }
  new ResizeObserver(fit).observe(surface.parentElement);
  document.addEventListener('swoof:stage-fit', fit);

  function begin(stage) {
    used.clear();
    clipLibrary.replaceChildren();
    if (stage.width !== stageWidth || stage.height !== stageHeight) {
      stageWidth = stage.width;
      stageHeight = stage.height;
      surface.style.width = `${stageWidth}px`;
      surface.style.height = `${stageHeight}px`;
      fit();
    }
  }

  function use(key, tag) {
    let node = nodes.get(key);
    if (!node) {
      node = document.createElement(tag);
      surface.append(node);
      nodes.set(key, node);
    }
    used.add(key);
    node.style.zIndex = String(used.size);
    return node;
  }

  function fieldClip(pose, clips) {
    if (!clips.length) return '';
    const toField = pose.matrix.clone().invert().translate(pose.width / 2, pose.height / 2);
    let previous = '';
    for (const clip of clips) {
      const relative = clip.matrix.clone().concat(toField);
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('d', clip.data);
      path.setAttribute('transform', `matrix(${relative.a} ${relative.b} ${relative.c} ${relative.d} ${relative.tx} ${relative.ty})`);
      const def = document.createElementNS(svgNS, 'clipPath');
      def.id = `studio-input-clip-${clipLibrary.childElementCount}`;
      if (previous) def.setAttribute('clip-path', previous);
      def.append(path);
      clipLibrary.append(def);
      previous = `url(#${def.id})`;
    }
    return previous;
  }

  function input(element, pose, clips) {
    const field = use(`field:${element.id}`, 'textarea');
    if (!field.dataset.elementId) {
      field.dataset.elementId = element.id;
      field.addEventListener('input', () => {
        calculated.delete(element.id);
        values.set(element.id, field.value);
      });
    }
    const value = values.get(element.id) ?? pose.text;
    if (field.value !== value) field.value = value;
    field.setAttribute('aria-label', element.name);
    place(field, pose, clips);
    Object.assign(field.style, {
      fontFamily: pose.fontFamily, fontSize: `${pose.fontSize}px`, fontWeight: pose.bold ? 'bold' : 'normal',
      textAlign: pose.textAlign, color: pose.textColor,
    });
  }

  function place(node, pose, clips) {
    const { a, b, c, d } = matrixComponents(pose);
    Object.assign(node.style, {
      left: `${pose.x - pose.width / 2}px`, top: `${pose.y - pose.height / 2}px`,
      width: `${pose.width}px`, height: `${pose.height}px`, clipPath: fieldClip(pose, clips),
      transform: `matrix(${a}, ${b}, ${c}, ${d}, 0, 0)`, opacity: pose.opacity,
    });
  }

  function button(entry) {
    const node = use('button:' + entry.id, 'button');
    node.type = 'button';
    node.className = 'preview-button-target';
    node.dataset.previewButton = entry.id;
    node.setAttribute('aria-label', entry.pose.text || entry.element.name);
    const key = entry.element.buttonAction.key;
    if (key) node.setAttribute('aria-keyshortcuts', key);
    else node.removeAttribute('aria-keyshortcuts');
    place(node, entry.pose, entry.clips);
  }

  function editInput(action, defaultText) {
    const id = action.target;
    const field = nodes.get(`field:${id}`);
    const value = values.get(id) ?? defaultText;
    let start = field?.selectionStart ?? value.length;
    let end = field?.selectionEnd ?? value.length;
    let replacement = '';
    if (action.operation === 'evaluate') {
      replacement = evaluateArithmetic(value);
      start = 0;
      end = value.length;
      calculated.add(id);
    } else {
      if (action.operation === 'insert') {
        replacement = action.value;
        if (calculated.has(id) && /^[\d.(]/.test(replacement)) {
          start = 0;
          end = value.length;
        }
      } else if (action.operation === 'clear') {
        start = 0;
        end = value.length;
      } else if (action.operation === 'backspace' && start === end) {
        const previous = Array.from(value.slice(0, start)).pop();
        start -= previous?.length ?? 0;
      }
      calculated.delete(id);
    }
    const updated = value.slice(0, start) + replacement + value.slice(end);
    values.set(id, updated);
    if (field) {
      field.value = updated;
      const caret = start + replacement.length;
      field.setSelectionRange(caret, caret);
    }
  }

  function canvasAbove(id) {
    const canvas = use(`above:${id}`, 'canvas');
    if (canvas.width !== stageWidth) canvas.width = stageWidth;
    if (canvas.height !== stageHeight) canvas.height = stageHeight;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, stageWidth, stageHeight);
    return ctx;
  }

  function finish(inPreview) {
    for (const [key, node] of nodes) {
      if (!used.has(key)) {
        const wasFocused = document.activeElement === node;
        node.remove();
        if (inPreview && wasFocused) surface.parentElement.querySelector('#stage').focus({ preventScroll: true });
        nodes.delete(key);
      }
    }
    if (!inPreview) {
      values.clear();
      calculated.clear();
    }
  }

  return { begin, input, button, canvasAbove, finish, editInput };
}
