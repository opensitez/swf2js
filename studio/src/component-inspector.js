// Component Inspector (studiospec/controls.md §1.5): the parameters of a placed Flash component,
// edited as typed fields. Lists are edited one item per line.

const GENERATION = { mx: 'Flash MX component', v2: 'Version 2 component' };

/** Parse one list line back to the type the list holds. */
function listItem(line, numeric) {
  if (!numeric) return line;
  const value = Number(line);
  return line.trim() !== '' && Number.isFinite(value) ? value : line;
}

/**
 * Render into `root` (a container element). `onEdit(name, value)` reports one parameter change;
 * it is called with a validated value of the parameter's own type.
 */
export function createComponentInspector(root, onEdit) {
  const heading = document.createElement('p');
  heading.className = 'project-io-description';
  const fields = document.createElement('div');
  fields.className = 'component-parameters';
  root.append(heading, fields);
  let current = null;

  fields.addEventListener('input', event => event.target.setCustomValidity(''));
  fields.addEventListener('change', event => {
    const input = event.target;
    const name = input.dataset.parameter;
    if (!current || !name || !(name in current.parameters)) return;
    const previous = current.parameters[name];
    let value;
    if (input.dataset.json) {
      const xml = input.dataset.json === 'xml' && input.value.trimStart().startsWith('<');
      if (xml && new DOMParser().parseFromString(input.value, 'application/xml').querySelector('parsererror')) {
        input.setCustomValidity('Enter well-formed XML'); input.reportValidity(); return;
      }
      try { value = xml ? input.value : JSON.parse(input.value); } catch { input.setCustomValidity(input.title); input.reportValidity(); return; }
      if (!xml && (input.dataset.json === 'object' ? !value || typeof value !== 'object' || Array.isArray(value) : !Array.isArray(value))) {
        input.setCustomValidity(input.title); input.reportValidity(); return;
      }
    } else if (Array.isArray(previous)) {
      const numeric = previous.length > 0 && previous.every(item => typeof item === 'number');
      value = input.value === '' ? [] : input.value.split('\n').map(line => listItem(line, numeric));
    } else if (input.type === 'color') {
      value = parseInt(input.value.slice(1), 16);
    } else if (typeof previous === 'boolean') {
      value = input.checked;
    } else if (typeof previous === 'number') {
      if (!input.validity.valid || input.value === '') return;
      value = input.valueAsNumber;
    } else {
      // Text, or empty (null): an emptied field stays empty rather than becoming "".
      value = previous === null && input.value === '' ? null : input.value;
    }
    onEdit(name, value);
  });

  return function render(element, symbol, { locked = false } = {}) {
    const kind = element?.control ?? element?.component?.kind ?? symbol?.component?.kind;
    root.hidden = !kind;
    current = element?.control ? element : element?.component ?? null;
    if (!kind) return;
    const generation = GENERATION[symbol?.component?.generation] ?? 'Component';
    if (!current) {
      heading.textContent = `${kind} · ${generation}. Its parameters are set by a script on this instance, so they are read-only here.`;
      fields.replaceChildren();
      return;
    }
    heading.textContent = element?.control ? kind : `${kind} · ${generation}`;
    const rows = Object.entries(current.parameters).map(([name, value]) => {
      const label = document.createElement('label');
      label.className = 'field-label';
      label.textContent = name;
      let input;
      const options = element?.control && ({
        labelPlacement: ['right', 'left', 'top', 'bottom'],
        direction: kind === 'ProgressBar' ? ['right', 'left'] : ['horizontal', 'vertical'],
        hScrollPolicy: ['auto', 'on', 'off'], vScrollPolicy: ['auto', 'on', 'off'],
        mode: ['manual', 'polled', 'event'],
      })[name];
      if (options) {
        input = document.createElement('select');
        input.className = 'text-input';
        for (const option of options) input.append(new Option(option, option));
        input.value = value;
      } else if (name === 'selectedColor' && typeof value === 'number') {
        input = document.createElement('input');
        input.type = 'color';
        input.value = '#' + value.toString(16).padStart(6, '0');
      } else if ((value && typeof value === 'object') || (name === 'dataProvider' && typeof value === 'string')) {
        input = document.createElement('textarea');
        input.className = 'text-input';
        input.rows = Math.min(6, Math.max(2, value.length || 2));
        const xml = name === 'dataProvider' && ['Menu', 'MenuBar', 'Tree', 'Accordion'].includes(kind);
        if (xml || !Array.isArray(value) || ['dataProvider', 'columns', 'data', 'selectedIndices'].includes(name) ||
            value.some(item => item && typeof item === 'object')) {
          input.dataset.json = xml ? 'xml' : Array.isArray(value) ? 'list' : 'object';
          input.title = xml ? 'Enter a JSON list or XML' : Array.isArray(value) ? 'Enter a JSON list' : 'Enter a JSON object';
          input.value = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
        } else {
          input.value = value.map(item => item === null ? '' : String(item)).join('\n');
          input.title = 'One item per line';
        }
      } else {
        input = document.createElement('input');
        if (typeof value === 'boolean') {
          input.type = 'checkbox';
          input.checked = value;
          label.classList.add('checkbox-label');
        } else {
          input.className = 'text-input';
          input.type = typeof value === 'number' ? 'number' : 'text';
          if (typeof value === 'number') input.step = 'any';
          input.value = value === null ? '' : String(value);
          if (value === null) input.placeholder = 'Empty';
        }
      }
      input.dataset.parameter = name;
      input.disabled = locked;
      input.setAttribute('aria-label', `${kind} ${name}`);
      label.append(input);
      return label;
    });
    fields.replaceChildren(...rows);
  };
}
