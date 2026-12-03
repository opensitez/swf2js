import { controlDefinitions } from '../../swooflib/control-definitions.js';
import { authoredEventActions, normalizeEvents, objectAction } from './frame-events.js';
import { defaultScriptVersion } from './script-editor.js';
import { scriptUseCount } from './scripts.js';

export function createEventEditor({ project, commit, editScript, makeId }) {
  const dialog = document.querySelector('#event-editor');
  const trigger = dialog.querySelector('#event-trigger');
  const list = dialog.querySelector('#event-actions');
  const error = dialog.querySelector('[role=alert]');
  let timeline, frame, drafts, source;
  // Script edits made in this dialog: script ID → the script as it will be saved.
  let scriptDrafts = new Map();
  const scriptFor = id => scriptDrafts.get(id) ?? project.scripts?.find(item => item.id === id);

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
        // ActionScript: opened in the script editor; it can be reordered or removed.
        const script = scriptFor(action.script);
        const label = document.createElement('span');
        label.className = 'event-script';
        const name = script?.name ?? action.script;
        label.textContent = `Run script: ${name}${scriptDrafts.has(action.script) ? ' (edited)' : ''}`;
        row.append(label, button('Edit', `Edit script ${name}`, async () => {
          const uses = scriptDrafts.has(action.script) ? 1 : scriptUseCount(project, action.script);
          const title = `${name} · ActionScript${uses > 1 ? ` (used in ${uses} places; changes apply here only)` : ''}`;
          const result = await editScript(scriptFor(action.script), title);
          if (result) {
            const base = scriptFor(action.script);
            // The import stores identical scripts once. When other places run this one, the edit
            // becomes a copy for this action only, so nothing else changes behind the author's back.
            const id = !scriptDrafts.has(base.id) && scriptUseCount(project, base.id) > 1 ? makeId('script') : base.id;
            // An edited imported script becomes ActionScript, keeping its ID (or its name) and SWF version.
            scriptDrafts.set(id, {
              id, ...(base.name ? { name: base.name } : {}), language: 'actionscript', swfVersion: base.swfVersion, code: result.code,
            });
            action.script = id;
          }
          render(index);
        }, !script));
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
  dialog.querySelector('#event-add-script').onclick = async () => {
    const id = makeId('script');
    const script = { id, name: source ? `${source.name} ${trigger.value}` : `${timeline.name} frame ${frame}`, language: 'actionscript', swfVersion: defaultScriptVersion(project), code: '' };
    const result = await editScript(script, `${script.name} · ActionScript`);
    if (!result) return;
    scriptDrafts.set(id, { ...script, code: result.code });
    current().push({ type: 'script', script: id });
    render(current().length - 1);
  };
  dialog.querySelector('#event-cancel').onclick = () => dialog.close();
  dialog.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const events = (timeline.events ?? []).filter(item => source
      ? item.source !== source.id
      : item.trigger !== 'timelineStart' && item.frame !== frame);
    for (const [type, actions] of Object.entries(drafts)) {
      if (!actions.length) continue;
      if (source) events.push({ trigger: type, source: source.id, actions });
      else events.push(type === 'timelineStart' ? { trigger: type, actions } : { trigger: type, frame, actions });
    }
    const scripts = project.scripts;
    if (scriptDrafts.size) {
      const kept = (scripts ?? []).map(item => scriptDrafts.get(item.id) ?? item);
      const added = [...scriptDrafts.values()].filter(item => !scripts?.some(existing => existing.id === item.id)
        && Object.values(drafts).some(actions => actions.some(action => action.script === item.id)));
      project.scripts = [...kept, ...added];
    }
    try {
      const next = normalizeEvents(events, timeline, project);
      if (next.length) timeline.events = next;
      else delete timeline.events;
      dialog.close();
      commit();
    } catch (err) {
      if (scripts) project.scripts = scripts;
      else delete project.scripts;
      error.textContent = err.message;
    }
  };
  return function open(owner, at, type = 'frameEnter', control = null) {
    timeline = owner;
    frame = at;
    source = control;
    scriptDrafts = new Map();
    dialog.querySelector('h2').textContent = `${source?.name ?? timeline.name} · Actions`;
    const kinds = source ? controlDefinitions[source.control].events : ['frameEnter', 'timelineStart'];
    const names = { frameEnter: `On entering frame ${frame}`, timelineStart: 'On timeline start' };
    trigger.replaceChildren(...kinds.map(kind => new Option(names[kind] ?? `On ${kind}`, kind)));
    trigger.value = kinds.includes(type) ? type : kinds[0];
    drafts = Object.fromEntries(kinds.map(kind => [kind,
      structuredClone(timeline.events?.find(item => item.trigger === kind &&
        (source ? item.source === source.id : kind === 'timelineStart' || item.frame === frame))?.actions ?? [])]));
    render();
    dialog.showModal();
  };
}
