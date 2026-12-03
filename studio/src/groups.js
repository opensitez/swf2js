// Layer-local display groups share a contiguous stacking position. Member IDs
// and tracks stay intact so actions and keyframes survive grouping/ungrouping.
export function groupMembers(scene, element) {
  if (!element.groupId) return [element];
  return scene.elements.filter(item => item.groupId === element.groupId);
}

export function displayUnits(elements) {
  const units = [];
  const groups = new Map();
  for (const element of elements) {
    let unit = element.groupId && groups.get(element.groupId);
    if (!unit) {
      unit = [];
      units.push(unit);
      if (element.groupId) groups.set(element.groupId, unit);
    }
    unit.push(element);
  }
  return units;
}

function writeLayerOrder(scene, layerId, ordered) {
  let index = 0;
  scene.elements = scene.elements.map(item => item.layerId === layerId ? ordered[index++] : item);
}

export function pruneGroups(scene) {
  const counts = new Map();
  for (const item of scene.elements) {
    if (item.groupId) counts.set(item.groupId, (counts.get(item.groupId) ?? 0) + 1);
  }
  for (const item of scene.elements) {
    if (counts.get(item.groupId) === 1) delete item.groupId;
  }
}

function editableLayer(scene, members) {
  const layer = scene.layers.find(item => item.id === members[0]?.layerId);
  if (!layer || members.some(item => item.layerId !== layer.id)) throw new Error('Select objects on the same layer');
  if (layer.locked) throw new Error('Unlock the layer before editing its objects');
  return layer;
}

export function groupElements(scene, members, groupId) {
  const layer = editableLayer(scene, members);
  if (members.length < 2) throw new Error('Select at least two objects to group');
  const chosen = new Set(members);
  const siblings = scene.elements.filter(item => item.layerId === layer.id);
  const slot = siblings.findLastIndex(item => chosen.has(item));
  const ordered = siblings.filter(item => chosen.has(item));
  for (const item of ordered) item.groupId = groupId;
  const rest = siblings.slice(0, slot).filter(item => !chosen.has(item));
  const order = [...rest, ...ordered, ...siblings.slice(slot + 1)];
  // If only part of another group was selected, keep its remaining members together.
  writeLayerOrder(scene, layer.id, displayUnits(order).flat());
  pruneGroups(scene);
}

export function ungroupElements(scene, members) {
  editableLayer(scene, members);
  const ids = new Set(members.map(item => item.groupId).filter(Boolean));
  for (const item of scene.elements) {
    if (ids.has(item.groupId)) delete item.groupId;
  }
}

// A selected group moves across its siblings as one unit. An individual
// member moves within its group. Return false when already at the boundary.
export function reorderElements(scene, members, direction) {
  const layer = editableLayer(scene, members);
  const siblings = scene.elements.filter(item => item.layerId === layer.id);
  const chosen = new Set(members);
  const units = displayUnits(siblings);
  let order = units;
  let selected = units.filter(unit => unit.some(item => chosen.has(item)));
  if (selected.length === 1 && selected[0].length > members.length) {
    order = selected[0];
    selected = members;
  } else if (selected.some(unit => !unit.every(item => chosen.has(item)))) {
    throw new Error('Select complete groups to change their stacking order');
  }
  const moving = new Set(selected);
  let changed = false;
  for (let step = 0; step < order.length; step++) {
    const i = direction === 1 ? order.length - 1 - step : step;
    const next = i + direction;
    if (next < 0 || next >= order.length || !moving.has(order[i]) || moving.has(order[next])) continue;
    [order[i], order[next]] = [order[next], order[i]];
    changed = true;
  }
  if (changed) writeLayerOrder(scene, layer.id, units.flat());
  return changed;
}

export function groupTransformSources(members) {
  return members.flatMap(element => [element, ...element.keyframes].map(target => ({
    target, x: target.x ?? element.x, y: target.y ?? element.y,
    scaleX: target.scaleX ?? element.scaleX, scaleY: target.scaleY ?? element.scaleY,
    rotation: target.rotation ?? element.rotation,
  })));
}

// Apply the same world-space similarity transform to every pose. A uniform
// scale and rotation preserve tween paths, including skewed or rotated art.
export function transformMembers(sources, center, offset, scale, angle, stage) {
  const c = Math.cos(angle) * scale, s = Math.sin(angle) * scale;
  const updates = [];
  for (const source of sources) {
    const dx = source.x - center.x, dy = source.y - center.y;
    const pose = {
      x: center.x + c * dx - s * dy + offset.x,
      y: center.y + s * dx + c * dy + offset.y,
      scaleX: source.scaleX * scale,
      scaleY: source.scaleY * scale,
      rotation: source.rotation + angle * 180 / Math.PI,
    };
    if (Math.abs(pose.x) > stage.width * 4 || Math.abs(pose.y) > stage.height * 4 ||
        pose.scaleX < 0.01 || pose.scaleY < 0.01 || pose.scaleX > 100 || pose.scaleY > 100 ||
        Math.abs(pose.rotation) > 36000) return false;
    updates.push(pose);
  }
  updates.forEach((pose, i) => Object.assign(sources[i].target, pose));
  return true;
}
