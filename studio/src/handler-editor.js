// Button conditions belong to the shared definition; clip events belong to one placement.
// Keep each SWF handler's event mask, key code and ordering together while editing its code.
import { BUTTON_TRIGGERS, CLIP_TRIGGERS } from './scripts.js';
import { applyScriptDrafts, editAttachedScript } from './script-editor.js';

export function createHandlerEditor(context) {
  const dialog = document.querySelector('#handler-editor');
  const list = dialog.querySelector('#handler-list');
  const add = dialog.querySelector('#handler-add');
  const addInit = dialog.querySelector('#handler-add-init');
  const error = dialog.querySelector('#handler-error');
  let owner, kind, handlers, initializer, drafts;

  function button(text, fn) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'small-button';
    node.textContent = text;
    node.onclick = fn;
    return node;
  }
  function edit(id, label) {
    return editAttachedScript(context, drafts, id, owner.name + ' ' + label);
  }
  function codeRow(title, id, set, remove) {
    const row = document.createElement('div');
    row.className = 'object-arrange';
    row.append(title, button('Edit script…', async () => {
      const changed = await edit(id, title.textContent);
      if (changed) { set(changed); render(); }
    }), button('Remove', () => { remove(); render(); }));
    return row;
  }
  function eventRow(handler, index) {
    const group = document.createElement('fieldset');
    group.className = 'property-group';
    const legend = document.createElement('legend');
    legend.textContent = 'Handler ' + (index + 1);
    const options = document.createElement('details');
    const summary = document.createElement('summary');
    options.append(summary);
    const keyLabel = document.createElement('label');
    keyLabel.className = 'field-label';
    keyLabel.textContent = 'Flash key code';
    const key = document.createElement('input');
    Object.assign(key, { className: 'text-input', type: 'number', min: 1, max: kind === 'button' ? 127 : 255, step: 1,
      value: handler.key ?? 13, required: true });
    key.oninput = () => { handler.key = key.valueAsNumber; };
    keyLabel.append(key);
    function update() {
      summary.textContent = handler.on.join(', ') || 'Choose events';
      keyLabel.hidden = key.disabled = !handler.on.includes('keyPress');
      if (!key.disabled && handler.key == null) handler.key = Number(key.value);
    }
    for (const name of kind === 'button' ? BUTTON_TRIGGERS : CLIP_TRIGGERS) {
      const label = document.createElement('label');
      label.className = 'field-label checkbox-label';
      const check = document.createElement('input');
      Object.assign(check, { type: 'checkbox', checked: handler.on.includes(name) });
      check.onchange = () => {
        handler.on = check.checked ? [...handler.on, name] : handler.on.filter(event => event !== name);
        if (!handler.on.includes('keyPress')) delete handler.key;
        update();
      };
      label.append(check, name);
      options.append(label);
    }
    update();
    group.append(legend, codeRow(options, handler.script, id => { handler.script = id; }, () => handlers.splice(index, 1)), keyLabel);
    return group;
  }
  function render() {
    error.textContent = '';
    list.replaceChildren(...handlers.map(eventRow));
    if (initializer) {
      const label = document.createElement('strong');
      label.textContent = 'Initialization (#initclip)';
      list.append(codeRow(label, initializer, id => { initializer = id; }, () => { initializer = null; }));
    }
    if (!list.children.length) list.textContent = 'No scripts attached.';
    add.hidden = kind === 'symbol';
    addInit.hidden = kind === 'clip' || !!initializer || (kind === 'button' && !owner.initScript);
  }
  add.onclick = async () => {
    const trigger = kind === 'button' ? 'release' : 'load';
    const script = await edit(null, trigger);
    if (script) { handlers.push({ on: [trigger], script }); render(); }
  };
  addInit.onclick = async () => {
    const script = await edit(null, '#initclip');
    if (script) { initializer = script; render(); }
  };
  dialog.querySelector('#handler-cancel').onclick = () => dialog.close();
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    if (handlers.some(handler => !handler.on.length)) {
      error.textContent = 'Choose at least one event for each handler.';
      return;
    }
    const ids = new Set(handlers.map(handler => handler.script));
    if (initializer) ids.add(initializer);
    applyScriptDrafts(context.project, drafts, ids);
    if (handlers.length) owner.scriptEvents = handlers;
    else delete owner.scriptEvents;
    if (kind !== 'clip') {
      if (initializer) owner.initScript = initializer;
      else { delete owner.initScript; delete owner.initAt; }
    }
    dialog.close();
    context.commit();
  };
  return (target, type) => {
    owner = target;
    kind = type;
    handlers = structuredClone(owner.scriptEvents ?? []);
    initializer = kind === 'clip' ? null : owner.initScript;
    drafts = new Map();
    dialog.querySelector('h2').textContent = owner.name + (kind === 'clip' ? ' · Instance scripts' : ' · Symbol scripts');
    render();
    dialog.showModal();
  };
}
