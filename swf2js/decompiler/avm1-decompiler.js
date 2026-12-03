/**
 * @fileoverview AVM1 bytecode → ActionScript source (studiospec/actionscript.md §4).
 *
 * The output must compile back (swf2js/compiler) to equivalent bytecode, so readability never
 * wins over exactness: values kept in registers read back as `_rN` variables, conditions keep
 * their stack form, and control flow the structurer cannot express falls back to its labeled
 * dispatcher. Anything with no ActionScript form (AS2 class plumbing, Flash 4 frame waits, stack
 * values that cross statements) throws a DecompileError, and Studio keeps such a script as bytecode.
 *
 * Expressions are rebuilt by symbolic execution of each basic block. `&&`, `||` and `?:`, whose
 * value crosses a branch, are folded back into expressions before blocks are formed.
 */
import { HAS_LENGTH, OP } from '../transpiler/avm1/avm1-opcodes.js';
import { DF2 } from '../transpiler/avm1/avm1-ir.js';
import { structureCfg } from '../transpiler/cfg-structurer.js';
import { CLIP_PROPERTIES } from '../compiler/avm1-codegen.js';

export class DecompileError extends Error {
  constructor(message, offset) {
    super(offset === undefined ? message : `${message} (at byte ${offset})`);
    this.name = 'DecompileError';
    this.reason = message;
    this.offset = offset;
  }
}

// ---- Expressions: { text, prec } plus optional facts used by later folding ----

const PREC = { sequence: 1, assign: 3, conditional: 4, or: 5, and: 6, bitor: 7, bitxor: 8, bitand: 9, equality: 10,
  relational: 11, shift: 12, additive: 13, multiplicative: 14, unary: 15, postfix: 16, call: 18, member: 19, primary: 20 };

const BINARY = {
  [OP.Add2]: ['+', PREC.additive], [OP.Subtract]: ['-', PREC.additive], [OP.Multiply]: ['*', PREC.multiplicative],
  [OP.Divide]: ['/', PREC.multiplicative], [OP.Modulo]: ['%', PREC.multiplicative],
  [OP.LessThan2]: ['<', PREC.relational], [OP.Greater]: ['>', PREC.relational], [OP.InstanceOf]: ['instanceof', PREC.relational],
  [OP.Equals2]: ['==', PREC.equality], [OP.StrictEquals]: ['===', PREC.equality],
  [OP.BitAnd]: ['&', PREC.bitand], [OP.BitOr]: ['|', PREC.bitor], [OP.BitXor]: ['^', PREC.bitxor],
  [OP.BitLShift]: ['<<', PREC.shift], [OP.BitRShift]: ['>>', PREC.shift], [OP.BitURShift]: ['>>>', PREC.shift],
};
const NEGATED = { '<': '>=', '>': '<=', '==': '!=', '===': '!==' };

const RESERVED = new Set(['break', 'case', 'catch', 'continue', 'default', 'delete', 'do', 'else', 'false', 'finally', 'for',
  'function', 'if', 'in', 'instanceof', 'new', 'null', 'return', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var',
  'void', 'while', 'with', 'class', 'interface', 'extends', 'implements', 'import', 'undefined', 'NaN', 'Infinity', 'newline']);
/** Names the compiler turns into actions when called; a CallFunction with such a name is written another way. */
const ACTION_NAMES = new Set(['trace', 'stop', 'play', 'nextFrame', 'prevFrame', 'stopAllSounds', 'toggleHighQuality', 'stopDrag',
  'removeMovieClip', 'call', 'random', 'getTimer', 'int', 'chr', 'ord', 'mbchr', 'mbord', 'length', 'mblength', 'substring',
  'mbsubstring', 'targetPath', 'eval', 'gotoAndPlay', 'gotoAndStop', 'getVersion', 'set', 'getURL', 'fscommand', 'loadMovie',
  'loadMovieNum', 'loadVariables', 'loadVariablesNum', 'unloadMovie', 'unloadMovieNum', 'duplicateMovieClip', 'startDrag',
  'setProperty', 'getProperty', 'tellTarget', 'on', 'onClipEvent']);

const isIdentifier = name => typeof name === 'string' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !RESERVED.has(name);
const quote = text => JSON.stringify(text).replace(/[\u2028\u2029]/g, char => `\\u${char.charCodeAt(0).toString(16)}`);

const expr = (text, prec = PREC.primary, extra) => ({ text, prec, ...extra });
const literal = value => {
  if (value === undefined) return expr('undefined', PREC.primary, { literal: true, value });
  if (value === null) return expr('null', PREC.primary, { literal: true, value });
  if (typeof value === 'string') return expr(quote(value), PREC.primary, { literal: true, value });
  if (typeof value === 'boolean') return expr(String(value), PREC.primary, { literal: true, value });
  if (Number.isNaN(value)) return expr('NaN', PREC.primary, { literal: true, value });
  if (value === Infinity) return expr('Infinity', PREC.primary, { literal: true, value });
  if (value === -Infinity) return expr('-Infinity', PREC.unary, { literal: true, value });
  if (Object.is(value, -0)) return expr('-0', PREC.unary, { literal: true, value });
  return expr(String(value), value < 0 ? PREC.unary : PREC.primary, { literal: true, value });
};
const wrap = (e, prec) => e.prec < prec ? `(${e.text})` : e.text;
const binary = (left, op, right, prec) => expr(`${wrap(left, prec)} ${op} ${wrap(right, prec + 1)}`, prec, { binary: { left, op, right } });
const memberText = (object, name) => {
  const base = object.literal && typeof object.value === 'number' ? `(${object.text})` : wrap(object, PREC.member);
  return name.literal && isIdentifier(name.value) ? `${base}.${name.value}` : `${base}[${name.text}]`;
};
const callArgs = args => args.map(arg => wrap(arg, PREC.assign)).join(', ');

// ---- Actions ----

function readString(bytes, start, swfVersion) {
  let end = start;
  while (end < bytes.length && bytes[end] !== 0) end++;
  const slice = bytes.subarray(start, end);
  const text = swfVersion >= 6 ? new TextDecoder().decode(slice) : String.fromCharCode(...slice);
  return { text, next: end + 1 };
}

function decodeActions(bytes, start, end) {
  const actions = [];
  let pc = start;
  while (pc < end) {
    const op = bytes[pc];
    if (op === 0) { actions.push({ offset: pc, op, data: new Uint8Array(0), size: 1 }); pc++; continue; }
    let data = new Uint8Array(0), size = 1;
    if (op >= 0x80) {
      const length = bytes[pc + 1] | (bytes[pc + 2] << 8);
      data = bytes.subarray(pc + 3, pc + 3 + length);
      size = 3 + length;
    }
    actions.push({ offset: pc, op, data, size });
    pc += size;
  }
  return actions;
}

const ui16 = (data, at) => data[at] | (data[at + 1] << 8);
const si16 = (data, at) => { const value = ui16(data, at); return value & 0x8000 ? value - 0x10000 : value; };

/**
 * Decompile AVM1 bytecode (one action list) to ActionScript.
 * Options: `swfVersion` (string encoding and naming rules; default 8).
 */
export function decompileAvm1(bytecode, { swfVersion = 8 } = {}) {
  const bytes = bytecode instanceof Uint8Array ? bytecode : new Uint8Array(bytecode);
  const state = { swfVersion, pool: [] };
  const lines = unit(bytes, 0, bytes.length, state, { registers: new Map(), inFunction: false });
  return reindent(lines.join('\n'));
}

/**
 * Decompile the actions in [start, end) as one body. `scope.registers` names registers
 * (DefineFunction2 parameters and preloads); `scope.exits` maps byte offsets outside the body to
 * the statement that leaves it (`break;`/`continue;` of an enclosing for…in).
 */
function unit(bytes, start, end, state, scope) {
  const actions = decodeActions(bytes, start, end);
  const indexAt = new Map(actions.map((action, index) => [action.offset, index]));
  const endOffset = end;
  const fail = (message, action) => { throw new DecompileError(message, action?.offset); };

  // Jump targets, and which actions jump there. Jumps inside nested bodies (functions, with,
  // try) belong to those bodies, which are decompiled on their own.
  const target = action => action.offset + action.size + si16(action.data, 0);
  const nested = [];
  for (const action of actions) {
    const after = action.offset + action.size;
    if (action.op === OP.DefineFunction || action.op === OP.DefineFunction2) {
      const data = action.data;
      nested.push([after, after + ui16(data, data.length - 2)]);
    } else if (action.op === OP.With) {
      nested.push([after, after + ui16(action.data, 0)]);
    } else if (action.op === OP.Try) {
      nested.push([after, after + ui16(action.data, 1) + ui16(action.data, 3) + ui16(action.data, 5)]);
    }
  }
  const inNested = offset => nested.some(([from, to]) => offset >= from && offset < to);
  const sources = new Map();
  actions.forEach((action, index) => {
    if (action.op !== OP.Jump && action.op !== OP.If) return;
    if (inNested(action.offset)) return;
    const to = target(action);
    if (!sources.has(to)) sources.set(to, []);
    sources.get(to).push(index);
  });
  const indexOfOffset = offset => {
    if (offset === endOffset) return actions.length;
    if (!indexAt.has(offset)) return -1;
    return indexAt.get(offset);
  };
  // Folds being built, innermost last: { join, sources }. Flash lets nested `&&`, `||` and `?:`
  // jump straight to their enclosing expression's join.
  const openFolds = [];
  /** Whether every jump into (fromIndex, toIndex] comes from inside [fromIndex, toIndex) or from an enclosing fold to its join. */
  const sealed = (fromIndex, toIndex) => {
    for (const [offset, list] of sources) {
      const index = indexOfOffset(offset);
      if (index <= fromIndex || index > toIndex) continue;
      const outside = list.filter(source => source < fromIndex || source >= toIndex);
      if (outside.some(source => !openFolds.some(fold => fold.join === index && fold.sources.includes(source)))) return false;
    }
    return true;
  };
  /** Run a sub-range of a fold, with the fold's own jumps to `join` allowed inside it. */
  const runFoldPart = (from, to, join, foldSources) => {
    openFolds.push({ join, sources: foldSources });
    try {
      return run(from, to, { stack: [] });
    } catch (error) {
      if (error instanceof DecompileError) return null;
      throw error;
    } finally {
      openFolds.pop();
    }
  };

  const registerName = number => scope.registers.get(number) ?? `_r${number}`;
  const usedRegisters = new Set();
  // Names used as variables (a register is never declared under a name a variable already has).
  const variableNames = scope.variableNames ?? new Set();
  // Pushes whose first value (a register read) belongs to the assignment before them.
  const consumedReads = new Set();
  // Join points of folded expressions: positions inside an expression, never block starts.
  const consumedJoins = new Set();

  /**
   * Symbolically run actions [from, to). Stops at a branch or jump that is not part of an
   * expression, at `stopAtLeaders` boundaries, or at `to`. Returns the stack, the statements
   * and how the run ended.
   */
  function run(from, to, { stack = [], leaders = null } = {}) {
    const stmts = [];
    let i = from;
    const pop = () => {
      if (!stack.length) fail('A value is used that was pushed before this point (stack across statements)', actions[i]);
      const value = stack.pop();
      // Read before a statement that ran since: printed in place, it would be read after it.
      if (value.stale) fail('A value is used after statements that ran since it was read (stack across statements)', actions[i]);
      return value;
    };
    const popCount = () => {
      const count = pop();
      if (!count.literal || typeof count.value !== 'number' || count.value < 0 || count.value > 65535) fail('Argument count is not a constant', actions[i]);
      return count.value;
    };
    const statement = text => {
      stmts.push(text);
      for (let k = 0; k < stack.length; k++) if (!stack[k].literal) stack[k] = { ...stack[k], stale: true };
    };
    const nameOf = e => {
      if (!e.literal) return null;
      return String(e.value);
    };
    /**
     * Assign `value` to `targetText`. When the stored value is read back right away (Flash keeps
     * it in a register for that), the assignment is an expression: returns true after pushing it.
     */
    const assignTo = (targetText, value) => {
      // Postfix with its value used: x = Increment(r = x); then r is read.
      if (value.step && value.of.stored !== undefined && value.of.value.text === targetText && readsBackRegister(value.of.stored, i + 1)) {
        consumedReads.add(i + 1);
        stack.push(expr(`${targetText}${value.step}`, PREC.postfix, { assignment: true }));
        return;
      }
      if (value.stored !== undefined && readsBackRegister(value.stored, i + 1)) {
        consumedReads.add(i + 1);
        const text = assignmentText(targetText, value.value, true);
        stack.push(expr(text, /^(\+\+|--)/.test(text) ? PREC.unary : PREC.assign, { assignment: true }));
        return;
      }
      statement(`${assignmentText(targetText, value, false)};`);
    };
    // A value read back right after being stored: `name = v` as an expression.
    const readsBackRegister = (register, nextIndex) => {
      const next = actions[nextIndex];
      if (!next || next.op !== OP.Push || next.data[0] !== 4 || next.data[1] !== register) return false;
      // Only this read: the next action that touches the register must store it again.
      for (let k = nextIndex + 1; k < actions.length; k++) {
        const action = actions[k];
        if (action.op === OP.StoreRegister && action.data[0] === register) return true;
        if (action.op === OP.Push && pushReadsRegister(action, register)) return false;
        if (action.op === OP.DefineFunction || action.op === OP.DefineFunction2) continue;
      }
      return true;
    };

    while (i < to) {
      if (leaders && i !== from && leaders.has(i) && !consumedJoins.has(i)) return { stack, stmts, end: i, kind: 'fallthrough' };
      const action = actions[i];
      const { op, data } = action;
      switch (op) {
        case 0x00: i = to; continue;
        case OP.ConstantPool: {
          const count = ui16(data, 0);
          const pool = [];
          let at = 2;
          for (let k = 0; k < count; k++) {
            const { text, next } = readString(data, at, state.swfVersion);
            pool.push(text);
            at = next;
          }
          state.pool = pool;
          break;
        }
        case OP.Push: {
          let at = consumedReads.has(i) ? 2 : 0;
          while (at < data.length) {
            const type = data[at++];
            switch (type) {
              case 0: { const { text, next } = readString(data, at, state.swfVersion); stack.push(literal(text)); at = next; break; }
              case 1: stack.push(literal(new DataView(data.buffer, data.byteOffset + at, 4).getFloat32(0, true))); at += 4; break;
              case 2: stack.push(literal(null)); break;
              case 3: stack.push(literal(undefined)); break;
              case 4: {
                const register = data[at++];
                usedRegisters.add(register);
                stack.push(expr(registerName(register), PREC.primary, { register }));
                break;
              }
              case 5: stack.push(literal(!!data[at++])); break;
              case 6: {
                const buffer = new Uint8Array(8);
                buffer.set(data.subarray(at + 4, at + 8), 0);
                buffer.set(data.subarray(at, at + 4), 4);
                stack.push(literal(new Float64Array(buffer.buffer)[0]));
                at += 8;
                break;
              }
              case 7: stack.push(literal(new DataView(data.buffer, data.byteOffset + at, 4).getInt32(0, true))); at += 4; break;
              case 8: case 9: {
                const index = type === 8 ? data[at++] : ui16(data, at);
                if (type === 9) at += 2;
                if (index >= state.pool.length) fail('Constant pool index out of range', action);
                stack.push(literal(state.pool[index]));
                break;
              }
              default: fail(`Unknown push type ${type}`, action);
            }
          }
          break;
        }
        case OP.Pop: {
          const value = pop();
          if (value.assignment) statement(`${value.text};`);
          else if (value.register !== undefined && value.text === registerName(value.register)) { /* reading a register for nothing */ }
          else statement(`${value.text};`);
          break;
        }
        case OP.PushDuplicate: {
          const top = pop();
          // `a && b` / `a || b`: Dup [Not] If join; Pop; b; join:
          const folded = foldLogical(i, top, stack);
          if (folded) { i = folded; continue; }
          // Otherwise only a value without side effects can be written twice.
          if (!top.literal && top.register === undefined && !top.variable) fail('A value is used twice (stack duplicate)', action);
          stack.push(top, top);
          break;
        }
        case OP.Swap: { const b = pop(), a = pop(); stack.push(b, a); break; }
        case OP.Not: {
          const value = pop();
          if (value.binary && NEGATED[value.binary.op]) {
            const { left, op: o, right } = value.binary;
            stack.push({ ...binary(left, NEGATED[o], right, o === '<' || o === '>' ? PREC.relational : PREC.equality), fromNot: value });
          } else {
            stack.push(expr(`!${wrap(value, PREC.unary)}`, PREC.unary, { not: value }));
          }
          break;
        }
        case OP.Increment: case OP.Decrement: {
          const value = pop();
          stack.push(expr(`Number(${value.text}) ${op === OP.Increment ? '+' : '-'} 1`, PREC.additive, { step: op === OP.Increment ? '++' : '--', of: value }));
          break;
        }
        case OP.ToInteger: stack.push(expr(`int(${pop().text})`, PREC.call)); break;
        case OP.ToNumber: stack.push(expr(`+${wrap(pop(), PREC.unary)}`, PREC.unary)); break;
        case OP.ToString: stack.push(expr(`String(${pop().text})`, PREC.call)); break;
        case OP.TypeOf: stack.push(expr(`typeof ${wrap(pop(), PREC.unary)}`, PREC.unary)); break;
        case OP.GetTime: stack.push(expr('getTimer()', PREC.call)); break;
        case OP.RandomNumber: stack.push(expr(`random(${pop().text})`, PREC.call)); break;
        case OP.Chr: stack.push(expr(`chr(${pop().text})`, PREC.call)); break;
        case OP.Ord: stack.push(expr(`ord(${pop().text})`, PREC.call)); break;
        case OP.MBAsciiToChar: stack.push(expr(`mbchr(${pop().text})`, PREC.call)); break;
        case OP.MBCharToAscii: stack.push(expr(`mbord(${pop().text})`, PREC.call)); break;
        case OP.StringLength: stack.push(expr(`length(${pop().text})`, PREC.call)); break;
        case OP.MBStringLength: stack.push(expr(`mblength(${pop().text})`, PREC.call)); break;
        case OP.StringExtract: case OP.MBStringExtract: {
          const count = pop(), index = pop(), string = pop();
          stack.push(expr(`${op === OP.StringExtract ? 'substring' : 'mbsubstring'}(${callArgs([string, index, count])})`, PREC.call));
          break;
        }
        case OP.TargetPath: stack.push(expr(`targetPath(${pop().text})`, PREC.call)); break;
        case OP.Add: case OP.Equals: case OP.LessThan: case OP.StringAdd: case OP.StringEquals: case OP.StringLessThan: case OP.StringGreater: {
          // Flash 4 operators: written with explicit conversions.
          const b = pop(), a = pop();
          const numeric = op === OP.Add || op === OP.Equals || op === OP.LessThan;
          const conv = e => expr(`${numeric ? 'Number' : 'String'}(${e.text})`, PREC.call);
          const symbol = { [OP.Add]: '+', [OP.Equals]: '==', [OP.LessThan]: '<', [OP.StringAdd]: '+', [OP.StringEquals]: '==', [OP.StringLessThan]: '<', [OP.StringGreater]: '>' }[op];
          const prec = symbol === '+' ? PREC.additive : symbol === '==' ? PREC.equality : PREC.relational;
          stack.push(binary(conv(a), symbol, conv(b), prec));
          break;
        }
        case OP.And: case OP.Or: {
          const b = pop(), a = pop();
          stack.push(binary(expr(`Boolean(${a.text})`, PREC.call), op === OP.And ? '&&' : '||', expr(`Boolean(${b.text})`, PREC.call), op === OP.And ? PREC.and : PREC.or));
          break;
        }
        case OP.GetVariable: {
          const name = pop();
          const text = nameOf(name);
          if (text !== null) variableNames.add(text);
          if (text !== null && isIdentifier(text) && !CLIP_PROPERTIES.includes(text)) stack.push(expr(text, PREC.primary, { variable: text }));
          else if (text === 'this') stack.push(expr('this', PREC.primary, { variable: 'this' }));
          else if (text === '/:$version') stack.push(expr('getVersion()', PREC.call));
          else stack.push(expr(`eval(${name.text})`, PREC.call));
          break;
        }
        case OP.SetVariable: {
          const value = pop(), name = pop();
          const text = nameOf(name);
          if (text !== null) variableNames.add(text);
          const top = stack.at(-1);
          if (value.step && value.of.variable === text && value.of.stored === undefined && top?.variable === text && !top.stale
            && actions[i - 4]?.op === OP.GetVariable && actions[i - 2]?.op === OP.GetVariable) {
            // `x++` as a value, as Flash MX writes it: read x, then x = x + 1 as its own step.
            stack[stack.length - 1] = expr(`${text}${value.step}`, PREC.postfix, { assignment: true });
          } else if (text !== null && isIdentifier(text) && !CLIP_PROPERTIES.includes(text)) {
            assignTo(text, value);
          } else {
            statement(`set(${callArgs([name, value])});`);
          }
          break;
        }
        case OP.DefineLocal: { const value = pop(), name = pop(); const text = nameOf(name); variableNames.add(text); if (!isIdentifier(text)) fail('Local variable with an unusual name', action); statement(`var ${text} = ${wrap(value, PREC.assign)};`); break; }
        case OP.DefineLocal2: { const name = pop(); const text = nameOf(name); variableNames.add(text); if (!isIdentifier(text)) fail('Local variable with an unusual name', action); statement(`var ${text};`); break; }
        case OP.Delete: { const name = pop(), object = pop(); stack.push(expr(`delete ${memberText(object, name)}`, PREC.unary)); break; }
        case OP.Delete2: { const name = pop(); const text = nameOf(name); if (!isIdentifier(text)) fail('delete of an unusual name', action); stack.push(expr(`delete ${text}`, PREC.unary)); break; }
        case OP.GetMember: { const name = pop(), object = pop(); stack.push(expr(memberText(object, name), PREC.member, { member: { object, name } })); break; }
        case OP.SetMember: {
          const value = pop(), name = pop(), object = pop();
          assignTo(memberText(object, name), value);
          break;
        }
        case OP.GetProperty: {
          const index = pop(), clip = pop();
          if (!index.literal || typeof index.value !== 'number' || !CLIP_PROPERTIES[index.value]) fail('Clip property index is not a constant', action);
          const property = CLIP_PROPERTIES[index.value];
          stack.push(clip.literal && clip.value === '' ? expr(property) : expr(`getProperty(${clip.text}, ${property})`, PREC.call));
          break;
        }
        case OP.SetProperty: {
          const value = pop(), index = pop(), clip = pop();
          if (!index.literal || typeof index.value !== 'number' || !CLIP_PROPERTIES[index.value]) fail('Clip property index is not a constant', action);
          const property = CLIP_PROPERTIES[index.value];
          if (clip.literal && clip.value === '') {
            assignTo(property, value);
          } else {
            statement(`setProperty(${clip.text}, ${property}, ${wrap(value, PREC.assign)});`);
          }
          break;
        }
        case OP.StoreRegister: {
          const register = data[0];
          usedRegisters.add(register);
          const value = pop();
          const name = registerName(register);
          // `StoreRegister; Pop` is a plain assignment; otherwise the value stays on the stack.
          if (actions[i + 1]?.op === OP.Pop) {
            statement(`${name} = ${wrap(value, PREC.assign)};`);
            i += 2;
            continue;
          }
          stack.push(expr(`${name} = ${wrap(value, PREC.assign)}`, PREC.assign, { stored: register, value, assignment: true }));
          break;
        }
        case OP.InitArray: {
          const count = popCount();
          const items = [];
          for (let k = 0; k < count; k++) items.push(pop());
          stack.push(expr(`[${callArgs(items)}]`));
          break;
        }
        case OP.InitObject: {
          const count = popCount();
          const pairs = [];
          for (let k = 0; k < count; k++) {
            const value = pop(), name = pop();
            if (!name.literal) fail('Object literal with a computed name', action);
            const key = String(name.value);
            pairs.unshift(`${isIdentifier(key) || /^(0|[1-9]\d*)$/.test(key) ? key : quote(key)}: ${wrap(value, PREC.assign)}`);
          }
          stack.push(expr(`{${pairs.join(', ')}}`));
          break;
        }
        case OP.CallFunction: {
          const name = pop();
          const count = popCount();
          const args = [];
          for (let k = 0; k < count; k++) args.push(pop());
          const text = nameOf(name);
          // `play()` written in ActionScript is the Play action, so a real call to a function named
          // like a global action has no source form.
          if (text !== null && (ACTION_NAMES.has(text) || CLIP_PROPERTIES.includes(text))) fail(`Calls a function named ${text}, which ActionScript reads as the ${text} action`, action);
          const callee = text !== null && isIdentifier(text) ? text : `eval(${name.text})`;
          stack.push(expr(`${callee}(${callArgs(args)})`, PREC.call, { call: true }));
          break;
        }
        case OP.CallMethod: {
          const name = pop(), object = pop();
          const count = popCount();
          const args = [];
          for (let k = 0; k < count; k++) args.push(pop());
          const blank = name.literal && (name.value === undefined || name.value === '');
          // Calling a value: `f()` would be read as CallFunction, so the callee is parenthesized.
          const callee = blank ? (object.variable ? `(${object.text})` : wrap(object, PREC.call)) : memberText(object, name);
          stack.push(expr(`${callee}(${callArgs(args)})`, PREC.call, { call: true }));
          break;
        }
        case OP.NewObject: {
          const name = pop();
          const count = popCount();
          const args = [];
          for (let k = 0; k < count; k++) args.push(pop());
          const text = nameOf(name);
          if (!isIdentifier(text)) fail('new with a computed class name', action);
          stack.push(expr(`new ${text}(${callArgs(args)})`, PREC.call));
          break;
        }
        case OP.NewMethod: {
          const name = pop(), object = pop();
          const count = popCount();
          const args = [];
          for (let k = 0; k < count; k++) args.push(pop());
          const callee = name.literal && (name.value === undefined || name.value === '') ? object.text : memberText(object, name);
          // `new a.b.C(…)` reads its callee without calls; anything else goes in parentheses.
          stack.push(expr(`new ${/^[\w$]+(\.[\w$]+)*$/.test(callee) ? callee : `(${callee})`}(${callArgs(args)})`, PREC.call));
          break;
        }
        case OP.Return: statement(`return ${wrap(pop(), PREC.assign)};`); return { stack, stmts, end: i + 1, kind: 'return' };
        case OP.Throw: statement(`throw ${wrap(pop(), PREC.assign)};`); return { stack, stmts, end: i + 1, kind: 'throw' };
        case OP.Trace: statement(`trace(${pop().text});`); break;
        case OP.Stop: statement('stop();'); break;
        case OP.Play: statement('play();'); break;
        case OP.NextFrame: statement('nextFrame();'); break;
        case OP.PrevFrame: statement('prevFrame();'); break;
        case OP.StopSounds: statement('stopAllSounds();'); break;
        case OP.ToggleQuality: statement('toggleHighQuality();'); break;
        case OP.StopDrag: statement('stopDrag();'); break;
        case OP.RemoveSprite: statement(`removeMovieClip(${pop().text});`); break;
        case OP.CallFrame: statement(`call(${pop().text});`); break;
        case OP.GotoFrame: case OP.GotoLabel: {
          const frame = op === OP.GotoFrame ? String(ui16(data, 0) + 1) : quote(readString(data, 0, state.swfVersion).text);
          const play = actions[i + 1]?.op === OP.Play && !(leaders?.has(i + 1)) && !sources.has(actions[i + 1].offset);
          statement(`${play ? 'gotoAndPlay' : 'gotoAndStop'}(${frame});`);
          if (play) i++;
          break;
        }
        case OP.GotoFrame2: {
          const frame = pop();
          const play = data[0] & 1;
          let frameText = frame.text;
          if (data[0] & 2) {
            const bias = ui16(data, 1);
            if (!frame.literal || typeof frame.value !== 'number') fail('Scene frame offset on a computed frame', action);
            frameText = String(frame.value + bias);
          }
          statement(`${play ? 'gotoAndPlay' : 'gotoAndStop'}(${frameText});`);
          break;
        }
        case OP.GetURL: {
          const url = readString(data, 0, state.swfVersion);
          const window = readString(data, url.next, state.swfVersion).text;
          if (url.text.startsWith('FSCommand:')) statement(`fscommand(${quote(url.text.slice(10))}, ${quote(window)});`);
          else statement(`getURL(${quote(url.text)}, ${quote(window)});`);
          break;
        }
        case OP.GetURL2: {
          const windowTarget = pop(), url = pop();
          const flags = data[0];
          const methodText = (flags & 3) === 1 ? ', "GET"' : (flags & 3) === 2 ? ', "POST"' : '';
          if ((flags & 0xc0) === 0x40) {
            if (url.literal && url.value === '' && !methodText) statement(`unloadMovie(${windowTarget.text});`);
            else statement(`loadMovie(${callArgs([url, windowTarget])}${methodText});`);
          } else if ((flags & 0xc0) === 0xc0) {
            statement(`loadVariables(${callArgs([url, windowTarget])}${methodText});`);
          } else if ((flags & 0xc0) === 0x80) {
            const level = windowTarget.literal && /^_level(\d+)$/.exec(String(windowTarget.value));
            if (!level) fail('loadVariablesNum with a computed level', action);
            statement(`loadVariablesNum(${url.text}, ${level[1]}${methodText});`);
          } else if (url.binary?.op === '+' && url.binary.left.literal && url.binary.left.value === 'FSCommand:' && !methodText) {
            statement(`fscommand(${callArgs([url.binary.right, windowTarget])});`);
          } else {
            statement(`getURL(${callArgs([url, windowTarget])}${methodText});`);
          }
          break;
        }
        case OP.CloneSprite: {
          const depth = pop(), name = pop(), source = pop();
          const plain = depth.binary?.op === '+' && depth.binary.right.literal && depth.binary.right.value === 16384
            ? depth.binary.left : binary(depth, '-', literal(16384), PREC.additive);
          statement(`duplicateMovieClip(${callArgs([source, name, plain])});`);
          break;
        }
        case OP.StartDrag: {
          const clip = pop(), lock = pop(), constrain = pop();
          if (!constrain.literal) fail('startDrag with a computed constraint flag', action);
          if (constrain.value && constrain.value !== '0') {
            const y2 = pop(), x2 = pop(), y1 = pop(), x1 = pop();
            statement(`startDrag(${callArgs([clip, lock, x1, y1, x2, y2])});`);
          } else {
            statement(`startDrag(${callArgs([clip, lock])});`);
          }
          break;
        }
        case OP.SetTarget: case OP.SetTarget2: {
          // tellTarget(x) { … }: SetTarget x … SetTarget "" in straight-line code.
          const clip = op === OP.SetTarget ? literal(readString(data, 0, state.swfVersion).text) : pop();
          if (op === OP.SetTarget && clip.value === '') fail('Unmatched end of tellTarget', action);
          let close = i + 1;
          while (close < actions.length && !(actions[close].op === OP.SetTarget && actions[close].data[0] === 0)) {
            if (actions[close].op === OP.SetTarget || actions[close].op === OP.SetTarget2) fail('Nested tellTarget', action);
            close++;
          }
          if (close >= actions.length || close > to) fail('tellTarget without its end', action);
          // The body is decompiled on its own: no jump may enter or leave it.
          for (let k = i + 1; k < close; k++) {
            const inner = actions[k];
            if ((inner.op === OP.If || inner.op === OP.Jump) && !inNested(inner.offset)) {
              const t = indexOfOffset(target(inner));
              if (t <= i || t > close) fail('tellTarget body jumps out of it', action);
            }
          }
          if (!sealed(i, close)) fail('A jump enters a tellTarget body', action);
          const body = unit(bytes, actions[i + 1].offset, actions[close].offset, state, { ...scope, exits: new Map() });
          statement(`tellTarget(${clip.text}) {\n${body.join('\n')}\n}`);
          i = close + 1;
          continue;
        }
        case OP.DefineFunction: case OP.DefineFunction2: {
          const fn = functionDefinition(action);
          if (fn.name) statement(fn.text);
          else stack.push(expr(fn.text, PREC.primary, { fn: true }));
          i = fn.after;
          continue;
        }
        case OP.With: {
          const object = pop();
          const size = ui16(data, 0);
          const bodyStart = action.offset + action.size;
          const inner = unit(bytes, bodyStart, bodyStart + size, state, { ...scope, exits: new Map() });
          statement(`with (${object.text}) {\n${inner.join('\n')}\n}`);
          i = indexOfOffset(bodyStart + size);
          if (i < 0) fail('with block ends inside an action', action);
          continue;
        }
        case OP.Try: {
          const flags = data[0];
          const sizes = [ui16(data, 1), ui16(data, 3), ui16(data, 5)];
          let catchName;
          if (flags & 4) {
            catchName = registerName(data[7]);
            usedRegisters.add(data[7]);
          } else {
            catchName = readString(data, 7, state.swfVersion).text;
          }
          let at = action.offset + action.size;
          const part = size => { const lines = unit(bytes, at, at + size, state, { ...scope, exits: new Map() }); at += size; return lines; };
          const tryLines = part(sizes[0]), catchLines = part(sizes[1]), finallyLines = part(sizes[2]);
          let text = `try {\n${tryLines.join('\n')}\n}`;
          if (flags & 1) {
            if (!isIdentifier(catchName)) fail('catch variable with an unusual name', action);
            text += ` catch (${catchName}) {\n${catchLines.join('\n')}\n}`;
          }
          if (flags & 2) text += ` finally {\n${finallyLines.join('\n')}\n}`;
          if (!(flags & 3)) fail('try without catch or finally', action);
          statement(text);
          i = indexOfOffset(at);
          if (i < 0) fail('try block ends inside an action', action);
          continue;
        }
        case OP.Enumerate: case OP.Enumerate2: {
          const folded = forIn(i, pop(), stmts);
          if (!folded) fail('for…in in a form not recognized', action);
          i = folded;
          continue;
        }
        case OP.If: {
          const condition = pop();
          const folded = foldConditional(i, condition, stack);
          if (folded) { i = folded; continue; }
          // Not an expression: the branch ends the block.
          return { stack, stmts, end: i + 1, kind: 'branch', action, condition };
        }
        case OP.Jump: return { stack, stmts, end: i + 1, kind: 'jump', action };
        case 0x89: break; // ActionStrictMode
        default: {
          const binaryOp = BINARY[op];
          if (binaryOp) {
            const b = pop(), a = pop();
            stack.push(binary(a, binaryOp[0], b, binaryOp[1]));
            break;
          }
          fail(`Action 0x${op.toString(16)} has no ActionScript form`, action);
        }
      }
      i++;
    }
    return { stack, stmts, end: i, kind: 'end' };
  }

  /** `a && b` / `a || b` at a PushDuplicate (index `dup`). Returns the index after the join, or 0. */
  function foldLogical(dup, left, stack) {
    let k = dup + 1;
    let isAnd = false;
    if (actions[k]?.op === OP.Not) { isAnd = true; k++; }
    const branch = actions[k];
    if (branch?.op !== OP.If || actions[k + 1]?.op !== OP.Pop) return 0;
    const join = indexOfOffset(target(branch));
    if (join <= k + 1 || !sealed(dup, join)) return 0;
    const right = runFoldPart(k + 2, join, join, [k]);
    if (!right || right.kind !== 'end' || right.stmts.length || right.stack.length !== 1) return 0;
    stack.push(binary(left, isAnd ? '&&' : '||', right.stack[0], isAnd ? PREC.and : PREC.or));
    consumedJoins.add(join);
    return join;
  }

  /** `c ? a : b` at an If (index `at`) whose condition was popped. Returns the index after the join, or 0. */
  function foldConditional(at, condition, stack) {
    const branch = actions[at];
    const yes = indexOfOffset(target(branch));
    if (yes <= at + 1) return 0;
    const jump = actions[yes - 1];
    if (jump?.op !== OP.Jump) return 0;
    const join = indexOfOffset(target(jump));
    if (join < yes || !sealed(at, join)) return 0;
    const no = runFoldPart(at + 1, yes - 1, join, [at, yes - 1]);
    const then = no && runFoldPart(yes, join, join, [at, yes - 1]);
    if (!no || !then || no.kind !== 'end' || then.kind !== 'end' || no.stmts.length || then.stmts.length || no.stack.length !== 1 || then.stack.length !== 1) return 0;
    stack.push(expr(`${wrap(condition, PREC.or)} ? ${wrap(then.stack[0], PREC.assign)} : ${wrap(no.stack[0], PREC.assign)}`, PREC.conditional));
    consumedJoins.add(join);
    consumedJoins.add(yes);
    return join;
  }

  /**
   * for…in: [object] Enumerate2; L: StoreRegister r; Push null; Equals2; If end; <name = r>; body; Jump L;
   * [drain: Push null; Equals2; Not; If drain;] end:
   */
  function forIn(at, object, stmts) {
    const head = at + 1;
    const store = actions[head], pushNull = actions[head + 1], equals = actions[head + 2], exit = actions[head + 3];
    if (store?.op !== OP.StoreRegister || pushNull?.op !== OP.Push || pushNull.data.length !== 1 || pushNull.data[0] !== 2
      || equals?.op !== OP.Equals2 || exit?.op !== OP.If) return 0;
    const register = store.data[0];
    const end = indexOfOffset(target(exit));
    if (end <= head + 3) return 0;
    // The loop's back jump, and the drain that `break` uses.
    let back = end - 1, drain = null;
    const d = actions.slice(end - 4, end);
    if (d.length === 4 && d[0].op === OP.Push && d[0].data.length === 1 && d[0].data[0] === 2 && d[1].op === OP.Equals2
      && d[2].op === OP.Not && d[3].op === OP.If && target(d[3]) === d[0].offset) {
      drain = end - 4;
      back = end - 5;
    }
    if (actions[back]?.op !== OP.Jump || target(actions[back]) !== store.offset) return 0;
    if (!sealed(head, end) && !jumpsOnlyToLoop(head, end, store.offset, drain === null ? actions[end]?.offset ?? endOffset : actions[drain].offset)) return 0;
    // The loop variable: Push name, register r; SetVariable | DefineLocal.
    const assign = actions[head + 4];
    let variable = null, bodyStart = head + 4;
    if (assign?.op === OP.Push) {
      // Names may come from the constant pool.
      const values = pushValues(assign).map(value => value.type === 'constant' && typeof state.pool?.[value.value] === 'string'
        ? { type: 'string', value: state.pool[value.value] } : value);
      if (values.length === 2 && values[0].type === 'string' && values[1].type === 'register' && values[1].value === register && isIdentifier(values[0].value)) {
        const setter = actions[head + 5]?.op;
        if (setter === OP.SetVariable || setter === OP.DefineLocal) {
          variable = `${setter === OP.DefineLocal ? 'var ' : ''}${values[0].value}`;
          bodyStart = head + 6;
        }
      }
    }
    if (!variable) {
      usedRegisters.add(register);
      variable = registerName(register);
    }
    const exits = new Map([[store.offset, 'continue;'], [drain === null ? (actions[end]?.offset ?? endOffset) : actions[drain].offset, 'break;']]);
    const bodyEnd = actions[back].offset;
    const body = unit(bytes, actions[bodyStart].offset, bodyEnd, state, { ...scope, exits, usedRegisters });
    stmts.push(`for (${variable} in ${object.text}) {\n${body.join('\n')}\n}`);
    return end;
  }

  function jumpsOnlyToLoop(from, to, continueOffset, breakOffset) {
    for (let k = from; k < to; k++) {
      const action = actions[k];
      if (action.op !== OP.Jump && action.op !== OP.If) continue;
      const t = target(action);
      const index = indexOfOffset(t);
      if (index > from && index <= to) continue;
      if (t === continueOffset || t === breakOffset) continue;
      return false;
    }
    return true;
  }

  function functionDefinition(action) {
    const data = action.data;
    let at = 0;
    const name = readString(data, at, state.swfVersion);
    at = name.next;
    const count = ui16(data, at);
    at += 2;
    const registers = new Map();
    const params = [];
    if (action.op === OP.DefineFunction2) {
      at += 1; // register count
      const flags = ui16(data, at);
      at += 2;
      let next = 1;
      const preload = (flag, text) => { if (flags & flag) registers.set(next++, text); };
      preload(DF2.PRELOAD_THIS, 'this');
      preload(DF2.PRELOAD_ARGUMENTS, 'arguments');
      preload(DF2.PRELOAD_SUPER, 'super');
      preload(DF2.PRELOAD_ROOT, '_root');
      preload(DF2.PRELOAD_PARENT, '_parent');
      preload(DF2.PRELOAD_GLOBAL, '_global');
      for (let k = 0; k < count; k++) {
        const register = data[at++];
        const param = readString(data, at, state.swfVersion);
        at = param.next;
        params.push(param.text);
        if (register) registers.set(register, param.text);
      }
    } else {
      for (let k = 0; k < count; k++) {
        const param = readString(data, at, state.swfVersion);
        at = param.next;
        params.push(param.text);
      }
    }
    const size = ui16(data, at);
    if (params.some(param => !isIdentifier(param))) throw new DecompileError('Function parameter with an unusual name', action.offset);
    const unusualName = name.text && !isIdentifier(name.text);
    if (unusualName && scope.inFunction) throw new DecompileError('Function with an unusual name inside a function', action.offset);
    const bodyStart = action.offset + action.size;
    const savedPool = state.pool;
    const inner = new Set();
    const variables = new Set();
    const lines = unit(bytes, bodyStart, bodyStart + size, state, { registers, inFunction: true, usedRegisters: inner, variableNames: variables, exits: new Map() });
    state.pool = savedPool;
    // Registers that are not parameters or preloads are the function's locals, when their name
    // appears in the result (a register read back into an assignment leaves no name).
    const bodyText = lines.join('\n');
    const locals = [...inner].filter(register => !registers.has(register)).sort((a, b) => a - b)
      .map(register => `_r${register}`).filter(local => !variables.has(local) && new RegExp(`\\b${local}\\b`).test(bodyText));
    // One declaration per line, as separate DefineLocal2 actions read back.
    const declare = action.op === OP.DefineFunction2 ? locals.map(local => `var ${local};`) : [];
    const shownName = name.text && !unusualName ? `${name.text} ` : '';
    let text = `function ${shownName}(${params.join(', ')}) {\n${[...declare, ...lines].join('\n')}\n}`;
    // A named function on a timeline is a timeline variable; an unusual name is set by string.
    if (unusualName) text = `set(${quote(name.text)}, ${text});`;
    // Skip past the body in the enclosing walk.
    const after = indexOfOffset(bodyStart + size);
    if (after < 0) throw new DecompileError('Function ends inside an action', action.offset);
    return { name: name.text, after, text: text.replace(/^function ([\w$]+) \(/, 'function $1(') };
  }

  // ---- Blocks ----
  // Walk in address order. Folded expressions consume their branches; the remaining branches and
  // jumps end blocks, and every jump target starts one.
  const leaders = new Set([...sources.keys()].map(indexOfOffset).filter(value => value >= 0));
  const blocks = [];
  for (let index = 0; index < actions.length;) {
    const result = run(index, actions.length, { stack: [], leaders });
    blocks.push({ ...result, start: index });
    index = result.end;
  }

  // Basic blocks for the structurer.
  const ids = blocks.map(block => actions[block.start]?.offset ?? endOffset);
  const exitId = endOffset;
  const cfgBlocks = [];
  let synthetic = endOffset + 1;
  const exits = scope.exits ?? new Map();
  const extra = [];
  const resolve = offset => {
    if (offset === endOffset) return exitId;
    if (exits.has(offset)) {
      const id = synthetic++;
      extra.push({ id, stmts: [exits.get(offset)], term: 'return' });
      return id;
    }
    if (indexOfOffset(offset) < 0) throw new DecompileError('Jump into the middle of an action or out of its block', offset);
    return offset;
  };
  blocks.forEach((block, n) => {
    if (block.stack.length) {
      throw new DecompileError('Values left on the stack between statements', actions[block.start]?.offset);
    }
    const id = ids[n];
    const nextOffset = block.end < actions.length ? actions[block.end].offset : endOffset;
    if (block.kind === 'branch') {
      // `if (c) A else B` compiles to: c; Not; If → B. Hand the structurer the positive test
      // with the targets swapped, so that the output keeps the source's order.
      let condition = lastConditionFor(block) && block.condition;
      let yes = resolve(target(block.action)), no = resolve(nextOffset);
      const positive = condition.not ?? condition.fromNot;
      if (positive) {
        condition = positive;
        [yes, no] = [no, yes];
      }
      if (yes === no) {
        // `if (c) {}`: the test runs for its side effects and goes on either way.
        cfgBlocks.push({ id, stmts: [...block.stmts, `if (${condition.text}) {\n}`], term: 'fallthrough', next: yes });
        return;
      }
      cfgBlocks.push({ id, stmts: block.stmts, term: 'branch', cond: condition.text, condExpr: condition, trueTarget: yes, falseTarget: no });
    } else if (block.kind === 'jump') {
      cfgBlocks.push({ id, stmts: block.stmts, term: 'jump', next: resolve(target(block.action)) });
    } else if (block.kind === 'return' || block.kind === 'throw') {
      cfgBlocks.push({ id, stmts: block.stmts, term: block.kind });
    } else {
      cfgBlocks.push({ id, stmts: block.stmts, term: 'fallthrough', next: resolve(nextOffset) });
    }
  });
  cfgBlocks.push({ id: exitId, stmts: [], term: 'return' }, ...extra);
  cfgBlocks.sort((a, b) => a.id - b.id);

  function lastConditionFor(block) {
    if (!block.condition) throw new DecompileError('Branch without a condition', block.action.offset);
    return block.condition.text;
  }

  const implicitExit = 'break _exit;';
  foldSwitches(cfgBlocks, state.swfVersion);
  const dispatcher = () => dispatch(cfgBlocks, cfgBlocks[0].id);
  let lines = cfgBlocks.length === 2 && cfgBlocks[0].term !== 'branch'
    ? cfgBlocks[0].stmts.slice()
    : structureCfg(cfgBlocks, cfgBlocks[0].id, implicitExit, dispatcher);
  lines = tidy(lines, new Map(cfgBlocks.filter(block => block.term === 'branch').map(block => [block.cond, block.condExpr])));
  if (lines.at(-1)?.trim() === implicitExit) lines.pop();
  if (lines.some(line => line.trim() === implicitExit)) lines = ['_exit: {', ...lines, '}'];
  if (scope.usedRegisters) for (const register of usedRegisters) scope.usedRegisters.add(register);
  return lines.flatMap(line => line.split('\n'));
}

/**
 * Negate a condition. In a condition only truthiness matters (If converts with ToBoolean), so
 * `!(a < b)` and `a >= b` are the same test; both compile to LessThan2 with or without Not.
 */
function negate(text, conditions) {
  const condition = conditions.get(text);
  if (condition?.binary && NEGATED[condition.binary.op]) {
    const { left, op, right } = condition.binary;
    return binary(left, NEGATED[op], right, op === '<' || op === '>' ? PREC.relational : PREC.equality).text;
  }
  if (condition?.binary && Object.values(NEGATED).includes(condition.binary.op)) {
    const back = Object.keys(NEGATED).find(key => NEGATED[key] === condition.binary.op);
    const { left, right } = condition.binary;
    return binary(left, back, right, back === '<' || back === '>' ? PREC.relational : PREC.equality).text;
  }
  if (condition?.not) return condition.not.text;
  return condition && condition.prec >= PREC.unary ? `!${condition.text}` : `!(${text})`;
}

/** Canonical structured output: no empty branches, no `!(…)` around a comparison. */
function tidy(lines, conditions) {
  const known = [...conditions.keys()].sort((a, b) => b.length - a.length);
  const simplify = line => {
    for (const text of known) {
      const negated = `!(${text})`;
      if (!line.includes(negated)) continue;
      const result = negate(text, conditions);
      // The rewritten comparison can be negated back (`do … while` exits).
      if (!conditions.has(result)) conditions.set(result, { text: result, not: conditions.get(text) ?? { text } });
      line = line.split(negated).join(result);
    }
    return line;
  };
  // `if (c) break;` on one line, as the structurer writes it, is braced like every other branch.
  const out = lines.flatMap(line => line.split('\n')).map(simplify).flatMap(line => {
    const single = /^(\s*)if \((.*)\) (break|continue);$/.exec(line);
    return single ? [`${single[1]}if (${single[2]}) {`, `${single[3]};`, '}'] : [line];
  });
  /** The index of the line that closes the block opened on line k. */
  const closeOf = k => {
    let depth = 0;
    for (let m = k; m < out.length; m++) {
      for (const char of out[m].replace(/"(?:[^"\\]|\\.)*"/g, '')) {
        if (char === '{') depth++;
        else if (char === '}') depth--;
      }
      if (depth === 0) return m;
    }
    return -1;
  };
  // `case x:` arms come wrapped in their own braces; the braces add nothing.
  for (let k = 1; k < out.length; k++) {
    if (out[k].trim() !== '{' || !/^(case .*|default):$/.test(out[k - 1].trim())) continue;
    const close = closeOf(k);
    if (close > k && out[close].trim() === '}') {
      out.splice(close, 1);
      out.splice(k, 1);
      k--;
    }
  }
  for (let k = 0; k < out.length - 1; k++) {
    const head = /^(\s*)(if|while) \((.*)\) \{$/.exec(out[k]);
    const next = out[k + 1].trim();
    if (next === '} else {' && head?.[2] === 'if') {
      // `if (c) {} else { … }` → `if (!c) { … }`
      out[k] = `${head[1]}if (${negate(head[3], conditions)}) {`;
      out.splice(k + 1, 1);
      k--;
      continue;
    }
    if (out[k].trim() === '} else {' && next === '}') {
      out.splice(k, 1);
      k--;
    }
  }
  for (let k = 0; k < out.length; k++) {
    if (!/^\s*while \(true\) \{$/.test(out[k])) continue;
    let close = closeOf(k);
    // A `continue;` that ends the loop body does nothing.
    if (out[close - 1]?.trim() === 'continue;') {
      out.splice(close - 1, 1);
      close--;
    }
    // `while (true) { …; if (c) { break; } }` with no `continue` is `do { … } while (!c);`, which
    // is how Flash and this compiler write do…while.
    const exit = /^\s*if \((.*)\) \{$/.exec(out[close - 3] ?? '');
    if (!exit || close - 3 <= k || out[close - 2].trim() !== 'break;' || out[close - 1].trim() !== '}') continue;
    const body = out.slice(k + 1, close - 3);
    if (body.some(line => /\bcontinue\b/.test(line))) continue;
    out.splice(close - 3, 4, `} while (${negate(exit[1], conditions)});`);
    out[k] = out[k].replace('while (true) {', 'do {');
  }
  return out;
}

/**
 * A chain of `register === value` tests on one value, as Flash and this compiler write `switch`,
 * becomes one switch block for the structurer. Only the comparison the compiler writes back for
 * `case` is folded (`===` from SWF 6, `==` before), so the result compiles to the same tests.
 */
function foldSwitches(blocks, swfVersion) {
  const equals = swfVersion >= 6 ? '===' : '==';
  const byId = new Map(blocks.map(block => [block.id, block]));
  const predecessors = new Map();
  for (const block of blocks) {
    for (const next of [block.next, block.trueTarget, block.falseTarget]) {
      if (next != null) predecessors.set(next, (predecessors.get(next) ?? 0) + 1);
    }
  }
  const test = (block, register) => {
    const condition = block?.condExpr;
    if (block?.term !== 'branch' || !condition?.binary || condition.binary.op !== equals) return null;
    const left = condition.binary.left;
    if (register === undefined) {
      // First test: on the stored value (`(_r0 = x) === v`), or on a register set just before.
      if (left.stored !== undefined) return { register: left.stored, discriminant: left.value, value: condition.binary.right };
      const set = block.stmts.at(-1)?.match(/^(_r\d+) = ([\s\S]*);$/);
      if (left.register !== undefined && set && set[1] === `_r${left.register}`) {
        return { register: left.register, discriminant: { text: set[2] }, value: condition.binary.right, dropStatement: true };
      }
      return null;
    }
    if (left.register !== register || block.stmts.length) return null;
    return { register, value: condition.binary.right };
  };
  for (const start of [...blocks]) {
    const first = test(start);
    if (!first) continue;
    const cases = [{ values: [first.value.text], target: start.trueTarget }];
    const chain = [];
    let next = byId.get(start.falseTarget);
    for (;;) {
      const more = test(next, first.register);
      if (!more || predecessors.get(next.id) !== 1) break;
      chain.push(next);
      const last = cases.at(-1);
      if (last.target === next.trueTarget) last.values.push(more.value.text);
      else cases.push({ values: [more.value.text], target: next.trueTarget });
      next = byId.get(next.falseTarget);
    }
    if (cases.length + chain.length < 2) continue;
    // The value must not be read again: the switch no longer stores it.
    const name = `_r${first.register}`;
    const others = blocks.filter(block => block !== start && !chain.includes(block));
    if (others.some(block => block.stmts.some(text => new RegExp(`\b${name}\b`).test(text)) || new RegExp(`\b${name}\b`).test(block.cond ?? ''))) continue;
    // A jump block with nothing in it after the last test leads to the default (or the end).
    let fallback = next?.id ?? null;
    if (next && next.term === 'jump' && !next.stmts.length && predecessors.get(next.id) === 1) fallback = next.next;
    Object.assign(start, {
      term: 'switch', switchExpr: first.discriminant.text, switchCases: cases, switchDefault: fallback,
      stmts: first.dropStatement ? start.stmts.slice(0, -1) : start.stmts,
    });
    delete start.cond;
    delete start.trueTarget;
    delete start.falseTarget;
  }
}

/** The structurer's fallback for control flow with no structured form, written in ActionScript. */
function dispatch(blocks, entry) {
  const out = [`var _pc = ${entry};`, 'while (_pc != -1) {', 'switch (_pc) {'];
  for (const block of blocks) {
    out.push(`case ${block.id}:`, ...block.stmts);
    if (block.term === 'branch') out.push(`_pc = (${block.cond}) ? ${block.trueTarget} : ${block.falseTarget};`, 'break;');
    else if (block.term === 'jump' || block.term === 'fallthrough') out.push(`_pc = ${block.next ?? -1};`, 'break;');
    else if (block.stmts.length && /^(return|throw|break|continue)\b/.test(block.stmts.at(-1).trim())) out.push('break;');
    else out.push('_pc = -1;', 'break;');
  }
  out.push('default:', '_pc = -1;', '}', '}');
  return out;
}

function pushValues(action) {
  const values = [];
  const data = action.data;
  let at = 0;
  while (at < data.length) {
    const type = data[at++];
    if (type === 0) {
      let end = at;
      while (end < data.length && data[end] !== 0) end++;
      values.push({ type: 'string', value: new TextDecoder().decode(data.subarray(at, end)) });
      at = end + 1;
    } else if (type === 4) values.push({ type: 'register', value: data[at++] });
    else if (type === 5 || type === 8) { values.push({ type: type === 5 ? 'boolean' : 'constant', value: data[at++] }); }
    else if (type === 9) { values.push({ type: 'constant', value: ui16(data, at) }); at += 2; }
    else if (type === 1 || type === 7) { values.push({ type: 'number' }); at += 4; }
    else if (type === 6) { values.push({ type: 'number' }); at += 8; }
    else values.push({ type: type === 2 ? 'null' : 'undefined' });
  }
  return values;
}

function pushReadsRegister(action, register) {
  return pushValues(action).some(value => value.type === 'register' && value.value === register);
}

/** `x = x + 1` → `x++` etc.: exact rewrites (the compiler writes the same bytecode for both forms). */
function assignmentText(targetText, value, asExpression) {
  // As a value, `++x` gives the new value, as Increment then the stored register do.
  if (value.step && value.of.text === targetText) return asExpression ? `${value.step}${targetText}` : `${targetText}${value.step}`;
  if (value.binary && value.binary.left.text === targetText && !value.binary.left.call) {
    const op = value.binary.op;
    if (['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>', '>>>'].includes(op)) return `${targetText} ${op}= ${wrap(value.binary.right, PREC.assign)}`;
  }
  return `${targetText} = ${wrap(value, PREC.assign)}`;
}

/** Re-indent by braces (strings and comments aware enough for generated code). */
function reindent(text) {
  const out = [];
  let depth = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const code = line.replace(/"(?:[^"\\]|\\.)*"/g, '""');
    const leadingClose = /^[}\]]/.test(code) ? 1 : 0;
    const caseLine = /^(case\b.*|default):$/.test(code);
    out.push(`${'  '.repeat(Math.max(0, depth - leadingClose - (caseLine ? 1 : 0)))}${line}`);
    for (const char of code) {
      if (char === '{') depth++;
      else if (char === '}') depth--;
    }
  }
  return out.join('\n') + (out.length ? '\n' : '');
}
