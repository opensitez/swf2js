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
import { DF2, materializePreloadAliases, createUsageProfile, noteUsage, flashPropToJs, isAvm1DisplayMemberName } from './avm1-ir.js';
import { rewriteAvm1Js } from './avm1-rewrite.js';
import { _avm1Substring, _avm1RandomNumber, _avm1CharToCode, _avm1CodeToChar } from '../../runtime/avm1-runtime.js';
export { AVM1_RUNTIME_STUB, dispatchAvm1ClipKeyEvent, hitTestAvm1ClipGeometry, hitTestAvm1ShapeGeometry } from '../../runtime/avm1-runtime.js';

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

function isFrameWait(op) {
  return op === OP.WaitForFrame || op === OP.WaitForFrame2;
}

function decodeAvm1String(bytes) {
  const data = Uint8Array.from(bytes);
  if (typeof TextDecoder !== 'undefined') {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(data); } catch (_) {}
  }
  return Array.from(data, (byte) => String.fromCharCode(byte)).join('');
}

/**
 * Transpile an AVM1 bytecode buffer to a JavaScript function body string.
 *
 * @param {Uint8Array} bytecode
 * @param {DiagnosticsCollector} diagnostics
 * @param {object} [opts]
 * @param {string[]} [opts.constantPool]  - pre-loaded constant pool from ConstantPool tag
 * @param {string} [opts.label] - clip/script label for shape comments
 * @param {number} [opts.entryOffset=0] - initial PC within an action stream with a linked prefix
 * @param {boolean} [opts.timelineDeclarations=false] - declare top-level variables on the active movie clip
 * @param {boolean} [opts.spriteFrameScope=false] - retain an authored frame's clip for bare variable fallback in its functions
 * @param {boolean} [opts.clipActionScope=false] - resolve clip handlers' variables through the clip and globals
 * @param {boolean} [opts.sharedAvm1Runtime=false] - use the shared player budget helper
 * @returns {string}
 */
export function transpileAvm1(bytecode, diagnostics, opts = {}) {
  return transpileAvm1WithMeta(bytecode, diagnostics, opts).js;
}

/** Instruction boundaries and control transfers seen from a linked handler's original entry. */
export function reachableAvm1Actions(bytes, entryOffset) {
  const context = new Avm1Context(bytes, null, []);
  context.entryOffset = entryOffset;
  return context._collectReachable().instructions;
}

/**
 * Pass 1 (decode+CFG) + Pass 2 (rewrite/shapes).
 *
 * @param {Uint8Array} bytecode
 * @param {DiagnosticsCollector} diagnostics
 * @param {object} [opts]
 * @returns {{ js: string, profile: object, shape: object|null }}
 */
export function transpileAvm1WithMeta(bytecode, diagnostics, opts = {}) {
  const ctx = new Avm1Context(bytecode, diagnostics, opts.constantPool ?? [], false, opts.sharedAvm1Runtime, opts.nameSpellings);
  ctx.entryOffset = opts.entryOffset ?? 0;
  ctx._scopeLookup = opts.scopeLookup;
  ctx._clipActionScope = opts.clipActionScope;
  ctx._timelineDeclarations = opts.timelineDeclarations;
  ctx._spriteFrameScope = opts.spriteFrameScope;
  ctx.useRuntimeNumbers = opts.useRuntimeNumbers || opts.sharedAvm1Runtime;
  const rawJs = ctx.transpile();
  const rewritten = rewriteAvm1Js(rawJs, { label: opts.label || 'script', profile: ctx.profile });
  return {
    js: rewritten.js,
    profile: ctx.profile,
    shape: rewritten.shape,
  };
}

// Values whose evaluation has no effects and does not depend on when it happens.
const PUSH_LITERAL = /^(?:-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|"(?:[^"\\]|\\.)*"|true|false|null|undefined|NaN|Infinity|-Infinity)$/;
function isPushLiteral(value) {
  return typeof value === 'string' && PUSH_LITERAL.test(value);
}

class Avm1Context {
  /**
   * @param {Uint8Array} bytecode
   * @param {DiagnosticsCollector} diagnostics
   * @param {string[]} constantPool
   */
  constructor(bytecode, diagnostics, constantPool, inheritConstantPool = false, sharedAvm1Runtime = false, nameSpellings) {
    this.bytes = bytecode;
    this.entryOffset = 0;
    this.diag = diagnostics;
    this.initialConstantPool = constantPool?.slice() ?? null;
    this.constantPool = this.initialConstantPool;
    this.inheritConstantPool = inheritConstantPool;
    this.sharedAvm1Runtime = sharedAvm1Runtime;
    this.nameSpellings = nameSpellings;
    /** @type {string[]} - virtual operand stack (JS expression strings) */
    this.stack = [];
    /** @type {string[]} - emitted JS lines */
    this.lines = [];
    /** @type {Map<number, string>} - register index → JS expression */
    this.registerAliases = new Map();
    this.registerCount = 4; // default; DefineFunction2 overrides
    /** @type {Set<string>} - DefineLocal bindings in this scope */
    this.locals = new Set();
    this.localIdentifiers = new Map();
    this.localIdentifierNames = new Set();
    this.scopeLocalBindings = new Map();
    /** @type {Set<string>} - named AVM1 functions defined in this scope */
    this.functionNames = new Set();
    this._tmpCount = 0;
    this._labelMap = new Map(); // byte offset → label name
    this._pendingLabels = new Set();
    this._needsRegisters = false;
    this._dynamicStack = false;
    this._stackDepthConflict = false;
    this._dynamicPopCount = 0;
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
      headerLines.unshift(`var _constantPool = ${JSON.stringify(this.initialConstantPool ?? [])};`);
    }
    const { instructions, blockStarts } = this._collectReachable();
    this._hasWith = this._inheritsWith || instructions.some(({ op }) => op === OP.With);
    this._deletesLocals = instructions.some(({ op }) => op === OP.Delete2);
    const hasTry = instructions.some(({ op }) => op === OP.Try);
    this._usesSetTarget = this._inlineTry || hasTry || instructions.some(({ op }) => op === OP.SetTarget || op === OP.SetTarget2);
    this._spriteFrameScope = this._spriteFrameScope && !this._hasWith && !this._usesSetTarget;
    this._needsTargetBase = !!this._formalNames && this._usesSetTarget;
    this._dynamicStack = this._dynamicStack || this._inlineTry || hasTry;

    if (instructions.length === 0) {
      return cleanupAvm1Js(headerLines.join('\n'));
    }

    const rawBlocks = this._splitBasicBlocks(instructions, blockStarts);
    const entryPools = this._hasWith ? new Map() : this._findEntryPools(rawBlocks);
    const enclosingLocals = new Set(this.locals);
    let { blocks, maxSpill } = this._simulateBlocks(rawBlocks, entryPools);

    // AVM1 permits branches into the middle of ActionPush payloads. Those
    // paths can join with different operand-stack depths, where static stack
    // simulation would otherwise substitute `undefined` and corrupt control
    // flow. Re-emit those scripts with an activation-local runtime stack.
    if (this._stackDepthConflict) {
      this._dynamicStack = true;
      this._stackDepthConflict = false;
      this._tmpCount = 0;
      this._dynamicPopCount = 0;
      this.locals = enclosingLocals;
      this.functionNames.clear();
      ({ blocks, maxSpill } = this._simulateBlocks(rawBlocks, entryPools));
    }

    if (maxSpill > 0) {
      const stackVars = Array.from({ length: maxSpill }, (_, k) => `_s${k}`);
      headerLines.push(`var ${stackVars.join(', ')};`);
    }
    if (!this._inlineTry && this._needsRegisters) {
      headerLines.unshift(`var _registers = new Array(${this.registerCount});`);
    }
    if (!this._inlineTry) {
      if (this._formalNames) {
        headerLines.push('var _avm1Locals = _avm1CreateLocalScope(_capturedLocals);');
      } else if (this._spriteFrameScope && instructions.some(({ op }) => op === OP.DefineFunction || op === OP.DefineFunction2)) {
        headerLines.push('var _avm1Locals = _avm1CreateSpriteFrameScope(this);');
      } else {
        headerLines.push('var _avm1Locals = Object.create(null);');
      }
    }
    if (this._needsTargetBase) headerLines.push('var _avm1TargetBase = _avm1ClosureTargetBase(_capturedTargetBase, this);');
    if (this._usesSetTarget && !this._inlineTry) headerLines.push(`var _avm1Target = ${this._targetBase()};`);
    if (!this._inlineTry && (this._hasWith || hasTry)) {
      headerLines.push(this._capturesWith ? 'var _avm1With = _capturedWith.slice();' : 'var _avm1With = [];');
    }
    if (!this._inlineTry && (this._hasWith || hasTry || this._deletesLocals || this._dynamicLocalLookup ||
        instructions.some(({ op }) => op === OP.NewObject || op === OP.DefineFunction || op === OP.DefineFunction2))) {
      for (const [name, binding] of this.scopeLocalBindings) {
        if (this._formalNames && !this._formalNames.includes(name)) continue;
        headerLines.push(`_avm1DefineLocal(_avm1Locals, ${JSON.stringify(name)}, function () { return ${binding}; }, function (_v) { ${binding} = _v; });`);
      }
    }
    if (this._dynamicStack && !this._inlineTry) headerLines.push('var _avm1Stack = [];');
    if (!this._dynamicStack && instructions.some(({ op }) => op === OP.Enumerate || op === OP.Enumerate2)) {
      headerLines.push('var _stack = [];');
    }

    // JavaScript cannot be preempted in the middle of a synchronous AVM1
    // handler. Count basic-block visits so malformed or non-terminating SWF
    // loops fail out and return control to the browser event loop.
    if (!this._inlineTry) {
      if (this.sharedAvm1Runtime) headerLines.push('var _avm1CheckBudget = _avm1BudgetGuard();');
      else headerLines.push(
        `var _avm1Budget = 100000;`,
        `function _avm1CheckBudget(pc) { if (--_avm1Budget < 0) throw new Error('AVM1 execution limit exceeded at bytecode offset 0x' + pc.toString(16)); }`
      );
    }
    for (const block of blocks) block.stmts.unshift(`_avm1CheckBudget(${block.id});`);

    const section = this._sectionExit || '_avm1End';
    const implicitExit = `break ${section};`;
    let structuredLines = this._dynamicStack || this._hasWith
      ? this._emitDispatcher(blocks, this.entryOffset)
      : structureCfg(blocks, this.entryOffset, implicitExit, () => this._emitDispatcher(blocks, this.entryOffset));
    if (structuredLines[structuredLines.length - 1] === implicitExit) structuredLines.pop();
    if (structuredLines.some(line => line.trim() === implicitExit)) {
      structuredLines = [`${section}: {`, ...structuredLines.map(line => '  ' + line), '}'];
    }
    return cleanupAvm1Js([...headerLines, ...structuredLines].join('\n'));
  }

  _emitDispatcher(blocks, entryId) {
    if (!blocks.length) return [];
    const byId = new Map(blocks.map(block => [block.id, block]));
    const declaration = this._inlineTry ? 'let' : 'var';
    const label = this._inlineTry ? `_avm1Dispatch${this._sectionExit}` : '_avm1Dispatch';
    const lines = [`${declaration} _avm1Pc = ${entryId};`, `${label}: while (_avm1Pc !== -1) {`];
    if (this._hasWith) {
      const base = this._inlineTry ? '_avm1WithBase' : '0';
      lines.push(
        `  while (_avm1With.length > ${base} && _avm1Pc >= _avm1With[_avm1With.length - 1].end) {`,
        '    var _avm1WithFrame = _avm1With.pop();',
        '    _avm1Pc = _avm1WithFrame.end;',
        '    _constantPool = _avm1WithFrame.pool;',
      );
      if (this._usesSetTarget) lines.push('    _avm1Target = _avm1WithFrame.target;');
      if (this._catchPlayback) lines.push('    _avm1PlaybackTarget = _avm1WithFrame.playbackTarget;');
      lines.push('  }');
    }
    lines.push('  switch (_avm1Pc) {');
    for (const block of blocks) {
      lines.push(`    case ${block.id}: {`);
      for (const stmt of block.stmts) lines.push(`      ${stmt}`);
      if (block.term === 'jump' || block.term === 'fallthrough') {
        const next = block.next != null && byId.has(block.next) ? block.next : -1;
        lines.push(`      _avm1Pc = ${next}; break;`);
      } else if (block.term === 'branch') {
        const t = block.trueTarget != null && byId.has(block.trueTarget) ? block.trueTarget : -1;
        const f = block.falseTarget != null && byId.has(block.falseTarget) ? block.falseTarget : -1;
        lines.push(`      _avm1Pc = (${block.cond || 'false'}) ? ${t} : ${f}; break;`);
      } else {
        if (block.term !== 'return' && block.term !== 'throw') lines.push('      _avm1Pc = -1;');
        lines.push('      break;');
      }
      lines.push('    }');
    }
    lines.push('    default: _avm1Pc = -1; break;', '  }', '}');
    if (this._inlineTry && this._hasWith) {
      return [
        'const _avm1WithBase = _avm1With.length;',
        'try {',
        ...lines.map(line => '  ' + line),
        '} finally {',
        '  while (_avm1With.length > _avm1WithBase) {',
        '    const scope = _avm1With.pop();',
        '    _constantPool = scope.pool;',
        '    _avm1Target = scope.target;',
        ...(this._catchPlayback ? ['    _avm1PlaybackTarget = scope.playbackTarget;'] : []),
        '  }',
        '}',
      ];
    }
    return lines;
  }

  /**
   * Decode reachable AVM1 instructions from the action stream's entry.
   * Stops fallthrough at unconditional Jump, Return, Throw, and End.
   */
  _collectReachable() {
    const visited = new Set();
    const blockStarts = new Set([this.entryOffset]);
    /** @type {Map<number, object>} */
    const insnMap = new Map();
    const queue = [this.entryOffset];
    const withRanges = [];

    while (queue.length > 0) {
      let pc = queue.pop();
      while (pc >= 0 && pc < this.bytes.length && !visited.has(pc)) {
        visited.add(pc);
        const op = this.bytes[pc];
        const scopeEnd = withRanges.reduce((end, scope) =>
          pc >= scope.start && pc < scope.end ? Math.min(end, scope.end) : end, Infinity);
        if (op === 0x00) { // End is an implicit return to the enclosing with continuation.
          if (scopeEnd < this.bytes.length) {
            blockStarts.add(scopeEnd);
            insnMap.set(pc, { pc, op: OP.Jump, nextPc: pc + 1, target: scopeEnd });
            queue.push(scopeEnd);
          }
          break;
        }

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
        if (op === OP.Try && data?.length >= 7) {
          const end = i + tryBodySize(data);
          if (end <= this.bytes.length) {
            bodyBytes = this.bytes.subarray(i, end);
            i = end;
          }
        }

        if (op === OP.With && data?.length >= 2) {
          const start = pc + 5;
          const end = Math.min(this.bytes.length, start + (data[0] | (data[1] << 8)));
          insnMap.set(pc, { pc, op, nextPc: start, target: end });
          blockStarts.add(start);
          blockStarts.add(end);
          if (start < end) withRanges.push({ start, end });
          queue.push(end);
          pc = start;
          continue;
        }

        const insn = { pc, op, data, nextPc: i, target: null, bodyBytes };
        if (isFrameWait(op)) {
          const skipCount = data[op === OP.WaitForFrame ? 2 : 0] || 0;
          const target = this._skipActions(i, skipCount, Math.min(scopeEnd, this.bytes.length));
          insn.target = target;
          blockStarts.add(i);
          blockStarts.add(target);
          if (target < this.bytes.length) queue.push(target);
        }
        if ((op === OP.Jump || op === OP.If) && data && data.length >= 2) {
          let offset = data[0] | (data[1] << 8);
          if (offset >= 0x8000) offset -= 0x10000;
          const target = Math.min(i + offset, scopeEnd);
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

  // WaitForFrame counts complete action records, including any nested code.
  _skipActions(start, count, end) {
    let pos = start;
    while (count-- > 0 && pos < end) {
      const op = this.bytes[pos++];
      if (op === OP.End) return pos - 1;
      if (op < 0x80) continue;
      if (pos + 2 > end) return end;
      const length = this.bytes[pos] | (this.bytes[pos + 1] << 8);
      const header = pos + 2;
      pos = header + length;
      if (pos > end) return end;
      if (op === OP.DefineFunction || op === OP.DefineFunction2) {
        pos += readDefineFunctionCodeSize(op, this.bytes.subarray(header, pos));
      } else if (op === OP.With && length >= 2) {
        const size = this.bytes[header] | (this.bytes[header + 1] << 8);
        pos = header + 2 + size;
      } else if (op === OP.Try && length >= 7) {
        pos += tryBodySize(this.bytes.subarray(header, pos));
      }
    }
    return Math.min(pos, end);
  }

  _splitBasicBlocks(instructions, blockStarts) {
    const rawBlocks = [];
    const decodedOffsets = new Set(instructions.map(insn => insn.pc));
    // Physically adjacent decoded instructions need not be connected: the
    // intervening ActionEnd may have been omitted, or an obfuscated jump may
    // have decoded another instruction inside an overlapping action payload.
    for (let i = 0; i < instructions.length - 1; i++) {
      const insn = instructions[i];
      const following = instructions[i + 1].pc;
      if (insn.nextPc !== following) {
        blockStarts.add(insn.nextPc);
        blockStarts.add(following);
      }
    }
    let current = null;

    for (let idx = 0; idx < instructions.length; idx++) {
      const insn = instructions[idx];
      if (!current || blockStarts.has(insn.pc)) {
        current = { id: insn.pc, insns: [], fallthroughId: null };
        rawBlocks.push(current);
      }
      const previous = current.insns.at(-1);
      if ((insn.op === OP.Play || insn.op === OP.Stop) && previous?.nextPc === insn.pc &&
          (previous.op === OP.GotoFrame || previous.op === OP.GotoLabel) && previous.seekPlayback == null) {
        // Legacy navigation and its playback instruction run before the destination's actions.
        current.insns[current.insns.length - 1] = {
          ...previous, nextPc: insn.nextPc, seekPlayback: insn.op === OP.Play,
        };
      } else {
        current.insns.push(insn);
      }
      const endsBlock =
        insn.op === OP.Jump ||
        insn.op === OP.If ||
        insn.op === OP.With ||
        isFrameWait(insn.op) ||
        insn.op === OP.Return ||
        insn.op === OP.Throw;
      if (endsBlock) {
        if ((insn.op === OP.If || insn.op === OP.With || isFrameWait(insn.op)) &&
            decodedOffsets.has(insn.nextPc)) current.fallthroughId = insn.nextPc;
        current = null;
      } else {
        if (blockStarts.has(insn.nextPc) && decodedOffsets.has(insn.nextPc)) {
          current.fallthroughId = insn.nextPc;
        }
      }
    }
    return rawBlocks;
  }

  // A block can use compile-time pool names only when every incoming path
  // carries the same pool. Nested With restores its pool in the dispatcher.
  _findEntryPools(blocks) {
    const byId = new Map(blocks.map(block => [block.id, block]));
    const pending = [this.entryOffset];
    const entries = new Map([[this.entryOffset, this.initialConstantPool]]);
    const exits = new Map();
    for (let i = 0; i < pending.length; i++) {
      const id = pending[i];
      const block = byId.get(id);
      let pool = entries.get(id);
      for (const instruction of block.insns) {
        if (instruction.op === OP.ConstantPool) {
          instruction.pool ??= this._decodePool(instruction.data);
          pool = instruction.pool;
        } else if (instruction.op === OP.Try) {
          pool = null;
        }
      }
      if (exits.has(id) && exits.get(id) === pool) continue;
      exits.set(id, pool);
      const last = block.insns.at(-1);
      const successors = last.op === OP.Jump ? [last.target] :
        last.op === OP.If || isFrameWait(last.op) ? [block.fallthroughId, last.target] : [block.fallthroughId];
      for (const target of successors) {
        if (!byId.has(target)) continue;
        const entry = entries.has(target) && entries.get(target) !== pool ? null : pool;
        if (entries.has(target) && entries.get(target) === entry) continue;
        entries.set(target, entry);
        pending.push(target);
      }
    }
    return entries;
  }

  _simulateBlocks(rawBlocks, entryPools) {
    const rawMap = new Map(rawBlocks.map(block => [block.id, block]));

    const entryDepth = new Map([[this.entryOffset, 0]]);
    const simulated = new Map();
    const queue = [this.entryOffset];
    let maxSpill = 0;

    while (queue.length > 0) {
      const bid = queue.shift();
      if (simulated.has(bid)) continue;
      const raw = rawMap.get(bid);
      if (!raw) continue;

      this.constantPool = entryPools.get(bid) ?? null;
      const d = entryDepth.get(bid) ?? 0;
      this.stack = this._dynamicStack
        ? this._createRuntimeStack()
        : Array.from({ length: d }, (_, k) => `_s${k}`);
      this.lines = [];

      const lastIdx = raw.insns.length - 1;
      for (let k = 0; k < lastIdx; k++) {
        const insn = raw.insns[k];
        this._execOp(insn);
      }

      const last = raw.insns[lastIdx];
      let bb;

      if (last.op === OP.Return || last.op === OP.Throw) {
        this._execOp(last);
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
        if (target !== null) {
          if (!entryDepth.has(target)) {
            entryDepth.set(target, outDepth);
            queue.push(target);
          } else if (entryDepth.get(target) !== outDepth) {
            this._stackDepthConflict = true;
          }
        }
      } else if (last.op === OP.If || last.op === OP.With || isFrameWait(last.op)) {
        let cond;
        if (isFrameWait(last.op)) {
          const dynamicFrame = last.op === OP.WaitForFrame2;
          const frame = dynamicFrame ? this._pop() : (last.data[0] | (last.data[1] << 8));
          const loaded = this._tmp();
          const clip = this._catchPlayback ? '_avm1PlaybackTarget' : this._usesSetTarget ? '_avm1Target' : 'this';
          this.lines.push(`var ${loaded} = _avm1FrameLoaded(${clip}, ${frame}, ${dynamicFrame});`);
          cond = `!${loaded}`;
        } else {
          cond = _simplifyAvm1Cond(this._pop());
          if (last.op === OP.If) cond = this._booleanExpression(cond);
        }
        const outDepth = this._spillStack();
        if (outDepth > maxSpill) maxSpill = outDepth;
        const target = rawMap.has(last.target) ? last.target : null;
        const fallthrough = rawMap.has(raw.fallthroughId) ? raw.fallthroughId : null;
        if (last.op === OP.With) {
          const end = last.target ?? last.nextPc;
          const targetClip = this._usesSetTarget ? '_avm1Target' : 'this';
          const playback = this._catchPlayback ? ', _avm1PlaybackTarget' : '';
          cond = `_avm1EnterWith(_avm1With, ${cond}, ${end}, ${targetClip}, _constantPool${playback})`;
        }
        const tTarget = last.op === OP.With ? fallthrough : target;
        const fTarget = last.op === OP.With ? target : fallthrough;
        bb = { id: bid, stmts: this.lines, term: 'branch', cond, trueTarget: tTarget, falseTarget: fTarget };
        for (const t of [fTarget, tTarget]) {
          if (t !== null) {
            if (!entryDepth.has(t)) {
              entryDepth.set(t, outDepth);
              queue.push(t);
            } else if (entryDepth.get(t) !== outDepth) {
              this._stackDepthConflict = true;
            }
          }
        }
      } else {
        this._execOp(last);
        const outDepth = this._spillStack();
        if (outDepth > maxSpill) maxSpill = outDepth;
        const nxt = raw.fallthroughId !== null && rawMap.has(raw.fallthroughId) ? raw.fallthroughId : null;
        bb = { id: bid, stmts: this.lines, term: 'fallthrough', next: nxt };
        if (nxt !== null) {
          if (!entryDepth.has(nxt)) {
            entryDepth.set(nxt, outDepth);
            queue.push(nxt);
          } else if (entryDepth.get(nxt) !== outDepth) {
            this._stackDepthConflict = true;
          }
        }
      }

      simulated.set(bid, bb);
    }

    const blocks = rawBlocks.map(r => simulated.get(r.id)).filter(Boolean);
    return { blocks, maxSpill };
  }

  _spillStack() {
    if (this._dynamicStack) return 0;
    const d = this.stack.length;
    for (let k = 0; k < d; k++) {
      if (this.stack[k] !== `_s${k}`) {
        this.lines.push(`_s${k} = ${this.stack[k]};`);
      }
    }
    return d;
  }

  _snapshotPendingValues(changingPool = false) {
    if (this._dynamicStack) return;
    for (let i = 0; i < this.stack.length; i++) {
      const value = this.stack[i];
      if (value === '__ENUM_TOP__' ||
          /^(?:this|root|globals|null|undefined|true|false|NaN|Infinity|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|_[st]\d+)$/.test(value) ||
          (!changingPool && /^_constantPool\[\d+\]$/.test(value)) ||
          parseStringLiteral(value) != null) continue;
      const temp = this._tmp();
      this.lines.push(`var ${temp} = ${value};`);
      this.stack[i] = temp;
    }
  }

  /**
   * Emit JavaScript for a decoded action.
   */
  _execOp({ op, data, nextPc: pos, bodyBytes = null, seekPlayback }) {
    switch (op) {

      // Flash skips these records. The decoder has already consumed the full declared
      // length of ActionStrictMode, including padding written by older SWF authoring tools.
      case OP.StrictMode:
      case OP.Reserved01:
      case OP.Reserved02:
      case OP.Reserved03:
        break;

      // ---- Push ----
      case OP.Push: {
        let di = 0;
        while (di < data.length) {
          const type = data[di++];
          switch (type) {
            case PUSH_TYPE.STRING: {
              const start = di;
              while (di < data.length && data[di] !== 0) di++;
              const s = decodeAvm1String(data.slice(start, di));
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
        this._snapshotPendingValues(true);
        this.constantPool = this._decodePool(data);
        this.lines.push(`_constantPool = ${JSON.stringify(this.constantPool)};`);
        break;
      }

      // ---- Arithmetic ----
      case OP.Add:        this._binop('+', true); break;
      case OP.Add2:       this._binop('+', false, '_avm1Add2'); break;
      case OP.Subtract:   this._binop('-', true); break;
      case OP.Multiply:   this._binop('*', true); break;
      case OP.Divide:     this._binop('/', true); break;
      case OP.Modulo:     this._binop('%', true); break;
      case OP.Increment:  { const v = this._pop(); this.stack.push(`(${this._numberExpression(v)} + 1)`); break; }
      case OP.Decrement:  { const v = this._pop(); this.stack.push(`(${this._numberExpression(v)} - 1)`); break; }
      case OP.ToInteger: {
        const value = this._pop();
        const number = this.useRuntimeNumbers ? `_avm1ObjectToNumber(${value})` : value;
        this.stack.push(`((${number}) | 0)`);
        break;
      }
      case OP.StoreRegister: {
        const reg = data[0];
        // The top stays on the stack, and older operands may refer to the
        // register being written. Preserve their values before assignment.
        this._snapshotPendingValues();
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
        this.lines.push(`_avm1Extend(${subCtor}, ${superCtor});`);
        break;
      }
      case OP.CallFrame:
        this.lines.push(`_avm1CallFrame(${this._targetScope()}, ${this._pop()});`);
        break;
      case OP.StringAdd:  this._binop('+'); break;

      // ---- Comparison ----
      case OP.Equals:         this._binop('==', false, '_avm1LegacyCompare'); break;
      case OP.Equals2:        this._binop('==', false, '_avm1Equals2'); break;
      case OP.LessThan:       this._binop('<', false, '_avm1LegacyCompare', true); break;
      case OP.LessThan2:      this._binop('<', false, '_avm1Less2'); break;
      case OP.Greater:        this._binop('>', false, '_avm1Less2', true); break;
      case OP.StrictEquals:   this._binop('==='); break;
      case OP.StringEquals:   this._binop('==='); break;
      case OP.StringLessThan: this._binop('<'); break;
      case OP.StringGreater:  this._binop('>'); break;

      // ---- Logic ----
      case OP.And:
      case OP.Or: {
        const right = this._pop();
        const left = this._pop();
        if (this.useRuntimeNumbers) {
          this.stack.push(`_avm1Logical(${left}, ${right}, '${op === OP.And ? 'and' : 'or'}')`);
        } else {
          const operator = op === OP.And ? '&' : '|';
          this.stack.push(`Boolean(Boolean(${left}) ${operator} Boolean(${right}))`);
        }
        break;
      }
      case OP.Not: {
        const v = this._pop();
        this.stack.push(this.useRuntimeNumbers ? `_avm1Logical(${v}, undefined, 'not')` : `(!${v})`);
        break;
      }
      case OP.BitAnd:    this._bitwise('&'); break;
      case OP.BitOr:     this._bitwise('|'); break;
      case OP.BitXor:    this._bitwise('^'); break;
      case OP.BitLShift: this._bitwise('<<'); break;
      case OP.BitRShift: this._bitwise('>>'); break;
      case OP.BitURShift:this._bitwise('>>>'); break;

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
        // Earlier stack operands have already been read in AVM1. Preserve them
        // before this write, including the old value of a postfix increment.
        this._snapshotPendingValues();
        this.lines.push(this._emitSetVar(name, val));
        break;
      }
      case OP.DefineLocal:
      case OP.DefineLocal2: {
        const val = op === OP.DefineLocal ? this._pop() : 'undefined';
        const name = this._canonicalNameOperand(this._pop());
        if (this._timelineDeclarations) {
          const scopes = this._hasWith ? '_avm1With' : 'null';
          this.lines.push(`_avm1DefineTimelineVariable(${scopes}, _avm1Locals, ${this._targetScope()}, ${name}, ${val}, ${op === OP.DefineLocal2});`);
          break;
        }
        const lit = this._resolveStringLiteral(name);
        if (lit) {
          this.locals.add(lit);
          const local = this._localIdent(lit);
          const binding = `function () { return ${local}; }, function (_v) { ${local} = _v; }`;
          if (this._hasWith) {
            this.lines.push(`var ${local};`);
            this.lines.push(`_avm1DefineWithLocal(_avm1With, _avm1Locals, ${name}, ${val}, ${op === OP.DefineLocal2}, ${binding});`);
          } else {
            this.lines.push(op === OP.DefineLocal ? `var ${local} = ${val};` : `var ${local};`);
            this.lines.push(`_avm1DefineLocal(_avm1Locals, ${JSON.stringify(lit)}, ${binding});`);
          }
        } else if (this._hasWith) {
          this.lines.push(`_avm1DefineWithLocal(_avm1With, _avm1Locals, ${name}, ${val}, ${op === OP.DefineLocal2});`);
        } else {
          this.lines.push(`_avm1DefineLocalValue(_avm1Locals, ${name}, ${val});`);
        }
        break;
      }
      case OP.Delete: {
        const name = this._canonicalNameOperand(this._pop());
        const obj = this._pop();
        this._snapshotPendingValues();
        const result = this._tmp();
        this.lines.push(`var ${result} = _avm1DeleteMember(${obj}, ${name});`);
        this.stack.push(result);
        break;
      }
      case OP.Delete2: {
        const name = this._canonicalNameOperand(this._pop());
        this._snapshotPendingValues();
        const result = this._tmp();
        const scopes = this._hasWith ? '_avm1With' : '[]';
        this.lines.push(`var ${result} = _avm1DeleteWithVariable(${scopes}, _avm1Locals, ${name}, ${this._targetScope()}, this);`);
        this.stack.push(result);
        break;
      }

      // ---- Members ----
      case OP.GetMember: {
        const prop = this._canonicalNameOperand(this._pop());
        const obj  = this._pop();
        const propLit = this._resolveStringLiteral(prop);
        const jsProp = propLit != null && !isAvm1DisplayMemberName(propLit) ? propLit : null;
        const objExpr = obj === '_root' ? 'root' : obj === '_global' ? 'globals' : obj;
        // Only the current receiver and the movie root are guaranteed to exist.
        if (jsProp && isSafeIdent(jsProp) && isKnownClipExpr(objExpr)) {
          this.stack.push(`${objExpr}.${jsProp}`);
        } else {
          const propExpr = jsProp != null ? JSON.stringify(jsProp) : prop;
          this.stack.push(`_member(${objExpr}, ${propExpr})`);
        }
        break;
      }
      case OP.SetMember: {
        const val  = this._pop();
        const prop = this._canonicalNameOperand(this._pop());
        const obj  = this._pop();
        // Earlier member reads have executed before this assignment in AVM1.
        this._snapshotPendingValues();
        const propLit = this._resolveStringLiteral(prop);
        const jsProp = propLit != null && !isAvm1DisplayMemberName(propLit) ? propLit : null;
        const objExpr = obj === '_root' ? 'root' : obj === '_global' ? 'globals' : obj;
        if (isKnownClipExpr(objExpr) && jsProp) {
          noteUsage(this.profile, 'assign', jsProp);
          if (jsProp.startsWith('on') || typeof val === 'string' && val.includes('function')) {
            noteUsage(this.profile, 'method', jsProp);
          }
        }
        const propExpr = jsProp != null ? JSON.stringify(jsProp) : prop;
        // A named child or register may be absent on the current frame.
        if (jsProp && isSafeIdent(jsProp) && isKnownClipExpr(objExpr)) {
          this.lines.push(`${objExpr}.${jsProp} = ${val};`);
        } else {
          const scope = this._usesSetTarget ? ', _avm1Target' : '';
          this.lines.push(`_setMember(${objExpr}, ${propExpr}, ${val}${scope});`);
        }
        break;
      }

      // ---- Properties (numeric index) ----
      // An empty path refers to the active timeline of the action.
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
        this._snapshotPendingValues();
        this.lines.push(`_setProperty.call(${this._indexedPropertyTarget()}, ${target}, ${idx}, ${val});`);
        break;
      }

      // ---- Object creation ----
      case OP.NewObject: {
        this._snapshotPendingValues();
        const className = this._canonicalNameOperand(this._pop());
        const args = this._variableActionArgs();
        const resolved = this._resolveStringLiteral(className);
        const name = this._isNumberBuiltin(resolved) ? '"Number"' : className;
        const tmp = this._tmp();
        const scopes = this._hasWith ? '_avm1With' : '[]';
        this.lines.push(`var ${tmp} = _avm1NewObject(${name}, ${args}, ${scopes}, _avm1Locals, ${this._targetScope()}, this);`);
        this.stack.push(tmp);
        break;
      }
      case OP.NewMethod: {
        this._snapshotPendingValues();
        const methodName = this._canonicalNameOperand(this._pop());
        const obj = this._pop();
        const args = this._variableActionArgs();
        const tmp = this._tmp();
        this.lines.push(`var ${tmp} = _avm1NewMethod(${obj}, ${methodName}, ${args});`);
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
      case OP.TargetPath: {
        this.stack.push(`_avm1TargetPath(${this._pop()})`);
        break;
      }
      case OP.InstanceOf: {
        const constr = this._pop();
        const obj    = this._pop();
        this.stack.push(`_avm1InstanceOf(${obj}, ${constr})`);
        break;
      }
      case OP.ToNumber: {
        const v = this._pop();
        this.stack.push(this._numberExpression(v));
        break;
      }
      case OP.ToString: {
        const v = this._pop();
        this.stack.push(`String(${v})`);
        break;
      }

      // ---- Function calls ----
      case OP.CallFunction: {
        const fnName = this._canonicalNameOperand(this._pop());
        const args = this._variableActionArgs();
        const tmp = this._tmp();
        const lit = this._resolveStringLiteral(fnName);
        // Resolve missing methods through the AVM1 runtime.
        let call;
        if (this._hasWith) {
          call = `_avm1CallWithFunction(_avm1With, _avm1Locals, ${fnName}, ${args}, ${this._targetScope()}, this)`;
        } else if (this._isNumberBuiltin(lit)) {
          call = `globals.Number(...${args})`;
        } else if (lit && AVM1_GLOBALS.has(lit)) {
          call = `${lit}(...${args})`;
        } else {
          call = `_callFunction.call(${this._targetScope()}, ${fnName}, ${args})`;
        }
        this.lines.push(`var ${tmp} = ${call};`);
        this.stack.push(tmp);
        break;
      }
      case OP.CallMethod: {
        const methodName = this._canonicalNameOperand(this._pop());
        const obj = this._pop();
        const args = this._variableActionArgs();
        const tmp = this._tmp();
        const call = methodName === '""' || methodName === "''" || methodName === 'undefined'
          ? `_callMethod(${obj}, null, ${args})`
          : `_callMethod(${obj}, ${methodName}, ${args})`;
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
        const cond = this._booleanExpression(this._pop());
        this.lines.push(`if (${cond}) { /* branch → _L${target} */ }`);
        break;
      }

      // ---- Timeline control ----
      case OP.Play:
        this.lines.push(`${this._timelineTarget()}play();`);
        break;
      case OP.Stop:
        this.lines.push(`${this._timelineTarget()}stop();`);
        break;
      case OP.NextFrame:
        this.lines.push(`${this._timelineTarget()}nextFrame();`);
        break;
      case OP.PrevFrame:
        this.lines.push(`${this._timelineTarget()}prevFrame();`);
        break;
      case OP.StopSounds:
        this.lines.push(`(globals.__soundPlayer || { stopAll() {} }).stopAll();`);
        break;
      case OP.GotoFrame: {
        // SWF ActionGotoFrame is 0-based; ActionScript frame numbers are 1-based.
        const frame = (data[0] | (data[1] << 8)) + 1;
        const method = seekPlayback ? 'gotoAndPlay' : 'gotoAndStop';
        this.lines.push(`${this._timelineTarget()}${method}(${frame});`);
        break;
      }
      case OP.GotoFrame2: {
        const flags = data[0];
        const frame = this._pop();
        const play = flags & 1;
        const hasSceneBias = !!(flags & 2);
        const sceneBias = hasSceneBias ? ((data[1] || 0) | ((data[2] || 0) << 8)) : null;
        const args = hasSceneBias ? `${frame}, null, ${sceneBias}` : `${frame}`;
        const target = this._usesSetTarget && !this._catchPlayback ? `${this._targetScope()}.` : this._timelineTarget();
        this.lines.push(`${target}${play ? 'gotoAndPlay' : 'gotoAndStop'}(${args});`);
        break;
      }
      case OP.GotoLabel: {
        let label = '';
        for (let j = 0; j < data.length && data[j] !== 0; j++) label += String.fromCharCode(data[j]);
        const method = seekPlayback ? 'gotoAndPlay' : 'gotoAndStop';
        this.lines.push(`${this._timelineTarget()}${method}(${JSON.stringify(label)});`);
        break;
      }

      // ---- URL ----
      case OP.GetURL: {
        const parts = [];
        let start = 0;
        for (let i = 0; i < 2; i++) {
          const end = data.indexOf(0, start);
          parts.push(JSON.stringify(decodeAvm1String(data.subarray(start, end < 0 ? data.length : end))));
          start = end < 0 ? data.length : end + 1;
        }
        this.lines.push(`_avm1GetURL(${this._targetScope()}, ${parts.join(', ')}, 0, _avm1Locals);`);
        break;
      }
      case OP.GetURL2: {
        const targetStr = this._pop();
        const urlStr = this._pop();
        this.lines.push(`_avm1GetURL(${this._targetScope()}, ${urlStr}, ${targetStr}, ${data[0] || 0}, _avm1Locals);`);
        break;
      }

      // ---- Throw / Try / With ----
      case OP.Throw: {
        const val = this._pop();
        this.lines.push(`throw new Avm1ThrownValue(${val});`);
        break;
      }
      case OP.Try: {
        const parsed = parseTryAction(data, bodyBytes);
        if (!parsed) {
          this.diag?.warn?.('Malformed AVM1 ActionTry payload');
          this.lines.push(`/* malformed AVM1 ActionTry payload */`);
          break;
        }
        const sectionId = this._tmpCount++;
        const transpileBlock = (bytes, arm) => {
          const nested = new Avm1Context(bytes, this.diag, arm === 'try' ? this.constantPool : null, true, this.sharedAvm1Runtime, this.nameSpellings);
          nested.useRuntimeNumbers = this.useRuntimeNumbers;
          nested._inlineTry = true;
          nested._catchPlayback = arm === 'catch' || this._catchPlayback;
          nested._inheritedTargetBase = this._formalNames || this._inheritedTargetBase;
          nested._inheritsWith = this._hasWith;
          nested._scopeLookup = this._scopeLookup;
          nested._clipActionScope = this._clipActionScope;
          nested._timelineDeclarations = this._timelineDeclarations;
          nested.registerAliases = this.registerAliases;
          nested._sectionExit = `${this._sectionExit || '_avm1End'}_${sectionId}_${arm}`;
          const source = nested.transpile();
          this._needsRegisters ||= nested._needsRegisters;
          return source;
        };
        const tryJs = transpileBlock(parsed.tryBody, 'try');
        const catchJs = parsed.hasCatch ? transpileBlock(parsed.catchBody, 'catch') : '';
        const finallyJs = parsed.hasFinally ? transpileBlock(parsed.finallyBody, 'finally') : '';
        const errorName = `_avm1Caught${sectionId}`;
        const depth = `_avm1TryDepth${sectionId}`;
        let catchHeader = '';
        if (parsed.hasCatch) {
          this.lines.push(`const ${depth} = _avm1Stack.length;`);
          catchHeader = `_avm1Stack.length = Math.min(${depth}, _avm1Stack.length);\n`;
          if (parsed.catchRegister != null) {
            catchHeader += `${this._reg(parsed.catchRegister)} = ${errorName};\n`;
          } else if (parsed.catchName) {
            const name = JSON.stringify(parsed.catchName);
            catchHeader += this._hasWith
              ? `_avm1SetWithVariable(_avm1With, _avm1Locals, ${name}, ${errorName}, ${this._targetScope()}, this);\n`
              : `_avm1SetVariable(_avm1Locals, ${name}, ${errorName}, ${this._targetScope()}, this);\n`;
          }
        }
        // Catch enters a child activation. Keep the try's latest bindings
        // visible there without replacing the state used by finally.
        const catchPool = `_avm1CatchPool${sectionId}`, catchTarget = `_avm1CatchTarget${sectionId}`;
        const catchCode = `if (!(${errorName} instanceof Avm1ThrownValue)) throw ${errorName};\n` +
          `${errorName} = ${errorName}.value;\nconst ${catchPool} = _constantPool, ${catchTarget} = _avm1Target;\n{\n` +
          `  let _constantPool = ${catchPool}, _avm1Target = ${catchTarget}, _avm1PlaybackTarget = ${this._targetBase()};\n${indent(catchHeader + catchJs)}\n}`;
        this.lines.push(`${parsed.hasCatch || parsed.hasFinally ? 'try ' : ''}{\n${indent(tryJs)}\n}` +
          (parsed.hasCatch ? ` catch (${errorName}) {\n${indent(catchCode)}\n}` : '') +
          (parsed.hasFinally ? ` finally {\n${indent(finallyJs)}\n}` : ''));
        this.constantPool = null;
        break;
      }
      // ---- Enumerate ----
      // Keys go on runtime `_stack` (null-terminated). Compile stack holds
      // `__ENUM_TOP__` so StoreRegister peeks and Equals/Pop pops once per key.
      case OP.Enumerate:
      case OP.Enumerate2: {
        const operand = this._pop();
        const obj = op === OP.Enumerate2 ? operand
          : this._hasWith ? this._emitGetVar(operand)
            : `_scope.call(${this._targetScope()}, ${operand})`;
        const stackName = this._dynamicStack ? '_avm1Stack' : '_stack';
        this.lines.push(`${stackName} = _avm1Enumerate(${obj}, ${stackName});`);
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
        this.stack.push(this._utilityCall(_avm1RandomNumber, [this._numberExpression(max)]));
        break;
      }
      case OP.GetTime:
        this.stack.push(`Date.now()`);
        break;
      case OP.Chr: {
        const code = this._pop();
        this.stack.push(`String.fromCharCode(${code})`);
        break;
      }
      case OP.MBAsciiToChar: {
        const code = this._pop();
        this.stack.push(this._utilityCall(_avm1CodeToChar, [code]));
        break;
      }
      case OP.Ord: {
        const s = this._pop();
        this.stack.push(`(${s}).charCodeAt(0)`);
        break;
      }
      case OP.MBCharToAscii: {
        const s = this._pop();
        this.stack.push(this._utilityCall(_avm1CharToCode, [s]));
        break;
      }
      case OP.StringLength: {
        const s = this._pop();
        this.stack.push(`String(${s}).length`);
        break;
      }
      case OP.MBStringLength: {
        const s = this._pop();
        this.stack.push(`(typeof SWF_VERSION === 'number' && SWF_VERSION >= 6 ? String(${s}).length : Array.from(String(${s})).length)`);
        break;
      }
      case OP.StringExtract:
      case OP.MBStringExtract: {
        const len   = this._pop();
        const start = this._pop();
        const str   = this._pop();
        // SWF 6 switched multibyte strings to UTF-16 code units.
        const codePoints = op === OP.MBStringExtract
          ? "(typeof SWF_VERSION !== 'number' || SWF_VERSION < 6)" : 'false';
        this.stack.push(this._utilityCall(_avm1Substring, [
          `String(${str})`, start, len, codePoints,
        ]));
        break;
      }
      case OP.SetTarget2:
      case OP.SetTarget: {
        const terminator = data?.indexOf(0) ?? -1;
        const operand = op === OP.SetTarget2 ? this._pop()
          : JSON.stringify(decodeAvm1String(terminator < 0 ? data : data.subarray(0, terminator)));
        if (!this._dynamicStack) {
          // Stack expressions already evaluated in AVM1 must retain their old receiver.
          this.stack = this.stack.map(value => {
            if (!value.includes('_avm1Target') && !value.includes('_avm1With')) return value;
            const temp = this._tmp();
            this.lines.push(`var ${temp} = ${value};`);
            return temp;
          });
        }
        const playback = this._catchPlayback ? '_avm1PlaybackTarget = ' : '';
        this.lines.push(`${playback}_avm1Target = _avm1ResolveTarget(${this._targetBase()}, ${operand});`);
        break;
      }
      case OP.CloneSprite: {
        const depth  = this._pop();
        const target = this._pop();
        const src    = this._pop();
        this.lines.push(`_avm1CloneSprite(${this._targetScope()}, ${src}, ${target}, ${depth});`);
        break;
      }
      case OP.RemoveSprite: {
        const target = this._pop();
        this.lines.push(`_avm1RemoveSprite(${this._targetScope()}, ${target});`);
        break;
      }
      case OP.StartDrag: {
        const target = this._pop();
        const lockCenter = this._pop();
        const constrained = this._pop();
        if (this._dynamicStack) {
          // The bounds may be present at runtime even when the branch that
          // pushed the constraint flag was unknown at compile time.
          this.stack.values.length = 0;
          this.lines.push(`_avm1StartDrag(${this._targetScope()}, ${target}, ${lockCenter}, ${constrained}, _avm1Stack);`);
        } else if (/^(?:true|false|-?\d+(?:\.\d+)?)$/.test(constrained)) {
          const bounds = (constrained === 'true' || (Number(constrained) | 0))
            ? this._popN(4).reverse() : [];
          this.lines.push(`_avm1StartDrag(${this._targetScope()}, ${target}, ${lockCenter}, ${constrained}, [${bounds.join(', ')}]);`);
        } else {
          this._stackDepthConflict = true;
        }
        break;
      }
      case OP.StopDrag:
        this.lines.push('_avm1StopDrag();');
        break;
      case OP.ToggleQuality:
        this.lines.push('_avm1ToggleQuality();');
        break;
      case OP.Cast: {
        const obj  = this._pop();
        const type = this._pop();
        this.stack.push(`_avm1Cast(${type}, ${obj})`);
        break;
      }
      case OP.Implements: {
        const ctor = this._pop();
        const interfaces = this._variableActionArgs();
        this.lines.push(`_avm1Implements(${ctor}, ${interfaces});`);
        break;
      }
      case OP.FSCommand2: {
        const args = this._variableActionArgs();
        const result = this._tmp();
        const scopes = this._hasWith ? '_avm1With' : 'null';
        this.lines.push(`var ${result} = _avm1FSCommand2(${args}, _avm1Locals, ${this._targetScope()}, ${scopes}, this);`);
        this.stack.push(result);
        break;
      }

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
    name = this._canonicalName(name);

    const paramCount = data[di] | (data[di + 1] << 8);
    di += 2;

    const params = [];
    const paramNames = [];
    const seenParams = new Set();
    for (let p = 0; p < paramCount; p++) {
      let pname = '';
      while (di < data.length && data[di] !== 0) pname += String.fromCharCode(data[di++]);
      di++;
      pname = this._canonicalName(pname);
      let safe = _safeIdent(pname) || `_p${p}`;
      if (seenParams.has(safe)) safe = `${safe}_${p}`;
      seenParams.add(safe);
      params.push(safe);
      paramNames.push(pname);
    }

    // codeSize is last field; body lives in bodyBytes (after header in stream)
    if (name) this.functionNames.add(name);
    const bodyBytecode = bodyBytes || new Uint8Array(0);
    const bodyCtx = new Avm1Context(bodyBytecode, this.diag, this.constantPool, true, this.sharedAvm1Runtime, this.nameSpellings);
    bodyCtx.useRuntimeNumbers = this.useRuntimeNumbers;
    bodyCtx._scopeLookup = true;
    bodyCtx._spriteFrameScope = this._spriteFrameScope;
    bodyCtx._formalNames = paramNames;
    bodyCtx._capturesWith = bodyCtx._inheritsWith = this._hasWith;
    bodyCtx.locals = new Set(this.locals);
    for (const name of this.locals) bodyCtx.scopeLocalBindings.set(name, this.scopeLocalBindings.get(name) ?? this._localIdent(name));
    bodyCtx.functionNames = new Set(this.functionNames);
    for (let i = 0; i < paramNames.length; i++) {
      bodyCtx.locals.add(paramNames[i]);
      bodyCtx.scopeLocalBindings.set(paramNames[i], params[i]);
    }
    const body = bodyCtx.transpile();

    const safeName = _safeIdent(name);
    const inner = name
      ? `function ${safeName}(${params.join(', ')}) {\n  var _constantPool = _capturedConstantPool.slice();\n${indent(body)}\n}`
      : `function (${params.join(', ')}) {\n  var _constantPool = _capturedConstantPool.slice();\n${indent(body)}\n}`;
    const fnExpr = this._captureFunction(inner, bodyCtx._needsTargetBase);

    if (name) {
      // AVM1 named functions are timeline/scope vars — expose on the clip
      this.lines.push(`var ${safeName} = ${fnExpr};`);
      if (this._hasWith) {
        this.lines.push(this._emitSetVar(JSON.stringify(name), safeName));
      } else if (isAvm1DisplayMemberName(name)) {
        this.lines.push(`_setMember(this, ${JSON.stringify(name)}, ${safeName});`);
      } else {
        this.lines.push(`this.${safeName} = ${safeName};`);
      }
      if (!this._hasWith && name !== safeName) {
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
    name = this._canonicalName(name);

    const paramCount = data[di] | (data[di + 1] << 8); di += 2;
    const registerCount = data[di++];
    const flags = data[di] | (data[di + 1] << 8); di += 2;

    const { aliases, preamble } = materializePreloadAliases(flags);
    const params = [];
    const paramNames = [];
    const seenParams = new Set();

    for (let p = 0; p < paramCount; p++) {
      const reg = data[di++];
      let pname = '';
      while (di < data.length && data[di] !== 0) pname += String.fromCharCode(data[di++]);
      di++;
      pname = this._canonicalName(pname);
      let safe = _safeIdent(pname) || `_p${p}`;
      if (seenParams.has(safe)) safe = `${safe}_${p}`;
      seenParams.add(safe);
      params.push(safe);
      paramNames.push(pname);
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

    if (name) this.functionNames.add(name);
    const bodyBytecode = bodyBytes || new Uint8Array(0);
    const bodyCtx = new Avm1Context(bodyBytecode, this.diag, this.constantPool, true, this.sharedAvm1Runtime, this.nameSpellings);
    bodyCtx.useRuntimeNumbers = this.useRuntimeNumbers;
    bodyCtx._scopeLookup = true;
    bodyCtx._spriteFrameScope = this._spriteFrameScope;
    bodyCtx._formalNames = paramNames;
    bodyCtx._capturesWith = bodyCtx._inheritsWith = this._hasWith;
    bodyCtx.locals = new Set(this.locals);
    for (const name of this.locals) bodyCtx.scopeLocalBindings.set(name, this.scopeLocalBindings.get(name) ?? this._localIdent(name));
    bodyCtx.functionNames = new Set(this.functionNames);
    for (let i = 0; i < paramNames.length; i++) {
      bodyCtx.locals.add(paramNames[i]);
      bodyCtx.scopeLocalBindings.set(paramNames[i], params[i]);
    }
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
    // PRELOAD_ARGUMENTS needs the function identity so .callee can point at it
    // (strict JS forbids arguments.callee; Flash Delegate relies on the property).
    const fnExpr = this._captureFunction(inner, bodyCtx._needsTargetBase,
      flags & (DF2.PRELOAD_SUPER | DF2.PRELOAD_ARGUMENTS));

    if (name) {
      this.lines.push(`var ${safeName} = ${fnExpr};`);
      if (this._hasWith) {
        this.lines.push(this._emitSetVar(JSON.stringify(name), safeName));
      } else if (isAvm1DisplayMemberName(name)) {
        this.lines.push(`_setMember(this, ${JSON.stringify(name)}, ${safeName});`);
      } else {
        this.lines.push(`this.${safeName} = ${safeName};`);
      }
      if (!this._hasWith && name !== safeName) {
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
    if (this._dynamicStack) {
      const folded = this._foldLiteralPush();
      if (folded !== null) return folded;
      const local = `_avm1Pop${this._dynamicPopCount++}`;
      this.lines.push(`var ${local} = _avm1Stack.pop();`);
      const known = this.stack.values.pop();
      return typeof known === 'string' && /^-?(?:\d+\.?\d*|\.\d+)$/.test(known) ? known : local;
    }
    const v = this.stack.length > 0 ? this.stack.pop() : 'undefined';
    return v === '__ENUM_TOP__' ? '_stack.pop()' : v;
  }

  /** @returns {string} */
  _peek() {
    if (this._dynamicStack) return '_avm1Stack[_avm1Stack.length - 1]';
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

  _variableActionArgs() {
    const count = this._pop();
    if (this._dynamicStack) {
      this.stack.values.length = 0;
      return `_avm1ActionArgs(_avm1Stack, ${count})`;
    }
    if (!/^\d+$/.test(count) || Number(count) > 0x7fffffff) {
      this._stackDepthConflict = true;
      return '[]';
    }
    return `[${this._popN(Math.min(Number(count), this.stack.length)).join(', ')}]`;
  }

  _bitwise(op) {
    if (this.useRuntimeNumbers) {
      const right = this._pop();
      const left = this._pop();
      this.stack.push(`_avm1Bitwise(${left}, ${right}, '${op}')`);
    } else {
      this._binop(op);
    }
  }

  _booleanExpression(value) {
    if (!this.useRuntimeNumbers || /^(?:true|false|null|undefined|-?[0-9]+(?:[.][0-9]+)?)$/.test(value)) return value;
    return `_avm1ToBoolean(${value})`;
  }

  _numberExpression(value) {
    if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return value;
    return `${this.useRuntimeNumbers ? '_avm1ToNumber' : 'Number'}(${value})`;
  }

  /** @param {string} op */
  _binop(op, numeric = false, runtimeOperator, runtimeFlag = false) {
    let right = this._pop();
    let left = this._pop();
    if (left === '__ENUM_TOP__') left = '_stack.pop()';
    if (right === '__ENUM_TOP__') right = '_stack.pop()';
    if (runtimeOperator && this.useRuntimeNumbers) {
      this.stack.push(`${runtimeOperator}(${left}, ${right}${runtimeFlag ? ', true' : ''})`);
      return;
    }
    if (numeric && (this.useRuntimeNumbers || op === '+')) {
      left = this._numberExpression(left);
      right = this._numberExpression(right);
    }
    this.stack.push(`(${left} ${op} ${right})`);
  }

  /**
   * Runtime-stack pushes that are still the last emitted statement. Consecutive pushes share
   * one `_avm1Stack.push(a, b, …)` call, and a pop that directly follows a literal push takes
   * the literal instead of emitting both operations. `line` is the exact text last emitted,
   * so any other statement, label, or block boundary in between disables both shortcuts.
   * @returns {{ lines: string[], index: number, line: string, args: string[] }|null}
   */
  _openPushRun() {
    const run = this._pushRun;
    if (!run || run.lines !== this.lines || run.index !== this.lines.length - 1 || this.lines[run.index] !== run.line) return null;
    return run;
  }

  _emitRuntimePush(value) {
    const run = this._openPushRun();
    if (run) {
      run.args.push(value);
      run.line = `_avm1Stack.push(${run.args.join(', ')});`;
      this.lines[run.index] = run.line;
      return;
    }
    const line = `_avm1Stack.push(${value});`;
    this.lines.push(line);
    this._pushRun = { lines: this.lines, index: this.lines.length - 1, line, args: [value] };
  }

  /** @returns {string|null} the literal popped without emitting code, or null */
  _foldLiteralPush() {
    const run = this._openPushRun();
    const known = this.stack.values[this.stack.values.length - 1];
    if (!run || run.args[run.args.length - 1] !== known || !isPushLiteral(known)) return null;
    this.stack.values.pop();
    run.args.pop();
    if (run.args.length) {
      run.line = `_avm1Stack.push(${run.args.join(', ')});`;
      this.lines[run.index] = run.line;
    } else {
      this.lines.pop();
      this._pushRun = null;
    }
    return known;
  }

  _createRuntimeStack() {
    const context = this;
    return {
      values: [],
      get length() { return this.values.length; },
      push(value) {
        if (value !== '__ENUM_TOP__') context._emitRuntimePush(value);
        this.values.push(value);
        return this.values.length;
      },
    };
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
  _targetScope() {
    return this._usesSetTarget ? '(_avm1Target || root)' : 'this';
  }

  _timelineTarget() {
    if (this._catchPlayback) return '_avm1PlaybackTarget?.';
    if (this._usesSetTarget) return '_avm1Target?.';
    if (!this._formalNames) return 'this.';
    // Timeline opcodes in a callback keep its defining target. Explicit
    // GetVariable("this") still refers to the object that invoked it.
    this._needsTargetBase = true;
    return '_avm1TargetBase?.';
  }

  _targetBase() {
    return this._formalNames || this._inheritedTargetBase ? '_avm1TargetBase' : 'this';
  }

  _indexedPropertyTarget() {
    if (this._usesSetTarget) return this._targetScope();
    // A method's receiver can be an ordinary object. Relative paths still
    // start from the timeline where its bytecode was defined.
    if (this._formalNames) this._needsTargetBase = true;
    return this._targetBase();
  }

  _utilityCall(helper, args) {
    const target = this.sharedAvm1Runtime ? helper.name : `(${helper})`;
    return `${target}(${args.join(', ')})`;
  }

  _emitGetVar(nameExpr) {
    nameExpr = this._canonicalNameOperand(nameExpr);
    const lit = this._resolveStringLiteral(nameExpr);
    if (lit === null) this._dynamicLocalLookup = true;
    const clipScope = this._clipActionScope ? ', true' : '';
    const pathKeyword = this.nameSpellings && lit ? lit.toLowerCase() : lit;
    if (pathKeyword === '_level0' || pathKeyword === '_root' || lit === 'root') return 'root';
    if (pathKeyword === '_global' || lit === 'globals') return 'globals';
    if (pathKeyword === 'this') return 'this';
    if (pathKeyword === '_parent' && this.nameSpellings) return `(${this._targetScope()}.parent || root)`;
    if (this._hasWith) {
      if (lit && isSafeIdent(lit) && !this.locals.has(lit)) noteUsage(this.profile, 'prop', flashPropToJs(lit));
      return `_avm1GetWithVariable(_avm1With, _avm1Locals, ${nameExpr}, ${this._targetScope()}, this${clipScope})`;
    }
    if (lit === '_parent' || lit === 'parent') return `(${this._targetScope()}.parent || root)`;
    // AS2 packages live on _global.
    if (lit && AVM1_PACKAGES.has(lit)) return `_pkg(${JSON.stringify(lit)})`;
    if (!this._usesSetTarget && !this._clipActionScope && lit && /[./:]/.test(lit)) return `_scope.call(this, ${nameExpr})`;
    if (this._isNumberBuiltin(lit)) return 'globals.Number';
    if (lit === 'Math' || this.nameSpellings && pathKeyword === 'math') return 'globals.Math';
    if (lit === 'Mouse' || this.nameSpellings && pathKeyword === 'mouse') return 'globals.Mouse';
    if (lit === 'Key') return 'globals.Key';
    if (lit === 'Stage' || this.nameSpellings && pathKeyword === 'stage') return 'globals.Stage';
    // Player classes live on `globals` — bare `MovieClip` throws under strict when
    // swflib did not define a global binding (DepthManager patches MovieClip.prototype).
    if (lit === 'Object' || lit === 'MovieClip' || lit === 'TextField' || lit === 'TextFormat' || lit === 'Sound' ||
        lit === 'Color' || lit === 'XML' || lit === 'XMLNode' || lit === 'LoadVars') {
      return `globals[${JSON.stringify(lit)}]`;
    }
    if (lit && AVM1_GLOBALS.has(lit)) return lit;
    if (lit && this.locals.has(lit)) return this._deletesLocals
      ? `_avm1GetVariable(_avm1Locals, ${nameExpr}, ${this._targetScope()}, this${clipScope})` : this._localIdent(lit);
    if (this._hasCaseVariantLocal(lit)) return `_avm1GetVariable(_avm1Locals, ${nameExpr}, ${this._targetScope()}, this${clipScope})`;
    if (this._usesSetTarget || this._clipActionScope || isAvm1DisplayMemberName(lit)) {
      if (lit && isSafeIdent(lit)) noteUsage(this.profile, 'prop', flashPropToJs(lit));
      const name = this._caseVariantFunctionName(lit);
      return `_avm1GetVariable(_avm1Locals, ${name ? JSON.stringify(name) : nameExpr}, ${this._targetScope()}, this${clipScope})`;
    }
    if (lit === '$version' || lit === 'getVersion' || lit === 'targetPath' ||
        lit === 'isNaN' || this.nameSpellings && pathKeyword === 'isnan') {
      return `_avm1GetVariable(_avm1Locals, ${nameExpr}, this)`;
    }
    const functionCaseMatch = lit && this._caseVariantFunctionName(lit);
    if (functionCaseMatch) return `this[${JSON.stringify(functionCaseMatch)}]`;
    if (lit && isSafeIdent(lit)) {
      const jsName = flashPropToJs(lit);
      noteUsage(this.profile, 'prop', jsName);
      if (this._scopeLookup) {
        // Functions and library initializers can read names from the movie globals.
        const spriteScope = this._spriteFrameScope && this._formalNames ? ', false, true' : '';
        return `_avm1GetVariable(_avm1Locals, ${JSON.stringify(lit)}, this, this${spriteScope})`;
      }
      return `this.${jsName}`;
    }
    return `_avm1GetVariable(_avm1Locals, ${nameExpr}, this)`;
  }

  /**
   * @param {string} nameExpr
   * @param {string} val
   * @returns {string}
   */
  _emitSetVar(nameExpr, val) {
    nameExpr = this._canonicalNameOperand(nameExpr);
    const lit = this._resolveStringLiteral(nameExpr);
    if (lit === null) this._dynamicLocalLookup = true;
    if (this._hasWith) {
      if (lit && isSafeIdent(lit) && !this.locals.has(lit)) noteUsage(this.profile, 'assign', flashPropToJs(lit));
      return `_avm1SetWithVariable(_avm1With, _avm1Locals, ${nameExpr}, ${val}, ${this._targetScope()}, this);`;
    }
    if (lit && this.locals.has(lit)) return this._deletesLocals
      ? `_avm1SetVariable(_avm1Locals, ${nameExpr}, ${val}, ${this._targetScope()}, this);` : `${this._localIdent(lit)} = ${val};`;
    if (this._hasCaseVariantLocal(lit)) return `_avm1SetVariable(_avm1Locals, ${nameExpr}, ${val}, ${this._targetScope()}, this);`;
    if (lit && AVM1_PACKAGES.has(lit)) return `_pkg(${JSON.stringify(lit)}); globals[${JSON.stringify(lit)}] = ${val};`;
    if (this._usesSetTarget || isAvm1DisplayMemberName(lit)) {
      if (lit && isSafeIdent(lit)) noteUsage(this.profile, 'assign', flashPropToJs(lit));
      const receiverOnly = !this._usesSetTarget && this._formalNames ? ', true' : '';
      return `_avm1SetVariable(_avm1Locals, ${nameExpr}, ${val}, ${this._targetScope()}, this${receiverOnly});`;
    }
    if (lit && /[./:]/.test(lit)) return `_setScope.call(this, ${nameExpr}, ${val});`;
    if (lit && isSafeIdent(lit)) {
      const jsName = flashPropToJs(lit);
      noteUsage(this.profile, 'assign', jsName);
      if (jsName.startsWith('on')) noteUsage(this.profile, 'method', jsName);
      if (this._formalNames) {
        // A name absent during compilation can be declared before this closure runs.
        return `_avm1SetVariable(_avm1Locals, ${nameExpr}, ${val}, this, this, true);`;
      }
      return `this.${jsName} = ${val};`;
    }
    return `_avm1SetVariable(_avm1Locals, ${nameExpr}, ${val}, this);`;
  }

  _captureFunction(inner, needsTargetBase, captureIdentity) {
    const withParameter = this._hasWith ? ', _capturedWith' : '';
    const withArgument = this._hasWith ? ', _avm1CaptureWith(_avm1With)' : '';
    const targetParameter = needsTargetBase ? ', _capturedTargetBase' : '';
    const inherited = this._formalNames || this._inheritedTargetBase;
    if (needsTargetBase && this._formalNames) this._needsTargetBase = true;
    const targetArgument = needsTargetBase ? inherited ? ', _avm1TargetBase' : ', this' : '';
    const factoryBody = captureIdentity ? `var _avm1Function = ${inner}; return _avm1Function;` : `return ${inner};`;
    return `_avm1MarkBytecodeFunction((function (_capturedConstantPool, _capturedLocals${withParameter}${targetParameter}) { ${factoryBody} })(_constantPool, _avm1Locals${withArgument}${targetArgument}))`;
  }

  _localIdent(name) {
    if (this.localIdentifiers.has(name)) return this.localIdentifiers.get(name);
    const base = _safeIdent(name) || '_avm1Local';
    let ident = base, suffix = 1;
    while (this.localIdentifierNames.has(ident)) ident = `${base}_${suffix++}`;
    this.localIdentifiers.set(name, ident);
    this.localIdentifierNames.add(ident);
    return ident;
  }

  _isNumberBuiltin(name) {
    return this.useRuntimeNumbers && (name === 'Number' || this.nameSpellings && name?.toLowerCase() === 'number');
  }

  _canonicalNameOperand(operand) {
    if (!this.nameSpellings) return operand;
    const name = this._resolveStringLiteral(operand);
    const first = this._canonicalName(name);
    return first !== name ? JSON.stringify(first) : operand;
  }

  _canonicalName(name) {
    if (!this.nameSpellings || !name || !isSafeIdent(name)) return name;
    const folded = name.toLowerCase();
    if (!this.nameSpellings.has(folded)) this.nameSpellings.set(folded, name);
    return this.nameSpellings.get(folded);
  }

  _hasCaseVariantLocal(name) {
    if (!name) return false;
    const folded = name.toLowerCase();
    for (const local of this.locals) {
      if (local.toLowerCase() === folded) return true;
    }
    return false;
  }

  _resolveStringLiteral(expr) {
    const literal = parseStringLiteral(expr);
    if (literal != null) return literal;
    const match = /^_constantPool\[(\d+)\]$/.exec(String(expr).trim());
    return match ? (this.constantPool?.[Number(match[1])] ?? null) : null;
  }

  _decodePool(data) {
    const pool = [];
    const count = data[0] | (data[1] << 8);
    let pos = 2;
    for (let index = 0; index < count; index++) {
      let value = '';
      while (pos < data.length && data[pos] !== 0) value += String.fromCharCode(data[pos++]);
      pos++;
      pool.push(value);
    }
    return pool;
  }

  /**
   * Keep the historical unambiguous function lookup for unversioned bytecode.
   * Movie compilation uses the SWF version and the shared spelling map instead.
   * @param {string} name
   * @returns {string|null}
   */
  _caseVariantFunctionName(name) {
    if (this.nameSpellings !== undefined || !name || this.functionNames.has(name)) return null;
    const folded = name.toLowerCase();
    let match = null;
    for (const candidate of this.functionNames) {
      if (candidate.toLowerCase() !== folded) continue;
      if (match !== null) return null;
      match = candidate;
    }
    return match;
  }

  /**
   * @param {string} target
   * @param {string} idx
   * @returns {string}
   */
  _emitGetProperty(target, idx) {
    const scope = this._indexedPropertyTarget();
    if (this._usesSetTarget) return `_getProperty.call(${scope}, ${target}, ${idx})`;
    const t = (target === '""' || target === "''") ? scope : target === '_root' ? 'root' : target;
    const prop = /^\d+$/.test(String(idx).trim()) ? PROP_INDEX[Number(idx)] : null;
    if (prop && Number(idx) !== 13 && Number(idx) < 19 && (t === 'this' || t === 'root' || /^_r\d+$/.test(t))) {
      return `${t}.${prop}`;
    }
    return `_getProperty.call(${scope}, ${target}, ${idx})`;
  }

  /**
   * @param {number} idx
   * @returns {string}
   */
  _const(idx) {
    return `_constantPool[${idx}]`;
  }
}

// ---- Utilities ----

const JS_RESERVED = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super',
  'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while',
  'with', 'yield', 'let', 'static', 'implements', 'interface', 'package', 'private',
  'protected', 'public', 'await', 'eval', 'arguments',
]);

/** Well-known AS2 / JS globals available as runtime bindings. */
const AVM1_GLOBALS = new Set([
  'String', 'Array', 'Object', 'Number', 'Boolean', 'Date', 'int', 'uint',
  'Key', 'System', 'SharedObject', 'TextField', 'MovieClip',
  'Sound', 'XML', 'LoadVars', 'Color', 'AsBroadcaster', 'Selection', 'TextFormat',
  'ASSetPropFlags', 'ASnative', 'ASconstructor',
]);

/** Top-level AS2 packages resolve via _global. */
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
  6: 'alpha', 7: 'visible', 8: 'width', 9: 'height', 10: 'rotation', 11: '_target',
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

/** Receivers available for every ActionScript frame script. */
function isKnownClipExpr(expr) {
  return expr === 'this' || expr === 'root';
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

/** Decode the conditional catch binding and code blocks in an ActionTry record. */
function tryBodySize(data) {
  return (data[1] | (data[2] << 8)) + (data[3] | (data[4] << 8)) + (data[5] | (data[6] << 8));
}

function parseTryAction(data, body) {
  if (!data || data.length < 7 || !body) return null;
  const flags = data[0];
  const trySize = data[1] | (data[2] << 8);
  const catchSize = data[3] | (data[4] << 8);
  const finallySize = data[5] | (data[6] << 8);
  let offset = 7;
  let catchName = '';
  let catchRegister = null;
  if (flags & 4) {
    if (offset >= data.length) return null;
    catchRegister = data[offset++];
  } else {
    while (offset < data.length && data[offset] !== 0) {
      catchName += String.fromCharCode(data[offset++]);
    }
    if (offset >= data.length) return null;
    offset++;
  }
  const tryEnd = trySize;
  const catchEnd = tryEnd + catchSize;
  const finallyEnd = catchEnd + finallySize;
  if (offset !== data.length || finallyEnd !== body.length) return null;
  return {
    hasCatch: Boolean(flags & 1),
    hasFinally: Boolean(flags & 2),
    catchName,
    catchRegister,
    tryBody: body.subarray(0, tryEnd),
    catchBody: body.subarray(tryEnd, catchEnd),
    finallyBody: body.subarray(catchEnd, finallyEnd),
  };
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
