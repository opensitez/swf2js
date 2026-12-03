import { authoredEventActions, normalizeEvents, objectAction } from './frame-events.js';

export function createEventEditor({ project, commit }) {
  const dialog = document.querySelector('#event-editor');
  const trigger = dialog.querySelector('#event-trigger');
  const list = dialog.querySelector('#event-actions');
  const error = dialog.querySelector('[role=alert]');
  let timeline, frame, drafts;

  function current() { return drafts[trigger.value]; }
  function button(label, title, operation, disabled = false) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'small-button';
    node.textContent = label;
    node.setAttribute('aria-label', title);
    node.title = title;
    node.disabled = disabled;
    node.onclick = operation;
    return node;
  }
  function select(label, choices, value, change) {
    const node = document.createElement('select');
    node.className = 'text-input';
    node.setAttribute('aria-label', label);
    node.replaceChildren(...choices.map(([id, name]) => new Option(name, id)));
    node.value = value;
    node.onchange = () => change(node.value);
    return node;
  }
  function defaultAction(type) {
    const action = { type };
    if (objectAction(type)) action.target = timeline.elements[0]?.id ?? '';
    if (type === 'gotoScene') action.target = project.scenes[0].id;
    if (type === 'gotoFrame') action.target = frame;
    return action;
  }
  function render(focusIndex) {
    error.textContent = '';
    const actions = current();
    list.replaceChildren(...actions.map((action, index) => {
      const row = document.createElement('li');
      row.className = 'event-row';
      if (action.type === 'script') {
        // Imported ActionScript: shown read-only; it can be reordered or removed.
        const script = project.scripts?.find(item => item.id === action.script);
        const label = document.createElement('span');
        label.className = 'event-script';
        label.textContent = `Run script: ${script?.name ?? action.script}`;
        if (script?.source) label.title = script.source.slice(0, 4000);
        row.append(label);
      } else {
        row.append(select('Action ' + (index + 1), Object.entries(authoredEventActions), action.type, type => {
          actions[index] = defaultAction(type);
          render(index);
        }));
      }
      if (objectAction(action.type) || action.type === 'gotoScene') {
        const items = action.type === 'gotoScene' ? project.scenes : timeline.elements;
        const options = items.map(item => [item.id, item.name]);
        if (!options.length) options.push(['', 'No objects in this timeline']);
        row.append(select('Destination', options, action.target, id => { action.target = id; }));
      }
      if (action.type === 'gotoFrame') {
        const input = document.createElement('input');
        Object.assign(input, { type: 'number', min: 1, max: timeline.durationFrames, value: action.target, className: 'text-input' });
        input.setAttribute('aria-label', 'Destination frame');
        input.oninput = () => { action.target = input.valueAsNumber; };
        row.append(input);
      }
      if (action.type === 'gotoFrame' || action.type === 'gotoScene') {
        row.append(select('Playback after jump', [['stop', 'Jump and stop'], ['play', 'Jump and play']],
          action.play ? 'play' : 'stop', value => { action.play = value === 'play'; }));
      }
      const tools = document.createElement('div');
      tools.className = 'event-row-tools';
      function move(delta) {
        actions.splice(index + delta, 0, actions.splice(index, 1)[0]);
        render(index + delta);
      }
      tools.append(button('↑', 'Move action up', () => move(-1), !index),
        button('↓', 'Move action down', () => move(1), index === actions.length - 1),
        button('Remove', 'Remove action', () => { actions.splice(index, 1); render(Math.min(index, actions.length - 1)); }));
      row.append(tools);
      return row;
    }));
    dialog.querySelector('#event-empty').hidden = actions.length > 0;
    if (Number.isInteger(focusIndex)) (list.children[focusIndex]?.firstElementChild ?? dialog.querySelector('#event-add')).focus();
  }
  trigger.onchange = render;
  dialog.querySelector('#event-add').onclick = () => { current().push({ type: 'stop' }); render(current().length - 1); };
  dialog.querySelector('#event-cancel').onclick = () => dialog.close();
  dialog.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const events = (timeline.events ?? []).filter(item => item.trigger !== 'timelineStart' && item.frame !== frame);
    for (const [type, actions] of Object.entries(drafts)) {
      if (actions.length) events.push(type === 'timelineStart' ? { trigger: type, actions } : { trigger: type, frame, actions });
    }
    try {
      const next = normalizeEvents(events, timeline, project);
      if (next.length) timeline.events = next;
      else delete timeline.events;
      dialog.close();
      commit();
    } catch (err) { error.textContent = err.message; }
  };
  return function open(owner, at, type = 'frameEnter') {
    timeline = owner;
    frame = at;
    dialog.querySelector('h2').textContent = `${timeline.name} · Actions`;
    trigger.options[0].text = `On entering frame ${frame}`;
    trigger.value = type;
    drafts = Object.fromEntries(['frameEnter', 'timelineStart'].map(kind => [kind,
      structuredClone(timeline.events?.find(item => item.trigger === kind && (kind === 'timelineStart' || item.frame === frame))?.actions ?? [])]));
    render();
    dialog.showModal();
  };
}
