// A small RFC 6902 subset (add, replace, remove) shared by the editor journal and the server.
// Studio's journal emits coarse part-level operations, so paths stay short.

function decodePointer(path) {
  if (path === '') return [];
  if (typeof path !== 'string' || path[0] !== '/') throw new Error(`Invalid JSON Pointer "${path}"`);
  return path.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function encodeSegment(segment) {
  return String(segment).replace(/~/g, '~0').replace(/\//g, '~1');
}

export function pointer(...segments) {
  return segments.map(segment => '/' + encodeSegment(segment)).join('');
}

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/** Apply operations to a deep copy of `document` and return the copy. */
export function applyPatch(document, ops) {
  if (!Array.isArray(ops)) throw new Error('A patch must be an array of operations');
  let root = structuredClone(document);
  for (const op of ops) {
    if (!op || !['add', 'replace', 'remove'].includes(op.op)) throw new Error(`Unsupported patch operation "${op?.op}"`);
    const path = decodePointer(op.path);
    if (path.some(segment => UNSAFE.has(segment))) throw new Error('Unsafe patch path');
    if (!path.length) {
      if (op.op === 'remove') throw new Error('Cannot remove the document root');
      root = structuredClone(op.value);
      continue;
    }
    const key = path.at(-1);
    let parent = root;
    for (const segment of path.slice(0, -1)) {
      parent = Array.isArray(parent) ? parent[Number(segment)] : parent?.[segment];
      if (parent === null || typeof parent !== 'object') throw new Error(`Patch path "${op.path}" does not exist`);
    }
    if (Array.isArray(parent)) {
      const index = key === '-' ? parent.length : Number(key);
      if (!Number.isInteger(index) || index < 0 || index > parent.length ||
          (op.op !== 'add' && index >= parent.length)) throw new Error(`Patch index "${op.path}" is out of range`);
      if (op.op === 'add') parent.splice(index, 0, structuredClone(op.value));
      else if (op.op === 'replace') parent[index] = structuredClone(op.value);
      else parent.splice(index, 1);
    } else {
      if (op.op !== 'add' && !Object.hasOwn(parent, key)) throw new Error(`Patch path "${op.path}" does not exist`);
      if (op.op === 'remove') delete parent[key];
      else parent[key] = structuredClone(op.value);
    }
  }
  return root;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Diff two serialized Studio documents at part level: top-level fields, and individual
 * scenes, symbols, or scripts when their ID order is unchanged.
 */
export function diffDocuments(before, after) {
  const ops = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const path = pointer(key);
    if (!(key in after)) { ops.push({ op: 'remove', path }); continue; }
    if (!(key in before)) { ops.push({ op: 'add', path, value: after[key] }); continue; }
    if (same(before[key], after[key])) continue;
    const a = before[key], b = after[key];
    if ((key === 'scenes' || key === 'symbols' || key === 'scripts') && Array.isArray(a) && Array.isArray(b) &&
        a.length === b.length && a.every((part, i) => part?.id === b[i]?.id)) {
      b.forEach((part, i) => { if (!same(a[i], part)) ops.push({ op: 'replace', path: pointer(key, i), value: part }); });
    } else {
      ops.push({ op: 'replace', path, value: b });
    }
  }
  return ops;
}
