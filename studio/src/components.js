// Flash UI components (studiospec/controls.md). A component is a library symbol plus ActionScript
// classes compiled into the SWF; each placed instance carries its parameters in a clip handler that
// Flash generated from the Component Inspector: `onClipEvent (initialize)` for Flash MX components,
// `onClipEvent (construct)` for version 2. That handler is only constant assignments, so Studio keeps
// it as data (`element.component`) and regenerates the bytecode for Preview.

import { CONTROL_KINDS } from '../../swooflib/control-definitions.js';
export { CONTROL_KINDS };
const KIND_SET = new Set(CONTROL_KINDS);
// Linkage spellings that differ from the kind.
const ALIASES = {
  PushButton: 'Button', ListBox: 'List', UIScrollBar: 'ScrollBar', HScrollBar: 'ScrollBar', VScrollBar: 'ScrollBar',
  SimpleButton: 'Button', UILoader: 'Loader',
};
export const COMPONENT_EVENTS = ['initialize', 'construct'];
const MAX_PARAMETERS = 200;
const MAX_ARRAY = 10000;

/**
 * The component a linkage name stands for: `FRadioButtonSymbol` (Flash MX) or `CheckBox` (version
 * 2). Returns null for other symbols, including the `__Packages.mx.controls.*` holders, which only
 * carry class code and are never placed.
 */
export function componentKind(linkage) {
  if (typeof linkage !== 'string') return null;
  let match = /^F([A-Za-z]+)Symbol$/.exec(linkage);
  if (match) {
    const kind = ALIASES[match[1]] ?? match[1];
    return KIND_SET.has(kind) ? { kind, generation: 'mx' } : null;
  }
  match = /^(?:mx\.(?:controls|containers)\.)?([A-Za-z]+)$/.exec(linkage);
  if (!match) return null;
  const kind = ALIASES[match[1]] ?? match[1];
  // SimpleButton is v2's internal button base; it is a component only through its subclasses.
  if (match[1] === 'SimpleButton') return null;
  return KIND_SET.has(kind) ? { kind, generation: 'v2' } : null;
}

// ---- Bytecode ↔ parameters ----

const OP = { End: 0x00, SetVariable: 0x1d, GetVariable: 0x1c, SetMember: 0x4f, InitArray: 0x42, InitObject: 0x43, ConstantPool: 0x88, Push: 0x96 };

function readString(bytes, at) {
  let end = at;
  while (end < bytes.length && bytes[end] !== 0) end++;
  if (end >= bytes.length) return null;
  return { value: new TextDecoder().decode(bytes.subarray(at, end)), next: end + 1 };
}

/** Values one Push action places on the stack, or null for kinds parameters never use. */
const pushWidths = { 1: 4, 2: 0, 3: 0, 5: 1, 6: 8, 7: 4, 8: 1, 9: 2 };
function pushValues(bytes, start, end, pool, view) {
  const values = [];
  let at = start;
  while (at < end) {
    const type = bytes[at++];
    if (at + (pushWidths[type] ?? 0) > end) return null;
    if (type === 0) {
      const text = readString(bytes, at);
      if (!text || text.next > end) return null;
      values.push(text.value); at = text.next;
    } else if (type === 1) { values.push(view.getFloat32(at, true)); at += 4; }
    else if (type === 2) values.push(null);
    else if (type === 3) values.push(undefined);
    else if (type === 5) values.push(bytes[at++] !== 0);
    else if (type === 6) {
      // SWF doubles store their two 32-bit halves high word first.
      const swapped = new DataView(new ArrayBuffer(8));
      swapped.setUint32(0, view.getUint32(at + 4, true), true);
      swapped.setUint32(4, view.getUint32(at, true), true);
      values.push(swapped.getFloat64(0, true)); at += 8;
    } else if (type === 7) { values.push(view.getInt32(at, true)); at += 4; }
    else if (type === 8) { if (bytes[at] >= pool.length) return null; values.push(pool[bytes[at++]]); }
    else if (type === 9) { const index = view.getUint16(at, true); if (index >= pool.length) return null; values.push(pool[index]); at += 2; }
    else return null; // registers (4) belong to code, not parameters
  }
  return at === end ? values : null;
}

const isPrimitive = value => value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));

/**
 * Decode constant assignments, including nested list and object literals and assignments to array indices.
 * Returns the parameters in assignment order, or null when the handler does anything else.
 */
export function decodeComponentParameters(bytecode) {
  const bytes = bytecode instanceof Uint8Array ? bytecode : new Uint8Array(bytecode);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parameters = {};
  let pool = [];
  const stack = [];
  const isLiteral = item => item && !item.name && (item.composite || isPrimitive(item.value));
  let at = 0;
  let count = 0;
  while (at < bytes.length) {
    const code = bytes[at++];
    if (code === OP.End) break;
    let length = 0;
    if (code >= 0x80) {
      if (at + 2 > bytes.length) return null;
      length = view.getUint16(at, true); at += 2;
    }
    const end = at + length;
    if (end > bytes.length) return null;
    if (code === OP.ConstantPool) {
      if (length < 2) return null;
      const size = view.getUint16(at, true);
      let cursor = at + 2;
      pool = [];
      for (let i = 0; i < size; i++) {
        const text = readString(bytes, cursor);
        if (!text || text.next > end) return null;
        pool.push(text.value); cursor = text.next;
      }
    } else if (code === OP.Push) {
      const values = pushValues(bytes, at, end, pool, view);
      if (!values) return null;
      stack.push(...values.map(value => ({ value })));
    } else if (code === OP.InitArray || code === OP.InitObject) {
      const size = stack.pop()?.value;
      const required = code === OP.InitArray ? size : 2 * size;
      if (!Number.isInteger(size) || size < 0 || size > MAX_ARRAY || required > stack.length) return null;
      let depth = 1;
      const items = [];
      for (let i = 0; i < size; i++) {
        const item = stack.pop();
        if (!isLiteral(item)) return null;
        depth = Math.max(depth, (item.depth ?? 0) + 1);
        if (depth > 16) return null;
        if (code === OP.InitObject) {
          const key = stack.pop()?.value;
          if (typeof key !== 'string') return null;
          items.push([key, item.value]);
        } else items.push(item.value);
      }
      stack.push({ value: code === OP.InitArray ? items : Object.fromEntries(items), composite: true, depth });
    } else if (code === OP.GetVariable) {
      const name = stack.pop()?.value;
      if (typeof name !== 'string' || !Object.hasOwn(parameters, name) || !Array.isArray(parameters[name])) return null;
      stack.push({ value: parameters[name], name });
    } else if (code === OP.SetVariable) {
      const item = stack.pop();
      const name = stack.pop()?.value;
      if (typeof name !== 'string' || !/^[A-Za-z_$][\w$]{0,127}$/.test(name) || !isLiteral(item)) return null;
      // A second assignment can trigger a component setter twice, which a parameter map cannot represent.
      if (Object.hasOwn(parameters, name) || ++count > MAX_PARAMETERS) return null;
      Object.defineProperty(parameters, name, { value: item.value, writable: true, enumerable: true, configurable: true });
    } else if (code === OP.SetMember) {
      const item = stack.pop();
      const index = stack.pop()?.value;
      const target = stack.pop();
      if (!target?.name || !Number.isInteger(index) || index < 0 || index >= MAX_ARRAY || !isLiteral(item)) return null;
      const array = parameters[target.name];
      while (array.length < index) array.push(null);
      array[index] = item.value;
    } else {
      return null;
    }
    at = end;
  }
  return stack.length === 0 ? parameters : null;
}

function encodeString(text) {
  return [...new TextEncoder().encode(text), 0];
}

function pushAction(values) {
  const body = [];
  for (const value of values) {
    if (typeof value === 'string') body.push(0, ...encodeString(value));
    else if (value === null) body.push(2);
    else if (typeof value === 'boolean') body.push(5, value ? 1 : 0);
    else if (Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff) {
      const bytes = new Uint8Array(4);
      new DataView(bytes.buffer).setInt32(0, value, true);
      body.push(7, ...bytes);
    } else {
      const raw = new DataView(new ArrayBuffer(8));
      raw.setFloat64(0, value, true);
      const bytes = new Uint8Array(raw.buffer);
      body.push(6, ...bytes.subarray(4, 8), ...bytes.subarray(0, 4));
    }
  }
  if (body.length > 0xffff) throw new Error('A component parameter is too long');
  return [OP.Push, body.length & 0xff, body.length >> 8, ...body];
}

function writeLiteral(out, value) {
  if (isPrimitive(value)) {
    out.push(...pushAction([value]));
    return;
  }
  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0; i--) writeLiteral(out, value[i]);
    out.push(...pushAction([value.length]), OP.InitArray);
    return;
  }
  const entries = Object.entries(value);
  for (const [key, item] of entries.reverse()) {
    out.push(...pushAction([key]));
    writeLiteral(out, item);
  }
  out.push(...pushAction([entries.length]), OP.InitObject);
}

/** Bytecode that assigns `parameters` in order, as Flash's Component Inspector writes it. */
export function encodeComponentParameters(parameters) {
  const out = [];
  for (const [name, value] of Object.entries(parameters)) {
    if (Array.isArray(value)) {
      out.push(...pushAction([name, 0]), OP.InitArray, OP.SetVariable);
      value.forEach((item, index) => {
        out.push(...pushAction([name]), OP.GetVariable, ...pushAction([index]));
        writeLiteral(out, item);
        out.push(OP.SetMember);
      });
    } else {
      out.push(...pushAction([name]));
      writeLiteral(out, value);
      out.push(OP.SetVariable);
    }
  }
  out.push(OP.End);
  return new Uint8Array(out);
}

// ---- Project format ----

function readLiteral(value, at, depth = 0) {
  if (typeof value === 'string' && (value.includes('\0') || new TextEncoder().encode(value).length > 65533)) throw new Error(`${at} is too long or contains a null character`);
  if (isPrimitive(value)) return value;
  if (!value || typeof value !== 'object' || depth >= 16) throw new Error(`${at} must contain only constant parameter data`);
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY) throw new Error(`${at} has too many values`);
    return value.map(item => readLiteral(item, at, depth + 1));
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_ARRAY) throw new Error(`${at} has too many fields`);
  return Object.fromEntries(entries.map(([key, item]) => [readLiteral(key, at), readLiteral(item, at, depth + 1)]));
}

/** Validate `element.component`. */
export function readComponent(raw, label) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label}.component must be an object`);
  if (!KIND_SET.has(raw.kind)) throw new Error(`${label}.component.kind is not a supported control`);
  if (!COMPONENT_EVENTS.includes(raw.event)) throw new Error(`${label}.component.event must be initialize or construct`);
  const parameters = raw.parameters ?? {};
  if (typeof parameters !== 'object' || Array.isArray(parameters)) throw new Error(`${label}.component.parameters must be an object`);
  const names = Object.keys(parameters);
  if (names.length > MAX_PARAMETERS) throw new Error(`${label}.component has too many parameters`);
  const result = {};
  for (const name of names) {
    const value = parameters[name];
    const at = `${label}.component.parameters.${name}`;
    if (!/^[A-Za-z_$][\w$]{0,127}$/.test(name)) throw new Error(`${at} is not a valid parameter name`);
    const literal = readLiteral(value, at);
    Object.defineProperty(result, name, { value: literal, writable: true, enumerable: true, configurable: true });
  }
  return { kind: raw.kind, event: raw.event, parameters: result };
}

/** Validate `symbol.component`. */
export function readComponentSymbol(raw, label) {
  if (!raw || typeof raw !== 'object' || !KIND_SET.has(raw.kind)) throw new Error(`${label}.component.kind is not a supported control`);
  if (!['mx', 'v2'].includes(raw.generation)) throw new Error(`${label}.component.generation must be mx or v2`);
  return { kind: raw.kind, generation: raw.generation };
}
