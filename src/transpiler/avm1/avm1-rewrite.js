/**
 * @fileoverview Pass 2 — rewrite AVM1 JS into cleaner browser-idiomatic form + shape comments.
 */

import { shapeFromProfile, FLASH_PROP_TO_JS } from './avm1-ir.js';

/**
 * @param {string} js
 * @param {object} [opts]
 * @param {string} [opts.label]
 * @param {{ props: Set<string>, methods: Set<string>, assigns: Set<string> }} [opts.profile]
 * @returns {{ js: string, shape: import('./avm1-ir.js').ClipShape|null, seedProps: string[] }}
 */
export function rewriteAvm1Js(js, opts = {}) {
  let out = js || '';

  // Collapse dead temps
  out = out.replace(/var (_t\d+) = ([^;]+);\n(\s*)\1;/g, '$3$2;');

  // Safety: no leftover Flash-flavored identifiers
  out = out.replace(/\b_this\./g, 'this.');
  out = out.replace(/\b_this\b/g, 'this');
  out = out.replace(/\b_root\b/g, 'root');
  out = out.replace(/\b_global\b/g, 'globals');
  out = out.replace(/\b_parent\b/g, 'parent');
  out = out.replace(/\barguments\.([a-zA-Z_$][\w$]*)/g, 'root.$1');

  // _callMethod → direct calls (balanced [args] parsing — never slice on first `]`)
  out = rewriteCallMethods(out);

  // Unfold _member(base, "prop") → base.prop (map Flash prop names)
  for (let i = 0; i < 12; i++) {
    const next = out.replace(
      /_member\(((?:this|root|_r\d+)(?:\.[a-zA-Z_$][\w$]*)*), "([a-zA-Z_$][\w$]*)"\)/g,
      (_, base, prop) => `${base}.${FLASH_PROP_TO_JS[prop] || prop}`
    );
    if (next === out) break;
    out = next;
  }

  // _setMember(base, "prop", val) → base.prop = val
  out = rewriteSetMembers(out);

  // Leftover Flash property access: this._x → this.x
  for (const [flash, jsName] of Object.entries(FLASH_PROP_TO_JS)) {
    const re = new RegExp(`\\.${flash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
    out = out.replace(re, `.${jsName}`);
  }

  // Number(x) around literals
  out = out.replace(/Number\((-?\d+(?:\.\d+)?)\)/g, '$1');

  // Empty inverted ifs from branch polarity quirks
  out = out.replace(/if\s*\(\s*!\s*\(\s*!([^)]+)\)\s*\)\s*\{\s*\}\s*else\s*\{/g, 'if (!($1)) {');
  out = out.replace(/if\s*\(\s*!\s*\(\s*!([^)]+)\)\s*\)\s*\{([^}]*)\}\s*else\s*\{\s*\}/g, 'if ($1) {$2}');

  // Double parens
  out = out.replace(/\(\(([^()]+)\)\)/g, '($1)');

  out = out.replace(/\n{3,}/g, '\n\n');

  const shape = opts.profile ? shapeFromProfile(opts.label || 'clip', opts.profile) : null;
  const seedProps = shape ? [...new Set([...shape.props, ...shape.methods])] : [];

  let header = '';
  if (shape) {
    const propList = shape.props.filter(p => !p.startsWith('on')).slice(0, 24).join(', ');
    const methodList = shape.methods.slice(0, 12).join(', ');
    header += `/* ${shape.label}`;
    if (propList) header += `: ${propList}`;
    if (methodList) header += ` | ${methodList}`;
    header += ' */\n';
  }

  return { js: header + out, shape, seedProps };
}

/**
 * Rewrite `_callMethod(recv, "name", [args])` with balanced bracket parsing.
 * @param {string} src
 * @returns {string}
 */
function rewriteCallMethods(src) {
  const prefix = '_callMethod(';
  let out = '';
  let i = 0;
  while (i < src.length) {
    const start = src.indexOf(prefix, i);
    if (start < 0) {
      out += src.slice(i);
      break;
    }
    out += src.slice(i, start);
    let p = start + prefix.length;

    const recvStart = p;
    let depth = 0;
    while (p < src.length) {
      const c = src[p];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ',' && depth === 0) break;
      p++;
    }
    const recv = src.slice(recvStart, p).trim();
    if (src[p] !== ',') {
      out += src[start];
      i = start + 1;
      continue;
    }
    p++;
    while (src[p] === ' ') p++;

    let method = null;
    if (src[p] === '"') {
      p++;
      const mStart = p;
      while (p < src.length && src[p] !== '"') p++;
      method = src.slice(mStart, p);
      p++;
    } else if (src.slice(p, p + 4) === 'null') {
      method = null;
      p += 4;
    } else {
      out += src.slice(start, p);
      i = p;
      continue;
    }
    while (src[p] === ' ') p++;
    if (src[p] !== ',') {
      out += src.slice(start, p);
      i = p;
      continue;
    }
    p++;
    while (src[p] === ' ') p++;
    if (src[p] !== '[') {
      out += src.slice(start, p);
      i = p;
      continue;
    }
    const argsStart = p + 1;
    depth = 1;
    p++;
    while (p < src.length && depth > 0) {
      const c = src[p];
      if (c === '[') depth++;
      else if (c === ']') depth--;
      p++;
    }
    const args = src.slice(argsStart, p - 1).trim();
    while (src[p] === ' ') p++;
    if (src[p] !== ')') {
      out += src.slice(start, p);
      i = p;
      continue;
    }
    p++; // )

    // Only unfold known-safe APIs. Game methods like KillMe may be missing —
    // keep _callMethod so they no-op instead of throwing.
    const SAFE_CLIP_METHODS = new Set([
      'gotoAndStop', 'gotoAndPlay', 'stop', 'play', 'removeMovieClip',
      'nextFrame', 'prevFrame', 'hide', 'show', 'hitTest', 'swapDepths',
      'getDepth', 'getBytesLoaded', 'getBytesTotal', 'attachMovie',
      'createEmptyMovieClip',
    ]);
    const knownRecv =
      recv === 'Math' ||
      /^(?:this|root|_r\d+|Mouse|Key|Stage|globals)(?:\.[a-zA-Z_$][\w$]*)*$/.test(recv);

    if (method == null) {
      out += `_callMethod(${recv}, null, [${args}])`;
    } else if (recv === 'Math' && /^[a-zA-Z_$][\w$]*$/.test(method)) {
      out += `Math.${method}(${args})`;
    } else if (knownRecv && SAFE_CLIP_METHODS.has(method)) {
      // Optional chain: nested receivers like root.s_se / this.p1 are often
      // missing until their PlaceObject frame — bare `.gotoAndPlay` throws.
      out += `${recv.replace(/\./g, '?.')}?.${method}?.(${args})`;
    } else {
      out += `_callMethod(${recv}, ${JSON.stringify(method)}, [${args}])`;
    }
    i = p;
  }
  return out;
}

/**
 * Rewrite `_setMember(base, "prop", value)` → `base.prop = value` when base is a known clip chain.
 * @param {string} src
 * @returns {string}
 */
function rewriteSetMembers(src) {
  const prefix = '_setMember(';
  let out = '';
  let i = 0;
  while (i < src.length) {
    const start = src.indexOf(prefix, i);
    if (start < 0) {
      out += src.slice(i);
      break;
    }
    out += src.slice(i, start);
    const baseStart = start + prefix.length;
    const baseEnd = findTopLevelDelimiter(src, baseStart, [',', ')']);
    if (baseEnd < 0 || src[baseEnd] !== ',') {
      out += src.slice(start, start + prefix.length);
      i = start + prefix.length;
      continue;
    }
    const base = src.slice(baseStart, baseEnd).trim();
    const propStart = skipWhitespace(src, baseEnd + 1);
    const propEnd = findTopLevelDelimiter(src, propStart, [',', ')']);
    if (propEnd < 0 || src[propEnd] !== ',') {
      out += src.slice(start, start + prefix.length);
      i = start + prefix.length;
      continue;
    }
    const propExpr = src.slice(propStart, propEnd).trim();
    let prop = null;
    if (propExpr[0] === '"') {
      try { prop = JSON.parse(propExpr); } catch (_) { /* retain helper call */ }
    }
    const valStart = skipWhitespace(src, propEnd + 1);
    const close = findTopLevelDelimiter(src, valStart, [')']);
    if (close < 0) {
      out += src.slice(start, start + prefix.length);
      i = start + prefix.length;
      continue;
    }
    const val = src.slice(valStart, close).trim();
    if (typeof prop !== 'string') {
      // Preserve the dynamic key while passing AVM1's current clip as the
      // fallback target for the empty path.
      out += `_setMember.call(this, ${base}, ${propExpr}, ${val});`;
      i = close + 1;
      continue;
    }
    let afterCall = close + 1;
    if (src[afterCall] === ';') afterCall++;

    const jsProp = FLASH_PROP_TO_JS[prop] || prop;
    if (/^(?:this|root|_r\d+)(?:\.[a-zA-Z_$][\w$]*)*$/.test(base) && /^[a-zA-Z_$][\w$]*$/.test(jsProp)) {
      out += `${base}.${jsProp} = ${val};`;
    } else {
      out += `_setMember(${base}, ${JSON.stringify(prop)}, ${val}, this);`;
    }
    i = afterCall;
  }
  return out;
}

/** Find a top-level delimiter while ignoring nested expressions and strings. */
function findTopLevelDelimiter(src, start, delimiters) {
  const wanted = new Set(delimiters);
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      for (i++; i < src.length; i++) {
        if (src[i] === '\\') { i++; continue; }
        if (src[i] === quote) break;
      }
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (parens === 0 && brackets === 0 && braces === 0 && wanted.has(c)) return i;
    if (c === '(') parens++;
    else if (c === ')') {
      if (parens === 0) return wanted.has(c) ? i : -1;
      parens--;
    } else if (c === '[') brackets++;
    else if (c === ']') brackets--;
    else if (c === '{') braces++;
    else if (c === '}') braces--;
  }
  return -1;
}

function skipWhitespace(src, index) {
  while (/\s/.test(src[index] || '')) index++;
  return index;
}
