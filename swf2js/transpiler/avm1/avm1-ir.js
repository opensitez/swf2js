/**
 * @fileoverview AVM1 IR helpers — typed refs, DefineFunction2 flag decode, usage profiles.
 * Pass 1 records semantics; Pass 2 (avm1-rewrite.js) lowers to idiomatic JS + shapes.
 */

/** Adobe SWF bitfields for DefineFunction2 (MSB-first within the first flags byte). */
export const DF2 = {
  PRELOAD_THIS: 0x01,
  SUPPRESS_THIS: 0x02,
  PRELOAD_ARGUMENTS: 0x04,
  SUPPRESS_ARGUMENTS: 0x08,
  PRELOAD_SUPER: 0x10,
  SUPPRESS_SUPER: 0x20,
  PRELOAD_ROOT: 0x40,
  PRELOAD_PARENT: 0x80,
  PRELOAD_GLOBAL: 0x100,
};

/**
 * Build register→init-expression map for DefineFunction2 preloads.
 * Assignment order: this, arguments, super, root, parent, global.
 *
 * @param {number} flags
 * @returns {Map<number, string>}
 */
export function buildPreloadAliases(flags) {
  /** @type {Map<number, string>} */
  const aliases = new Map();
  let reg = 1;
  if (flags & DF2.PRELOAD_THIS) aliases.set(reg++, 'this');
  // Flash arguments keep .callee (mx.utils.Delegate, etc.). A plain slice loses it.
  if (flags & DF2.PRELOAD_ARGUMENTS) aliases.set(reg++, '_avm1PreloadArguments(arguments, _avm1Function)');
  if (flags & DF2.PRELOAD_SUPER) aliases.set(reg++, '_avm1Super(this, _avm1Function)');
  if (flags & DF2.PRELOAD_ROOT) aliases.set(reg++, 'root');
  if (flags & DF2.PRELOAD_PARENT) aliases.set(reg++, '(this.parent || root)');
  if (flags & DF2.PRELOAD_GLOBAL) aliases.set(reg++, 'globals');
  return aliases;
}

/** Flash clip field → browser-friendly JS name */
export const FLASH_PROP_TO_JS = {
  _x: 'x',
  _y: 'y',
  _xscale: 'scaleX',
  _yscale: 'scaleY',
  _alpha: 'alpha',
  _visible: 'visible',
  _width: 'width',
  _height: 'height',
  _rotation: 'rotation',
  _name: 'name',
  _currentframe: 'currentFrame',
  _totalframes: 'totalFrames',
  _framesloaded: 'framesLoaded',
  _url: 'url',
  _xmouse: 'mouseX',
  _ymouse: 'mouseY',
  _parent: 'parent',
  _root: 'root',
  _highquality: 'highQuality',
  _focusrect: 'focusRect',
  _soundbuftime: 'soundBufTime',
  _quality: 'quality',
  _droptarget: 'dropTarget',
};

/**
 * @param {string} name
 * @returns {string}
 */
export function flashPropToJs(name) {
  if (typeof name !== 'string') return name;
  return name[0] === '_' && Object.prototype.hasOwnProperty.call(FLASH_PROP_TO_JS, name)
    ? FLASH_PROP_TO_JS[name] : name;
}

const avm1DisplayMemberNames = new Set([
  ...Object.keys(FLASH_PROP_TO_JS), ...Object.values(FLASH_PROP_TO_JS).map(name => name.toLowerCase()),
]);

export function isAvm1DisplayMemberName(name) {
  return typeof name === 'string' && avm1DisplayMemberNames.has(name.toLowerCase());
}

/**
 * Turn preload expressions into mutable locals so StoreRegister is valid JS.
 * e.g. `(this.parent || root) = 0` is illegal → `var _r2 = (this.parent || root); _r2 = 0;`
 *
 * @param {number} flags
 * @returns {{ aliases: Map<number, string>, preamble: string[] }}
 */
export function materializePreloadAliases(flags) {
  const exprs = buildPreloadAliases(flags);
  /** @type {Map<number, string>} */
  const aliases = new Map();
  /** @type {string[]} */
  const preamble = [];
  for (const [reg, expr] of exprs) {
    const local = `_r${reg}`;
    preamble.push(`var ${local} = ${expr};`);
    aliases.set(reg, local);
  }
  return { aliases, preamble };
}

/**
 * @returns {{ props: Set<string>, methods: Set<string>, assigns: Set<string> }}
 */
export function createUsageProfile() {
  return {
    props: new Set(),
    methods: new Set(),
    assigns: new Set(),
  };
}

/**
 * Record `this.prop` style usage for shape inference.
 * @param {{ props: Set<string>, methods: Set<string>, assigns: Set<string> }} profile
 * @param {string} kind
 * @param {string} name
 */
export function noteUsage(profile, kind, name) {
  if (!profile || !name || typeof name !== 'string') return;
  if (!/^[a-zA-Z_$][\w$]*$/.test(name)) return;
  if (kind === 'prop') profile.props.add(name);
  else if (kind === 'method') profile.methods.add(name);
  else if (kind === 'assign') profile.assigns.add(name);
}

/**
 * @typedef {Object} ClipShape
 * @property {string} label
 * @property {string[]} props
 * @property {string[]} methods
 */

/**
 * @param {string} label
 * @param {{ props: Set<string>, methods: Set<string>, assigns: Set<string> }} profile
 * @returns {ClipShape|null}
 */
export function shapeFromProfile(label, profile) {
  if (!profile) return null;
  const props = [...new Set([...profile.props, ...profile.assigns])].sort();
  const methods = [...profile.methods].sort();
  if (props.length === 0 && methods.length === 0) return null;
  return { label, props, methods };
}

/**
 * IR expr tags used on the operand stack (lightweight — mostly documentation + rewrite hooks).
 * @typedef {{ kind: string, [key: string]: unknown }} IrExpr
 */

/** @returns {IrExpr} */
export function irThis() {
  return { kind: 'this' };
}

/** @returns {IrExpr} */
export function irRoot() {
  return { kind: 'root' };
}

/**
 * @param {number} n
 * @returns {IrExpr}
 */
export function irReg(n) {
  return { kind: 'reg', n };
}

/**
 * @param {string} name
 * @returns {IrExpr}
 */
export function irVar(name) {
  return { kind: 'var', name };
}

/**
 * Lower a simple IR expr, or pass through string expressions.
 * @param {IrExpr|string|null|undefined} expr
 * @param {Map<number, string>} [regAliases]
 * @returns {string}
 */
export function lowerExpr(expr, regAliases) {
  if (expr == null) return 'undefined';
  if (typeof expr === 'string') return expr;
  switch (expr.kind) {
    case 'this':
      return 'this';
    case 'root':
      return 'root';
    case 'reg': {
      const n = /** @type {number} */ (expr.n);
      if (regAliases && regAliases.has(n)) return /** @type {string} */ (regAliases.get(n));
      return `_registers[${n}]`;
    }
    case 'var':
      return `this.${expr.name}`;
    default:
      return 'undefined';
  }
}
