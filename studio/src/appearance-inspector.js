import { appearanceFields, appearanceKinds, hasVectorFill } from './vector-style.js';

export function createAppearanceInspector(root, onEdit) {
  const controls = [];
  const fillColorLabel = root.querySelector('#fill-color-label');
  for (const [property, kinds] of Object.entries(appearanceKinds)) {
    const section = root.querySelector(`[data-appearance="${property}"]`);
    const type = section.querySelector('select');
    for (const [value, kind] of Object.entries(kinds)) type.add(new Option(kind.label, value));
    const fields = section.querySelector('.field-row');
    const names = new Set(Object.values(kinds).flatMap(kind => kind.fields));
    const inputs = new Map();
    for (const name of names) {
      const field = appearanceFields[name];
      const label = document.createElement('label');
      label.className = 'field-label';
      label.textContent = field.label;
      const input = document.createElement('input');
      input.id = `${property}-${name}`;
      const numeric = typeof field.value === 'number';
      input.className = numeric ? 'text-input' : 'color-input';
      input.type = numeric ? 'number' : 'color';
      input.dataset.field = name;
      if (numeric) {
        input.min = field.min;
        input.max = field.max;
        input.step = 'any';
      }
      label.append(input);
      fields.append(label);
      inputs.set(name, input);
    }
    const control = { property, kinds, type, section, inputs, current: null };
    section.addEventListener('change', event => {
      if (event.target.disabled || event.target.dataset.property) return;
      if (!type.value) return onEdit(property, null);
      if (type === event.target) return onEdit(property, { ...control.current, type: type.value });
      const input = event.target;
      const value = input.type === 'number' ? input.valueAsNumber : input.value;
      onEdit(property, { ...control.current, [input.dataset.field]: value });
    });
    controls.push(control);
  }

  return function render(element, pose) {
    fillColorLabel.textContent = pose.gradient ? 'Start color' : 'Fill color';
    for (const control of controls) {
      const { property, kinds, type, section, inputs } = control;
      section.hidden = property === 'gradient' && !hasVectorFill(element);
      const current = pose[property];
      control.current = current;
      type.value = current?.type ?? '';
      const names = current ? kinds[current.type].fields : [];
      for (const [name, input] of inputs) {
        const visible = names.includes(name);
        input.parentElement.hidden = !visible;
        input.required = visible && input.type === 'number';
        if (visible) input.value = current[name];
      }
    }
  };
}
