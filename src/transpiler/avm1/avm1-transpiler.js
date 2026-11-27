/**
 * @fileoverview AVM1_Transpiler — converts AVM1 bytecode to JavaScript.
 *
 * AVM1 is a stack-based VM. We transpile by:
 *   1. Reading the bytecode instruction stream
 *   2. Maintaining a virtual operand stack of JS expressions (strings)
 *   3. Emitting JS statements when instructions consume the stack
 *
 * The output is a JS function body string suitable for wrapping in:
 *   (function(_root, _this, _globals) { <output> })
 */

import { OP, HAS_LENGTH } from './avm1-opcodes.js';
import { DiagnosticsCollector } from '../../util/diagnostics.js';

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
 * @returns {string}
 */
export function transpileAvm1(bytecode, diagnostics, opts = {}) {
  const ctx = new Avm1Context(bytecode, diagnostics, opts.constantPool ?? []);
  return ctx.transpile();
}

class Avm1Context {
  /**
   * @param {Uint8Array} bytecode
   * @param {DiagnosticsCollector} diagnostics
   * @param {string[]} constantPool
   */
  constructor(bytecode, diagnostics, constantPool) {
    this.bytes = bytecode;
    this.diag = diagnostics;
    this.constantPool = constantPool;
    /** @type {string[]} - virtual operand stack (JS expression strings) */
    this.stack = [];
    /** @type {string[]} - emitted JS lines */
    this.lines = [];
    /** @type {Map<number, string>} - register index → JS var name */
    this.registers = new Map();
    this.registerCount = 4; // default; DefineFunction2 overrides
    this._tmpCount = 0;
    this._labelMap = new Map(); // byte offset → label name
    this._pendingLabels = new Set();
  }

  transpile() {
    // First pass: find all jump targets so we can emit labels
    this._scanJumpTargets();

    let i = 0;
    while (i < this.bytes.length) {
      if (this._pendingLabels.has(i)) {
        this.lines.push(`_L${i}: ;`);
        this._pendingLabels.delete(i);
      }

      const op = this.bytes[i++];
      if (op === 0x00) break; // End

      let data = null;
      if (op >= 0x80) {
        if (i + 2 > this.bytes.length) break;
        const len = this.bytes[i] | (this.bytes[i + 1] << 8);
        i += 2;
        if (i + len > this.bytes.length) break;
        data = this.bytes.slice(i, i + len);
        i += len;
      }

      i = this._execOp(op, data, i);
    }

    // Flush any remaining stack items as expression statements
    while (this.stack.length > 0) {
      this.lines.push(this.stack.pop() + ';');
    }

    return this.lines.join('\n');
  }

  /**
   * Scan bytecode for jump offsets and register them as label targets.
   */
  _scanJumpTargets() {
    let i = 0;
    while (i < this.bytes.length) {
      const op = this.bytes[i++];
      if (op === 0x00) break;
      if (op >= 0x80) {
        if (i + 2 > this.bytes.length) break;
        const len = this.bytes[i] | (this.bytes[i + 1] << 8);
        i += 2;
        if (i + len > this.bytes.length) break;
        // Jump (0x99) and If (0x9D): offset is SI16 relative to end of instruction
        if ((op === 0x99 || op === 0x9D) && len >= 2) {
          let offset = this.bytes[i] | (this.bytes[i + 1] << 8);
          if (offset >= 0x8000) offset -= 0x10000; // sign-extend
          const target = i + len + offset;
          if (target >= 0 && target <= this.bytes.length) {
            this._pendingLabels.add(target);
          }
        }
        i += len;
      }
    }
  }

  /**
   * Execute a single opcode. Returns the updated byte position (unchanged for fixed-length ops).
   * @param {number} op
   * @param {Uint8Array|null} data
   * @param {number} pos
   * @returns {number}
   */
  _execOp(op, data, pos) {
    switch (op) {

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
        this.lines.push(`${this._reg(reg)} = ${this._peek()};`);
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
        const v = this._peek();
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
        this.stack.push(`_scope(${name})`);
        break;
      }
      case OP.SetVariable: {
        const val = this._pop();
        const name = this._pop();
        this.lines.push(`_setScope(${name}, ${val});`);
        break;
      }
      case OP.DefineLocal: {
        const val = this._pop();
        const name = this._pop();
        this.lines.push(`var ${_safeIdent(name)} = ${val};`);
        break;
      }
      case OP.DefineLocal2: {
        const name = this._pop();
        this.lines.push(`var ${_safeIdent(name)};`);
        break;
      }
      case OP.Delete: {
        const name = this._pop();
        const obj = this._pop();
        this.stack.push(`delete ${obj}[${name}]`);
        break;
      }
      case OP.Delete2: {
        const name = this._pop();
        this.lines.push(`delete _scope_vars[${name}];`);
        break;
      }

      // ---- Members ----
      case OP.GetMember: {
        const prop = this._pop();
        const obj  = this._pop();
        this.stack.push(`${obj}[${prop}]`);
        break;
      }
      case OP.SetMember: {
        const val  = this._pop();
        const prop = this._pop();
        const obj  = this._pop();
        this.lines.push(`${obj}[${prop}] = ${val};`);
        break;
      }

      // ---- Properties (numeric index) ----
      case OP.GetProperty: {
        const idx = this._pop();
        const target = this._pop();
        this.stack.push(`_getProperty(${target}, ${idx})`);
        break;
      }
      case OP.SetProperty: {
        const val    = this._pop();
        const idx    = this._pop();
        const target = this._pop();
        this.lines.push(`_setProperty(${target}, ${idx}, ${val});`);
        break;
      }

      // ---- Object creation ----
      case OP.NewObject: {
        const className = this._pop();
        const argCount  = Number(this._pop());
        const args = this._popN(argCount);
        this.stack.push(`new (_globals[${className}] || ${className})(${args.join(', ')})`);
        break;
      }
      case OP.NewMethod: {
        const methodName = this._pop();
        const obj        = this._pop();
        const argCount   = Number(this._pop());
        const args = this._popN(argCount);
        const target = methodName === '""' || methodName === "''" 
          ? `new ${obj}(${args.join(', ')})`
          : `new ${obj}[${methodName}](${args.join(', ')})`;
        this.stack.push(target);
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
        this.lines.push(`var ${tmp} = _callFunction(${fnName}, [${args.join(', ')}]);`);
        this.stack.push(tmp);
        break;
      }
      case OP.CallMethod: {
        const methodName = this._pop();
        const obj        = this._pop();
        const argCount   = Number(this._pop());
        const args = this._popN(argCount);
        const tmp = this._tmp();
        const call = methodName === '""' || methodName === "''"
          ? `${obj}(${args.join(', ')})`
          : `${obj}[${methodName}](${args.join(', ')})`;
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
        this._emitDefineFunction(data, false);
        break;
      }
      case OP.DefineFunction2: {
        this._emitDefineFunction2(data);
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
        this.lines.push(`_this.play();`);
        break;
      case OP.Stop:
        this.lines.push(`_this.stop();`);
        break;
      case OP.NextFrame:
        this.lines.push(`_this.nextFrame();`);
        break;
      case OP.PrevFrame:
        this.lines.push(`_this.prevFrame();`);
        break;
      case OP.StopSounds:
        this.lines.push(`_globals.__soundPlayer.stopAll();`);
        break;
      case OP.GotoFrame: {
        const frame = data[0] | (data[1] << 8);
        this.lines.push(`_this.gotoFrame(${frame});`);
        break;
      }
      case OP.GotoFrame2: {
        const flags = data[0];
        const frame = this._pop();
        const play = flags & 1 ? 'true' : 'false';
        this.lines.push(`_this.gotoFrame(${frame}, ${play});`);
        break;
      }
      case OP.GotoLabel: {
        let label = '';
        for (let j = 0; j < data.length && data[j] !== 0; j++) label += String.fromCharCode(data[j]);
        this.lines.push(`_this.gotoLabel(${JSON.stringify(label)});`);
        break;
      }

      // ---- URL ----
      case OP.GetURL: {
        let di = 0, url = '', target = '';
        while (di < data.length && data[di] !== 0) url += String.fromCharCode(data[di++]); di++;
        while (di < data.length && data[di] !== 0) target += String.fromCharCode(data[di++]);
        this.lines.push(`_globals.__getURL(${JSON.stringify(url)}, ${JSON.stringify(target)});`);
        break;
      }
      case OP.GetURL2: {
        const method = data[0];
        const targetStr = this._pop();
        const urlStr    = this._pop();
        this.lines.push(`_globals.__getURL(${urlStr}, ${targetStr}, ${method});`);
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
      case OP.Enumerate: {
        const name = this._pop();
        const tmp = this._tmp();
        this.lines.push(`var ${tmp} = _scope(${name});`);
        this.lines.push(`for (var _k in ${tmp}) { _stack.push(_k); } _stack.push(null);`);
        break;
      }
      case OP.Enumerate2: {
        const obj = this._pop();
        const tmp = this._tmp();
        this.lines.push(`var ${tmp} = ${obj};`);
        this.lines.push(`for (var _k in ${tmp}) { _stack.push(_k); } _stack.push(null);`);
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
        this.stack.push(`(${str}).substr(${start}, ${len})`);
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
        this.lines.push(`_globals.__cloneSprite(${src}, ${target}, ${depth});`);
        break;
      }
      case OP.RemoveSprite: {
        const target = this._pop();
        this.lines.push(`_globals.__removeSprite(${target});`);
        break;
      }
      case OP.StartDrag: {
        const lockCenter = this._pop();
        const target     = this._pop();
        const constrain  = this._pop();
        this.lines.push(`_globals.__startDrag(${target}, ${lockCenter}, ${constrain});`);
        break;
      }
      case OP.StopDrag:
        this.lines.push(`_globals.__stopDrag();`);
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

  _emitDefineFunction(data, isFunc2) {
    let di = 0;
    let name = '';
    while (di < data.length && data[di] !== 0) name += String.fromCharCode(data[di++]);
    di++;

    const paramCount = data[di] | (data[di+1] << 8);
    di += 2;

    const params = [];
    for (let p = 0; p < paramCount; p++) {
      let pname = '';
      while (di < data.length && data[di] !== 0) pname += String.fromCharCode(data[di++]);
      di++;
      params.push(_safeIdent(pname) || `_p${p}`);
    }

    const bodyLen = data[di] | (data[di+1] << 8);
    di += 2;

    const bodyBytecode = data.slice(di, di + bodyLen);
    const bodyCtx = new Avm1Context(bodyBytecode, this.diag, this.constantPool.slice());
    const body = bodyCtx.transpile();

    const fnExpr = `function ${_safeIdent(name)}(${params.join(', ')}) {\n${indent(body)}\n}`;

    if (name) {
      this.lines.push(fnExpr);
    } else {
      this.stack.push(`(${fnExpr})`);
    }
  }

  _emitDefineFunction2(data) {
    let di = 0;
    let name = '';
    while (di < data.length && data[di] !== 0) name += String.fromCharCode(data[di++]);
    di++;

    const paramCount     = data[di] | (data[di+1] << 8); di += 2;
    const registerCount  = data[di++];
    const flags          = data[di] | (data[di+1] << 8); di += 2;

    const params = [];
    for (let p = 0; p < paramCount; p++) {
      const reg = data[di++];
      let pname = '';
      while (di < data.length && data[di] !== 0) pname += String.fromCharCode(data[di++]);
      di++;
      params.push(_safeIdent(pname) || `_p${p}`);
    }

    const bodyLen = data[di] | (data[di+1] << 8); di += 2;
    const bodyBytecode = data.slice(di, di + bodyLen);

    const bodyCtx = new Avm1Context(bodyBytecode, this.diag, this.constantPool.slice());
    bodyCtx.registerCount = registerCount;
    // Pre-load register array
    bodyCtx.lines.push(`var _registers = new Array(${registerCount});`);

    // Load preloaded registers per flags
    let regIdx = 1;
    if (flags & 0x0001) { bodyCtx.lines.push(`_registers[${regIdx++}] = _this;`); }
    if (flags & 0x0002) { bodyCtx.lines.push(`_registers[${regIdx++}] = arguments;`); }
    if (flags & 0x0004) { bodyCtx.lines.push(`_registers[${regIdx++}] = _root;`); }
    if (flags & 0x0008) { bodyCtx.lines.push(`_registers[${regIdx++}] = _parent;`); }
    if (flags & 0x0010) { bodyCtx.lines.push(`_registers[${regIdx++}] = _global;`); }

    const body = bodyCtx.transpile();
    const fnExpr = `function ${_safeIdent(name)}(${params.join(', ')}) {\n${indent(body)}\n}`;

    if (name) {
      this.lines.push(fnExpr);
    } else {
      this.stack.push(`(${fnExpr})`);
    }
  }

  // ---- Stack helpers ----

  /** @returns {string} */
  _pop() {
    return this.stack.length > 0 ? this.stack.pop() : 'undefined';
  }

  /** @returns {string} */
  _peek() {
    return this.stack.length > 0 ? this.stack[this.stack.length - 1] : 'undefined';
  }

  /**
   * @param {number} n
   * @returns {string[]}
   */
  _popN(n) {
    const args = [];
    for (let i = 0; i < n; i++) args.unshift(this._pop());
    return args;
  }

  /** @param {string} op */
  _binop(op) {
    const right = this._pop();
    const left  = this._pop();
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
    return `_registers[${reg}]`;
  }

  /**
   * @param {number} idx
   * @returns {string}
   */
  _const(idx) {
    if (idx < this.constantPool.length) {
      return JSON.stringify(this.constantPool[idx]);
    }
    return `_constantPool[${idx}]`;
  }
}

// ---- AVM1 built-in object stubs ----
// These are emitted at the top of every bundle that contains AVM1 code.

export const AVM1_RUNTIME_STUB = `
// swoof AVM1 runtime stubs
var _root = typeof __swoof_root !== 'undefined' ? __swoof_root : {};
var _global = { Math, String, Array, Object, Number, Boolean, Date };
var _parent = _root;

function _scope(name) {
  if (typeof name !== 'string') return name;
  if (name in _this) return _this[name];
  if (name in _root) return _root[name];
  if (name in _global) return _global[name];
  return undefined;
}

function _setScope(name, value) {
  if (name in _this) { _this[name] = value; return; }
  if (name in _root) { _root[name] = value; return; }
  _this[name] = value;
}

function _callFunction(name, args) {
  var fn = _scope(name);
  if (typeof fn === 'function') return fn.apply(_this, args);
  console.warn('swoof: AVM1 undefined function: ' + name);
  return undefined;
}

function _getProperty(target, index) {
  var PROPS = ['_x','_y','_xscale','_yscale','_currentframe','_totalframes',
               '_alpha','_visible','_width','_height','_rotation','_target',
               '_framesloaded','_name','_droptarget','_url','_highquality',
               '_focusrect','_soundbuftime','_quality','_xmouse','_ymouse'];
  return target[PROPS[index] || index];
}

function _setProperty(target, index, value) {
  var PROPS = ['_x','_y','_xscale','_yscale','_currentframe','_totalframes',
               '_alpha','_visible','_width','_height','_rotation','_target',
               '_framesloaded','_name','_droptarget','_url','_highquality',
               '_focusrect','_soundbuftime','_quality','_xmouse','_ymouse'];
  target[PROPS[index] || index] = value;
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

function _safeIdent(name) {
  if (!name) return '';
  let s = name.replace(/[^a-zA-Z0-9_$]/g, '_').replace(/^(\d)/, '_$1');
  if (JS_RESERVED.has(s)) s = '_' + s;
  return s;
}

function indent(src) {
  return src.split('\n').map(l => '  ' + l).join('\n');
}
