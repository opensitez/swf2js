import { evaluateArithmetic } from './arithmetic.js';
import { matrixComponents } from './model.js';
import { assetSource } from './media-assets.js';
import { editorFieldFont, fieldText, isEditableText } from './text-fields.js';
import { htmlTextToPlainText } from '../swooflib/text-field.js';
import { formattedText } from '../swooflib/control-widget.js';
import { Control } from '../swooflib/controls.js';

function bindingKey(path, scope = []) {
  if (!path) return null;
  const parts = String(path).replaceAll(':', '.').replaceAll('/', '.').split('.').filter(Boolean);
  const owner = path.startsWith('/') ? [] : [...scope];
  for (const part of parts) {
    if (part === '_root' || part === '_level0') owner.length = 0;
    else if (part === '_parent') owner.pop();
    else if (part !== 'this') owner.push(part);
  }
  return JSON.stringify(owner);
}

// Keep native text controls alive across frames so focus, selection and IME
// composition survive playback. Canvas strips above them preserve layer order.
export function createPreviewSurface(surface) {
  const nodes = new Map();
  const values = new Map();
  const used = new Set();
  const calculated = new Set();
  const widgets = new Map();
  const variables = new Map();
  const fields = new Map();
  let assets = [];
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

  function begin(stage, projectAssets = []) {
    assets = projectAssets;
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

  function setFieldValue(record, text, markup = false) {
    const { node, editable, settings } = record;
    const value = String(text ?? '');
    if (editable) {
      const plain = markup ? htmlTextToPlainText(value) : value;
      if (node.value !== plain) node.value = plain;
    }
    const display = editable ? record.formatted : node;
    if (!display || record.displayed === value && record.markup === markup) return;
    record.displayed = value;
    record.markup = markup;
    if (settings.password) display.textContent = '*'.repeat(Array.from(markup ? htmlTextToPlainText(value) : value).length);
    else if (markup) display.replaceChildren(formattedText(value));
    else display.textContent = value;
  }

  function writeBinding(binding, value, source) {
    if (!binding) return;
    variables.set(binding, value);
    for (const record of widgets.values()) {
      if (record !== source && record.binding === binding) record.control.setValue(value);
    }
    for (const record of fields.values()) {
      if (record !== source && record.binding === binding) setFieldValue(record, value);
    }
  }

  function input(entry) {
    const { id, element, pose, clips } = entry;
    const settings = element.field ?? {};
    const editable = isEditableText(element);
    const multiline = settings.multiline ?? true;
    const tag = editable ? (multiline ? 'textarea' : 'input') : 'div';
    const key = 'field:' + id;
    const binding = bindingKey(settings.variable, entry.scopeNames);
    const formatted = editable && settings.html && !settings.password ? use('format:' + id, 'div') : null;
    const node = use(key, tag);
    let record = fields.get(key);
    if (!record) {
      fields.set(key, record = { node, binding, editable, settings, formatted });
      if (formatted) {
        formatted.className = 'preview-text-field';
        formatted.setAttribute('aria-hidden', 'true');
        const showEditor = () => {
          const focused = document.activeElement === node;
          formatted.hidden = focused;
          node.style.color = focused ? record.textColor : 'transparent';
        };
        node.addEventListener('focus', showEditor);
        node.addEventListener('blur', showEditor);
      }
      node.className = 'preview-text-field';
      node.dataset.elementId = id;
      if (editable) {
        node.addEventListener('input', () => {
          calculated.delete(id);
          values.set(id, node.value);
          setFieldValue(record, node.value);
          writeBinding(binding, node.value, record);
        });
      }
    }
    if (editable) {
      if (!multiline) node.type = settings.password ? 'password' : 'text';
      else node.wrap = settings.wordWrap === false ? 'off' : 'soft';
      if (settings.maxLength) node.maxLength = settings.maxLength;
      else node.removeAttribute('maxlength');
    }
    const original = fieldText(element, pose);
    const originalPlain = settings.html ? htmlTextToPlainText(original) : original;
    if (binding && !variables.has(binding)) writeBinding(binding, values.get(id) ?? originalPlain, record);
    const modified = binding ? variables.get(binding) : values.get(id);
    const useMarkup = !!settings.html && (modified === undefined || modified === originalPlain);
    setFieldValue(record, useMarkup ? original : modified ?? original, useMarkup);
    node.setAttribute('aria-label', element.name);
    place(node, pose, clips);
    if (formatted) place(formatted, pose, clips);
    record.textColor = pose.textColor;
    const selectable = settings.selectable ?? editable;
    const style = {
      fontFamily: editorFieldFont(element, pose), fontSize: `${pose.fontSize}px`, fontWeight: pose.bold ? 'bold' : 'normal',
      textAlign: pose.textAlign, color: pose.textColor, whiteSpace: multiline && settings.wordWrap !== false ? 'pre-wrap' : 'pre',
      border: settings.border ? '1px solid #000' : 'none', userSelect: selectable ? 'text' : 'none',
      pointerEvents: editable || selectable ? 'auto' : 'none',
      webkitTextSecurity: editable && multiline && settings.password ? 'disc' : 'none',
    };
    if (formatted) Object.assign(formatted.style, style, { pointerEvents: 'none', userSelect: 'none', borderColor: 'transparent' });
    Object.assign(node.style, style);
    if (formatted && document.activeElement !== node) node.style.color = 'transparent';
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

  function control(entry, exposure) {
    const { id, element, timeline, scope, pose, clips } = entry;
    const key = 'control:' + JSON.stringify([timeline.id, id, exposure]);
    const groupScope = JSON.stringify([timeline.id, scope]);
    const binding = bindingKey(element.variable, entry.scopeNames);
    const host = use(key, 'div');
    let record = widgets.get(key);
    if (!record) {
      host.style.position = 'absolute';
      host.dataset.controlInstance = id;
      // Native controls own their typing and pointer gestures, including Space/Enter.
      for (const type of ['pointerdown','pointermove','pointerup','click','keydown','keyup']) {
        host.addEventListener(type, event => {
          if (event.key !== 'Escape') event.stopPropagation();
        });
      }
      const control = new Control(element.control, element.parameters, pose.width, pose.height);
      record = { entry, groupScope, binding, control };
      widgets.set(key, record);
      record.widget = control.createWidget({
        name: element.name, groupScope,
        resolveContent(name) {
          const asset = assets.find(item => item.kind === 'image' && [item.name,item.id,item.linkage].includes(name));
          return asset && assetSource(asset);
        },
        onEvent(type, properties) {
          if (widgets.get(key) !== record) return;
          writeBinding(binding, record.widget.getValue(), record);
          if (element.control === 'ScrollBar' && type === 'scroll') {
            const target = [...widgets.values()].find(other => other.groupScope === groupScope && other.entry.element.name === properties.scrollTargetName);
            const area = target?.widget.node.querySelector('textarea,[aria-multiline="true"],[data-scroll-content]');
            if (area) area[properties.horizontal ? 'scrollLeft' : 'scrollTop'] = properties.scrollPosition;
          }
          if (element.control === 'Loader' && type === 'complete') {
            for (const other of widgets.values()) {
              if (other.groupScope === groupScope && other.entry.element.control === 'ProgressBar' &&
                  other.entry.element.parameters.source === element.name) other.control.setValue(properties.percentLoaded);
            }
          }
          host.dispatchEvent(new CustomEvent('swoof:control', { bubbles: true, detail: { entry: record.entry, type, properties } }));
        },
      });
      host.append(record.widget.node);
      if (binding && variables.has(binding)) record.control.setValue(variables.get(binding));
      else if (binding && record.widget.getValue() !== undefined) writeBinding(binding, record.widget.getValue(), record);
    }
    record.entry = entry;
    place(host, pose, clips);
  }

  function editInput(action, defaultText) {
    const id = action.target;
    const field = nodes.get(`field:${id}`);
    const record = fields.get(`field:${id}`);
    const value = field?.value ?? values.get(id) ?? defaultText;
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
    if (field?.tagName === 'INPUT') replacement = replacement.replace(/[\r\n]/g, '');
    if (field?.maxLength > 0) replacement = replacement.slice(0, Math.max(0, field.maxLength - value.length + end - start));
    const updated = value.slice(0, start) + replacement + value.slice(end);
    values.set(id, updated);
    if (record) {
      setFieldValue(record, updated);
      writeBinding(record.binding, updated, record);
    }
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
        const wasFocused = node.contains(document.activeElement);
        node.remove();
        if (inPreview && wasFocused) surface.parentElement.querySelector('#stage').focus({ preventScroll: true });
        nodes.delete(key);
        widgets.delete(key);
        fields.delete(key);
      }
    }
    // A control that appears later can precede an existing one in the timeline.
    // Keep native Tab navigation in display order across these exposure changes.
    let previous = clipLibrary;
    for (const key of used) {
      const node = nodes.get(key);
      if (previous.nextElementSibling !== node) {
        if (surface.moveBefore) surface.moveBefore(node, previous.nextElementSibling);
        else surface.insertBefore(node, previous.nextElementSibling);
      }
      previous = node;
    }
    if (!inPreview) {
      values.clear();
      calculated.clear();
      variables.clear();
    }
  }

  return { begin, input, button, control, canvasAbove, finish, editInput };
}
