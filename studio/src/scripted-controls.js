// Loaded before a scripted Preview starts, only when the movie contains Studio controls.
// The native widget owns input and focus. ActionScript sees the placed MovieClip as the
// component and can read/write its parameters before its first frame is painted.
import { createControlWidget } from '../../swooflib/control-widget.js';

const instances = new WeakMap();
const groups = new WeakMap();
let groupId = 0;

function ownerScope(owner) {
  if (!groups.has(owner)) groups.set(owner, { id: `control-group-${++groupId}`, radios: new Set() });
  return groups.get(owner);
}

function* liveRadios(scope) {
  for (const ref of scope.radios) {
    const member = ref.deref();
    if (member && !member._swoofDetached) yield member;
    else scope.radios.delete(ref);
  }
}

export function install(clip, definition, name, owner, runActions, resolveVariable, resolveContent) {
  if (instances.has(clip)) return;
  const scope = ownerScope(owner);
  const parameters = structuredClone(definition.parameters);
  const radio = definition.kind === 'RadioButton';
  const listeners = new Map();
  let boundValue;
  let widget;
  let syncing = false;
  const writeVariable = () => {
    const binding = definition.variable && resolveVariable();
    if (binding && widget && !syncing && !clip._swoofDetached && binding.object !== clip)
      binding.object[binding.key] = boundValue = widget.getValue();
  };
  function selectRadio() {
    if (!radio || !widget.getProperties().selected) return;
    for (const other of liveRadios(scope)) {
      if (other !== clip && other.groupName === clip.groupName && other.selected) other.selected = false;
    }
  }
  function radioGroup(groupName) {
    if (!groupName || groupName in owner) return;
    const members = () => [...liveRadios(scope)].filter(member => member.groupName === groupName);
    const group = {};
    Object.defineProperty(group, 'selectedData', {
      get() { return members().find(member => member.selected)?.data; },
      set(data) { for (const member of members()) member.selected = member.data === data; },
    });
    owner[groupName] = group;
  }
  function onEvent(type, properties) {
    if (clip._swoofDetached) return;
    Object.assign(parameters, properties);
    selectRadio();
    writeVariable();
    if (definition.kind === 'ScrollBar' && type === 'scroll') {
      const target = owner[properties.scrollTargetName];
      const field = instances.get(target)?.widget.node.querySelector('textarea,[data-scroll-content]') ?? target?._swoofOverlayElement;
      if (field) field[properties.horizontal ? 'scrollLeft' : 'scrollTop'] = properties.scrollPosition;
    }
    const event = { type, target: clip };
    for (const listener of [...(listeners.get(type) ?? [])]) {
      if (typeof listener === 'function') listener.call(clip, event);
      else listener?.[type]?.call(listener, event);
    }
    runActions(type);
  }
  widget = createControlWidget(definition.kind, parameters, { name, groupScope: scope.id, onEvent, resolveContent });
  if (radio) scope.radios.add(new WeakRef(clip));
  const setValue = value => {
    widget.setValue(value);
    Object.assign(parameters, widget.getProperties());
    selectRadio();
    writeVariable();
  };
  function syncVariable() {
    if (!definition.variable || syncing || clip._swoofDetached) return;
    const binding = resolveVariable();
    if (!binding || binding.object === clip) return;
    syncing = true;
    try {
      const value = binding.object[binding.key];
      if (value === undefined) binding.object[binding.key] = boundValue = widget.getValue();
      else if (!Object.is(value, boundValue)) {
        boundValue = value;
        widget.setValue(value);
        Object.assign(parameters, widget.getProperties());
        selectRadio();
      }
    } finally { syncing = false; }
  }
  // Reading through the widget exposes normalized selection/value to scripts immediately.
  const keys = new Set([...Object.keys(parameters), ...Object.keys(widget.getProperties())]);
  for (const key of keys) {
    Object.defineProperty(clip, key, { enumerable: true, configurable: true,
      get() {
        syncVariable();
        if (radio && key === 'selectedData') return owner[parameters.groupName]?.selectedData;
        return widget.getProperties()[key];
      },
      set(value) {
        if (radio && key === 'selectedData' && owner[parameters.groupName]) {
          owner[parameters.groupName].selectedData = value;
          return;
        }
        parameters[key] = value;
        widget.setParameters(parameters);
        Object.assign(parameters, widget.getProperties());
        if (radio && key === 'groupName') radioGroup(value);
        if (radio && (key === 'selected' || key === 'groupName')) selectRadio();
        writeVariable();
      },
    });
  }
  clip.getValue = () => { syncVariable(); return widget.getValue(); };
  clip.setValue = setValue;
  clip.addEventListener = (type, listener) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(listener);
  };
  clip.removeEventListener = (type, listener) => listeners.get(type)?.delete(listener);
  if (radio) {
    radioGroup(parameters.groupName);
    selectRadio();
  }
  function update() {
    syncVariable();
    if (definition.kind === 'ProgressBar' && parameters.source) {
      const source = owner[parameters.source];
      const total = source?.getBytesTotal?.();
      const percent = source?.percentLoaded ?? (total > 0 ? 100 * source.getBytesLoaded() / total : undefined);
      if (Number.isFinite(percent) && percent !== widget.getValue()) setValue(percent);
    }
  }
  instances.set(clip, { widget, update });
  syncVariable();
}

export function refresh(clip) {
  const instance = instances.get(clip);
  if (!instance) return null;
  instance.update();
  return instance.widget.node;
}
