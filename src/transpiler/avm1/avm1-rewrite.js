/**
 * @fileoverview Pass 2 — rewrite AVM1 JS into cleaner browser-idiomatic form + shape comments.
 */

import { shapeFromProfile, isAvm1DisplayMemberName } from './avm1-ir.js';

/**
 * @param {string} js
 * @param {object} [opts]
 * @param {string} [opts.label]
 * @param {{ props: Set<string>, methods: Set<string>, assigns: Set<string> }} [opts.profile]
 * @returns {{ js: string, shape: import('./avm1-ir.js').ClipShape|null }}
 */
export function rewriteAvm1Js(js, opts = {}) {
  let out = js || '';

  // Collapse dead temps
  out = out.replace(/var (_t\d+) = ([^;]+);\n(\s*)\1;/g, '$3$2;');

  // The package objects exist before the script runs. A fixed name is a property.
  out = out.replace(/_pkg\("flash"\)/g, 'globals.swoof');
  out = out.replace(/_pkg\("mx"\)/g, 'globals.mx');

  // Pass 1 already resolves scope aliases. A generated binding such as
  // `_this` may be a local, and quoted AVM1 names need their original spelling.
  out = out.replace(/\barguments\.([a-zA-Z_$][\w$]*)/g, 'root.$1');

  // _callMethod → direct calls (balanced [args] parsing — never slice on first `]`)
  out = rewriteCallMethods(out);

  // Keep Flash display names and their script-visible aliases distinct.
  for (let i = 0; i < 12; i++) {
    const next = out.replace(
      /_member\((this|root), "([a-zA-Z_$][\w$]*)"\)/g,
      (match, base, prop) => isAvm1DisplayMemberName(prop) ? match : `${base}.${prop}`
    );
    if (next === out) break;
    out = next;
  }

  // _setMember(base, "prop", val) → base.prop = val
  out = rewriteSetMembers(out);
  out = rewritePackageMembers(out);

  // Number(x) around literals
  out = out.replace(/(?<![\w$.])Number\((-?\d+(?:\.\d+)?)\)/g, '$1');

  // Empty inverted ifs from branch polarity quirks
  out = out.replace(/if\s*\(\s*!\s*\(\s*!([^)]+)\)\s*\)\s*\{\s*\}\s*else\s*\{/g, 'if (!($1)) {');
  out = out.replace(/if\s*\(\s*!\s*\(\s*!([^)]+)\)\s*\)\s*\{([^}]*)\}\s*else\s*\{\s*\}/g, 'if ($1) {$2}');

  // Double parens
  out = out.replace(/\(\(([^()]+)\)\)/g, '($1)');

  out = out.replace(/\n{3,}/g, '\n\n');

  const shape = opts.profile ? shapeFromProfile(opts.label || 'clip', opts.profile) : null;

  let header = '';
  if (shape) {
    const propList = shape.props.filter(p => !p.startsWith('on')).slice(0, 24).join(', ');
    const methodList = shape.methods.slice(0, 12).join(', ');
    header += `/* ${shape.label}`;
    if (propList) header += `: ${propList}`;
    if (methodList) header += ` | ${methodList}`;
    header += ' */\n';
  }

  return { js: header + out, shape };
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
    const packageRecv = /^globals\.(?:swoof|mx)(?:\.[A-Za-z_$][\w$]*)*$/.test(recv);
    const knownRecv = packageRecv ||
      recv === 'Math' ||
      /^(?:this|root|_r\d+|Mouse|Key|Stage|globals)(?:\.[a-zA-Z_$][\w$]*)*$/.test(recv);

    if (method == null) {
      out += `_callMethod(${recv}, null, [${args}])`;
    } else if (recv === 'Math' && /^[a-zA-Z_$][\w$]*$/.test(method)) {
      out += `Math.${method}(${args})`;
    } else if (packageRecv && /^[a-zA-Z_$][\w$]*$/.test(method)) {
      out += `${recv}.${method}?.(${args})`;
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
 * Use direct assignment only when the base is the current receiver or the root.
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
    const valEnd = findTopLevelDelimiter(src, valStart, [',', ')']);
    const hasScope = src[valEnd] === ',';
    const close = hasScope ? findTopLevelDelimiter(src, valEnd + 1, [')']) : valEnd;
    if (close < 0) {
      out += src.slice(start, start + prefix.length);
      i = start + prefix.length;
      continue;
    }
    const val = src.slice(valStart, valEnd).trim();
    if (hasScope) {
      out += src.slice(start, close + 1);
      i = close + 1;
      continue;
    }
    if (typeof prop !== 'string') {
      // Preserve the dynamic key while passing AVM1's current clip as the
      // fallback target for the empty path.
      out += `_setMember.call(this, ${base}, ${propExpr}, ${val});`;
      i = close + 1;
      continue;
    }
    let afterCall = close + 1;
    if (src[afterCall] === ';') afterCall++;

    const packageBase = /^globals\.(?:swoof|mx)(?:\.[A-Za-z_$][\w$]*)*$/.test(base);
    if ((packageBase || base === 'this' || base === 'root') && !isAvm1DisplayMemberName(prop) && /^[a-zA-Z_$][\w$]*$/.test(prop)) {
      out += `${base}.${prop} = ${val};`;
    } else {
      out += `_setMember(${base}, ${JSON.stringify(prop)}, ${val}, this);`;
    }
    i = afterCall;
  }
  return out;
}

/** `_member(globals.swoof, "display")` → `globals.swoof.display`. Clip fields stay lookups. */
function rewritePackageMembers(src) {
  const member = /_member\((globals\.(?:swoof|mx)(?:\.[A-Za-z_$][\w$]*)*), "([A-Za-z_$][\w$]*)"\)/g;
  let out = src;
  for (let i = 0; i < 8; i++) {
    const next = out.replace(member, '$1.$2');
    if (next === out) return out;
    out = next;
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
