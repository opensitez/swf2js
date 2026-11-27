/**
 * @fileoverview AVM2_Transpiler — converts AVM2/ABC bytecode to JavaScript ES2020.
 *
 * AVM2 is a typed, stack-based VM with a scope chain, multinames, and an explicit
 * class system. We transpile each ABC method body to a JS function, and each ABC
 * class to an ES6 class declaration.
 *
 * Uses CFG reachability traversal over method bytecode so control-flow obfuscation
 * (unconditional jumps over dead junk bytes, opaque predicates) does not desync
 * instruction decoding.
 *
 * The output is a string of ES2020 JS declarations suitable for inclusion in bundle.js.
 */

import { AbcReader } from './abc-reader.js';
import { DiagnosticsCollector } from '../../util/diagnostics.js';
import { structureCfg } from '../cfg-structurer.js';

// Multiname kinds that pop runtime components from the operand stack
const MN_RTQNAME = 0x0F;
const MN_RTQNAME_A = 0x10;
const MN_RTQNAME_L = 0x11;
const MN_RTQNAME_LA = 0x12;
const MN_MULTINAME_L = 0x1B;
const MN_MULTINAME_LA = 0x1C;

const MAX_STACK_ARGS = 4096;

const JS_RESERVED = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super',
  'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while',
  'with', 'yield', 'let', 'static', 'implements', 'interface', 'package', 'private',
  'protected', 'public', 'await', 'eval', 'arguments',
]);

// AVM2 instruction opcodes (AVM2 Overview §4)
export const ABC = {
  bkpt:                 0x01,
  nop:                  0x02,
  throw:                0x03,
  getsuper:             0x04,
  setsuper:             0x05,
  dxns:                 0x06,
  dxnslate:             0x07,
  kill:                 0x08,
  label:                0x09,

  ifnlt:                0x0C,
  ifnle:                0x0D,
  ifngt:                0x0E,
  ifnge:                0x0F,
  jump:                 0x10,
  iftrue:               0x11,
  iffalse:              0x12,
  ifeq:                 0x13,
  ifne:                 0x14,
  iflt:                 0x15,
  ifle:                 0x16,
  ifgt:                 0x17,
  ifge:                 0x18,
  ifstricteq:           0x19,
  ifstrictne:           0x1A,
  lookupswitch:         0x1B,
  pushwith:             0x1C,
  popscope:             0x1D,
  nextname:             0x1E,
  hasnext:              0x1F,

  pushnull:             0x20,
  pushundefined:        0x21,
  nextvalue:            0x23,
  pushbyte:             0x24,
  pushshort:            0x25,
  pushtrue:             0x26,
  pushfalse:            0x27,
  pushnan:              0x28,
  pop:                  0x29,
  dup:                  0x2A,
  swap:                 0x2B,
  pushstring:           0x2C,
  pushint:              0x2D,
  pushuint:             0x2E,
  pushdouble:           0x2F,

  pushscope:            0x30,
  pushnamespace:        0x31,
  hasnext2:             0x32,
  li8:                  0x35,
  li16:                 0x36,
  li32:                 0x37,
  lf32:                 0x38,
  lf64:                 0x39,
  si8:                  0x3A,
  si16:                 0x3B,
  si32:                 0x3C,
  sf32:                 0x3D,
  sf64:                 0x3E,

  newfunction:          0x40,
  call:                 0x41,
  construct:            0x42,
  callmethod:           0x43,
  callstatic:           0x44,
  callsuper:            0x45,
  callproperty:         0x46,
  returnvoid:           0x47,
  returnvalue:          0x48,
  constructsuper:       0x49,
  constructprop:        0x4A,
  callsuperid:          0x4B,
  callproplex:          0x4C,
  callsupervoid:        0x4E,
  callpropvoid:         0x4F,

  sxi1:                 0x50,
  sxi8:                 0x51,
  sxi16:                0x52,
  applytype:            0x53,
  newobject:            0x55,
  newarray:             0x56,
  newactivation:        0x57,
  newclass:             0x58,
  getdescendants:       0x59,
  newcatch:             0x5A,
  findpropglobalstrict: 0x5B,
  findpropglobal:       0x5C,
  findpropstrict:       0x5D,
  findproperty:         0x5E,
  finddef:              0x5F,

  getlex:               0x60,
  setproperty:          0x61,
  getlocal:             0x62,
  setlocal:             0x63,
  getglobalscope:       0x64,
  getscopeobject:       0x65,
  getproperty:          0x66,
  getouterscope:        0x67,
  initproperty:         0x68,
  setpropertylate:      0x69,
  deleteproperty:       0x6A,
  deletepropertylate:   0x6B,
  getslot:              0x6C,
  setslot:              0x6D,
  getglobalslot:        0x6E,
  setglobalslot:        0x6F,

  convert_s:            0x70,
  esc_xelem:            0x71,
  esc_xattr:            0x72,
  convert_i:            0x73,
  convert_u:            0x74,
  convert_d:            0x75,
  convert_b:            0x76,
  convert_o:            0x77,
  checkfilter:          0x78,

  coerce:               0x80,
  coerce_b:             0x81,
  coerce_a:             0x82,
  coerce_i:             0x83,
  coerce_d:             0x84,
  coerce_s:             0x85,
  astype:               0x86,
  astypelate:           0x87,
  coerce_u:             0x88,
  coerce_o:             0x89,

  negate:               0x90,
  increment:            0x91,
  inclocal:             0x92,
  decrement:            0x93,
  declocal:             0x94,
  typeof:               0x95,
  not:                  0x96,
  bitnot:               0x97,

  add:                  0xA0,
  subtract:             0xA1,
  multiply:             0xA2,
  divide:               0xA3,
  modulo:               0xA4,
  lshift:               0xA5,
  rshift:               0xA6,
  urshift:              0xA7,
  bitand:               0xA8,
  bitor:                0xA9,
  bitxor:               0xAA,
  equals:               0xAB,
  strictequals:         0xAC,
  lessthan:             0xAD,
  lessequals:           0xAE,
  greaterthan:          0xAF,
  greaterequals:        0xB0,
  instanceof:           0xB1,
  istype:               0xB2,
  istypelate:           0xB3,
  in:                   0xB4,

  increment_i:          0xC0,
  decrement_i:          0xC1,
  inclocal_i:           0xC2,
  declocal_i:           0xC3,
  negate_i:             0xC4,
  add_i:                0xC5,
  subtract_i:           0xC6,
  multiply_i:           0xC7,

  getlocal0:            0xD0,
  getlocal1:            0xD1,
  getlocal2:            0xD2,
  getlocal3:            0xD3,
  setlocal0:            0xD4,
  setlocal1:            0xD5,
  setlocal2:            0xD6,
  setlocal3:            0xD7,

  debug:                0xEF,
  debugline:            0xF0,
  debugfile:            0xF1,
  bkptline:             0xF2,
  timestamp:            0xF3,
};

/**
 * Transpile a DoABC tag's abcData buffer to JavaScript.
 * Returns a string of ES2020 class and function declarations.
 *
 * @param {Uint8Array} abcData
 * @param {DiagnosticsCollector} diagnostics
 * @param {object} [opts]
 * @param {boolean} [opts.skeletonOnly=false] - emit class skeletons without method bodies
 * @param {number} [opts.maxMethods=Infinity] - max method bodies to transpile
 * @returns {string}
 */
export function transpileAvm2(abcData, diagnostics, opts = {}) {
  let abc;
  try {
    abc = new AbcReader(abcData).read();
  } catch (err) {
    diagnostics.error(`ABC parse failed: ${err.message}`, 'transpile');
    return `/* ABC parse failed: ${err.message} */`;
  }

  const cp = abc.constantPool;
  const out = [];
  const skeletonOnly = Boolean(opts.skeletonOnly);
  const maxMethods = opts.maxMethods ?? Infinity;
  let transpiledMethodCount = 0;

  // Disambiguate duplicate class names across packages in the same ABC block
  const seenClasses = new Set();
  const classNames = abc.instances.map((inst, i) => {
    const rawName = cp.multinames[inst.nameIndex]?.localName || `_Class${i}`;
    let safe = _safeClass(rawName);
    if (seenClasses.has(safe)) {
      const ns = cp.multinames[inst.nameIndex]?.ns;
      const pkg = ns ? _safeIdent(ns) : '';
      safe = pkg && !seenClasses.has(`${pkg}_${safe}`) ? `${pkg}_${safe}` : `${safe}_${i}`;
    }
    seenClasses.add(safe);
    return safe;
  });

    const emitBody = (method, isCtor, hasSuper, instanceSlots = []) => {
    if (!method?.body) return '// native or abstract';
    if (skeletonOnly || transpiledMethodCount >= maxMethods) {
      return '/* body omitted */';
    }
    transpiledMethodCount++;
    return transpileMethodBody(method, abc, diagnostics, isCtor, hasSuper, instanceSlots);
  };

  // Emit each class as an ES6 class declaration
  for (let i = 0; i < abc.instances.length; i++) {
    const inst = abc.instances[i];
    const cls = abc.classes[i];

    const className = classNames[i];
    const superMn = inst.superNameIndex ? cp.multinames[inst.superNameIndex] : null;
    const superRaw = superMn?.localName || null;
    const hasSuper = Boolean(superRaw && superRaw !== 'Object');
    // Resolve via _getlex so flash.utils.ByteArray / swflib builtins work even when
    // the bare identifier is not a lexical binding (ReferenceError on `extends ByteArray`).
    const nativeSuperNames = new Set(['Sprite', 'MovieClip', 'Shape', 'Bitmap', 'DisplayObject',
      'DisplayObjectContainer', 'EventDispatcher', 'ByteArray', 'Point', 'Rectangle', 'Matrix', 'TextField']);
    const extendsClause = hasSuper
      ? nativeSuperNames.has(superRaw)
        ? ` extends ${superRaw}`
        : ` extends (_getlex(${JSON.stringify(superRaw)}) || Object)`
      : '';

    const classLines = [];
    classLines.push(`class ${className}${extendsClause} {`);

    const instanceSlots = [];
    const staticSlots = [];
    const methodLines = [];

    // Instance traits
    for (const trait of inst.traits) {
      if (trait.kind === 0 || trait.kind === 6) {
        const rawName = cp.multinames[trait.nameIndex]?.localName || `_trait${trait.nameIndex}`;
        instanceSlots.push(`this${_propAccess(rawName)} = undefined;`);
      } else {
        emitTrait(trait, false, methodLines, abc, cp, emitBody, hasSuper);
      }
    }

    // Static traits
    for (const trait of cls.traits) {
      if (trait.kind === 0 || trait.kind === 6) {
        const rawName = cp.multinames[trait.nameIndex]?.localName || `_trait${trait.nameIndex}`;
        // JavaScript function/class constructors have a built-in, read-only
        // `name` property. In ActionScript, `name` is an ordinary static trait
        // (Strike Force Heroes uses SD.name for the player name), so replace
        // the configurable JS descriptor with a writable AS3 field.
        staticSlots.push(rawName === 'name'
          ? `Object.defineProperty(${className}, "name", { value: undefined, writable: true, configurable: true });`
          : `${className}${_propAccess(rawName)} = undefined;`);
      } else {
        emitTrait(trait, true, methodLines, abc, cp, emitBody, false);
      }
    }

    // Constructor
    const ctorMethod = abc.methods[inst.iinit];
    const ctorParams = buildParamList(ctorMethod);
    classLines.push(`  constructor(${ctorParams}) {`);
    const ctorBody = emitBody(ctorMethod, true, hasSuper, instanceSlots);
    classLines.push(indent(ctorBody, 2));
    classLines.push(`  }`);

    classLines.push(...methodLines);
    classLines.push(`}`);
    for (const s of staticSlots) classLines.push(s);
    classLines.push(`_classes[${i}] = ${className};`);
    out.push(classLines.join('\n'));
  }

  // Script init functions — local0/`this` is the script/global scope in AVM2
  for (let i = 0; i < abc.scripts.length; i++) {
    const script = abc.scripts[i];
    const initMethod = abc.methods[script.init];
    if (initMethod?.body) {
      const body = emitBody(initMethod, false, false);
      out.push(
        `/* script ${i} init */\n(function() {\n${indent(body, 1)}\n}).call(typeof globalThis !== 'undefined' ? globalThis : this);`
      );
    }
  }

  return out.join('\n\n');
}

/**
 * Transpile a single ABC method body to JS source.
 * @param {import('./abc-reader.js').AbcMethod|undefined} method
 * @param {import('./abc-reader.js').AbcFile} abc
 * @param {DiagnosticsCollector} diagnostics
 * @param {boolean} isCtor
 * @param {boolean} hasSuper
 * @returns {string}
 */
function transpileMethodBody(method, abc, diagnostics, isCtor, hasSuper, instanceSlots = []) {
  if (!method?.body) return '// native or abstract';
  try {
    return new Avm2Context(method, abc, diagnostics, isCtor, hasSuper, instanceSlots).transpile();
  } catch (err) {
    diagnostics.warn(`Method body transpilation failed: ${err.message}`, 'transpile');
    return `// transpilation error: ${err.message}`;
  }
}

/**
 * Emit a single trait (method, getter, setter, slot) into classLines.
 */
function emitTrait(trait, isStatic, classLines, abc, cp, emitBody, hasSuper) {
  const mn = cp.multinames[trait.nameIndex];
  if (mn?.ns) {
    // Package/custom namespace noted for debugging; localName used as JS property
  }
  const rawName = mn?.localName || `_trait${trait.nameIndex}`;
  const staticPrefix = isStatic ? 'static ' : '';

  if (trait.kind === 1 || trait.kind === 2 || trait.kind === 3) {
    const method = abc.methods[trait.methodIndex];
    const kindPrefix = trait.kind === 2 ? 'get ' : trait.kind === 3 ? 'set ' : '';
    const params = trait.kind === 2 ? '' : buildParamList(method, trait.kind === 3 ? 1 : undefined);
    const body = emitBody(method, false, hasSuper);
    const propKey = _safeMethodName(rawName, isStatic);
    classLines.push(`  ${staticPrefix}${kindPrefix}${propKey}(${params}) {`);
    classLines.push(indent(body, 2));
    classLines.push(`  }`);
  } else if (trait.kind === 0 || trait.kind === 6) {
    const propKey = _safeMethodName(rawName, isStatic);
    classLines.push(`  ${staticPrefix}${propKey} = undefined;`);
  }
}

/**
 * Build parameter list mapped to `_l1, _l2, ...` matching AVM2 local registers.
 * @param {import('./abc-reader.js').AbcMethod|undefined} method
 * @param {number} [exactCount]
 * @returns {string}
 */
function buildParamList(method, exactCount) {
  const count = exactCount !== undefined ? exactCount : (method?.paramTypes?.length ?? 0);
  if (count <= 0) return '';
  return Array.from({ length: count }, (_, i) => `_l${i + 1}`).join(', ');
}

class Avm2Context {
  constructor(method, abc, diagnostics, isCtor, hasSuper = false, instanceSlots = []) {
    this.method = method;
    this.abc = abc;
    this.cp = abc.constantPool;
    this.diag = diagnostics;
    this.isCtor = isCtor;
    this.hasSuper = hasSuper;
    this.instanceSlots = instanceSlots;
    this.code = method.body?.code ?? new Uint8Array(0);
    /** @type {string[]} */
    this.stack = [];
    /** @type {string[]} */
    this.lines = [];
    /** @type {string[]} - scope object stack */
    this.scopes = [];
    this._tmp = 0;
    this._locals = method.body?.localCount ?? 4;
    this._paramCount = method.paramTypes?.length ?? 0;
    this._emittedSuper = false;
    /** @type {boolean} Buffer pre-constructsuper `this` on `_pre` (AS3 vs ES6). */
    this._usePreSuper = false;
  }

  /** Receiver for getlocal0: `_pre` until constructsuper runs in extending ctors. */
  _thisRef() {
    return this._usePreSuper && !this._emittedSuper ? '_pre' : 'this';
  }

  transpile() {
    const headerLines = [];

    // Declare non-parameter locals (_l{paramCount+1} .. _l{localCount-1})
    if (this._locals - 1 > this._paramCount) {
      const localDecls = [];
      for (let r = this._paramCount + 1; r < this._locals; r++) {
        localDecls.push(`_l${r}`);
      }
      if (localDecls.length > 0) {
        headerLines.push(`var ${localDecls.join(', ')};`);
      }
    }

    const bytes = this.code;
    const exceptions = this.method.body?.exceptions ?? [];
    const { instructions, branchTargets, blockStarts } = this._collectReachable(bytes, exceptions);

    if (this.isCtor && this.hasSuper) {
      const hasConstructSuper = instructions.some(insn => insn.op === ABC.constructsuper);
      if (!hasConstructSuper) {
        headerLines.push(`super();`);
        this._emittedSuper = true;
        for (const s of this.instanceSlots) headerLines.push(s);
        headerLines.push(`if (typeof globalThis.__swoof_bindAs3SymbolInstance === 'function') globalThis.__swoof_bindAs3SymbolInstance(this);`);
      } else {
        // AS3 allows reading/writing slots before constructsuper; ES6 does not.
        // Buffer pre-super `this` ops on `_pre`, then assign onto `this` after super().
        headerLines.push(`var _pre = Object.create(null);`);
        this._usePreSuper = true;
      }
    } else if (this.isCtor && !this.hasSuper) {
      for (const s of this.instanceSlots) headerLines.push(s);
    }

    if (instructions.length === 0) {
      return headerLines.join('\n');
    }

    // Split instructions into basic blocks
    const rawBlocks = this._splitBasicBlocks(instructions, blockStarts);
    const { blocks, maxSpill } = this._simulateBlocks(rawBlocks);

    if (maxSpill > 0) {
      const stackVars = Array.from({ length: maxSpill }, (_, k) => `_s${k}`);
      headerLines.push(`var ${stackVars.join(', ')};`);
    }

    // A synchronous AVM2 handler cannot yield to the browser while running.
    // Bound basic-block visits so malformed or non-terminating loops return
    // control instead of locking the tab indefinitely.
    headerLines.push(
      `var _avm2Budget = 100000;`,
      `function _avm2CheckBudget() { if (--_avm2Budget < 0) throw new Error('AVM2 execution limit exceeded'); }`
    );
    for (const block of blocks) block.stmts.unshift('_avm2CheckBudget();');

    const structuredLines = structureCfg(blocks, blocks[0]?.id);
    return [...headerLines, ...structuredLines].join('\n');
  }

  /**
   * Collect reachable instructions via BFS from PC 0 and exception handlers.
   * Skips dead obfuscation bytes behind unconditional jumps and opaque predicates.
   */
  _collectReachable(bytes, exceptions) {
    const visited = new Set();
    const branchTargets = new Set();
    const blockStarts = new Set([0]);
    /** @type {Map<number, object>} */
    const insnMap = new Map();
    const queue = [0];

    for (const exc of exceptions) {
      if (exc.target >= 0 && exc.target < bytes.length) {
        queue.push(exc.target);
        branchTargets.add(exc.target);
        blockStarts.add(exc.target);
      }
    }

    while (queue.length > 0) {
      let pc = queue.pop();
      let prevConstBool = null;

      while (pc >= 0 && pc < bytes.length && !visited.has(pc)) {
        visited.add(pc);
        const insn = this._decodeInstruction(bytes, pc);
        insnMap.set(pc, insn);

        const effectiveBool = branchTargets.has(pc) ? null : prevConstBool;

        if (insn.op === ABC.pushtrue) {
          prevConstBool = true;
        } else if (insn.op === ABC.pushfalse) {
          prevConstBool = false;
        } else {
          prevConstBool = null;
        }

        if (insn.op === ABC.returnvoid || insn.op === ABC.returnvalue || insn.op === ABC.throw) {
          break;
        }

        if (insn.op === ABC.jump) {
          const target = insn.nextPc + insn.offset;
          if (target >= 0 && target < bytes.length) {
            branchTargets.add(target);
            blockStarts.add(target);
            if (!visited.has(target)) queue.push(target);
          }
          break;
        }

        if (insn.op === ABC.lookupswitch) {
          for (const target of insn.targets) {
            if (target >= 0 && target < bytes.length) {
              branchTargets.add(target);
              blockStarts.add(target);
              if (!visited.has(target)) queue.push(target);
            }
          }
          break;
        }

        if (insn.isBranch) {
          const target = insn.nextPc + insn.offset;
          const alwaysTrue =
            (effectiveBool === true && insn.op === ABC.iftrue) ||
            (effectiveBool === false && insn.op === ABC.iffalse);
          const alwaysFalse =
            (effectiveBool === true && insn.op === ABC.iffalse) ||
            (effectiveBool === false && insn.op === ABC.iftrue);

          if (alwaysTrue) {
            insn.opaque = 'taken';
            if (target >= 0 && target < bytes.length) {
              branchTargets.add(target);
              blockStarts.add(target);
              if (!visited.has(target)) queue.push(target);
            }
            break;
          }

          blockStarts.add(insn.nextPc);
          if (!alwaysFalse && target >= 0 && target < bytes.length) {
            branchTargets.add(target);
            blockStarts.add(target);
            if (!visited.has(target)) queue.push(target);
          } else if (alwaysFalse) {
            insn.opaque = 'not-taken';
          }
        }

        pc = insn.nextPc;
      }
    }

    const instructions = Array.from(insnMap.values()).sort((a, b) => a.pc - b.pc);
    return { instructions, branchTargets, blockStarts };
  }

  _splitBasicBlocks(instructions, blockStarts) {
    const rawBlocks = [];
    let current = null;

    for (let idx = 0; idx < instructions.length; idx++) {
      const insn = instructions[idx];
      if (!current || blockStarts.has(insn.pc)) {
        current = { id: insn.pc, insns: [], fallthroughId: null };
        rawBlocks.push(current);
      }
      current.insns.push(insn);
      const endsBlock =
        insn.op === ABC.jump ||
        insn.op === ABC.lookupswitch ||
        insn.op === ABC.returnvoid ||
        insn.op === ABC.returnvalue ||
        insn.op === ABC.throw ||
        insn.isBranch;
      if (endsBlock) {
        const nextInsn = instructions[idx + 1];
        if (!insn.isBranch || insn.opaque === 'not-taken') {
          current.fallthroughId = nextInsn ? nextInsn.pc : null;
        } else {
          current.fallthroughId = nextInsn && nextInsn.pc === insn.nextPc ? nextInsn.pc : (nextInsn ? nextInsn.pc : null);
        }
        current = null;
      } else {
        const nextInsn = instructions[idx + 1];
        if (nextInsn && blockStarts.has(nextInsn.pc)) {
          current.fallthroughId = nextInsn.pc;
        }
      }
    }
    return rawBlocks;
  }

  _simulateBlocks(rawBlocks) {
    const rawMap = new Map();
    for (let i = 0; i < rawBlocks.length; i++) {
      const b = rawBlocks[i];
      if (b.fallthroughId === null && i + 1 < rawBlocks.length) {
        const last = b.insns[b.insns.length - 1];
        if (last.op !== ABC.jump && last.op !== ABC.lookupswitch && last.op !== ABC.returnvoid && last.op !== ABC.returnvalue && last.op !== ABC.throw) {
          b.fallthroughId = rawBlocks[i + 1].id;
        }
      }
      rawMap.set(b.id, b);
    }

    const entryDepth = new Map([[rawBlocks[0].id, 0]]);
    const simulated = new Map();
    const queue = [rawBlocks[0].id];
    let maxSpill = 0;

    while (queue.length > 0) {
      const bid = queue.shift();
      if (simulated.has(bid)) continue;
      const raw = rawMap.get(bid);
      if (!raw) continue;

      const d = entryDepth.get(bid) ?? 0;
      this.stack = Array.from({ length: d }, (_, k) => `_s${k}`);
      this.lines = [];

      const lastIdx = raw.insns.length - 1;
      for (let k = 0; k < lastIdx; k++) {
        this._emitInstruction(raw.insns[k]);
      }

      const last = raw.insns[lastIdx];
      /** @type {import('../cfg-structurer.js').BasicBlock} */
      let bb;

      if (last.op === ABC.returnvoid || last.op === ABC.returnvalue || last.op === ABC.throw) {
        this._emitInstruction(last);
        bb = {
          id: bid,
          stmts: this.lines,
          term: last.op === ABC.throw ? 'throw' : 'return',
        };
      } else if (last.op === ABC.jump) {
        const outDepth = this._spillStack();
        if (outDepth > maxSpill) maxSpill = outDepth;
        const target = last.nextPc + last.offset;
        bb = { id: bid, stmts: this.lines, term: 'jump', next: rawMap.has(target) ? target : null };
        if (bb.next !== null && !entryDepth.has(bb.next)) {
          entryDepth.set(bb.next, outDepth);
          queue.push(bb.next);
        }
      } else if (last.op === ABC.lookupswitch) {
        const switchExpr = this._pop();
        const outDepth = this._spillStack();
        if (outDepth > maxSpill) maxSpill = outDepth;
        const defTarget = rawMap.has(last.targets[0]) ? last.targets[0] : null;
        const byTarget = new Map();
        for (let c = 1; c < last.targets.length; c++) {
          const t = last.targets[c];
          if (!rawMap.has(t) || t === defTarget) continue;
          if (!byTarget.has(t)) byTarget.set(t, []);
          byTarget.get(t).push(c - 1);
        }
        const switchCases = Array.from(byTarget.entries()).map(([target, values]) => ({ values, target }));
        bb = { id: bid, stmts: this.lines, term: 'switch', switchExpr, switchDefault: defTarget, switchCases };
        for (const t of [defTarget, ...switchCases.map(c => c.target)]) {
          if (t !== null && !entryDepth.has(t)) {
            entryDepth.set(t, outDepth);
            queue.push(t);
          }
        }
      } else if (last.isBranch) {
        const target = last.nextPc + last.offset;
        const fall = raw.fallthroughId;
        if (last.opaque === 'taken') {
          this._pop();
          const outDepth = this._spillStack();
          if (outDepth > maxSpill) maxSpill = outDepth;
          bb = { id: bid, stmts: this.lines, term: 'jump', next: rawMap.has(target) ? target : null };
          if (bb.next !== null && !entryDepth.has(bb.next)) {
            entryDepth.set(bb.next, outDepth);
            queue.push(bb.next);
          }
        } else if (last.opaque === 'not-taken') {
          this._pop();
          const outDepth = this._spillStack();
          if (outDepth > maxSpill) maxSpill = outDepth;
          bb = { id: bid, stmts: this.lines, term: 'fallthrough', next: fall };
          if (fall !== null && !entryDepth.has(fall)) {
            entryDepth.set(fall, outDepth);
            queue.push(fall);
          }
        } else {
          const cond = this._branchCond(last);
          const outDepth = this._spillStack();
          if (outDepth > maxSpill) maxSpill = outDepth;
          const tTarget = rawMap.has(target) ? target : null;
          const fTarget = fall !== null && rawMap.has(fall) ? fall : null;
          bb = { id: bid, stmts: this.lines, term: 'branch', cond, trueTarget: tTarget, falseTarget: fTarget };
          for (const t of [fTarget, tTarget]) {
            if (t !== null && !entryDepth.has(t)) {
              entryDepth.set(t, outDepth);
              queue.push(t);
            }
          }
        }
      } else {
        this._emitInstruction(last);
        const outDepth = this._spillStack();
        if (outDepth > maxSpill) maxSpill = outDepth;
        const nxt = raw.fallthroughId !== null && rawMap.has(raw.fallthroughId) ? raw.fallthroughId : null;
        bb = { id: bid, stmts: this.lines, term: 'fallthrough', next: nxt };
        if (nxt !== null && !entryDepth.has(nxt)) {
          entryDepth.set(nxt, outDepth);
          queue.push(nxt);
        }
      }

      simulated.set(bid, bb);
    }

    const blocks = rawBlocks.map(r => simulated.get(r.id)).filter(Boolean);
    return { blocks, maxSpill };
  }

  _spillStack() {
    const d = this.stack.length;
    for (let k = 0; k < d; k++) {
      if (this.stack[k] !== `_s${k}`) {
        this.lines.push(`_s${k} = ${this.stack[k]};`);
      }
    }
    return d;
  }

  _branchCond(insn) {
    switch (insn.op) {
      case ABC.iftrue:     return _simplifyCond(this._pop());
      case ABC.iffalse:    return _negateCond(this._pop());
      case ABC.ifeq:       { const b = this._pop(); const a = this._pop(); return `(${a} == ${b})`; }
      case ABC.ifne:       { const b = this._pop(); const a = this._pop(); return `(${a} != ${b})`; }
      case ABC.iflt:       { const b = this._pop(); const a = this._pop(); return `(${a} < ${b})`; }
      case ABC.ifle:       { const b = this._pop(); const a = this._pop(); return `(${a} <= ${b})`; }
      case ABC.ifgt:       { const b = this._pop(); const a = this._pop(); return `(${a} > ${b})`; }
      case ABC.ifge:       { const b = this._pop(); const a = this._pop(); return `(${a} >= ${b})`; }
      case ABC.ifnlt:      { const b = this._pop(); const a = this._pop(); return `!(${a} < ${b})`; }
      case ABC.ifnle:      { const b = this._pop(); const a = this._pop(); return `!(${a} <= ${b})`; }
      case ABC.ifngt:      { const b = this._pop(); const a = this._pop(); return `!(${a} > ${b})`; }
      case ABC.ifnge:      { const b = this._pop(); const a = this._pop(); return `!(${a} >= ${b})`; }
      case ABC.ifstricteq: { const b = this._pop(); const a = this._pop(); return `(${a} === ${b})`; }
      case ABC.ifstrictne: { const b = this._pop(); const a = this._pop(); return `(${a} !== ${b})`; }
      default: return 'true';
    }
  }

  /** Decode a single instruction's operands without executing stack effects. */
  _decodeInstruction(bytes, pc) {
    const op = bytes[pc];
    let i = pc + 1;
    const insn = { pc, op, nextPc: i, isBranch: false };

    switch (op) {
      // 0 operands
      case ABC.bkpt: case ABC.nop: case ABC.throw: case ABC.dxnslate: case ABC.label:
      case ABC.pushwith: case ABC.popscope: case ABC.nextname: case ABC.hasnext:
      case ABC.pushnull: case ABC.pushundefined: case ABC.nextvalue:
      case ABC.pushtrue: case ABC.pushfalse: case ABC.pushnan:
      case ABC.pop: case ABC.dup: case ABC.swap: case ABC.pushscope:
      case ABC.li8: case ABC.li16: case ABC.li32: case ABC.lf32: case ABC.lf64:
      case ABC.si8: case ABC.si16: case ABC.si32: case ABC.sf32: case ABC.sf64:
      case ABC.returnvoid: case ABC.returnvalue:
      case ABC.sxi1: case ABC.sxi8: case ABC.sxi16:
      case ABC.newactivation: case ABC.getglobalscope:
      case ABC.setpropertylate: case ABC.deletepropertylate:
      case ABC.convert_s: case ABC.esc_xelem: case ABC.esc_xattr:
      case ABC.convert_i: case ABC.convert_u: case ABC.convert_d:
      case ABC.convert_b: case ABC.convert_o: case ABC.checkfilter:
      case ABC.coerce_b: case ABC.coerce_a: case ABC.coerce_i:
      case ABC.coerce_d: case ABC.coerce_s: case ABC.astypelate:
      case ABC.coerce_u: case ABC.coerce_o:
      case ABC.negate: case ABC.increment: case ABC.decrement:
      case ABC.typeof: case ABC.not: case ABC.bitnot:
      case ABC.add: case ABC.subtract: case ABC.multiply: case ABC.divide: case ABC.modulo:
      case ABC.lshift: case ABC.rshift: case ABC.urshift:
      case ABC.bitand: case ABC.bitor: case ABC.bitxor:
      case ABC.equals: case ABC.strictequals: case ABC.lessthan: case ABC.lessequals:
      case ABC.greaterthan: case ABC.greaterequals:
      case ABC.instanceof: case ABC.istypelate: case ABC.in:
      case ABC.increment_i: case ABC.decrement_i: case ABC.negate_i:
      case ABC.add_i: case ABC.subtract_i: case ABC.multiply_i:
      case ABC.getlocal0: case ABC.getlocal1: case ABC.getlocal2: case ABC.getlocal3:
      case ABC.setlocal0: case ABC.setlocal1: case ABC.setlocal2: case ABC.setlocal3:
      case ABC.timestamp:
        break;

      // u8 operand
      case ABC.pushbyte: {
        insn.a = i < bytes.length ? ((bytes[i++] << 24) >> 24) : 0;
        break;
      }

      // s24 branch/jump operands
      case ABC.ifnlt: case ABC.ifnle: case ABC.ifngt: case ABC.ifnge:
      case ABC.jump:
      case ABC.iftrue: case ABC.iffalse:
      case ABC.ifeq: case ABC.ifne:
      case ABC.iflt: case ABC.ifle:
      case ABC.ifgt: case ABC.ifge:
      case ABC.ifstricteq: case ABC.ifstrictne: {
        insn.offset = i + 3 <= bytes.length ? this._readS24(bytes, i) : 0;
        i = Math.min(i + 3, bytes.length);
        insn.isBranch = op !== ABC.jump;
        break;
      }

      // lookupswitch: s24 default, u30 caseCount, (caseCount + 1) * s24
      case ABC.lookupswitch: {
        const defOff = i + 3 <= bytes.length ? this._readS24(bytes, i) : 0;
        i = Math.min(i + 3, bytes.length);
        const cntR = this._readU30(bytes, i);
        i = cntR.next;
        const caseCount = Math.min(cntR.val, 4096);
        const targets = [pc + defOff];
        for (let c = 0; c <= caseCount && i + 3 <= bytes.length; c++) {
          const cOff = this._readS24(bytes, i);
          i += 3;
          targets.push(pc + cOff);
        }
        insn.targets = targets;
        break;
      }

      // single u30 operand
      case ABC.getsuper: case ABC.setsuper: case ABC.dxns: case ABC.kill:
      case ABC.pushshort: case ABC.pushstring: case ABC.pushint: case ABC.pushuint:
      case ABC.pushdouble: case ABC.pushnamespace:
      case ABC.newfunction: case ABC.call: case ABC.construct: case ABC.constructsuper:
      case ABC.applytype: case ABC.newobject: case ABC.newarray: case ABC.newclass:
      case ABC.getdescendants: case ABC.newcatch:
      case ABC.findpropglobalstrict: case ABC.findpropglobal:
      case ABC.findpropstrict: case ABC.findproperty: case ABC.finddef:
      case ABC.getlex: case ABC.setproperty: case ABC.getlocal: case ABC.setlocal:
      case ABC.getscopeobject: case ABC.getproperty: case ABC.getouterscope:
      case ABC.initproperty: case ABC.deleteproperty:
      case ABC.getslot: case ABC.setslot: case ABC.getglobalslot: case ABC.setglobalslot:
      case ABC.coerce: case ABC.astype: case ABC.istype:
      case ABC.inclocal: case ABC.declocal: case ABC.inclocal_i: case ABC.declocal_i:
      case ABC.debugline: case ABC.debugfile: case ABC.bkptline: {
        const r = this._readU30(bytes, i);
        insn.a = r.val;
        i = r.next;
        break;
      }

      // two u30 operands
      case ABC.hasnext2:
      case ABC.callmethod: case ABC.callstatic:
      case ABC.callsuper: case ABC.callproperty:
      case ABC.constructprop: case ABC.callsuperid:
      case ABC.callproplex: case ABC.callsupervoid: case ABC.callpropvoid: {
        const r1 = this._readU30(bytes, i);
        const r2 = this._readU30(bytes, r1.next);
        insn.a = r1.val;
        insn.b = r2.val;
        i = r2.next;
        break;
      }

      // debug: u8 debugType, u30 index, u8 reg, u30 extra
      case ABC.debug: {
        if (i < bytes.length) insn.a = bytes[i++];
        const r1 = this._readU30(bytes, i);
        i = r1.next;
        if (i < bytes.length) i++;
        const r2 = this._readU30(bytes, i);
        i = r2.next;
        break;
      }

      default:
        break;
    }

    insn.nextPc = i;
    return insn;
  }

  /** Emit JS for a single decoded instruction. Returns true if control flow unconditionally leaves. */
  _emitInstruction(insn) {
    const op = insn.op;

    switch (op) {
      // --- Push constants ---
      case ABC.pushbyte:
        this.stack.push(String(insn.a));
        return false;
      case ABC.pushshort: {
        // u30 sign-extended from 16-bit
        const raw = insn.a & 0xFFFF;
        const val = raw >= 0x8000 ? raw - 0x10000 : raw;
        this.stack.push(String(val));
        return false;
      }
      case ABC.pushint:
        this.stack.push(String(this.cp.ints[insn.a] ?? 0));
        return false;
      case ABC.pushuint:
        this.stack.push(String(this.cp.uints[insn.a] ?? 0));
        return false;
      case ABC.pushdouble:
        this.stack.push(String(this.cp.doubles[insn.a] ?? 0));
        return false;
      case ABC.pushstring:
        this.stack.push(JSON.stringify(this.cp.strings[insn.a] ?? ''));
        return false;
      case ABC.pushnamespace:
        this.stack.push(JSON.stringify(this.cp.strings[this.cp.namespaces[insn.a]?.nameIndex ?? 0] ?? ''));
        return false;
      case ABC.pushtrue:
        this.stack.push('true');
        return false;
      case ABC.pushfalse:
        this.stack.push('false');
        return false;
      case ABC.pushnull:
        this.stack.push('null');
        return false;
      case ABC.pushundefined:
        this.stack.push('undefined');
        return false;
      case ABC.pushnan:
        this.stack.push('NaN');
        return false;

      // --- Stack ---
      case ABC.pop: {
        const v = this._pop();
        if (v !== 'undefined') this.lines.push(`${v};`);
        return false;
      }
      case ABC.dup: {
        const v = this._peek();
        if (v.length > 24) {
          const tmp = this._tmpVar();
          this.stack.pop();
          this.lines.push(`var ${tmp} = ${v};`);
          this.stack.push(tmp, tmp);
        } else {
          this.stack.push(v);
        }
        return false;
      }
      case ABC.swap: {
        const a = this._pop();
        const b = this._pop();
        this.stack.push(a, b);
        return false;
      }

      // --- Locals ---
      case ABC.getlocal0: this.stack.push(this._thisRef()); return false;
      case ABC.getlocal1: this.stack.push('_l1'); return false;
      case ABC.getlocal2: this.stack.push('_l2'); return false;
      case ABC.getlocal3: this.stack.push('_l3'); return false;
      case ABC.getlocal:  this.stack.push(insn.a === 0 ? this._thisRef() : `_l${insn.a}`); return false;

      case ABC.setlocal0: { this._pop(); return false; } // cannot assign to `this` in JS
      case ABC.setlocal1: this.lines.push(`_l1 = ${this._pop()};`); return false;
      case ABC.setlocal2: this.lines.push(`_l2 = ${this._pop()};`); return false;
      case ABC.setlocal3: this.lines.push(`_l3 = ${this._pop()};`); return false;
      case ABC.setlocal: {
        const val = this._pop();
        if (insn.a !== 0) this.lines.push(`_l${insn.a} = ${val};`);
        return false;
      }
      case ABC.kill:
        if (insn.a !== 0) this.lines.push(`_l${insn.a} = undefined;`);
        return false;

      // --- Arithmetic ---
      case ABC.add: case ABC.add_i:           this._binop('+'); return false;
      case ABC.subtract: case ABC.subtract_i: this._binop('-'); return false;
      case ABC.multiply: case ABC.multiply_i: this._binop('*'); return false;
      case ABC.divide:                        this._binop('/'); return false;
      case ABC.modulo:                        this._binop('%'); return false;
      case ABC.negate:     { const v = this._pop(); this.stack.push(`(-(${v}))`); return false; }
      case ABC.negate_i:   { const v = this._pop(); this.stack.push(`(-(${v}|0))`); return false; }
      case ABC.increment:  { const v = this._pop(); this.stack.push(`((${v}) + 1)`); return false; }
      case ABC.decrement:  { const v = this._pop(); this.stack.push(`((${v}) - 1)`); return false; }
      case ABC.increment_i:{ const v = this._pop(); this.stack.push(`((${v}|0) + 1)`); return false; }
      case ABC.decrement_i:{ const v = this._pop(); this.stack.push(`((${v}|0) - 1)`); return false; }
      case ABC.inclocal:   if (insn.a !== 0) this.lines.push(`_l${insn.a}++;`); return false;
      case ABC.declocal:   if (insn.a !== 0) this.lines.push(`_l${insn.a}--;`); return false;
      case ABC.inclocal_i: if (insn.a !== 0) this.lines.push(`_l${insn.a} = (_l${insn.a}|0) + 1;`); return false;
      case ABC.declocal_i: if (insn.a !== 0) this.lines.push(`_l${insn.a} = (_l${insn.a}|0) - 1;`); return false;

      // --- Comparison ---
      case ABC.equals:        this._binop('=='); return false;
      case ABC.strictequals:  this._binop('==='); return false;
      case ABC.lessthan:      this._binop('<'); return false;
      case ABC.lessequals:    this._binop('<='); return false;
      case ABC.greaterthan:   this._binop('>'); return false;
      case ABC.greaterequals: this._binop('>='); return false;
      case ABC.in:            this._binop('in'); return false;

      // --- Logic / bitwise ---
      case ABC.not:     { const v = this._pop(); this.stack.push(`(!(${v}))`); return false; }
      case ABC.bitnot:  { const v = this._pop(); this.stack.push(`(~(${v}))`); return false; }
      case ABC.bitand:  this._binop('&'); return false;
      case ABC.bitor:   this._binop('|'); return false;
      case ABC.bitxor:  this._binop('^'); return false;
      case ABC.lshift:  this._binop('<<'); return false;
      case ABC.rshift:  this._binop('>>'); return false;
      case ABC.urshift: this._binop('>>>'); return false;

      // --- Scope ---
      case ABC.pushscope:
      case ABC.pushwith:
        this.scopes.push(this._pop());
        return false;
      case ABC.popscope:
        this.scopes.pop();
        return false;
      case ABC.getscopeobject:
        this.stack.push(this.scopes[insn.a] ?? 'globalThis');
        return false;
      case ABC.getouterscope:
        this.stack.push('globalThis');
        return false;
      case ABC.getglobalscope:
        this.stack.push('globalThis');
        return false;

      // --- Property access ---
      case ABC.getproperty: {
        const prop = this._popMultinameAccess(insn.a);
        const obj = this._pop();
        this.stack.push(`(${obj})${prop}`);
        return false;
      }
      case ABC.setproperty:
      case ABC.initproperty: {
        const val = this._pop();
        const prop = this._popMultinameAccess(insn.a);
        const obj = this._pop();
        // Script inits may use getlocal0→this; guard so missing receivers don't throw.
        // Pre-super ctor body writes go to `_pre` (ES6 forbids touching `this` first).
        if (obj === '_pre') {
          this.lines.push(`_pre${prop} = ${val};`);
        } else if (obj === 'this') {
          this.lines.push(`(this || globalThis)${prop} = ${val};`);
        } else {
          this.lines.push(`(${obj})${prop} = ${val};`);
        }
        return false;
      }
      case ABC.setpropertylate: {
        const val = this._pop();
        const key = this._pop();
        const obj = this._pop();
        this.lines.push(`(${obj})[${key}] = ${val};`);
        return false;
      }
      case ABC.deleteproperty: {
        const prop = this._popMultinameAccess(insn.a);
        const obj = this._pop();
        this.stack.push(`delete (${obj})${prop}`);
        return false;
      }
      case ABC.deletepropertylate: {
        const key = this._pop();
        const obj = this._pop();
        this.stack.push(`delete (${obj})[${key}]`);
        return false;
      }
      case ABC.getsuper: {
        const prop = this._popMultinameAccess(insn.a);
        const obj = this._pop();
        this.stack.push(this.hasSuper ? `super${prop}` : `(${obj})${prop}`);
        return false;
      }
      case ABC.setsuper: {
        const val = this._pop();
        const prop = this._popMultinameAccess(insn.a);
        const obj = this._pop();
        this.lines.push(this.hasSuper ? `super${prop} = ${val};` : `(${obj})${prop} = ${val};`);
        return false;
      }
      case ABC.getdescendants: {
        const prop = this._popMultinameAccess(insn.a);
        const obj = this._pop();
        this.stack.push(`(${obj})${prop}`);
        return false;
      }
      case ABC.getslot: {
        const obj = this._pop();
        this.stack.push(`(${obj}).__slots?.[${insn.a}]`);
        return false;
      }
      case ABC.setslot: {
        const val = this._pop();
        const obj = this._pop();
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = ${obj}; if (!${tmp}.__slots) ${tmp}.__slots = []; ${tmp}.__slots[${insn.a}] = ${val};`);
        return false;
      }
      case ABC.getglobalslot:
        this.stack.push(`globalThis.__slots?.[${insn.a}]`);
        return false;
      case ABC.setglobalslot: {
        const val = this._pop();
        this.lines.push(`if (!globalThis.__slots) globalThis.__slots = []; globalThis.__slots[${insn.a}] = ${val};`);
        return false;
      }

      // --- Find property ---
      case ABC.findpropstrict:
      case ABC.findpropglobalstrict: {
        const name = this._popMultinameName(insn.a);
        this.stack.push(`_findProp(${name}, ${this._thisRef()})`);
        return false;
      }
      case ABC.findproperty:
      case ABC.findpropglobal:
      case ABC.finddef: {
        const name = this._popMultinameName(insn.a);
        this.stack.push(`(_findProp(${name}, ${this._thisRef()}) ?? globalThis)`);
        return false;
      }
      case ABC.getlex: {
        const name = this._multiname(insn.a);
        this.stack.push(`_getlex(${JSON.stringify(name)})`);
        return false;
      }

      // --- Object/array/function creation ---
      case ABC.newobject: {
        const count = Math.min(insn.a, MAX_STACK_ARGS);
        const pairs = new Array(count);
        for (let n = count - 1; n >= 0; n--) {
          const val = this._pop();
          const key = this._pop();
          pairs[n] = `[${key}]: ${val}`;
        }
        this.stack.push(`({${pairs.join(', ')}})`);
        return false;
      }
      case ABC.newarray: {
        const items = this._popN(insn.a);
        this.stack.push(`[${items.join(', ')}]`);
        return false;
      }
      case ABC.newactivation: {
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = Object.create(null);`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.newcatch: {
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = {};`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.newclass: {
        this._pop(); // base class on stack
        this.stack.push(`_classes[${insn.a}]`);
        return false;
      }
      case ABC.newfunction: {
        const m = this.abc.methods[insn.a];
        const params = buildParamList(m);
        const body = m?.body
          ? transpileMethodBody(m, this.abc, this.diag, false, false)
          : '// empty';
        this.stack.push(`(function(${params}) {\n${indent(body, 1)}\n})`);
        return false;
      }

      // --- Construct / Call ---
      case ABC.construct: {
        const args = this._popN(insn.a);
        const ctor = this._pop();
        this.stack.push(`new (${ctor})(${args.join(', ')})`);
        return false;
      }
      case ABC.constructsuper: {
        const args = this._popN(insn.a);
        this._pop(); // receiver
        if (this.hasSuper && !this._emittedSuper) {
          this.lines.push(`super(${args.join(', ')});`);
          this._emittedSuper = true;
          // Trait defaults first, then replay pre-super body writes (they win).
          for (const s of this.instanceSlots) this.lines.push(s);
          if (this._usePreSuper) {
            this.lines.push(`for (var _pk in _pre) { this[_pk] = _pre[_pk]; }`);
          }
          // Flash attaches a linked symbol's frame children before its AS3
          // constructor body accesses them. The callback maps this class name
          // back to its SymbolClass character and binds those child instances.
          this.lines.push(`if (typeof globalThis.__swoof_bindAs3SymbolInstance === 'function') globalThis.__swoof_bindAs3SymbolInstance(this);`);
        }
        return false;
      }
      case ABC.constructprop: {
        const args = this._popN(insn.b);
        const prop = this._popMultinameAccess(insn.a);
        const obj = this._pop();
        this.stack.push(`new ((${obj})${prop})(${args.join(', ')})`);
        return false;
      }
      case ABC.callproperty:
      case ABC.callproplex: {
        const args = this._popN(insn.b);
        const prop = this._popMultinameAccess(insn.a);
        const obj = this._pop();
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = (${obj})${prop}(${args.join(', ')});`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.callpropvoid: {
        const args = this._popN(insn.b);
        const prop = this._popMultinameAccess(insn.a);
        const obj = this._pop();
        this.lines.push(`(${obj})${prop}(${args.join(', ')});`);
        return false;
      }
      case ABC.callsuper: {
        const args = this._popN(insn.b);
        const prop = this._popMultinameAccess(insn.a);
        const obj = this._pop();
        const tmp = this._tmpVar();
        const target = this.hasSuper ? `super${prop}` : `(${obj})${prop}`;
        this.lines.push(`var ${tmp} = ${target}(${args.join(', ')});`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.callsupervoid: {
        const args = this._popN(insn.b);
        const prop = this._popMultinameAccess(insn.a);
        const obj = this._pop();
        const target = this.hasSuper ? `super${prop}` : `(${obj})${prop}`;
        this.lines.push(`${target}(${args.join(', ')});`);
        return false;
      }
      case ABC.callmethod:
      case ABC.callsuperid: {
        const args = this._popN(insn.b);
        const obj = this._pop();
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = (${obj}).__method_${insn.a}?.(${args.join(', ')});`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.callstatic: {
        const args = this._popN(insn.b);
        const recv = this._pop();
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = _callStatic(${insn.a}, ${recv}, [${args.join(', ')}]);`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.call: {
        const args = this._popN(insn.a);
        this._pop(); // receiver
        const fn = this._pop();
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = (${fn})(${args.join(', ')});`);
        this.stack.push(tmp);
        return false;
      }

      // --- Return / Throw ---
      case ABC.returnvalue: {
        const v = this._pop();
        this.lines.push(`return ${v};`);
        return true;
      }
      case ABC.returnvoid:
        this.lines.push(`return;`);
        return true;
      case ABC.throw: {
        const v = this._pop();
        this.lines.push(`throw ${v};`);
        return true;
      }

      // --- Control flow ---
      case ABC.jump:
        this.lines.push(`/* jump ${insn.offset >= 0 ? '+' : ''}${insn.offset} */`);
        return true;
      case ABC.lookupswitch: {
        const idx = this._pop();
        this.lines.push(`/* lookupswitch(${idx}) */`);
        return true;
      }
      case ABC.iftrue: {
        const v = this._pop();
        if (insn.opaque === 'taken') {
          this.lines.push(`/* opaque iftrue (${v}) → +${insn.offset} */`);
          return true;
        }
        if (insn.opaque !== 'not-taken') {
          this.lines.push(`if (${v}) { /* branch +${insn.offset} */ }`);
        }
        return false;
      }
      case ABC.iffalse: {
        const v = this._pop();
        if (insn.opaque === 'taken') {
          this.lines.push(`/* opaque iffalse (${v}) → +${insn.offset} */`);
          return true;
        }
        if (insn.opaque !== 'not-taken') {
          this.lines.push(`if (!(${v})) { /* branch +${insn.offset} */ }`);
        }
        return false;
      }
      case ABC.ifeq:       { const b = this._pop(); const a = this._pop(); this.lines.push(`if (${a} == ${b}) { /* ifeq */ }`); return false; }
      case ABC.ifne:       { const b = this._pop(); const a = this._pop(); this.lines.push(`if (${a} != ${b}) { /* ifne */ }`); return false; }
      case ABC.iflt:       { const b = this._pop(); const a = this._pop(); this.lines.push(`if (${a} < ${b}) { /* iflt */ }`); return false; }
      case ABC.ifle:       { const b = this._pop(); const a = this._pop(); this.lines.push(`if (${a} <= ${b}) { /* ifle */ }`); return false; }
      case ABC.ifgt:       { const b = this._pop(); const a = this._pop(); this.lines.push(`if (${a} > ${b}) { /* ifgt */ }`); return false; }
      case ABC.ifge:       { const b = this._pop(); const a = this._pop(); this.lines.push(`if (${a} >= ${b}) { /* ifge */ }`); return false; }
      case ABC.ifnlt:      { const b = this._pop(); const a = this._pop(); this.lines.push(`if (!(${a} < ${b})) { /* ifnlt */ }`); return false; }
      case ABC.ifnle:      { const b = this._pop(); const a = this._pop(); this.lines.push(`if (!(${a} <= ${b})) { /* ifnle */ }`); return false; }
      case ABC.ifngt:      { const b = this._pop(); const a = this._pop(); this.lines.push(`if (!(${a} > ${b})) { /* ifngt */ }`); return false; }
      case ABC.ifnge:      { const b = this._pop(); const a = this._pop(); this.lines.push(`if (!(${a} >= ${b})) { /* ifnge */ }`); return false; }
      case ABC.ifstricteq: { const b = this._pop(); const a = this._pop(); this.lines.push(`if (${a} === ${b}) { /* ifstricteq */ }`); return false; }
      case ABC.ifstrictne: { const b = this._pop(); const a = this._pop(); this.lines.push(`if (${a} !== ${b}) { /* ifstrictne */ }`); return false; }

      // --- Type coercions ---
      case ABC.coerce: case ABC.coerce_a: case ABC.coerce_o:
      case ABC.convert_o: case ABC.checkfilter: case ABC.astype:
        return false;
      case ABC.coerce_s:   { const v = this._pop(); this.stack.push(`(${v} == null ? null : String(${v}))`); return false; }
      case ABC.coerce_b:
      case ABC.convert_b:  { const v = this._pop(); this.stack.push(`Boolean(${v})`); return false; }
      case ABC.coerce_i:
      case ABC.convert_i:  { const v = this._pop(); this.stack.push(`(${v}|0)`); return false; }
      case ABC.coerce_u:
      case ABC.convert_u:  { const v = this._pop(); this.stack.push(`(${v}>>>0)`); return false; }
      case ABC.coerce_d:
      case ABC.convert_d:  { const v = this._pop(); this.stack.push(`Number(${v})`); return false; }
      case ABC.convert_s:
      case ABC.esc_xelem:
      case ABC.esc_xattr:  { const v = this._pop(); this.stack.push(`String(${v})`); return false; }
      case ABC.astypelate: { const t = this._pop(); const v = this._pop(); this.stack.push(`((${v}) instanceof (${t}) ? (${v}) : null)`); return false; }
      case ABC.instanceof: { const t = this._pop(); const v = this._pop(); this.stack.push(`((${v}) instanceof (${t}))`); return false; }
      case ABC.istype:     { const v = this._pop(); this.stack.push(`((${v}) instanceof (_getlex(${JSON.stringify(this._multiname(insn.a))}) || Object))`); return false; }
      case ABC.istypelate: { const t = this._pop(); const v = this._pop(); this.stack.push(`((${v}) instanceof (${t}))`); return false; }
      case ABC.typeof:     { const v = this._pop(); this.stack.push(`(typeof (${v}))`); return false; }

      // --- Iteration ---
      // hasnext2 objectReg, indexReg: increments indexReg, pushes whether more props.
      // Index starts at 0 ("before first"); after hasnext2 it is 1-based for nextname/nextvalue.
      case ABC.hasnext2:
        this.stack.push(
          `(((_l${insn.b} = (_l${insn.b} | 0) + 1) - 1) < Object.keys(_l${insn.a} || {}).length)`
        );
        return false;
      case ABC.hasnext: {
        const idx = this._pop();
        const obj = this._pop();
        this.stack.push(`((${idx}|0) < Object.keys(${obj} || {}).length ? (${idx}|0) + 1 : 0)`);
        return false;
      }
      case ABC.nextname: {
        const idx = this._pop();
        const obj = this._pop();
        this.stack.push(`Object.keys(${obj} || {})[((${idx})|0) - 1]`);
        return false;
      }
      case ABC.nextvalue: {
        const idx = this._pop();
        const obj = this._pop();
        this.stack.push(`Object.values(${obj} || {})[((${idx})|0) - 1]`);
        return false;
      }

      // --- Domain memory & sign extension ---
      case ABC.li8: case ABC.li16: case ABC.li32: case ABC.lf32: case ABC.lf64: {
        const addr = this._pop();
        this.stack.push(`_memRead(${op}, ${addr})`);
        return false;
      }
      case ABC.si8: case ABC.si16: case ABC.si32: case ABC.sf32: case ABC.sf64: {
        const addr = this._pop();
        const val = this._pop();
        this.lines.push(`_memWrite(${op}, ${addr}, ${val});`);
        return false;
      }
      case ABC.sxi1: case ABC.sxi8: case ABC.sxi16: {
        const v = this._pop();
        this.stack.push(`(${v}|0)`);
        return false;
      }

      // --- XML / NOP / Debug ---
      case ABC.dxns: case ABC.nop: case ABC.bkpt: case ABC.label:
      case ABC.debug: case ABC.debugline: case ABC.debugfile:
      case ABC.bkptline: case ABC.timestamp:
        return false;
      case ABC.dxnslate:
        this._pop();
        return false;

      // --- Generics ---
      case ABC.applytype: {
        this._popN(insn.a);
        const type = this._pop();
        this.stack.push(`${type}`);
        return false;
      }

      default: {
        const hex = op.toString(16).padStart(2, '0');
        this.diag.warn(`Unsupported AVM2 instruction 0x${hex}`, 'transpile', { opcode: op });
        this.lines.push(`throw new Error("Unsupported AVM2 instruction 0x${hex}");`);
        return false;
      }
    }
  }

  // ---- Helpers ----

  _pop() { return this.stack.length > 0 ? this.stack.pop() : 'undefined'; }
  _peek() { return this.stack.length > 0 ? this.stack[this.stack.length - 1] : 'undefined'; }

  _popN(n) {
    const count = Math.min(Math.max(0, n | 0), MAX_STACK_ARGS);
    const args = new Array(count);
    for (let i = count - 1; i >= 0; i--) {
      args[i] = this._pop();
    }
    return args;
  }

  _binop(op) {
    const r = this._pop();
    const l = this._pop();
    this.stack.push(`(${l} ${op} ${r})`);
  }

  _tmpVar() {
    return `_t${this._tmp++}`;
  }

  /** @param {number} idx @returns {string} */
  _multiname(idx) {
    return this.cp.multinames[idx]?.localName || `_mn${idx}`;
  }

  /**
   * Pops runtime multiname components from stack if required and returns `.prop` or `[expr]`.
   * @param {number} idx
   * @returns {string}
   */
  _popMultinameAccess(idx) {
    const mn = this.cp.multinames[idx];
    if (!mn) return `._mn${idx}`;
    if (mn.kind === MN_MULTINAME_L || mn.kind === MN_MULTINAME_LA) {
      const key = this._pop();
      return `[${key}]`;
    }
    if (mn.kind === MN_RTQNAME_L || mn.kind === MN_RTQNAME_LA) {
      const key = this._pop();
      this._pop(); // runtime ns
      return `[${key}]`;
    }
    if (mn.kind === MN_RTQNAME || mn.kind === MN_RTQNAME_A) {
      this._pop(); // runtime ns
      return _propAccess(mn.localName || `_mn${idx}`);
    }
    return _propAccess(mn.localName || `_mn${idx}`);
  }

  /**
   * Pops runtime multiname components if required and returns JS expression string for the name.
   * @param {number} idx
   * @returns {string}
   */
  _popMultinameName(idx) {
    const mn = this.cp.multinames[idx];
    if (!mn) return JSON.stringify(`_mn${idx}`);
    if (mn.kind === MN_MULTINAME_L || mn.kind === MN_MULTINAME_LA) {
      return `String(${this._pop()})`;
    }
    if (mn.kind === MN_RTQNAME_L || mn.kind === MN_RTQNAME_LA) {
      const key = this._pop();
      this._pop();
      return `String(${key})`;
    }
    if (mn.kind === MN_RTQNAME || mn.kind === MN_RTQNAME_A) {
      this._pop();
      return JSON.stringify(mn.localName || `_mn${idx}`);
    }
    return JSON.stringify(mn.localName || `_mn${idx}`);
  }

  _readU30(bytes, i) {
    let val = 0, shift = 0, next = i;
    while (shift < 35 && next < bytes.length) {
      const b = bytes[next++];
      val |= (b & 0x7F) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
    }
    return { val: val >>> 0, next };
  }

  _readS24(bytes, i) {
    const v = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16);
    return v >= 0x800000 ? v - 0x1000000 : v;
  }
}

// ---- AVM2 runtime stubs (emitted into every AVM2 bundle) ----
export const AVM2_RUNTIME_STUB = `
// swoof AVM2 glue — player builtins come from swflib.js
var _classes = (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.builtins)
  ? Object.assign(Object.create(null), __swoof_swflib.builtins)
  : {};
var _findPropCache = {};

function _findProp(name, obj) {
  var host = globalThis;
  if (obj != null && typeof obj === 'object' && name in obj) host = obj;
  else if (typeof name === 'string' && name in globalThis) host = globalThis;
  else if (typeof name === 'string' && name in _classes) host = _classes;
  // Ensure host[name] is defined so (...).Dictionary / (...).addFrameScript work
  if (typeof name === 'string' && (host[name] == null || host[name] === undefined)) {
    var v = _getlex(name);
    try { host[name] = v; } catch (_) {}
  }
  return host;
}

function _stubClass(name) {
  function AS3Stub() {}
  AS3Stub.displayName = name;
  AS3Stub.prototype = {};
  return AS3Stub;
}

/** AS3 Class type — functions count as classes for \`x instanceof Class\`. */
function Class() {}
Object.defineProperty(Class, Symbol.hasInstance, {
  value: function (v) { return typeof v === 'function'; },
});
try { globalThis.Class = Class; } catch (_) {}
_classes.Class = Class;

function _resolveAs3Name(name) {
  if (typeof name !== 'string') return name;
  // flash.events.Event / flash.events::Event → Event
  var n = name.replace(/::/g, '.').split('.').pop();
  return n || name;
}

function _getlex(name) {
  if (typeof name === 'string') {
    // AS3 undefined/null/NaN lex — never stub these as classes
    if (name === 'undefined' || name === 'void') return undefined;
    if (name === 'null') return null;
    if (name === 'NaN') return NaN;
    if (name === 'Infinity') return Infinity;
    // Timeline/instance props wrongly emitted as getlex — prefer document class / root
    if (name === 'root' || name === 'currentFrame' || name === 'totalFrames' ||
        name === 'framesLoaded' || name === 'currentLabel' || name === 'currentLabels' ||
        name === 'scenes' || name === 'currentScene') {
      try {
        var swoof = globalThis.__swoof;
        var main = swoof && swoof.main;
        if (name === 'root') return main || (swoof && swoof.root) || null;
        if (main && main[name] != null) return main[name];
        if (swoof && swoof.root && swoof.root[name] != null) return swoof.root[name];
        if (swoof && swoof.timeline && name === 'currentFrame') {
          return (swoof.timeline.frame | 0) + 1;
        }
      } catch (_) {}
    }
    var short = _resolveAs3Name(name);
    if (name in globalThis && globalThis[name] != null) return globalThis[name];
    if (short in globalThis && globalThis[short] != null) return globalThis[short];
    if (name in _classes && _classes[name] != null) return _classes[name];
    if (short in _classes && _classes[short] != null) return _classes[short];
    // flash.events.Event via packages
    try {
      if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.packages) {
        var parts = name.replace(/::/g, '.').split('.');
        if (parts[0] === 'flash' && parts.length >= 2) {
          var pkg = __swoof_swflib.packages;
          for (var i = 1; i < parts.length; i++) {
            if (!pkg) break;
            pkg = pkg[parts[i]];
          }
          if (pkg != null) return pkg;
        }
      }
    } catch (_) {}
    // Missing flash.* types — stub so document-class constructors can finish
    var stub = _stubClass(short);
    try { globalThis[short] = stub; } catch (_) {}
    _classes[short] = stub;
    return stub;
  }
  return Object;
}

function getDefinitionByName(name) {
  return _getlex(String(name));
}
try { globalThis.getDefinitionByName = getDefinitionByName; } catch (_) {}

function _callStatic(methodIdx, recv, args) {
  return undefined;
}

function _memRead(op, addr) { return 0; }
function _memWrite(op, addr, val) {}
`.trim();

// ---- Utilities ----
function _safeIdent(name) {
  if (!name) return '_';
  let s = name.replace(/[^a-zA-Z0-9_$]/g, '_').replace(/^(\d)/, '_$1');
  if (JS_RESERVED.has(s)) s = '_' + s;
  return s || '_';
}

function _safeClass(name) {
  if (!name) return '_Class';
  let s = name.replace(/[^a-zA-Z0-9_$]/g, '_').replace(/^(\d)/, '_$1');
  if (JS_RESERVED.has(s)) s = '_' + s;
  return s || '_Class';
}

function _safeMethodName(name, isStatic) {
  if (!name) return '_';
  if (name === 'constructor' || (isStatic && name === 'prototype')) {
    return `_${name}`;
  }
  if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name)) return name;
  return `[${JSON.stringify(name)}]`;
}

/** Returns `.propName` for safe identifiers, `["propName"]` for others */
function _propAccess(name) {
  if (!name) return '._';
  if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name)) return `.${name}`;
  return `[${JSON.stringify(name)}]`;
}

function _simplifyCond(expr) {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    // Only strip outer parens if they match each other
    let depth = 0;
    let matches = true;
    for (let k = 0; k < s.length - 1; k++) {
      if (s[k] === '(') depth++;
      else if (s[k] === ')') depth--;
      if (depth === 0) { matches = false; break; }
    }
    if (matches) s = s.slice(1, -1).trim();
    else break;
  }
  return s;
}

function _negateCond(expr) {
  const s = _simplifyCond(expr);
  if (s.startsWith('!')) {
    return _simplifyCond(s.slice(1));
  }
  return `!(${s})`;
}

function indent(src, levels = 1) {
  const pad = '  '.repeat(levels);
  return src.split('\n').map(l => pad + l).join('\n');
}
