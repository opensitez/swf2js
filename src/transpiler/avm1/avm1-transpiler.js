/**
 * @fileoverview AVM1_Transpiler — converts AVM1 bytecode to JavaScript.
 *
 * AVM1 is a stack-based VM. We transpile by:
 *   1. Reading the bytecode instruction stream
 *   2. Maintaining a virtual operand stack of JS expressions (strings)
 *   3. Emitting JS statements when instructions consume the stack
 *
 * The output is a JS function body string suitable for wrapping in:
 *   runClipScript(root, function () { <output> })
 */

import { OP, HAS_LENGTH } from './avm1-opcodes.js';
import { DiagnosticsCollector } from '../../util/diagnostics.js';
import { structureCfg } from '../cfg-structurer.js';
import { materializePreloadAliases, createUsageProfile, noteUsage, flashPropToJs } from './avm1-ir.js';
import { rewriteAvm1Js } from './avm1-rewrite.js';

// Push value types in the AVM1 Push opcode
const PUSH_TYPE = {
  STRING:    0,
  FLOAT:     1,
  NULL:      2,
  UNDEFINED: 3,
  REGISTER:  4,
  BOOLEAN:   5,
  DOUBLE:    6,
  INTEGER:   7,
  CONSTANT8: 8,
  CONSTANT16:9,
};

/**
 * Transpile an AVM1 bytecode buffer to a JavaScript function body string.
 *
 * @param {Uint8Array} bytecode
 * @param {DiagnosticsCollector} diagnostics
 * @param {object} [opts]
 * @param {string[]} [opts.constantPool]  - pre-loaded constant pool from ConstantPool tag
 * @param {string} [opts.label] - clip/script label for shape comments
 * @returns {string}
 */
export function transpileAvm1(bytecode, diagnostics, opts = {}) {
  return transpileAvm1WithMeta(bytecode, diagnostics, opts).js;
}

/**
 * Pass 1 (decode+CFG) + Pass 2 (rewrite/shapes).
 *
 * @param {Uint8Array} bytecode
 * @param {DiagnosticsCollector} diagnostics
 * @param {object} [opts]
 * @returns {{ js: string, profile: object, shape: object|null, seedProps: string[] }}
 */
export function transpileAvm1WithMeta(bytecode, diagnostics, opts = {}) {
  const ctx = new Avm1Context(bytecode, diagnostics, opts.constantPool ?? []);
  const rawJs = ctx.transpile();
  const rewritten = rewriteAvm1Js(rawJs, { label: opts.label || 'script', profile: ctx.profile });
  return {
    js: rewritten.js,
    profile: ctx.profile,
    shape: rewritten.shape,
    seedProps: rewritten.seedProps,
  };
}

class Avm1Context {
  /**
   * @param {Uint8Array} bytecode
   * @param {DiagnosticsCollector} diagnostics
   * @param {string[]} constantPool
   */
  constructor(bytecode, diagnostics, constantPool, inheritConstantPool = false) {
    this.bytes = bytecode;
    this.diag = diagnostics;
    this.initialConstantPool = Array.isArray(constantPool) ? constantPool.slice() : [];
    this.constantPool = this.initialConstantPool.slice();
    this.inheritConstantPool = inheritConstantPool;
    /** @type {string[]} - virtual operand stack (JS expression strings) */
    this.stack = [];
    /** @type {string[]} - emitted JS lines */
    this.lines = [];
    /** @type {Map<number, string>} - register index → JS expression */
    this.registerAliases = new Map();
    this.registerCount = 4; // default; DefineFunction2 overrides
    /** @type {Set<string>} - DefineLocal bindings in this scope */
    this.locals = new Set();
    this._tmpCount = 0;
    this._labelMap = new Map(); // byte offset → label name
    this._pendingLabels = new Set();
    this._needsRegisters = false;
    /** Pass-1 usage profile for Pass-2 shape inference */
    this.profile = createUsageProfile();
  }

  /**
   * @param {string[]} [prependLines]
   * @returns {string}
   */
  transpile(prependLines = []) {
    const headerLines = [...prependLines];
    if (!this.inheritConstantPool) {
      headerLines.unshift(`var _constantPool = ${JSON.stringify(this.initialConstantPool)};`);
    }
    const { instructions, blockStarts } = this._collectReachable();

    if (instructions.length === 0) {
      return cleanupAvm1Js(headerLines.join('\n'));
    }

    const rawBlocks = this._splitBasicBlocks(instructions, blockStarts);
    const { blocks, maxSpill } = this._simulateBlocks(rawBlocks);

    if (maxSpill > 0) {
      const stackVars = Array.from({ length: maxSpill }, (_, k) => `_s${k}`);
      headerLines.push(`var ${stackVars.join(', ')};`);
    }
    if (this._needsRegisters) {
      headerLines.unshift(`var _registers = new Array(${this.registerCount});`);
    }

    // JavaScript cannot be preempted in the middle of a synchronous AVM1
    // handler. Count basic-block visits so malformed or non-terminating SWF
    // loops fail out and return control to the browser event loop.
    headerLines.push(
      `var _avm1Budget = 100000;`,
      `function _avm1CheckBudget() { if (--_avm1Budget < 0) throw new Error('AVM1 execution limit exceeded'); }`
    );
    for (const block of blocks) block.stmts.unshift('_avm1CheckBudget();');

    const structuredLines = structureCfg(blocks, blocks[0]?.id);
    return cleanupAvm1Js([...headerLines, ...structuredLines].join('\n'));
  }

  /**
   * Decode reachable AVM1 instructions via BFS from PC 0.
   * Stops fallthrough at unconditional Jump, Return, Throw, and End.
   */
  _collectReachable() {
    const visited = new Set();
    const blockStarts = new Set([0]);
    /** @type {Map<number, object>} */
    const insnMap = new Map();
    const queue = [0];

    while (queue.length > 0) {
      let pc = queue.pop();
      while (pc >= 0 && pc < this.bytes.length && !visited.has(pc)) {
        visited.add(pc);
        const op = this.bytes[pc];
        if (op === 0x00) break; // End

        let i = pc + 1;
        let data = null;
        /** @type {Uint8Array|null} */
        let bodyBytes = null;
        if (op >= 0x80) {
          if (i + 2 > this.bytes.length) break;
          const len = this.bytes[i] | (this.bytes[i + 1] << 8);
          i += 2;
          if (i + len > this.bytes.length) break;
          data = this.bytes.slice(i, i + len);
          i += len;
        }

        // DefineFunction(2): body follows the header in the stream (not inside Length)
        if ((op === OP.DefineFunction || op === OP.DefineFunction2) && data) {
          const codeSize = readDefineFunctionCodeSize(op, data);
          if (codeSize > 0 && i + codeSize <= this.bytes.length) {
            bodyBytes = this.bytes.slice(i, i + codeSize);
            i += codeSize;
          } else {
            bodyBytes = new Uint8Array(0);
          }
        }

        const insn = { pc, op, data, nextPc: i, target: null, bodyBytes };
        if ((op === OP.Jump || op === OP.If) && data && data.length >= 2) {
          let offset = data[0] | (data[1] << 8);
          if (offset >= 0x8000) offset -= 0x10000;
          const target = i + offset;
          if (target >= 0 && target < this.bytes.length) {
            insn.target = target;
            blockStarts.add(target);
          }
          if (op === OP.If) blockStarts.add(i);
        }

        insnMap.set(pc, insn);

        if (op === OP.Return || op === OP.Throw) {
          break;
        }
        if (op === OP.Jump) {
          if (insn.target !== null && !visited.has(insn.target)) {
            queue.push(insn.target);
          }
          break;
        }
        if (op === OP.If) {
          if (insn.target !== null && !visited.has(insn.target)) {
            queue.push(insn.target);
          }
        }

        pc = i;
      }
    }

    const instructions = Array.from(insnMap.values()).sort((a, b) => a.pc - b.pc);
    return { instructions, blockStarts };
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
        insn.op === OP.Jump ||
        insn.op === OP.If ||
        insn.op === OP.Return ||
        insn.op === OP.Throw;
      if (endsBlock) {
        const nextInsn = instructions[idx + 1];
        current.fallthroughId = nextInsn ? nextInsn.pc : null;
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
        if (last.op !== OP.Jump && last.op !== OP.Return && last.op !== OP.Throw) {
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
        const insn = raw.insns[k];
        this._execOp(insn.op, insn.data, insn.nextPc, insn.bodyBytes);
      }

      const last = raw.insns[lastIdx];
      let bb;

      if (last.op === OP.Return || last.op === OP.Throw) {
        this._execOp(last.op, last.data, last.nextPc, last.bodyBytes);
        bb = {
          id: bid,
          stmts: this.lines,
          term: last.op === OP.Throw ? 'throw' : 'return',
        };
      } else if (last.op === OP.Jump) {
        const outDepth = this._spillStack();
        if (outDepth > maxSpill) maxSpill = outDepth;
        const target = last.target !== null && rawMap.has(last.target) ? last.target : null;
        bb = { id: bid, stmts: this.lines, term: 'jump', next: target };
        if (target !== null && !entryDepth.has(target)) {
          entryDepth.set(target, outDepth);
          queue.push(target);
        }
      } else if (last.op === OP.If) {
        const cond = _simplifyAvm1Cond(this._pop());
        const outDepth = this._spillStack();
        if (outDepth > maxSpill) maxSpill = outDepth;
        const tTarget = last.target !== null && rawMap.has(last.target) ? last.target : null;
        const fTarget = raw.fallthroughId !== null && rawMap.has(raw.fallthroughId) ? raw.fallthroughId : null;
        bb = { id: bid, stmts: this.lines, term: 'branch', cond, trueTarget: tTarget, falseTarget: fTarget };
        for (const t of [fTarget, tTarget]) {
          if (t !== null && !entryDepth.has(t)) {
            entryDepth.set(t, outDepth);
            queue.push(t);
          }
        }
      } else {
        this._execOp(last.op, last.data, last.nextPc, last.bodyBytes);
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

  /**
   * Execute a single opcode. Returns the updated byte position (unchanged for fixed-length ops).
   * @param {number} op
   * @param {Uint8Array|null} data
   * @param {number} pos
   * @param {Uint8Array|null} [bodyBytes] - DefineFunction(2) body that follows the header
   * @returns {number}
   */
  _execOp(op, data, pos, bodyBytes = null) {
    switch (op) {

      // ---- Reserved action code ----
      case OP.Reserved03:
        // Reserved AVM1 action byte; no payload or stack effect. Some Boxhead 2
        // branches land here inside an ActionPush length field, followed by End.
        break;

      // ---- Push ----
      case OP.Push: {
        let di = 0;
        while (di < data.length) {
          const type = data[di++];
          switch (type) {
            case PUSH_TYPE.STRING: {
              let s = '';
              while (di < data.length && data[di] !== 0) s += String.fromCharCode(data[di++]);
              di++; // null terminator
              this.stack.push(JSON.stringify(s));
              break;
            }
            case PUSH_TYPE.FLOAT: {
              const buf = new ArrayBuffer(4);
              new Uint8Array(buf).set(data.slice(di, di + 4));
              this.stack.push(String(new Float32Array(buf)[0]));
              di += 4;
              break;
            }
            case PUSH_TYPE.NULL:
              this.stack.push('null');
              break;
            case PUSH_TYPE.UNDEFINED:
              this.stack.push('undefined');
              break;
            case PUSH_TYPE.REGISTER: {
              const reg = data[di++];
              this.stack.push(this._reg(reg));
              break;
            }
            case PUSH_TYPE.BOOLEAN:
              this.stack.push(data[di++] ? 'true' : 'false');
              break;
            case PUSH_TYPE.DOUBLE: {
              // AVM1 double is stored as two UI32 in reversed word order
              const buf = new ArrayBuffer(8);
              const view = new Uint8Array(buf);
              view[4] = data[di]; view[5] = data[di+1]; view[6] = data[di+2]; view[7] = data[di+3];
              view[0] = data[di+4]; view[1] = data[di+5]; view[2] = data[di+6]; view[3] = data[di+7];
              di += 8;
              this.stack.push(String(new Float64Array(buf)[0]));
              break;
            }
            case PUSH_TYPE.INTEGER: {
              const val = data[di] | (data[di+1] << 8) | (data[di+2] << 16) | (data[di+3] << 24);
              di += 4;
              this.stack.push(String(val));
              break;
            }
            case PUSH_TYPE.CONSTANT8: {
              const idx = data[di++];
              this.stack.push(this._const(idx));
              break;
            }
            case PUSH_TYPE.CONSTANT16: {
              const idx = data[di] | (data[di+1] << 8);
              di += 2;
              this.stack.push(this._const(idx));
              break;
            }
            default:
              this.stack.push('undefined /* unknown push type ' + type + ' */');
          }
        }
        break;
      }

      // ---- Constant pool ----
      case OP.ConstantPool: {
        this.constantPool = [];
        let di = 0;
        const count = data[di] | (data[di+1] << 8);
        di += 2;
        for (let n = 0; n < count; n++) {
          let s = '';
          while (di < data.length && data[di] !== 0) s += String.fromCharCode(data[di++]);
          di++;
          this.constantPool.push(s);
        }
        this.lines.push(`_constantPool = ${JSON.stringify(this.constantPool)};`);
        break;
      }

      // ---- Arithmetic ----
      case OP.Add:        this._binop('+'); break;
      case OP.Add2:       this._binop('+'); break;
      case OP.Subtract:   this._binop('-'); break;
      case OP.Multiply:   this._binop('*'); break;
      case OP.Divide:     this._binop('/'); break;
      case OP.Modulo:     this._binop('%'); break;
      case OP.Increment:  { const v = this._pop(); this.stack.push(`(Number(${v}) + 1)`); break; }
      case OP.Decrement:  { const v = this._pop(); this.stack.push(`(Number(${v}) - 1)`); break; }
      case OP.ToInteger:  { const v = this._pop(); this.stack.push(`((${v}) | 0)`); break; }
      case OP.StoreRegister: {
        const reg = data[0];
        const top = this._peek();
        // Enumerate leaves keys on runtime _stack; StoreRegister must peek, not pop.
        if (top === '__ENUM_TOP__') {
          this.lines.push(`${this._reg(reg)} = _stack[_stack.length - 1];`);
        } else {
          this.lines.push(`${this._reg(reg)} = ${top};`);
        }
        break;
      }
      case OP.Extends: {
        const superCtor = this._pop();
        const subCtor = this._pop();
        this.lines.push(`if (typeof ${subCtor} === 'function' && typeof ${superCtor} === 'function') { ${subCtor}.prototype = Object.create(${superCtor}.prototype); }`);
        break;
      }
      case OP.CallFrame:
        this.lines.push(`/* CallFrame(${this._pop()}) */`);
        break;
      case OP.StringAdd:  this._binop('+'); break;

      // ---- Comparison ----
      case OP.Equals:
      case OP.Equals2:        this._binop('=='); break;
      case OP.LessThan:
      case OP.LessThan2:      this._binop('<'); break;
      case OP.Greater:        this._binop('>'); break;
      case OP.StrictEquals:   this._binop('==='); break;
      case OP.StringEquals:   this._binop('==='); break;
      case OP.StringLessThan: this._binop('<'); break;
      case OP.StringGreater:  this._binop('>'); break;

      // ---- Logic ----
      case OP.And:  this._binop('&&'); break;
      case OP.Or:   this._binop('||'); break;
      case OP.Not: {
        const v = this._pop();
        this.stack.push(`(!${v})`);
        break;
      }
      case OP.BitAnd:    this._binop('&'); break;
      case OP.BitOr:     this._binop('|'); break;
      case OP.BitXor:    this._binop('^'); break;
      case OP.BitLShift: this._binop('<<'); break;
      case OP.BitRShift: this._binop('>>'); break;
      case OP.BitURShift:this._binop('>>>'); break;

      // ---- Stack manipulation ----
      case OP.Pop:
        this.lines.push(this._pop() + ';');
        break;
      case OP.Dup: {
        // Materialize non-trivial exprs — Dup of `new Foo()` / `(function(){})`
        // must share one value. Re-emitting the string evaluates twice and breaks
        // AS2 class install (methods land on a different object than .prototype).
        let v = this._pop();
        if (!_isSimpleStackExpr(v)) {
          const t = this._tmp();
          this.lines.push(`var ${t} = ${v};`);
          v = t;
        }
        this.stack.push(v);
        this.stack.push(v);
        break;
      }
      case OP.Swap: {
        const a = this._pop();
        const b = this._pop();
        this.stack.push(a);
        this.stack.push(b);
        break;
      }

      // ---- Variables ----
      case OP.GetVariable: {
        const name = this._pop();
        this.stack.push(this._emitGetVar(name));
        break;
      }
      case OP.SetVariable: {
        const val = this._pop();
        const name = this._pop();
        this.lines.push(this._emitSetVar(name, val));
        break;
      }
      case OP.DefineLocal: {
        const val = this._pop();
        const name = this._pop();
        const lit = this._resolveStringLiteral(name);
        if (lit) {
          this.locals.add(lit);
          this.lines.push(`var ${_safeIdent(lit)} = ${val};`);
        } else {
          this.lines.push(`var ${_safeIdent(name)} = ${val};`);
        }
        break;
      }
      case OP.DefineLocal2: {
        const name = this._pop();
        const lit = this._resolveStringLiteral(name);
        if (lit) {
          this.locals.add(lit);
          this.lines.push(`var ${_safeIdent(lit)};`);
        } else {
          this.lines.push(`var ${_safeIdent(name)};`);
        }
        break;
      }
      case OP.Delete: {
        const name = this._pop();
        const obj = this._pop();
        this.stack.push(`delete ${memberAccess(obj, name)}`);
        break;
      }
      case OP.Delete2: {
        const name = this._pop();
        const lit = this._resolveStringLiteral(name);
        if (lit && isSafeIdent(lit)) {
          this.lines.push(`delete this.${lit};`);
        } else {
          this.lines.push(`delete this[${name}];`);
        }
        break;
      }

      // ---- Members ----
      case OP.GetMember: {
        const prop = this._pop();
        const obj  = this._pop();
        const propLit = this._resolveStringLiteral(prop);
        const jsProp = propLit != null ? flashPropToJs(propLit) : null;
        const objExpr = obj === '_root' ? 'root' : obj === '_global' ? 'globals' : obj;
        // Direct read on known clip chains; else _member (vivifies children, never throws)
        if (jsProp && isSafeIdent(jsProp) && (objExpr === 'this' || isKnownClipExpr(objExpr))) {
          this.stack.push(`${objExpr}.${jsProp}`);
        } else {
          const propExpr = jsProp != null ? JSON.stringify(jsProp) : prop;
          this.stack.push(`_member(${objExpr}, ${propExpr})`);
        }
        break;
      }
      case OP.SetMember: {
        const val  = this._pop();
        const prop = this._pop();
        const obj  = this._pop();
        const propLit = this._resolveStringLiteral(prop);
        const jsProp = propLit != null ? flashPropToJs(propLit) : null;
        const objExpr = obj === '_root' ? 'root' : obj === '_global' ? 'globals' : obj;
        if ((objExpr === 'this' || objExpr === 'root' || isKnownClipExpr(objExpr)) && jsProp) {
          noteUsage(this.profile, 'assign', jsProp);
          if (jsProp.startsWith('on') || typeof val === 'string' && val.includes('function')) {
            noteUsage(this.profile, 'method', jsProp);
          }
        }
        const propExpr = jsProp != null ? JSON.stringify(jsProp) : prop;
        // Direct assign on known clips; otherwise safe helper (never undefined.prop LHS)
        if (jsProp && isSafeIdent(jsProp) && isKnownClipExpr(objExpr)) {
          this.lines.push(`${objExpr}.${jsProp} = ${val};`);
        } else {
          this.lines.push(`_setMember(${objExpr}, ${propExpr}, ${val});`);
        }
        break;
      }

      // ---- Properties (numeric index) ----
      // AS1: empty target path "" means the current clip (this)
      case OP.GetProperty: {
        const idx = this._pop();
        const target = this._pop();
        this.stack.push(this._emitGetProperty(target, idx));
        break;
      }
      case OP.SetProperty: {
        const val = this._pop();
        const idx = this._pop();
        const target = this._pop();
        this.lines.push(this._emitSetProperty(target, idx, val));
        break;
      }

      // ---- Object creation ----
      case OP.NewObject: {
        const className = this._pop();
        const argCount  = Number(this._pop());
        const args = this._popN(argCount);
        const lit = this._resolveStringLiteral(className);
        const tmp = this._tmp();
        // Prefer globals / globalThis constructors; never `new "StringLiteral"`.
        // Always bind to a temp so Dup / dual consumers share one instance.
        if (lit) {
          // Resolve only via globals / globalThis bracket access — never bare
          // `MovieClip` (ReferenceError under strict when swflib is absent).
          this.lines.push(
            `var ${tmp} = new (globals[${JSON.stringify(lit)}] || (typeof globalThis !== 'undefined' && globalThis[${JSON.stringify(lit)}]) || function(){})(${args.join(', ')});`
          );
        } else {
          this.lines.push(
            `var ${tmp} = (function(C){ var F = (typeof C === 'function' ? C : (globals && globals[C]) || (typeof globalThis !== 'undefined' && globalThis[C])); return new (typeof F === 'function' ? F : function(){})(${args.join(', ')}); })(${className});`
          );
        }
        this.stack.push(tmp);
        break;
      }
      case OP.NewMethod: {
        const methodName = this._pop();
        const obj        = this._pop();
        const argCount   = Number(this._pop());
        const args = this._popN(argCount);
        const tmp = this._tmp();
        // Parenthesize ctor — `new foo().bar()` !== `new (foo.bar)()`
        const ctor = methodName === '""' || methodName === "''" || methodName === 'undefined'
          ? obj
          : memberAccess(obj, methodName);
        this.lines.push(`var ${tmp} = new (${ctor})(${args.join(', ')});`);
        this.stack.push(tmp);
        break;
      }
      case OP.InitArray: {
        const count = Number(this._pop());
        const items = this._popN(count);
        this.stack.push(`[${items.join(', ')}]`);
        break;
      }
      case OP.InitObject: {
        const count = Number(this._pop());
        const pairs = [];
        for (let n = 0; n < count; n++) {
          const val = this._pop();
          const key = this._pop();
          pairs.push(`[${key}]: ${val}`);
        }
        this.stack.push(`({${pairs.join(', ')}})`);
        break;
      }

      // ---- Type operations ----
      case OP.TypeOf: {
        const v = this._pop();
        this.stack.push(`typeof ${v}`);
        break;
      }
      case OP.InstanceOf: {
        const constr = this._pop();
        const obj    = this._pop();
        this.stack.push(`(${obj} instanceof ${constr})`);
        break;
      }
      case OP.ToNumber: {
        const v = this._pop();
        this.stack.push(`Number(${v})`);
        break;
      }
      case OP.ToString: {
        const v = this._pop();
        this.stack.push(`String(${v})`);
        break;
      }

      // ---- Function calls ----
      case OP.CallFunction: {
        const fnName   = this._pop();
        const argCount = Number(this._pop());
        const args = this._popN(argCount);
        const tmp = this._tmp();
        const lit = this._resolveStringLiteral(fnName);
        // Never emit this.Foo() directly — missing methods must no-op, not throw
        // (and must not hit clip auto-vivify).
        let call;
        if (lit && AVM1_GLOBALS.has(lit)) {
          call = `${lit}(${args.join(', ')})`;
        } else {
          call = `_callFunction.call(this, ${fnName}, [${args.join(', ')}])`;
        }
        this.lines.push(`var ${tmp} = ${call};`);
        this.stack.push(tmp);
        break;
      }
      case OP.CallMethod: {
        const methodName = this._pop();
        const obj        = this._pop();
        const argCount   = Number(this._pop());
        const args = this._popN(argCount);
        const tmp = this._tmp();
        const call = methodName === '""' || methodName === "''" || methodName === 'undefined'
          ? `_callMethod(${obj}, null, [${args.join(', ')}])`
          : `_callMethod(${obj}, ${methodName}, [${args.join(', ')}])`;
        this.lines.push(`var ${tmp} = ${call};`);
        this.stack.push(tmp);
        break;
      }
      case OP.Return: {
        const val = this.stack.length > 0 ? this._pop() : 'undefined';
        this.lines.push(`return ${val};`);
        break;
      }

      // ---- DefineFunction ----
      case OP.DefineFunction: {
        this._emitDefineFunction(data, bodyBytes);
        break;
      }
      case OP.DefineFunction2: {
        this._emitDefineFunction2(data, bodyBytes);
        break;
      }

      // ---- Control flow ----
      case OP.Jump: {
        let offset = data[0] | (data[1] << 8);
        if (offset >= 0x8000) offset -= 0x10000;
        const target = pos + offset; // pos is already past the data
        this.lines.push(`/* JUMP → _L${target} (${offset >= 0 ? '+' : ''}${offset}) */`);
        break;
      }
      case OP.If: {
        let offset = data[0] | (data[1] << 8);
        if (offset >= 0x8000) offset -= 0x10000;
        const target = pos + offset;
        const cond = this._pop();
        this.lines.push(`if (${cond}) { /* branch → _L${target} */ }`);
        break;
      }

      // ---- Timeline control ----
      case OP.Play:
        this.lines.push(`this.play();`);
        break;
      case OP.Stop:
        this.lines.push(`this.stop();`);
        break;
      case OP.NextFrame:
        this.lines.push(`this.nextFrame();`);
        break;
      case OP.PrevFrame:
        this.lines.push(`this.prevFrame();`);
        break;
      case OP.StopSounds:
        this.lines.push(`(globals.__soundPlayer || { stopAll() {} }).stopAll();`);
        break;
      case OP.GotoFrame: {
        // SWF ActionGotoFrame is 0-based; AS gotoAndStop is 1-based.
        const frame = data[0] | (data[1] << 8);
        this.lines.push(`this.gotoAndStop(${(frame | 0) + 1});`);
        break;
      }
      case OP.GotoFrame2: {
        const flags = data[0];
        const frame = this._pop();
        const play = flags & 1;
        this.lines.push(play ? `this.gotoAndPlay(${frame});` : `this.gotoAndStop(${frame});`);
        break;
      }
      case OP.GotoLabel: {
        let label = '';
        for (let j = 0; j < data.length && data[j] !== 0; j++) label += String.fromCharCode(data[j]);
        this.lines.push(`this.gotoAndStop(${JSON.stringify(label)});`);
        break;
      }

      // ---- URL ----
      case OP.GetURL: {
        let di = 0, url = '', target = '';
        while (di < data.length && data[di] !== 0) url += String.fromCharCode(data[di++]); di++;
        while (di < data.length && data[di] !== 0) target += String.fromCharCode(data[di++]);
        this.lines.push(`/* getURL ${url} → ${target} */`);
        break;
      }
      case OP.GetURL2: {
        const targetStr = this._pop();
        const urlStr = this._pop();
        this.lines.push(`/* getURL2 ${urlStr} → ${targetStr} */`);
        break;
      }

      // ---- Throw / Try / With ----
      case OP.Throw: {
        const val = this._pop();
        this.lines.push(`throw ${val};`);
        break;
      }
      case OP.Try:
        // Try block is complex (variable-length sub-blocks); emit a stub
        this.lines.push(`/* AVM1 Try block — structure not fully emitted */`);
        break;
      case OP.With: {
        const obj = this._pop();
        this.lines.push(`/* AVM1 with(${obj}) — scope chain not fully modelled */`);
        break;
      }

      // ---- Enumerate ----
      // Keys go on runtime `_stack` (null-terminated). Compile stack holds
      // `__ENUM_TOP__` so StoreRegister peeks and Equals/Pop pops once per key.
      case OP.Enumerate: {
        const name = this._pop();
        const tmp = this._tmp();
        this.lines.push(`var ${tmp} = _scope.call(this, ${name});`);
        this.lines.push(`if (typeof _stack === 'undefined' || !_stack) _stack = [];`);
        this.lines.push(`for (var _k in (${tmp} || {})) { _stack.push(_k); } _stack.push(null);`);
        this.stack.push('__ENUM_TOP__');
        break;
      }
      case OP.Enumerate2: {
        const obj = this._pop();
        const tmp = this._tmp();
        this.lines.push(`var ${tmp} = ${obj};`);
        this.lines.push(`if (typeof _stack === 'undefined' || !_stack) _stack = [];`);
        this.lines.push(`for (var _k in (${tmp} || {})) { _stack.push(_k); } _stack.push(null);`);
        this.stack.push('__ENUM_TOP__');
        break;
      }

      // ---- Misc ----
      case OP.Trace: {
        const val = this._pop();
        this.lines.push(`console.log(${val});`);
        break;
      }
      case OP.RandomNumber: {
        const max = this._pop();
        this.stack.push(`Math.floor(Math.random() * ${max})`);
        break;
      }
      case OP.GetTime:
        this.stack.push(`Date.now()`);
        break;
      case OP.Chr:
      case OP.MBAsciiToChar: {
        const code = this._pop();
        this.stack.push(`String.fromCharCode(${code})`);
        break;
      }
      case OP.Ord:
      case OP.MBCharToAscii: {
        const s = this._pop();
        this.stack.push(`(${s}).charCodeAt(0)`);
        break;
      }
      case OP.StringLength:
      case OP.MBStringLength: {
        const s = this._pop();
        this.stack.push(`(${s}).length`);
        break;
      }
      case OP.StringExtract:
      case OP.MBStringExtract: {
        const len   = this._pop();
        const start = this._pop();
        const str   = this._pop();
        // AVM1 coerces the source operand to a string. Calling .substr directly
        // on an undefined timeline variable throws in JS instead of yielding
        // Flash's string conversion behavior.
        this.stack.push(`String(${str}).substr(${start}, ${len})`);
        break;
      }
      case OP.SetTarget2:
      case OP.SetTarget:
        // SetTarget changes the current timeline context — complex to model statically
        this.lines.push(`/* SetTarget: ${this._pop()} */`);
        break;
      case OP.CloneSprite: {
        const depth  = this._pop();
        const target = this._pop();
        const src    = this._pop();
        this.lines.push(`/* cloneSprite ${src} → ${target} @ ${depth} */`);
        break;
      }
      case OP.RemoveSprite: {
        const target = this._pop();
        this.lines.push(`if (${target} && ${target}.removeMovieClip) ${target}.removeMovieClip();`);
        break;
      }
      case OP.StartDrag: {
        this._pop(); this._pop(); this._pop();
        this.lines.push(`/* startDrag */`);
        break;
      }
      case OP.StopDrag:
        this.lines.push(`/* stopDrag */`);
        break;
      case OP.WaitForFrame:
      case OP.WaitForFrame2:
        this.lines.push(`/* WaitForFrame — no-op in transpiled output */`);
        break;
      case OP.ToggleQuality:
        this.lines.push(`/* ToggleQuality — no-op */`);
        break;
      case OP.Cast: {
        const obj  = this._pop();
        const type = this._pop();
        this.stack.push(`(${obj} instanceof ${type} ? ${obj} : null)`);
        break;
      }
      case OP.Implements:
        this.lines.push(`/* Implements — no-op in JS */`);
        break;
      case OP.FSCommand2:
        this.lines.push(`/* FSCommand2 — no-op */`);
        break;

      default: {
        const hex = op.toString(16).padStart(2, '0');
        this.diag.warn(`Unsupported AVM1 opcode 0x${hex}`, 'transpile', { opcode: op });
        this.lines.push(`throw new Error("Unsupported AVM1 opcode 0x${hex}");`);
      }
    }

    return pos;
  }

  // ---- DefineFunction helpers ----

  /**
   * @param {Uint8Array} data - header payload (includes codeSize field, not body)
   * @param {Uint8Array|null} bodyBytes - body that follows in the parent stream
   */
  _emitDefineFunction(data, bodyBytes) {
    let di = 0;
    let name = '';
    while (di < data.length && data[di] !== 0) name += String.fromCharCode(data[di++]);
    di++;

    const paramCount = data[di] | (data[di + 1] << 8);
    di += 2;

    const params = [];
    const seenParams = new Set();
    for (let p = 0; p < paramCount; p++) {
      let pname = '';
      while (di < data.length && data[di] !== 0) pname += String.fromCharCode(data[di++]);
      di++;
      let safe = _safeIdent(pname) || `_p${p}`;
      if (seenParams.has(safe)) safe = `${safe}_${p}`;
      seenParams.add(safe);
      params.push(safe);
    }

    // codeSize is last field; body lives in bodyBytes (after header in stream)
    const bodyBytecode = bodyBytes || new Uint8Array(0);
    const bodyCtx = new Avm1Context(bodyBytecode, this.diag, this.constantPool.slice(), true);
    const body = bodyCtx.transpile();

    const safeName = _safeIdent(name);
    const inner = name
      ? `function ${safeName}(${params.join(', ')}) {\n  var _constantPool = _capturedConstantPool.slice();\n${indent(body)}\n}`
      : `function (${params.join(', ')}) {\n  var _constantPool = _capturedConstantPool.slice();\n${indent(body)}\n}`;
    const fnExpr = `(function (_capturedConstantPool) { return ${inner}; })(_constantPool)`;

    if (name) {
      // AVM1 named functions are timeline/scope vars — expose on the clip
      this.lines.push(`var ${safeName} = ${fnExpr};`);
      this.lines.push(`this.${safeName} = ${safeName};`);
      if (name !== safeName) {
        // Keep the original AVM1 name reachable too. Sanitizing names only for
        // JavaScript declarations otherwise breaks GetVariable/CallFunction
        // lookups for obfuscated names such as control characters.
        this.lines.push(`this[${JSON.stringify(name)}] = ${safeName};`);
      }
      noteUsage(this.profile, 'method', safeName);
    } else {
      this.stack.push(`(${fnExpr})`);
    }
  }

  /**
   * @param {Uint8Array} data
   * @param {Uint8Array|null} bodyBytes
   */
  _emitDefineFunction2(data, bodyBytes) {
    let di = 0;
    let name = '';
    while (di < data.length && data[di] !== 0) name += String.fromCharCode(data[di++]);
    di++;

    const paramCount = data[di] | (data[di + 1] << 8); di += 2;
    const registerCount = data[di++];
    const flags = data[di] | (data[di + 1] << 8); di += 2;

    const { aliases, preamble } = materializePreloadAliases(flags);
    const params = [];
    const seenParams = new Set();

    for (let p = 0; p < paramCount; p++) {
      const reg = data[di++];
      let pname = '';
      while (di < data.length && data[di] !== 0) pname += String.fromCharCode(data[di++]);
      di++;
      let safe = _safeIdent(pname) || `_p${p}`;
      if (seenParams.has(safe)) safe = `${safe}_${p}`;
      seenParams.add(safe);
      params.push(safe);
      if (reg > 0) {
        // Param already in a register — bind local name to that slot
        if (aliases.has(reg)) {
          preamble.push(`var ${safe} = ${aliases.get(reg)};`);
        } else {
          const local = `_r${reg}`;
          preamble.push(`var ${local} = ${safe};`);
          aliases.set(reg, local);
        }
      }
    }

    const bodyBytecode = bodyBytes || new Uint8Array(0);
    const bodyCtx = new Avm1Context(bodyBytecode, this.diag, this.constantPool.slice(), true);
    bodyCtx.registerCount = registerCount;
    bodyCtx.registerAliases = aliases;

    let body = bodyCtx.transpile();
    // Merge nested profile into parent (handlers defined on this clip)
    for (const p of bodyCtx.profile.props) this.profile.props.add(p);
    for (const p of bodyCtx.profile.assigns) this.profile.assigns.add(p);
    for (const p of bodyCtx.profile.methods) this.profile.methods.add(p);

    const head = preamble.length ? preamble.map(l => '  ' + l).join('\n') + '\n' : '';
    const safeName = _safeIdent(name);
    const inner = name
      ? `function ${safeName}(${params.join(', ')}) {\n  var _constantPool = _capturedConstantPool.slice();\n${head}${indent(body)}\n}`
      : `function (${params.join(', ')}) {\n  var _constantPool = _capturedConstantPool.slice();\n${head}${indent(body)}\n}`;
    const fnExpr = `(function (_capturedConstantPool) { return ${inner}; })(_constantPool)`;

    if (name) {
      this.lines.push(`var ${safeName} = ${fnExpr};`);
      this.lines.push(`this.${safeName} = ${safeName};`);
      if (name !== safeName) {
        this.lines.push(`this[${JSON.stringify(name)}] = ${safeName};`);
      }
      noteUsage(this.profile, 'method', safeName);
    } else {
      this.stack.push(`(${fnExpr})`);
    }
  }

  // ---- Stack helpers ----

  /** @returns {string} */
  _pop() {
    const v = this.stack.length > 0 ? this.stack.pop() : 'undefined';
    return v === '__ENUM_TOP__' ? '_stack.pop()' : v;
  }

  /** @returns {string} */
  _peek() {
    return this.stack.length > 0 ? this.stack[this.stack.length - 1] : 'undefined';
  }

  /**
   * Pop n args for CallMethod/CallFunction/NewObject.
   * AVM1 leaves arg1 on top of the stack (pushed last by the compiler in practice
   * for CallMethod) — pop in order to build [arg1, arg2, …].
   * (Previous unshift produced fully reversed registerClass/attachMovie/ASSetPropFlags.)
   * @param {number} n
   * @returns {string[]}
   */
  _popN(n) {
    const args = [];
    for (let i = 0; i < n; i++) args.push(this._pop());
    return args;
  }

  /** @param {string} op */
  _binop(op) {
    let right = this._pop();
    let left = this._pop();
    if (left === '__ENUM_TOP__') left = '_stack.pop()';
    if (right === '__ENUM_TOP__') right = '_stack.pop()';
    this.stack.push(`(${left} ${op} ${right})`);
  }

  /** @returns {string} - unique temp variable name */
  _tmp() {
    return `_t${this._tmpCount++}`;
  }

  /**
   * @param {number} reg
   * @returns {string}
   */
  _reg(reg) {
    if (this.registerAliases.has(reg)) {
      return /** @type {string} */ (this.registerAliases.get(reg));
    }
    this._needsRegisters = true;
    return `_registers[${reg}]`;
  }

  /**
   * @param {string} nameExpr - JS expression for the variable name
   * @returns {string}
   */
  _emitGetVar(nameExpr) {
    const lit = this._resolveStringLiteral(nameExpr);
    if (lit === 'this') return 'this';
    if (lit === '_root' || lit === 'root') return 'root';
    if (lit === '_global' || lit === 'globals') return 'globals';
    if (lit === '_parent' || lit === 'parent') return '(this.parent || root)';
    // AS2 packages live on _global — never this.mx (per-clip vivify breaks class install)
    if (lit && AVM1_PACKAGES.has(lit)) return `_pkg(${JSON.stringify(lit)})`;
    if (lit && lit.indexOf('.') >= 0) return `_scope.call(this, ${nameExpr})`;
    // Player classes live on `globals` — bare `MovieClip` throws under strict when
    // swflib did not define a global binding (DepthManager patches MovieClip.prototype).
    if (lit === 'MovieClip' || lit === 'TextField' || lit === 'TextFormat' || lit === 'Sound' || lit === 'Color') {
      return `globals[${JSON.stringify(lit)}]`;
    }
    if (lit && AVM1_GLOBALS.has(lit)) return lit;
    if (lit && this.locals.has(lit)) return _safeIdent(lit);
    if (lit && isSafeIdent(lit)) {
      const jsName = flashPropToJs(lit);
      noteUsage(this.profile, 'prop', jsName);
      return `this.${jsName}`;
    }
    return `_scope.call(this, ${nameExpr})`;
  }

  /**
   * @param {string} nameExpr
   * @param {string} val
   * @returns {string}
   */
  _emitSetVar(nameExpr, val) {
    const lit = this._resolveStringLiteral(nameExpr);
    if (lit && this.locals.has(lit)) return `${_safeIdent(lit)} = ${val};`;
    if (lit && AVM1_PACKAGES.has(lit)) return `_pkg(${JSON.stringify(lit)}); globals[${JSON.stringify(lit)}] = ${val};`;
    if (lit && lit.indexOf('.') >= 0) return `_setScope.call(this, ${nameExpr}, ${val});`;
    if (lit && isSafeIdent(lit)) {
      const jsName = flashPropToJs(lit);
      noteUsage(this.profile, 'assign', jsName);
      if (jsName.startsWith('on')) noteUsage(this.profile, 'method', jsName);
      return `this.${jsName} = ${val};`;
    }
    return `_setScope.call(this, ${nameExpr}, ${val});`;
  }

  _resolveStringLiteral(expr) {
    const literal = parseStringLiteral(expr);
    if (literal != null) return literal;
    const match = /^_constantPool\[(\d+)\]$/.exec(String(expr).trim());
    return match ? (this.constantPool[Number(match[1])] ?? null) : null;
  }

  /**
   * @param {string} target
   * @param {string} idx
   * @returns {string}
   */
  _emitGetProperty(target, idx) {
    const t = (target === '""' || target === "''") ? 'this' : target === '_root' ? 'root' : target;
    const prop = /^\d+$/.test(String(idx).trim()) ? PROP_INDEX[Number(idx)] : null;
    if (prop && (t === 'this' || t === 'root' || /^_r\d+$/.test(t))) {
      return `${t}.${prop}`;
    }
    if (prop) return `_member(${t}, ${JSON.stringify(prop)})`;
    return `_getProperty.call(this, ${target}, ${idx})`;
  }

  /**
   * @param {string} target
   * @param {string} idx
   * @param {string} val
   * @returns {string}
   */
  _emitSetProperty(target, idx, val) {
    const t = (target === '""' || target === "''") ? 'this' : target === '_root' ? 'root' : target;
    const prop = /^\d+$/.test(String(idx).trim()) ? PROP_INDEX[Number(idx)] : null;
    if (prop && (t === 'this' || t === 'root' || /^_r\d+$/.test(t))) {
      return `${t}.${prop} = ${val};`;
    }
    if (prop) return `_setMember(${t}, ${JSON.stringify(prop)}, ${val});`;
    return `_setProperty.call(this, ${target}, ${idx}, ${val});`;
  }

  /**
   * @param {number} idx
   * @returns {string}
   */
  _const(idx) {
    return `_constantPool[${idx}]`;
  }
}

// ---- AVM1 built-in object stubs ----
// These are emitted at the top of every bundle that contains AVM1 code.

export const AVM1_RUNTIME_STUB = `
// swoof AVM1 clip runtime — player APIs come from swflib.js
var Color = (typeof As2Color !== 'undefined') ? As2Color : (typeof Color !== 'undefined' ? Color : function () {});
function ContextMenu() { this.customItems = []; this.hideBuiltInItems = function () {}; }
function ContextMenuItem(callback, caption) {
  this.onSelect = callback;
  this.caption = caption || '';
  this.enabled = true;
  this.visible = true;
  this.separatorBefore = false;
}
// Prefer live swflib Key (keydown listeners). Capture-at-load stub always returned false.
var _KeyImpl = (typeof Key !== 'undefined' && Key && typeof Key.isDown === 'function')
  ? Key
  : {
      _down: Object.create(null),
      _last: 0,
      isDown: function (code) { return !!this._down[code | 0]; },
      getCode: function () { return this._last; },
      getAscii: function () { return this._last; },
      SPACE: 32, ENTER: 13, UP: 38, DOWN: 40, LEFT: 37, RIGHT: 39
    };
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !_KeyImpl._swoofBound) {
  _KeyImpl._swoofBound = true;
  if (!_KeyImpl._down) _KeyImpl._down = Object.create(null);
  window.addEventListener('keydown', function (e) {
    _KeyImpl._down[e.keyCode] = true;
    _KeyImpl._last = e.keyCode;
  }, true);
  window.addEventListener('keyup', function (e) {
    _KeyImpl._down[e.keyCode] = false;
    _KeyImpl._last = e.keyCode;
  }, true);
}
try { if (typeof globalThis !== 'undefined') globalThis.Key = _KeyImpl; } catch (_) {}

// AS2 MovieClip used as class prototype base (mx.core.UIObject extends MovieClip).
// Must support addProperty — Flash getter/setter install used by component framework.
function Avm1MovieClip() {
  this.x = 0; this.y = 0; this.scaleX = 100; this.scaleY = 100;
  this.width = 0; this.height = 0; this.alpha = 100; this.visible = true;
  this.rotation = 0;
  // Leave name undefined — mx UIObject.constructObject bails when name == undefined
  // so prototype = new UIObject() does not run init/getters (would stack-overflow).
  this.parent = null;
  this.currentFrame = 1; this.totalFrames = 1; this.framesLoaded = 1;
  this._swoofDepth = 0; this._swoofChildren = Object.create(null);
}
Avm1MovieClip.prototype.addProperty = function (name, getter, setter) {
  // CallMethod arg order is now [name, getter, setter]; also accept reversed.
  var n = name, g = getter, s = setter;
  if (typeof n !== 'string' && typeof s === 'string') { n = setter; g = getter; s = name; }
  if (typeof n !== 'string') return false;
  // Backing store so getters that still read this[n] during install cannot recurse.
  var backing = '__' + n;
  if (!Object.prototype.hasOwnProperty.call(this, backing)) {
    try {
      Object.defineProperty(this, backing, {
        configurable: true, enumerable: false, writable: true,
        value: Object.prototype.hasOwnProperty.call(this, n) ? this[n] : undefined
      });
    } catch (_) { this[backing] = this[n]; }
  }
  try {
    Object.defineProperty(this, n, {
      configurable: true,
      enumerable: true,
      get: typeof g === 'function'
        ? function () {
            try { return g.call(this); }
            catch (err) {
              if (err && err.name === 'RangeError') return this[backing];
              throw err;
            }
          }
        : function () { return this[backing]; },
      set: typeof s === 'function'
        ? function (v) { s.call(this, v); this[backing] = v; }
        : function (v) { this[backing] = v; }
    });
  } catch (_) {
    this[n] = typeof g === 'function' ? g.call(this) : undefined;
  }
  return true;
};
Avm1MovieClip.prototype.createEmptyMovieClip = function (a, b) {
  return _mcCreateEmptyMovieClip.call(this, a, b);
};
Avm1MovieClip.prototype.beginFill = _mcBeginFill;
Avm1MovieClip.prototype.lineStyle = _mcLineStyle;
Avm1MovieClip.prototype.moveTo = _mcMoveTo;
Avm1MovieClip.prototype.lineTo = _mcLineTo;
Avm1MovieClip.prototype.curveTo = _mcCurveTo;
Avm1MovieClip.prototype.endFill = _mcEndFill;
Avm1MovieClip.prototype.clear = _mcClear;
Avm1MovieClip.prototype.createClassObject = function (classObj, instanceName, depth, initObj) {
  // Flash UIObject.createClassObject(className, instanceName, depth, initObject)
  var Ctor = classObj;
  if (typeof classObj === 'string') Ctor = _resolveLinkage(classObj);
  var child = typeof Ctor === 'function' ? new Ctor() : createMovieClip(String(instanceName));
  child.name = String(instanceName || '');
  child.parent = this;
  child._swoofDepth = depth | 0;
  if (initObj && typeof initObj === 'object') {
    for (var k in initObj) {
      if (Object.prototype.hasOwnProperty.call(initObj, k)) child[k] = initObj[k];
    }
  }
  this[instanceName] = child;
  if (typeof child.createChildren === 'function') {
    try { child.createChildren(); } catch (_) {}
  }
  if (typeof child.constructObject === 'function') {
    try { child.constructObject(); } catch (_) {}
  }
  if (typeof child.init === 'function') {
    try { child.init(); } catch (_) {}
  }
  return child;
};
Avm1MovieClip.prototype.createObject = function (linkage, instanceName, depth, initObj) {
  return this.attachMovie(linkage, instanceName, depth, initObj);
};
Avm1MovieClip.prototype.attachMovie = function (id, newName, depth, initObj) {
  return _attachMovieImpl(this, id, newName, depth, initObj);
};
Avm1MovieClip.prototype.removeMovieClip = function () {
  _removeMovieClipImpl(this);
};
Avm1MovieClip.prototype.setMask = function (mask) { _setClipMask(this, mask); };
Avm1MovieClip.prototype.swapDepths = function (other) { _swapClipDepths(this, other); };
Avm1MovieClip.prototype.getDepth = function () { return this._swoofDepth | 0; };
Avm1MovieClip.prototype.getNextHighestDepth = function () {
  var max = 0;
  if (this._swoofChildren) {
    for (var d in this._swoofChildren) {
      var n = d | 0;
      if (n >= max) max = n + 1;
    }
  }
  return max;
};
Avm1MovieClip.prototype.localToGlobal = function (pt) {
  return _localToGlobalImpl(this, pt);
};
Avm1MovieClip.prototype.globalToLocal = function (pt) {
  return _globalToLocalImpl(this, pt);
};
Avm1MovieClip.prototype.hitTest = function (a, b, c) {
  return _hitTestImpl(this, a, b, c);
};

var _linkageByName = Object.create(null); // symbolName → constructor or characterId
var _linkageById = Object.create(null);   // characterId → constructor

// Seed from ExportAssets (name → character id) before DoInitAction registerClass runs
if (typeof EXPORT_ASSETS !== 'undefined' && EXPORT_ASSETS && EXPORT_ASSETS.length) {
  for (var _ei = 0; _ei < EXPORT_ASSETS.length; _ei++) {
    var _ea = EXPORT_ASSETS[_ei];
    if (!_ea || !_ea.name) continue;
    _linkageByName[String(_ea.name)] = _ea.id | 0;
    _linkageById[_ea.id | 0] = _ea.id | 0;
  }
}

function _resolveLinkage(id) {
  if (id == null) return null;
  if (typeof id === 'function') return id;
  if (typeof id === 'number' || (typeof id === 'string' && /^\\d+$/.test(id))) {
    var num = id | 0;
    if (_linkageById[num]) return _linkageById[num];
    return num; // bare character id
  }
  var name = String(id);
  if (_linkageByName[name]) return _linkageByName[name];
  // dotted package path
  if (name.indexOf('.') >= 0) {
    var cur = globals;
    var parts = name.split('.');
    for (var i = 0; i < parts.length && cur != null; i++) cur = cur[parts[i]];
    if (typeof cur === 'function') return cur;
  }
  if (typeof globals[name] === 'function') return globals[name];
  return null;
}

if (typeof Object.registerClass !== 'function') {
  Object.registerClass = function (symbolName, theClass) {
    // Accept reversed args if a caller still passes (class, name)
    var name = symbolName, cls = theClass;
    if (typeof name === 'function' && (typeof cls === 'string' || cls == null)) {
      cls = symbolName; name = theClass;
    }
    if (name == null) return false;
    name = String(name);
    _linkageByName[name] = cls;
    if (cls && cls.symbolName) _linkageByName[String(cls.symbolName)] = cls;
    try { globals[name] = cls; } catch (_) {}
    return true;
  };
}

function ASSetPropFlags(obj, props, flags, allowFalse) {
  // Flash ASSetPropFlags(object, properties, flags[, allowFalse]) — used by mx install.
  // We honor a minimal subset: hide/lock via defineProperty when flags request it.
  if (obj == null) return;
  var list;
  if (props == null) {
    list = [];
    for (var k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) list.push(k);
    }
  } else if (typeof props === 'string') {
    list = props.split(',');
  } else if (Array.isArray(props)) {
    list = props;
  } else {
    list = [];
  }
  var hide = (flags | 0) & 1;
  var lock = (flags | 0) & 2;
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    if (!p || !Object.prototype.hasOwnProperty.call(obj, p)) continue;
    try {
      var desc = Object.getOwnPropertyDescriptor(obj, p) || { value: obj[p], writable: true, enumerable: true, configurable: true };
      if (hide) desc.enumerable = false;
      if (lock) { desc.writable = false; desc.configurable = !!allowFalse; }
      Object.defineProperty(obj, p, desc);
    } catch (_) {}
  }
}

function _pkg(name) {
  name = String(name || '');
  if (!globals[name] || typeof globals[name] !== 'object') globals[name] = {};
  return globals[name];
}

var globals = {
  Math: Math, String: String, Array: Array, Object: Object, Number: Number, Boolean: Boolean, Date: Date,
  Mouse: typeof Mouse !== 'undefined' ? Mouse : { hide: function () {}, show: function () {} },
  Key: _KeyImpl,
  Stage: typeof Stage !== 'undefined' ? Stage : {},
  SharedObject: typeof SharedObject !== 'undefined' ? SharedObject : { getLocal: function () { return { data: {}, flush: function () {} }; } },
  System: typeof System !== 'undefined' ? System : { security: { allowDomain: function () {}, allowInsecureDomain: function () {}, sandboxType: 'remote' }, capabilities: { version: 'MAC 9,0,0,0' } },
  Color: Color,
  ColorTransform: typeof ColorTransform !== 'undefined' ? ColorTransform : undefined,
  MovieClip: Avm1MovieClip,
  ContextMenu: ContextMenu,
  ContextMenuItem: ContextMenuItem,
  ASSetPropFlags: ASSetPropFlags,
  mx: {},
  flash: {},
  Sound: typeof Sound !== 'undefined' ? Sound : function () {
    this._id = null;
    this.attachSound = function (id) { this._id = id; };
    this.start = function (offset, loops) {
      if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.playSound) {
        return __swoof_swflib.playSound(this._id, loops);
      }
      return null;
    };
    this.stop = function () {};
    this.play = this.start;
  },
};
// Do not clobber swflib's AS3 MovieClip on globalThis — AVM1 uses globals.MovieClip.
try { if (typeof globalThis !== 'undefined') globalThis.ASSetPropFlags = ASSetPropFlags; } catch (_) {}
try {
  if (typeof Object.registerClass !== 'function' && typeof globalThis !== 'undefined') {
    globalThis.Object.registerClass = Object.registerClass;
  }
} catch (_) {}
var _clips = Object.create(null);
var _stack = [];
var _enterFrameErrorCount = 0;
var CLIP_DEFAULTS = {
  x: 0, y: 0, scaleX: 100, scaleY: 100, width: 0, height: 0,
  alpha: 100, visible: true, rotation: 0,
  currentFrame: 1, totalFrames: 1, framesLoaded: 1,
  name: '', target: '', url: '', dropTarget: '',
  mouseX: 0, mouseY: 0, highQuality: 1, focusRect: true,
  soundBufTime: 0, quality: 'high', parent: null,
  text: '', htmlText: '', textColor: 0xffffff
};
var FLASH_PROP_ALIAS = {
  _x: 'x', _y: 'y', _xscale: 'scaleX', _yscale: 'scaleY', _alpha: 'alpha',
  _visible: 'visible', _width: 'width', _height: 'height', _rotation: 'rotation',
  _name: 'name', _currentframe: 'currentFrame', _totalframes: 'totalFrames',
  _framesloaded: 'framesLoaded', _target: 'target', _url: 'url',
  _xmouse: 'mouseX', _ymouse: 'mouseY', _parent: 'parent', _root: 'root',
  _highquality: 'highQuality', _focusrect: 'focusRect',
  _soundbuftime: 'soundBufTime', _quality: 'quality', _droptarget: 'dropTarget'
};

function _normProp(prop) {
  if (typeof prop === 'string' && FLASH_PROP_ALIAS[prop]) return FLASH_PROP_ALIAS[prop];
  return prop;
}

// Never auto-create children for these — breaks ToPrimitive / while(x.length) / Promises
// Also never vivify text fields or AS2 package roots (mx/flash) as MovieClips.
var NO_VIVIFY = {
  toString: 1, valueOf: 1, constructor: 1, prototype: 1, __proto__: 1,
  then: 1, inspect: 1, toJSON: 1, toLocaleString: 1, hasOwnProperty: 1,
  isPrototypeOf: 1, propertyIsEnumerable: 1, length: 1, name: 1,
  nodeType: 1, splice: 1, push: 1, pop: 1, shift: 1, unshift: 1,
  slice: 1, indexOf: 1, concat: 1, join: 1, call: 1, apply: 1, bind: 1,
  text: 1, htmlText: 1, textColor: 1, selectable: 1, multiline: 1,
  wordWrap: 1, border: 1, background: 1, type: 1, embedFonts: 1,
  enabled: 1, tabEnabled: 1, mouseEnabled: 1, buttonMode: 1,
  filters: 1, mask: 1, blendMode: 1, cacheAsBitmap: 1,
  mx: 1, flash: 1, core: 1, controls: 1, skins: 1, events: 1,
  managers: 1, styles: 1, effects: 1, transitions: 1, ext: 1, halo: 1,
  listclasses: 1, scrollClasses: 1, prototype: 1
};

function _canVivify(key) {
  return typeof key === 'string' && /^[a-z]/.test(key) && !NO_VIVIFY[key] &&
    key.indexOf('on') !== 0;
}

function _spriteHead(mc) {
  if (!mc || mc._swoofSpriteId == null) return null;
  if (typeof ensureSpritePlay !== 'function' || typeof spritePlay === 'undefined') return null;
  var id = mc._swoofSpriteId;
  var info = (typeof CHARACTERS !== 'undefined') ? CHARACTERS[String(id)] : null;
  var len = (info && info.frames && info.frames.length) || (mc.totalFrames | 0) || 1;
  return ensureSpritePlay(id, len);
}

function _resolveClipFrame(mc, f) {
  var len = Math.max(1, mc.totalFrames | 0);
  if (typeof f === 'string') {
    // Frame labels live on the sprite's timeline (CHARACTERS[id].frames[i].label).
    var sid = mc && mc._swoofSpriteId;
    var info = (sid != null && typeof CHARACTERS !== 'undefined')
      ? CHARACTERS[String(sid)] : null;
    var frames = info && info.frames;
    if (frames && frames.length) {
      for (var i = 0; i < frames.length; i++) {
        if (frames[i] && frames[i].label === f) return i;
      }
    }
    // Unknown label — stay put (do not snap to 0; that re-enters frame-0 scripts forever).
    var cur = mc && mc.currentFrame != null ? (mc.currentFrame | 0) - 1 : 0;
    if (cur < 0) cur = 0;
    if (cur >= len) cur = len - 1;
    return cur;
  }
  var n = f | 0;
  if (n >= 1 && n <= len) return n - 1; // Flash 1-based
  if (n < 0) return 0;
  return n % len; // 0-based ActionGotoFrame / internal
}

function _clipBounds(mc) {
  if (!mc) return { x: 0, y: 0, w: 0, h: 0 };
  var w = +mc.width || 0, h = +mc.height || 0;
  if ((!w || !h) && mc._swoofCharacterId != null && typeof CHARACTERS !== 'undefined') {
    var info = CHARACTERS[String(mc._swoofCharacterId)];
    if (info && info.bounds) {
      if (!w) w = info.bounds.w || 0;
      if (!h) h = info.bounds.h || 0;
      return { x: info.bounds.x || 0, y: info.bounds.y || 0, w: w, h: h };
    }
  }
  return { x: 0, y: 0, w: w, h: h };
}

function _localToGlobalImpl(mc, pt) {
  var x = pt && pt.x != null ? +pt.x : 0;
  var y = pt && pt.y != null ? +pt.y : 0;
  var cur = mc;
  while (cur) {
    var rot = ((+cur.rotation || 0) * Math.PI) / 180;
    var sx = (+cur.scaleX || 100) / 100;
    var sy = (+cur.scaleY || 100) / 100;
    var lx = x * sx, ly = y * sy;
    var cos = Math.cos(rot), sin = Math.sin(rot);
    x = lx * cos - ly * sin + (+cur.x || 0);
    y = lx * sin + ly * cos + (+cur.y || 0);
    cur = cur.parent;
  }
  if (pt && typeof pt === 'object') { pt.x = x; pt.y = y; return pt; }
  return { x: x, y: y };
}

function _globalToLocalImpl(mc, pt) {
  var chain = [];
  var cur = mc;
  while (cur) { chain.push(cur); cur = cur.parent; }
  var x = pt && pt.x != null ? +pt.x : 0;
  var y = pt && pt.y != null ? +pt.y : 0;
  for (var i = chain.length - 1; i >= 0; i--) {
    var c = chain[i];
    x -= +c.x || 0;
    y -= +c.y || 0;
    var rot = ((-(+c.rotation || 0)) * Math.PI) / 180;
    var cos = Math.cos(rot), sin = Math.sin(rot);
    var rx = x * cos - y * sin, ry = x * sin + y * cos;
    var sx = (+c.scaleX || 100) / 100, sy = (+c.scaleY || 100) / 100;
    x = sx ? rx / sx : 0;
    y = sy ? ry / sy : 0;
  }
  if (pt && typeof pt === 'object') { pt.x = x; pt.y = y; return pt; }
  return { x: x, y: y };
}

function _hitTestImpl(mc, a, b, c) {
  // Flash overloads:
  //   hitTest(x, y, shapeFlag?)
  //   hitTest(target)
  // Some call sites arrive as (shapeFlag, y, x) when args were historically reversed —
  // detect boolean-first and swap.
  if (a != null && typeof a === 'object' && b == null && c == null) {
    var other = a;
    var A = _localToGlobalImpl(mc, { x: 0, y: 0 });
    var B = _localToGlobalImpl(other, { x: 0, y: 0 });
    var ba = _clipBounds(mc), bb = _clipBounds(other);
    var aw = Math.max(1, ba.w * Math.abs((+mc.scaleX || 100) / 100));
    var ah = Math.max(1, ba.h * Math.abs((+mc.scaleY || 100) / 100));
    var bw = Math.max(1, bb.w * Math.abs((+other.scaleX || 100) / 100));
    var bh = Math.max(1, bb.h * Math.abs((+other.scaleY || 100) / 100));
    return !(A.x + aw < B.x || B.x + bw < A.x || A.y + ah < B.y || B.y + bh < A.y);
  }
  var x = a, y = b, shapeFlag = c;
  if (typeof a === 'boolean' || typeof a === 'number' && typeof c === 'number' && Math.abs(a) <= 1 && arguments.length >= 3 && typeof b === 'number') {
    // (flag, y, x) legacy reversed form
    if (typeof a === 'boolean') { shapeFlag = a; y = b; x = c; }
  }
  var g = _localToGlobalImpl(mc, { x: 0, y: 0 });
  var bnds = _clipBounds(mc);
  var w = Math.max(1, bnds.w * Math.abs((+mc.scaleX || 100) / 100));
  var h = Math.max(1, bnds.h * Math.abs((+mc.scaleY || 100) / 100));
  var left = g.x + bnds.x, top = g.y + bnds.y;
  return x >= left && x <= left + w && y >= top && y <= top + h;
}

function _attachMovieImpl(parent, id, newName, depth, initObj) {
  // Flash: attachMovie(id, name, depth[, initObject])
  var linkage = id, name = newName, dep = depth, init = initObj;
  // Tolerate reversed (depth, name, id) if id looks like a linkage string in 3rd slot
  if (typeof id === 'number' && typeof depth === 'string' && (typeof newName === 'string' || typeof newName === 'number')) {
    dep = id; name = newName; linkage = depth; init = initObj;
  }
  var resolved = _resolveLinkage(linkage);
  var charId = null;
  var Ctor = null;
  if (typeof resolved === 'number') charId = resolved;
  else if (typeof resolved === 'function') Ctor = resolved;
  else if (typeof linkage === 'number') charId = linkage | 0;

  var child;
  if (Ctor) {
    try { child = new Ctor(); } catch (_) { child = null; }
  }
  if (!child) child = createMovieClip(String(name || linkage || 'clip'));
  child.name = String(name || child.name || '');
  child.parent = parent;
  child._swoofDepth = dep | 0;
  if (charId != null) {
    child._swoofCharacterId = charId | 0;
    child._swoofSpriteId = charId | 0;
    var info = (typeof CHARACTERS !== 'undefined') ? CHARACTERS[String(charId)] : null;
    if (info && info.frames && info.frames.length) {
      child.totalFrames = info.frames.length;
      child.framesLoaded = info.frames.length;
      if (typeof ensureSpritePlay === 'function') ensureSpritePlay(charId | 0, child.totalFrames | 0);
    }
    if (info && info.bounds) {
      child.width = info.bounds.w || child.width;
      child.height = info.bounds.h || child.height;
    }
  }
  if (init && typeof init === 'object') {
    for (var k in init) {
      if (Object.prototype.hasOwnProperty.call(init, k)) child[k] = init[k];
    }
  }
  if (!parent._swoofChildren) parent._swoofChildren = Object.create(null);
  parent._swoofChildren[dep | 0] = child;
  if (name != null) parent[name] = child;

  // Paint: register into timeline displayList when available (absolute depth on parent chain)
  if (charId != null && typeof displayList !== 'undefined' && displayList) {
    var absDepth = (parent._swoofDepth | 0) * 1000 + (dep | 0);
    displayList[absDepth] = {
      characterId: charId | 0,
      matrix: _clipMatrix(child),
      name: child.name,
      _clip: child,
      maskCharacterId: child._swoofMask && child._swoofMask._swoofCharacterId,
      maskMatrix: child._swoofMask ? _clipMatrix(child._swoofMask) : null,
    };
    child._swoofDisplayDepth = absDepth;
  }
  return child;
}

function _removeMovieClipImpl(mc) {
  if (!mc) return;
  if (mc._swoofDisplayDepth != null && typeof displayList !== 'undefined' && displayList) {
    delete displayList[mc._swoofDisplayDepth];
  }
  var p = mc.parent;
  if (p) {
    if (p._swoofChildren && mc._swoofDepth != null) delete p._swoofChildren[mc._swoofDepth];
    if (mc.name && p[mc.name] === mc) delete p[mc.name];
  }
  mc.parent = null;
  mc.visible = false;
}

function _clipMatrix(mc) {
  var angle = ((+mc.rotation || 0) * Math.PI) / 180;
  var sx = (+mc.scaleX || 100) / 100, sy = (+mc.scaleY || 100) / 100;
  var cos = Math.cos(angle), sin = Math.sin(angle);
  return {
    a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy,
    tx: (+mc.x || 0) * 20, ty: (+mc.y || 0) * 20,
  };
}

function _syncDynamicMovieClip(mc) {
  if (!mc || !mc._swoofDraws || typeof displayList === 'undefined' || !displayList) return;
  var depth = mc._swoofDisplayDepth;
  if (depth == null) {
    depth = ((mc.parent && mc.parent._swoofDepth) | 0) * 1000 + (mc._swoofDepth | 0);
    mc._swoofDisplayDepth = depth;
  }
  var entry = displayList[depth];
  if (!entry) entry = displayList[depth] = { name: mc.name, _clip: mc };
  entry.matrix = _clipMatrix(mc);
  entry._clip = mc;
  entry._dynamicDraws = mc._swoofDraws;
}

function _dynamicDrawColor(color, alpha) {
  var rgb = (color == null ? 0 : color) >>> 0;
  var rawAlpha = alpha == null ? 100 : +alpha;
  var a = Math.max(0, Math.min(1, rawAlpha > 1 ? rawAlpha / 100 : rawAlpha));
  return 'rgba(' + ((rgb >>> 16) & 255) + ',' + ((rgb >>> 8) & 255) + ',' + (rgb & 255) + ',' + a + ')';
}

function _dynamicPath(mc) {
  if (!mc._swoofDraws) mc._swoofDraws = [];
  var path = { path: [], fill: mc._swoofFill || null, stroke: mc._swoofStroke || null };
  mc._swoofDraws.push(path);
  _syncDynamicMovieClip(mc);
  return path;
}

function _mcBeginFill(color, alpha) {
  this._swoofFill = _dynamicDrawColor(color, alpha);
}
function _mcLineStyle(thickness, color, alpha) {
  var x = null, y = null;
  if (this._swoofActivePath && this._swoofActivePath.path.length) {
    var last = this._swoofActivePath.path[this._swoofActivePath.path.length - 1];
    x = last[last.length - 2]; y = last[last.length - 1];
    this._swoofActivePath = null;
  }
  this._swoofStroke = thickness > 0
    ? { color: _dynamicDrawColor(color, alpha), width: +thickness || 1 }
    : null;
  if (x != null && y != null) _mcMoveTo.call(this, x, y);
}
function _mcMoveTo(x, y) {
  var p = _dynamicPath(this);
  p.stroke = this._swoofStroke || null;
  p.path.push(['M', +x || 0, +y || 0]);
  this._swoofActivePath = p;
}
function _mcLineTo(x, y) {
  if (!this._swoofActivePath) _mcMoveTo.call(this, 0, 0);
  this._swoofActivePath.path.push(['L', +x || 0, +y || 0]);
  _syncDynamicMovieClip(this);
}
function _mcCurveTo(controlX, controlY, anchorX, anchorY) {
  if (!this._swoofActivePath) _mcMoveTo.call(this, 0, 0);
  this._swoofActivePath.path.push(['Q', +controlX || 0, +controlY || 0, +anchorX || 0, +anchorY || 0]);
  _syncDynamicMovieClip(this);
}
function _mcEndFill() {
  if (this._swoofActivePath) this._swoofActivePath.path.push(['Z']);
  this._swoofActivePath = null;
  this._swoofFill = null;
  _syncDynamicMovieClip(this);
}
function _mcClear() {
  if (this._swoofDraws) this._swoofDraws.length = 0;
  this._swoofActivePath = null;
  this._swoofFill = null;
  this._swoofStroke = null;
  _syncDynamicMovieClip(this);
}
function _mcCreateEmptyMovieClip(a, b) {
  var name = a, depth = b;
  if (typeof a === 'number' && typeof b === 'string') { name = b; depth = a; }
  name = String(name == null ? '' : name);
  var child = createMovieClip(name);
  child.parent = this;
  child._swoofDepth = depth | 0;
  child._swoofDraws = [];
  if (!this._swoofChildren) this._swoofChildren = Object.create(null);
  this._swoofChildren[depth | 0] = child;
  this[name] = child;
  _syncDynamicMovieClip(child);
  return child;
}

function _setClipMask(mc, mask) {
  mc._swoofMask = mask || null;
  if (mc._swoofDisplayDepth == null || typeof displayList === 'undefined' || !displayList) return;
  var entry = displayList[mc._swoofDisplayDepth];
  if (!entry) return;
  if (mask && mask._swoofCharacterId != null) {
    entry.maskCharacterId = mask._swoofCharacterId | 0;
    entry.maskMatrix = _clipMatrix(mask);
  } else {
    delete entry.maskCharacterId; delete entry.maskMatrix;
  }
}

function _swapClipDepths(mc, other) {
  if (!mc || mc._swoofDepth == null) return;
  var parent = mc.parent, oldDepth = mc._swoofDepth | 0;
  var newDepth = typeof other === 'number' ? (other | 0) : other && (other._swoofDepth | 0);
  if (newDepth == null || oldDepth === newDepth) return;
  var sibling = parent && parent._swoofChildren && parent._swoofChildren[newDepth];
  var baseDepth = ((parent && parent._swoofDepth) | 0) * 1000;
  if (!sibling && mc._swoofDisplayDepth != null && typeof displayList !== 'undefined' && displayList) {
    var occupying = displayList[baseDepth + newDepth];
    if (occupying && occupying._clip !== mc) {
      sibling = occupying._clip || null;
      if (sibling && sibling._swoofDisplayDepth == null) sibling._swoofDisplayDepth = baseDepth + newDepth;
      if (sibling && sibling._swoofDepth == null) sibling._swoofDepth = newDepth;
    }
  }
  if (parent && parent._swoofChildren) {
    delete parent._swoofChildren[oldDepth];
    if (sibling && sibling !== mc) {
      sibling._swoofDepth = oldDepth;
      parent._swoofChildren[oldDepth] = sibling;
    }
    mc._swoofDepth = newDepth;
    parent._swoofChildren[newDepth] = mc;
  }
  function moveEntry(clip, depth) {
    if (clip._swoofDisplayDepth == null || typeof displayList === 'undefined' || !displayList) return;
    var oldKey = clip._swoofDisplayDepth;
    var newKey = ((parent && parent._swoofDepth) | 0) * 1000 + depth;
    var value = displayList[oldKey];
    if (value) { delete displayList[oldKey]; displayList[newKey] = value; }
    clip._swoofDisplayDepth = newKey;
  }
  moveEntry(mc, newDepth);
  if (sibling && sibling !== mc) moveEntry(sibling, oldDepth);
}

function createMovieClip(name) {
  var raw = {
    name: name || '',
    x: 0, y: 0, scaleX: 100, scaleY: 100,
    width: 0, height: 0,
    alpha: 100, visible: true, rotation: 0,
    currentFrame: 1, totalFrames: 1, framesLoaded: 1,
    parent: null,
    _swoofDepth: 0,
    _swoofChildren: Object.create(null),
    beginFill: _mcBeginFill,
    lineStyle: _mcLineStyle,
    moveTo: _mcMoveTo,
    lineTo: _mcLineTo,
    curveTo: _mcCurveTo,
    endFill: _mcEndFill,
    clear: _mcClear,
    gotoAndPlay: function (f) {
      var s = _spriteHead(this);
      if (!s) return;
      var prev = s.frame | 0;
      s.frame = _resolveClipFrame(this, f);
      s.playing = true;
      this.currentFrame = (s.frame | 0) + 1;
      // Only fire destination scripts when the playhead actually moved —
      // same-frame label/number gotos would recurse (frame0 → "attack1" → 0).
      if ((s.frame | 0) === prev) return;
      try {
        if (typeof runSpriteFrameScripts === 'function') runSpriteFrameScripts(this._swoofSpriteId, s.frame | 0);
      } catch (_) {}
    },
    gotoAndStop: function (f) {
      var s = _spriteHead(this);
      if (!s) return;
      var prev = s.frame | 0;
      s.frame = _resolveClipFrame(this, f);
      s.playing = false;
      this.currentFrame = (s.frame | 0) + 1;
      if ((s.frame | 0) === prev) return;
      try {
        if (typeof runSpriteFrameScripts === 'function') runSpriteFrameScripts(this._swoofSpriteId, s.frame | 0);
      } catch (_) {}
    },
    play: function () {
      var s = _spriteHead(this);
      if (s) s.playing = true;
    },
    stop: function () {
      var s = _spriteHead(this);
      if (s) s.playing = false;
    },
    nextFrame: function () {
      var s = _spriteHead(this);
      if (!s) return;
      s.frame = Math.min((s.frame | 0) + 1, s.len - 1);
      this.currentFrame = (s.frame | 0) + 1;
    },
    prevFrame: function () {
      var s = _spriteHead(this);
      if (!s) return;
      s.frame = Math.max((s.frame | 0) - 1, 0);
      this.currentFrame = (s.frame | 0) + 1;
    },
    removeMovieClip: function () { _removeMovieClipImpl(this); },
    swapDepths: function (other) {
      _swapClipDepths(this, other);
    },
    setMask: function (mask) { _setClipMask(this, mask); },
    getDepth: function () { return this._swoofDepth | 0; },
    hitTest: function (a, b, c) { return _hitTestImpl(this, a, b, c); },
    getBytesLoaded: function () { return 1; },
    getBytesTotal: function () { return 1; },
    getNextHighestDepth: function () {
      var max = 0;
      if (this._swoofChildren) {
        for (var d in this._swoofChildren) {
          var n = d | 0;
          if (n >= max) max = n + 1;
        }
      }
      return max;
    },
    loadMovie: function () {},
    addProperty: Avm1MovieClip.prototype.addProperty,
    createClassObject: Avm1MovieClip.prototype.createClassObject,
    createObject: Avm1MovieClip.prototype.createObject,
    localToGlobal: function (pt) { return _localToGlobalImpl(this, pt); },
    globalToLocal: function (pt) { return _globalToLocalImpl(this, pt); },
    toString: function () {
      try { return '[movieclip ' + String(this.name || '') + ']'; }
      catch (_) { return '[movieclip]'; }
    },
    valueOf: function () { return 0; },
    [Symbol.toPrimitive]: function (hint) {
      if (hint === 'number') return 0;
      try { return '[movieclip ' + String(this.name || '') + ']'; }
      catch (_) { return '[movieclip]'; }
    },
    attachMovie: function (id, newName, depth, initObj) {
      return _attachMovieImpl(this, id, newName, depth, initObj);
    },
    // Flash: createEmptyMovieClip(instanceName, depth). Some games pass (depth, name).
    createEmptyMovieClip: function (a, b) {
      return _mcCreateEmptyMovieClip.call(this, a, b);
    },
  };
  // Vivify missing lowercase children so root.game.ennemies works without display-list
  return new Proxy(raw, {
    get: function (t, p, recv) {
      if (typeof p === 'symbol') return Reflect.get(t, p, recv);
      var key = _normProp(p);
      if (Object.prototype.hasOwnProperty.call(t, key) || key in t) {
        var cur = t[key];
        if (cur !== undefined && cur !== null) return cur;
        if (typeof key === 'string' && key.indexOf('on') === 0) return cur;
      }
      if (Object.prototype.hasOwnProperty.call(CLIP_DEFAULTS, key)) return CLIP_DEFAULTS[key];
      if (_canVivify(key)) {
        var child = createMovieClip(key);
        child.parent = recv;
        t[key] = child;
        return child;
      }
      return undefined;
    },
    set: function (t, p, v) {
      var key = _normProp(p);
      t[key] = v;
      if (key === 'x' || key === 'y' || key === 'rotation' || key === 'scaleX' || key === 'scaleY') {
        t._swoofLiveTransform = true;
      }
      return true;
    },
    has: function (t, p) { return _normProp(p) in t; },
    ownKeys: function (t) { return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor: function (t, p) {
      if (typeof p === 'symbol') return Object.getOwnPropertyDescriptor(t, p);
      var key = _normProp(p);
      if (key in t) return { configurable: true, enumerable: true, writable: true, value: t[key] };
      return undefined;
    },
  });
}

/** Property read — never throws; vivify lowercase clip children; geom defaults */
function _member(obj, prop) {
  prop = _normProp(prop);
  if (obj == null) {
    if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(CLIP_DEFAULTS, prop)) {
      return CLIP_DEFAULTS[prop];
    }
    return undefined;
  }
  // Never vivify on _global / plain packages — AS2 mx.core.* must stay plain objects
  if (obj === globals || obj === globals.mx || obj === globals.flash) {
    if (Object.prototype.hasOwnProperty.call(obj, prop)) return obj[prop];
    return obj[prop];
  }
  // AVM1 frequently reads properties from strings and numbers. Box primitives
  // before the in-operator check, which otherwise throws for primitives.
  var boxed = Object(obj);
  if (Object.prototype.hasOwnProperty.call(boxed, prop) || prop in boxed) {
    var cur = obj[prop];
    if (cur !== undefined && cur !== null) return cur;
  }
  if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(CLIP_DEFAULTS, prop)) {
    return CLIP_DEFAULTS[prop];
  }
  if (_canVivify(prop)) {
    var child = createMovieClip(prop);
    child.parent = obj;
    obj[prop] = child;
    return child;
  }
  return undefined;
}

function _setMember(obj, prop, val, scope) {
  prop = _normProp(prop);
  // AVM1 uses an empty target path to mean the current clip in several SWFs.
  if (obj === '') obj = scope;
  if (obj == null) return val;
  obj[prop] = val;
  return val;
}

function seedClipProps(mc, props) {
  if (!mc || !props) return mc;
  for (var i = 0; i < props.length; i++) {
    var p = _normProp(props[i]);
    if (p in mc) continue;
    if (Object.prototype.hasOwnProperty.call(CLIP_DEFAULTS, p)) {
      mc[p] = CLIP_DEFAULTS[p];
    } else if (typeof p === 'string' && p.indexOf('on') === 0) {
      mc[p] = undefined;
    } else if (typeof p === 'string' && (_canVivify(p) ||
        (/^[A-Z][A-Za-z0-9_$]*$/.test(p) && !Object.prototype.hasOwnProperty.call(globals, p)))) {
      var child = createMovieClip(p);
      child.parent = mc;
      mc[p] = child;
    } else {
      mc[p] = (p === 'text' || p === 'htmlText') ? '' : undefined;
    }
  }
  return mc;
}

var root = createMovieClip('root');
if (typeof __swoof_root !== 'undefined' && __swoof_root) {
  // Preserve host timeline hooks on the proxied clip
  var _host = __swoof_root;
  ['play', 'stop', 'gotoAndPlay', 'gotoAndStop', 'nextFrame', 'prevFrame'].forEach(function (k) {
    if (typeof _host[k] === 'function') root[k] = _host[k].bind(_host);
  });
  for (var _hk in _host) {
    if (!(_hk in root)) root[_hk] = _host[_hk];
  }
  __swoof_root = root;
  if (typeof window !== 'undefined' && window.__swoof) window.__swoof.root = root;
}

/** Named PlaceObject instance (playButton_mc, navi, …) for clip-action binding. */
function _ensureNamedClip(name, characterId) {
  name = _normProp(name);
  var mc = root[name];
  if (!mc || typeof mc !== 'object') {
    mc = createMovieClip(name);
    mc.parent = root;
    root[name] = mc;
  }
  if (characterId != null && mc._swoofSpriteId == null) {
    mc._swoofSpriteId = characterId | 0;
    var info = (typeof CHARACTERS !== 'undefined') ? CHARACTERS[String(characterId)] : null;
    if (info && info.frames && info.frames.length) {
      mc.totalFrames = info.frames.length;
      mc.framesLoaded = info.frames.length;
    }
    if (typeof ensureSpritePlay === 'function') {
      ensureSpritePlay(characterId | 0, mc.totalFrames | 0);
    }
  }
  return mc;
}

/** Update root/stage mouse + fire onPress/onRelease on named hit targets. */
function _bindAvm1Pointer() {
  if (typeof document === 'undefined') return;
  var canvas = document.getElementById('stage');
  if (!canvas || canvas._swoofAvm1Pointer) return;
  canvas._swoofAvm1Pointer = true;
  canvas.style.touchAction = 'none';
  canvas.tabIndex = 0;

  function stageCoords(e) {
    var rect = canvas.getBoundingClientRect();
    var sx = canvas.width / Math.max(1, rect.width);
    var sy = canvas.height / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * sx,
      y: (e.clientY - rect.top) * sy
    };
  }

  function setMouse(x, y) {
    root.mouseX = x;
    root.mouseY = y;
    try {
      if (typeof __swoof_swflib !== 'undefined' && __swoof_swflib.stage) {
        __swoof_swflib.stage._mouseX = x;
        __swoof_swflib.stage._mouseY = y;
      }
    } catch (_) {}
  }

  function hitNamed(x, y) {
    // Prefer display-list named places (accurate matrix). Fall back to clip x/y/width/height.
    var best = null;
    var bestDepth = -1;
    if (typeof displayList !== 'undefined' && displayList) {
      for (var d in displayList) {
        if (!Object.prototype.hasOwnProperty.call(displayList, d)) continue;
        var e = displayList[d];
        if (!e || !e.name) continue;
        var m = e.matrix || { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
        var px = (m.tx || 0) / 20;
        var py = (m.ty || 0) / 20;
        var info = (typeof CHARACTERS !== 'undefined') ? CHARACTERS[String(e.characterId)] : null;
        // Sprites often lack bounds — use a generous hit box so menu buttons work.
        var b = (info && info.bounds) || { x: 0, y: 0, w: 160, h: 60 };
        var w = Math.max(40, (b.w || 160) * Math.abs(m.a || 1));
        var h = Math.max(24, (b.h || 60) * Math.abs(m.d || 1));
        var left = px + (b.x || 0);
        var top = py + (b.y || 0);
        if (x >= left && x <= left + w && y >= top && y <= top + h) {
          var depth = d | 0;
          if (depth >= bestDepth) {
            bestDepth = depth;
            best = e.name;
          }
        }
      }
    }
    if (best) return _ensureNamedClip(best);
    // Fallback: scan root children with handlers
    for (var key in root) {
      if (!Object.prototype.hasOwnProperty.call(root, key)) continue;
      var clip = root[key];
      if (!clip || typeof clip !== 'object') continue;
      if (typeof clip.onPress !== 'function' && typeof clip.onRelease !== 'function') continue;
      var cx = +clip.x || 0, cy = +clip.y || 0;
      var cw = +clip.width || 120, ch = +clip.height || 40;
      // Flash scaleX is often 100-based on these stubs
      if (cw > 0 && ch > 0 && x >= cx && x <= cx + cw && y >= cy && y <= cy + ch) {
        return clip;
      }
    }
    return null;
  }

  var _pressed = null;
  canvas.addEventListener('mousemove', function (e) {
    var p = stageCoords(e);
    setMouse(p.x, p.y);
  }, true);
  function fireClick(target) {
    if (!target) return;
    if (typeof target.onPress === 'function') {
      try { target.onPress(); } catch (err) {
        if (typeof console !== 'undefined') console.warn('swoof: onPress', err && err.message ? err.message : err);
      }
    }
    if (typeof target.onRelease === 'function') {
      try { target.onRelease(); } catch (err) {
        if (typeof console !== 'undefined') console.warn('swoof: onRelease', err && err.message ? err.message : err);
      }
    } else if (target.name === 'playButton_mc' || target === root.playButton_mc) {
      // Bubble Tanks: play button is a sprite with no PlaceObject clip actions;
      // the timeline defines ClickPlay() and the IDE wired it in the FLA.
      if (typeof root.ClickPlay === 'function') {
        try { root.ClickPlay(); } catch (_) {}
      }
    }
  }

  canvas.addEventListener('mousedown', function (e) {
    var p = stageCoords(e);
    setMouse(p.x, p.y);
    canvas.focus();
    var hit = hitNamed(p.x, p.y);
    _pressed = hit;
    if (hit && typeof hit.onPress === 'function') {
      try { hit.onPress(); } catch (err) {
        if (typeof console !== 'undefined') console.warn('swoof: onPress', err && err.message ? err.message : err);
      }
    }
  }, true);
  canvas.addEventListener('mouseup', function (e) {
    var p = stageCoords(e);
    setMouse(p.x, p.y);
    var hit = hitNamed(p.x, p.y);
    var target = hit || _pressed;
    if (target && typeof target.onRelease === 'function') {
      try { target.onRelease(); } catch (err) {
        if (typeof console !== 'undefined') console.warn('swoof: onRelease', err && err.message ? err.message : err);
      }
    } else if (target && (target.name === 'playButton_mc' || target === root.playButton_mc)) {
      if (typeof root.ClickPlay === 'function') {
        try { root.ClickPlay(); } catch (_) {}
      }
    }
    _pressed = null;
  }, true);
}
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _bindAvm1Pointer);
  } else {
    _bindAvm1Pointer();
  }
}

function _clip(id, seedProps) {
  var key = String(id);
  if (!_clips[key]) {
    var mc = createMovieClip('sprite_' + key);
    mc.parent = root;
    mc._swoofSpriteId = id | 0;
    var info = (typeof CHARACTERS !== 'undefined') ? CHARACTERS[key] : null;
    if (info && info.frames && info.frames.length) {
      mc.totalFrames = info.frames.length;
      mc.framesLoaded = info.frames.length;
    }
    _clips[key] = mc;
    root['sprite_' + key] = mc;
    // Register playhead so frame scripts' stop()/play() can control it.
    if (typeof ensureSpritePlay === 'function') {
      ensureSpritePlay(id | 0, mc.totalFrames | 0);
    }
  }
  if (seedProps && seedProps.length) seedClipProps(_clips[key], seedProps);
  return _clips[key];
}

function runClipScript(mc, fn) {
  try {
    fn.call(mc || root);
  } catch (err) {
    if (_enterFrameErrorCount < 8) console.warn('swoof: script error', err);
    _enterFrameErrorCount++;
  }
}

function _enterFrameAll() {
  var budget = 96; // hard cap per tick — avoids page freezes from runaway handlers
  function visit(clip) {
    if (budget <= 0 || !clip || typeof clip !== 'object') return;
    if (typeof clip.onEnterFrame === 'function') {
      budget--;
      try { clip.onEnterFrame(); }
      catch (err) {
        if (_enterFrameErrorCount < 8) {
          console.warn('swoof: onEnterFrame', err && err.message ? err.message : err);
        }
        _enterFrameErrorCount++;
      }
    }
  }
  visit(root);
  // Named PlaceObjects (actions_mc, avatar, …) hold onEnterFrame from clip actions.
  for (var key in root) {
    if (budget <= 0) break;
    if (!Object.prototype.hasOwnProperty.call(root, key)) continue;
    if (key.indexOf('sprite_') === 0) continue;
    visit(root[key]);
  }
  for (var id in _clips) {
    if (budget <= 0) break;
    if (Object.prototype.hasOwnProperty.call(_clips, id)) visit(_clips[id]);
  }
}

function _own(obj, name) {
  if (obj == null) return undefined;
  name = _normProp(name);
  if (Object.prototype.hasOwnProperty.call(obj, name)) return obj[name];
  if (Object.prototype.hasOwnProperty.call(Object.getPrototypeOf(obj) || {}, name)) return obj[name];
  var v = obj[name];
  return typeof v === 'function' ? v : (name in obj ? v : undefined);
}

function _scope(name) {
  if (typeof name !== 'string') return name;
  name = _normProp(name);
  if (name === 'this') return this;
  if (name === 'globals' || name === '_global') return globals;
  // Dotted package / class paths: mx.core.UIObject → globals.mx.core.UIObject
  if (name.indexOf('.') >= 0) {
    var parts = name.split('.');
    var o = _scope.call(this, parts[0]);
    for (var i = 1; i < parts.length; i++) {
      if (o == null) return undefined;
      o = o[parts[i]];
    }
    return o;
  }
  if (name === 'mx' || name === 'flash') return _pkg(name);
  var v;
  // Resolve already-registered global package namespaces before reading from a
  // MovieClip proxy. Its get trap auto-creates unknown lowercase names as clip
  // children, which otherwise shadows globals.com (and similar namespaces).
  if (!Object.prototype.hasOwnProperty.call(this || {}, name) &&
      Object.prototype.hasOwnProperty.call(globals, name) &&
      globals[name] && typeof globals[name] === 'object') {
    return globals[name];
  }
  if (this) {
    v = this[name];
    if (typeof v === 'function') return v;
    if (Object.prototype.hasOwnProperty.call(this, name)) return v;
  }
  if (root) {
    v = root[name];
    if (typeof v === 'function') return v;
    if (Object.prototype.hasOwnProperty.call(root, name)) return v;
  }
  if (Object.prototype.hasOwnProperty.call(globals, name) || name in globals) return globals[name];
  return undefined;
}

function _setScope(name, value) {
  name = _normProp(name);
  if (typeof name === 'string' && name.indexOf('.') >= 0) {
    var parts = name.split('.');
    var o = _scope.call(this, parts[0]);
    if (o == null && (parts[0] === 'mx' || parts[0] === 'flash')) o = _pkg(parts[0]);
    for (var i = 1; i < parts.length - 1; i++) {
      if (o[parts[i]] == null || typeof o[parts[i]] !== 'object') o[parts[i]] = {};
      o = o[parts[i]];
    }
    o[parts[parts.length - 1]] = value;
    return;
  }
  if (name === 'mx' || name === 'flash') { globals[name] = value; return; }
  // Class constructors assigned at timeline scope → also publish on _global
  if (typeof value === 'function') {
    try { globals[name] = value; } catch (_) {}
  }
  if (this) { this[name] = value; return; }
  root[name] = value;
}

function _callFunction(name, args) {
  var fn = _scope.call(this, name);
  if (typeof fn === 'function') return fn.apply(this || root, args || []);
  return undefined;
}

function _callMethod(obj, name, args) {
  if (obj == null) return undefined;
  name = _normProp(name);
  if (name == null || name === '') {
    if (typeof obj === 'function') return obj.apply(obj, args || []);
    return undefined;
  }
  var fn = obj[name];
  if (typeof fn === 'function') return fn.apply(obj, args || []);
  return undefined;
}

function _getProperty(target, index) {
  var PROPS = ['x','y','scaleX','scaleY','currentFrame','totalFrames',
               'alpha','visible','width','height','rotation','target',
               'framesLoaded','name','dropTarget','url','highQuality',
               'focusRect','soundBufTime','quality','mouseX','mouseY'];
  if (target === '' || target == null) target = this;
  if (target == null) return 0;
  var key = PROPS[index] != null ? PROPS[index] : index;
  var v = target[key];
  return v == null ? 0 : v;
}

function _setProperty(target, index, value) {
  var PROPS = ['x','y','scaleX','scaleY','currentFrame','totalFrames',
               'alpha','visible','width','height','rotation','target',
               'framesLoaded','name','dropTarget','url','highQuality',
               'focusRect','soundBufTime','quality','mouseX','mouseY'];
  if (target === '' || target == null) target = this;
  if (target == null) return;
  target[PROPS[index] != null ? PROPS[index] : index] = value;
}
`.trim();

// ---- Utilities ----

const JS_RESERVED = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super',
  'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while',
  'with', 'yield', 'let', 'static', 'implements', 'interface', 'package', 'private',
  'protected', 'public', 'await', 'eval', 'arguments',
]);

/** Well-known AS2 / JS globals that should stay bare, not this.Math */
const AVM1_GLOBALS = new Set([
  'Math', 'String', 'Array', 'Object', 'Number', 'Boolean', 'Date', 'int', 'uint',
  'Key', 'Mouse', 'Stage', 'System', 'SharedObject', 'TextField', 'MovieClip',
  'Sound', 'XML', 'LoadVars', 'Color', 'AsBroadcaster', 'Selection', 'TextFormat',
  'ASSetPropFlags', 'ASnative', 'ASconstructor',
]);

/** Top-level AS2 packages — always resolve via _global, never vivify as clips */
const AVM1_PACKAGES = new Set(['mx', 'flash']);

/** Expressions safe to Dup without materializing to a temp */
function _isSimpleStackExpr(v) {
  if (!v || typeof v !== 'string') return false;
  const s = v.trim();
  if (/^(?:null|undefined|true|false|-?\d+(?:\.\d+)?)$/.test(s)) return true;
  if (/^[_a-zA-Z$][\w$]*$/.test(s)) return true;
  if (/^_registers\[\d+\]$/.test(s)) return true;
  if (/^_r\d+$/.test(s) || /^_t\d+$/.test(s) || /^_s\d+$/.test(s)) return true;
  if (parseStringLiteral(s) != null) return true;
  // this.foo.bar — property path only (no calls / new)
  if (/^(?:this|root|globals)(?:\.[a-zA-Z_$][\w$]*)*$/.test(s)) return true;
  return false;
}

/** AS1 GetProperty / SetProperty numeric indices → browser JS clip fields */
const PROP_INDEX = {
  0: 'x', 1: 'y', 2: 'scaleX', 3: 'scaleY', 4: 'currentFrame', 5: 'totalFrames',
  6: 'alpha', 7: 'visible', 8: 'width', 9: 'height', 10: 'rotation', 11: 'target',
  12: 'framesLoaded', 13: 'name', 14: 'dropTarget', 15: 'url', 16: 'highQuality',
  17: 'focusRect', 18: 'soundBufTime', 19: 'quality', 20: 'mouseX', 21: 'mouseY',
};

/**
 * @param {string} name
 * @returns {string}
 */
function _safeIdent(name) {
  if (!name) return '';
  let s = String(name).replace(/[^a-zA-Z0-9_$]/g, '_').replace(/^(\d)/, '_$1');
  if (JS_RESERVED.has(s)) s = '_' + s;
  return s;
}

/** this / root / _rN / dotted chains of those — safe for direct .prop access */
function isKnownClipExpr(expr) {
  return /^(?:this|root|_r\d+)(?:\.[a-zA-Z_$][\w$]*)*$/.test(String(expr || ''));
}

/**
 * @param {string} expr
 * @returns {string|null}
 */
function parseStringLiteral(expr) {
  if (!expr || typeof expr !== 'string') return null;
  const s = expr.trim();
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    try { return JSON.parse(s); } catch { return null; }
  }
  if (s.length >= 2 && s[0] === "'" && s[s.length - 1] === "'") {
    try { return JSON.parse('"' + s.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"') + '"'); } catch { return null; }
  }
  return null;
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isSafeIdent(name) {
  return typeof name === 'string' && /^[a-zA-Z_$][\w$]*$/.test(name) && !JS_RESERVED.has(name);
}

/**
 * @param {string} obj
 * @param {string} propExpr
 * @returns {string}
 */
function memberAccess(obj, propExpr) {
  const lit = parseStringLiteral(propExpr);
  if (lit && isSafeIdent(lit)) return `${obj}.${lit}`;
  return `${obj}[${propExpr}]`;
}

/**
 * Read codeSize from a DefineFunction / DefineFunction2 header payload.
 * @param {number} op
 * @param {Uint8Array} data
 * @returns {number}
 */
function readDefineFunctionCodeSize(op, data) {
  let di = 0;
  while (di < data.length && data[di] !== 0) di++;
  di++; // name NUL
  if (di >= data.length) return 0;

  if (op === OP.DefineFunction) {
    if (di + 2 > data.length) return 0;
    const paramCount = data[di] | (data[di + 1] << 8);
    di += 2;
    for (let p = 0; p < paramCount; p++) {
      while (di < data.length && data[di] !== 0) di++;
      di++;
    }
  } else {
    if (di + 5 > data.length) return 0;
    const paramCount = data[di] | (data[di + 1] << 8);
    di += 2;
    di += 1; // registerCount
    di += 2; // flags
    for (let p = 0; p < paramCount; p++) {
      if (di >= data.length) return 0;
      di++; // register
      while (di < data.length && data[di] !== 0) di++;
      di++;
    }
  }
  if (di + 2 > data.length) return 0;
  return data[di] | (data[di + 1] << 8);
}

/**
 * Light post-pass: member dots already preferred at emit; collapse dead temps.
 * @param {string} src
 * @returns {string}
 */
export function cleanupAvm1Js(src) {
  if (!src) return src;
  let out = src;
  // var _tN = expr;\n  _tN;  →  expr;
  out = out.replace(/var (_t\d+) = ([^;]+);\n(\s*)\1;/g, '$3$2;');
  // Drop empty lines left behind excessively (keep single blanks)
  out = out.replace(/\n{3,}/g, '\n\n');
  return out;
}

function _simplifyAvm1Cond(expr) {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0, wraps = true;
    for (let k = 0; k < s.length - 1; k++) {
      if (s[k] === '(') depth++;
      else if (s[k] === ')') depth--;
      if (depth === 0) { wraps = false; break; }
    }
    if (wraps) s = s.slice(1, -1).trim();
    else break;
  }
  return s;
}

function indent(src) {
  return src.split('\n').map(l => '  ' + l).join('\n');
}
