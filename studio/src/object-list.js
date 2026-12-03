import { maskSources } from './masks.js';
import { displayUnits } from './groups.js';
import { findElementLayer, orderedSceneElements } from './model.js';
import { validateButtonAction } from './project-io.js';

export function renderObjects(panel, project, scene, selectedIds, select, locked) {
  const previous = panel.contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;
  panel.replaceChildren();
  const sources = maskSources(scene);
  for (const unit of displayUnits(orderedSceneElements(scene)).reverse()) {
    if (unit.length > 1) {
      const group = document.createElement('button');
      group.type = 'button';
      group.dataset.focusKey = 'group:' + unit[0].groupId;
      group.className = 'element-entry group-entry';
      group.textContent = `Group · ${unit[0].name} + ${unit.length - 1}`;
      group.setAttribute('aria-pressed', String(unit.every(item => selectedIds.includes(item.id))));
      group.disabled = locked;
      group.addEventListener('click', event => select(unit, event.shiftKey));
      panel.append(group);
    }
    for (const element of [...unit].reverse()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.focusKey = 'object:' + element.id;
      const active = selectedIds.includes(element.id);
      button.className = `element-entry${active ? ' is-active' : ''}${unit.length > 1 ? ' group-member' : ''}`;
      button.setAttribute('aria-pressed', String(active));
      button.disabled = locked;
      button.addEventListener('click', event => select([element], event.shiftKey));
      const label = document.createElement('span');
      label.className = 'entry-label';
      label.textContent = element.name;
      const layer = findElementLayer(scene, element);
      const kind = document.createElement('span');
      kind.className = 'entry-kind';
      const type = element.control ?? element.type;
      kind.textContent = layer ? `${type} · ${layer.name}` : type;
      if (sources.has(element.id)) kind.textContent += ' · Mask';
      if (element.maskId) kind.textContent += ' · Clipped';
      button.append(label, kind);
      if (element.buttonAction) {
        const check = validateButtonAction(element.buttonAction, scene, project);
        const badge = document.createElement('span');
        badge.className = `entry-badge${check.valid ? '' : ' is-invalid'}`;
        badge.textContent = check.valid ? 'BTN' : 'BTN!';
        badge.title = check.valid ? `Button: ${element.buttonAction.type}` : check.message;
        button.append(badge);
      }
      panel.append(button);
    }
  }
  if (previous) {
    const next = [...panel.children].find(button => button.dataset.focusKey === previous);
    (next ?? panel.firstElementChild ?? document.querySelector('#tab-objects')).focus();
  }
}
