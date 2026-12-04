/**
 * @fileoverview ActionScript tree → AVM1 bytecode (studiospec/actionscript.md §4).
 *
 * The output follows what Flash's own compiler writes, so the transpiler and Flash Player read it
 * the same way: global functions such as `stop()`, `gotoAndPlay()` and `getURL()` become their
 * actions, bare clip properties (`_x`) become GetProperty/SetProperty on the current clip, named
 * functions are defined first, and `&&`/`||` keep the deciding value on the stack.
 *
 * Code is laid out as a flat list of items (actions, labels, jumps, and sized actions such as
 * DefineFunction whose header records the length of the code after it), then assembled in two
 * passes: offsets, then bytes.
 */
import { OP } from '../transpiler/avm1/avm1-opcodes.js';
import { CompileError } from './as2-parser.js';

/** Clip properties by GetProperty index. */
export const CLIP_PROPERTIES = ['_x', '_y', '_xscale', '_yscale', '_currentframe', '_totalframes', '_alpha', '_visible',
  '_width', '_height', '_rotation', '_target', '_framesloaded', '_name', '_droptarget', '_url', '_highquality',
  '_focusrect', '_soundbuftime', '_quality', '_xmouse', '_ymouse'];

/** Actions that need a later SWF version than 5. */
const MINIMUM_VERSION = {
  [OP.StrictEquals]: 6, [OP.Greater]: 6, [OP.InstanceOf]: 6, [OP.Enumerate2]: 6,
  [OP.Try]: 7, [OP.Throw]: 7,
};

const SCRATCH = 0; // Register for a value read back right away (assignment results, for…in names).
const SWITCH = 3;  // Register holding a switch's value while its cases are tested.
const ARGUMENTS = 1; // DefineFunction2 preloads `arguments` here (the first preload register).
const PRELOAD_ARGUMENTS = 0x04;

const BINARY_OPS = {
  '+': [OP.Add2], '-': [OP.Subtract], '*': [OP.Multiply], '/': [OP.Divide], '%': [OP.Modulo],
  '==': [OP.Equals2], '!=': [OP.Equals2, OP.Not], '===': [OP.StrictEquals], '!==': [OP.StrictEquals, OP.Not],
  '<': [OP.LessThan2], '>': [OP.Greater], '<=': [OP.Greater, OP.Not], '>=': [OP.LessThan2, OP.Not],
  '&': [OP.BitAnd], '|': [OP.BitOr], '^': [OP.BitXor], '<<': [OP.BitLShift], '>>': [OP.BitRShift], '>>>': [OP.BitURShift],
  instanceof: [OP.InstanceOf],
};

class Assembler {
  constructor(version) {
    this.items = [];
    this.labels = 0;
    this.version = version;
    this.encoder = new TextEncoder();
  }

  label() { return `L${++this.labels}`; }
  place(label) { this.items.push({ label }); }
  op(code, data) { this.items.push({ code, data }); }
  jump(label) { this.items.push({ jump: OP.Jump, to: label }); }
  /** If: pops a value and jumps when it is true. */
  branch(label) { this.items.push({ jump: OP.If, to: label }); }
  push(...values) { this.items.push({ push: values }); }
  /** An action whose payload depends on label offsets (sizes of the code that follows it). */
  sized(code, length, build) { this.items.push({ code, length, build }); }

  string(text) {
    if (this.version >= 6) return [...this.encoder.encode(text), 0];
    return [...[...text].map(char => char.charCodeAt(0) < 256 ? char.charCodeAt(0) : 0x3f), 0];
  }

  pushValueBytes(value) {
    switch (value.type) {
      case 'string': {
        const index = this.pool?.get(value.value);
        if (index !== undefined) return index < 256 ? [8, index] : [9, index & 0xff, index >> 8];
        return [0, ...this.string(value.value)];
      }
      case 'null': return [2];
      case 'undefined': return [3];
      case 'register': return [4, value.value];
      case 'boolean': return [5, value.value ? 1 : 0];
      case 'number': {
        const n = value.value;
        if (Number.isInteger(n) && n >= -0x80000000 && n <= 0x7fffffff && !Object.is(n, -0)) {
          return [7, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
        }
        const bytes = new Uint8Array(new Float64Array([n]).buffer);
        // AVM1 stores the two 32-bit halves of a double in reverse order.
        return [6, ...bytes.slice(4, 8), ...bytes.slice(0, 4)];
      }
      default: throw new Error(`Unknown push value ${value.type}`);
    }
  }

  assemble() {
    // Merge consecutive pushes into one action, as Flash does.
    const items = [];
    for (const item of this.items) {
      const last = items.at(-1);
      if (item.push && last?.push) last.push = [...last.push, ...item.push];
      else items.push(item.push ? { push: [...item.push] } : item);
    }
    // A constant pool, as Flash writes one: the most used strings, while the action stays under
    // 64 KB. Functions keep the pool that was current where they were defined.
    const uses = new Map();
    for (const item of items) for (const value of item.push ?? []) if (value.type === 'string') uses.set(value.value, (uses.get(value.value) ?? 0) + 1);
    const pooled = [...uses].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1]).map(([text]) => text);
    this.pool = new Map();
    let poolBytes = 2;
    for (const text of pooled) {
      const size = this.string(text).length;
      if (this.pool.size >= 65535 || poolBytes + size > 65535) break;
      this.pool.set(text, this.pool.size);
      poolBytes += size;
    }
    if (this.pool.size) {
      items.unshift({ code: OP.ConstantPool, data: [this.pool.size & 0xff, this.pool.size >> 8, ...[...this.pool.keys()].flatMap(text => this.string(text))] });
    }
    for (const item of items) {
      if (item.push) item.data = item.push.flatMap(value => this.pushValueBytes(value));
    }
    const size = item => item.label !== undefined ? 0
      : item.jump ? 5
        : item.push ? 3 + item.data.length
          : item.build ? 3 + item.length
            : item.code >= 0x80 ? 3 + (item.data?.length ?? 0) : 1;
    const offsets = new Map();
    let offset = 0;
    for (const item of items) {
      if (item.label !== undefined) offsets.set(item.label, offset);
      item.offset = offset;
      offset += size(item);
    }
    const offsetOf = label => {
      if (!offsets.has(label)) throw new Error(`Unplaced label ${label}`);
      return offsets.get(label);
    };
    const out = [];
    const ui16 = value => [value & 0xff, (value >> 8) & 0xff];
    for (const item of items) {
      if (item.label !== undefined) continue;
      const after = item.offset + size(item);
      if (item.jump) {
        const delta = offsetOf(item.to) - after;
        if (delta < -32768 || delta > 32767) throw new CompileError('Script too long: a jump is more than 32 KB');
        out.push(item.jump, 2, 0, ...ui16(delta & 0xffff));
        continue;
      }
      const code = item.push ? OP.Push : item.code;
      const data = item.build ? item.build(offsetOf, after) : item.data ?? [];
      if (item.build && data.length !== item.length) throw new Error('Sized action length changed');
      out.push(code);
      if (code >= 0x80) out.push(...ui16(data.length), ...data);
    }
    return out;
  }
}

/**
 * Compile a parsed Program. Options: `swfVersion` (default 8); `scenes`: scene name → frame offset
 * for `gotoAndPlay("Scene", frame)`.
 */
export function generate(program, { swfVersion = 8, scenes = null } = {}) {
  const asm = new Assembler(swfVersion);
  const fail = (message, node) => { throw new CompileError(message, node?.line, node?.column); };
  // Break/continue targets, innermost last: { kind, labels, breakTo, continueTo }.
  let targets = [];
  let inFunction = false;
  let argumentsRegister = false; // In a DefineFunction2 that preloads `arguments`.
  let superRegister = 0;

  const op = (code, node) => {
    const minimum = MINIMUM_VERSION[code];
    if (minimum && swfVersion < minimum) fail(`This needs SWF ${minimum} or later (the script is SWF ${swfVersion})`, node);
    asm.op(code);
  };
  const str = value => ({ type: 'string', value: String(value) });
  const num = value => ({ type: 'number', value });
  const UNDEFINED = { type: 'undefined' };
  const pushLiteral = value => {
    if (value === null) asm.push({ type: 'null' });
    else if (value === undefined) asm.push(UNDEFINED);
    else if (typeof value === 'boolean') asm.push({ type: 'boolean', value });
    else if (typeof value === 'number') asm.push(num(value));
    else asm.push(str(value));
  };

  // ---- Statements ----

  function body(statements) {
    // Named functions are defined before the rest of the block, as in Flash.
    for (const statement of statements) if (statement.type === 'FunctionDeclaration') functionDefinition(statement);
    for (const statement of statements) if (statement.type !== 'FunctionDeclaration') emitStatement(statement);
  }

  function findTarget(node, label, forContinue) {
    for (let i = targets.length - 1; i >= 0; i--) {
      const target = targets[i];
      if (target.kind === 'try' || target.kind === 'with') {
        fail(`${forContinue ? 'continue' : 'break'} cannot leave a ${target.kind} block yet`, node);
      }
      if (target.kind === 'function') break;
      const matches = label ? target.labels.includes(label) : (forContinue ? target.continueTo : target.kind !== 'block');
      if (!matches) continue;
      if (forContinue && !target.continueTo) fail(`continue ${label} does not name a loop`, node);
      return target;
    }
    fail(label ? `Unknown label ${label}` : `${forContinue ? 'continue' : 'break'} outside a loop`, node);
  }

  function loop(labels, emit) {
    const breakTo = asm.label(), continueTo = asm.label();
    const target = { kind: 'loop', labels, breakTo, continueTo };
    targets.push(target);
    emit(target);
    targets.pop();
  }

  function emitStatement(node, labels = []) {
    switch (node.type) {
      case 'EmptyStatement': return;
      case 'BlockStatement': body(node.body); return;
      case 'ExpressionStatement': discard(node.expression); return;
      case 'FunctionDeclaration': functionDefinition(node); return;
      case 'VariableDeclaration':
        for (const declaration of node.declarations) {
          asm.push(str(declaration.id.name));
          if (declaration.init) { value(declaration.init); asm.op(OP.DefineLocal); } else asm.op(OP.DefineLocal2);
        }
        return;
      case 'LabeledStatement': {
        const all = [...labels, node.label];
        if (['WhileStatement', 'DoWhileStatement', 'ForStatement', 'ForInStatement', 'LabeledStatement'].includes(node.body.type)) {
          emitStatement(node.body, all);
          return;
        }
        const breakTo = asm.label();
        targets.push({ kind: 'block', labels: all, breakTo });
        emitStatement(node.body);
        targets.pop();
        asm.place(breakTo);
        return;
      }
      case 'IfStatement': {
        const otherwise = asm.label(), end = asm.label();
        condition(node.test);
        asm.op(OP.Not);
        asm.branch(node.alternate ? otherwise : end);
        emitStatement(node.consequent);
        if (node.alternate) {
          asm.jump(end);
          asm.place(otherwise);
          emitStatement(node.alternate);
        }
        asm.place(end);
        return;
      }
      case 'IfFrameLoadedStatement': {
        let bias = 0;
        if (node.scene) {
          const scene = literal(node.scene);
          if (typeof scene !== 'string' || !scenes || !(scene in scenes)) fail('ifFrameLoaded needs an existing scene name', node.scene);
          bias = scenes[scene];
        }
        const frame = literal(node.frame);
        if (Number.isInteger(frame) && frame + bias >= 1 && frame + bias <= 65536) {
          const index = frame + bias - 1;
          asm.op(OP.WaitForFrame, [index & 255, index >> 8, 1]);
        } else {
          value(node.frame);
          if (bias) { asm.push(num(bias)); asm.op(OP.Add2); }
          asm.op(OP.WaitForFrame2, [1]);
        }
        // Skip one short jump when unloaded, independent of how many actions the body contains.
        const loaded = asm.label(), end = asm.label();
        asm.jump(loaded);
        if (node.alternate) emitStatement(node.alternate);
        asm.jump(end);
        asm.place(loaded); emitStatement(node.body); asm.place(end);
        return;
      }
      case 'ClassExtends':
        value(node.child); value(node.parent); op(OP.Extends, node); return;
      case 'ClassImplements':
        argumentsOf(node.interfaces); value(node.child); op(OP.Implements, node); return;
      case 'WhileStatement':
        loop(labels, ({ breakTo, continueTo }) => {
          asm.place(continueTo);
          condition(node.test);
          asm.op(OP.Not);
          asm.branch(breakTo);
          emitStatement(node.body);
          asm.jump(continueTo);
          asm.place(breakTo);
        });
        return;
      case 'DoWhileStatement':
        loop(labels, ({ breakTo, continueTo }) => {
          const top = asm.label();
          asm.place(top);
          emitStatement(node.body);
          asm.place(continueTo);
          condition(node.test);
          asm.branch(top);
          asm.place(breakTo);
        });
        return;
      case 'ForStatement':
        if (node.init?.type === 'VariableDeclaration') emitStatement(node.init);
        else if (node.init) discard(node.init);
        loop(labels, ({ breakTo, continueTo }) => {
          const top = asm.label();
          asm.place(top);
          if (node.test) {
            condition(node.test);
            asm.op(OP.Not);
            asm.branch(breakTo);
          }
          emitStatement(node.body);
          asm.place(continueTo);
          if (node.update) discard(node.update);
          asm.jump(top);
          asm.place(breakTo);
        });
        return;
      case 'ForInStatement': {
        // Enumerate2 pushes null, then every name. Each turn takes one name; null ends the loop.
        // `break` drains the names left on the stack.
        value(node.right);
        op(OP.Enumerate2, node);
        const drain = asm.label(), end = asm.label();
        const target = { kind: 'loop', labels, breakTo: drain, continueTo: asm.label() };
        asm.place(target.continueTo);
        asm.op(OP.StoreRegister, [SCRATCH]);
        asm.push({ type: 'null' });
        asm.op(OP.Equals2);
        asm.branch(end);
        const name = { type: 'register', value: SCRATCH };
        if (node.left.type === 'VariableDeclaration') {
          asm.push(str(node.left.declarations[0].id.name), name);
          asm.op(OP.DefineLocal);
        } else {
          assign(node.left, () => asm.push(name), false);
        }
        targets.push(target);
        emitStatement(node.body);
        targets.pop();
        asm.jump(target.continueTo);
        asm.place(drain);
        asm.push({ type: 'null' });
        asm.op(OP.Equals2);
        asm.op(OP.Not);
        asm.branch(drain);
        asm.place(end);
        return;
      }
      case 'SwitchStatement': {
        const end = asm.label();
        const entries = node.cases.map(() => asm.label());
        value(node.discriminant);
        asm.op(OP.StoreRegister, [SWITCH]);
        asm.op(OP.Pop);
        node.cases.forEach((item, index) => {
          if (!item.test) return;
          asm.push({ type: 'register', value: SWITCH });
          value(item.test);
          op(swfVersion >= 6 ? OP.StrictEquals : OP.Equals2, item);
          asm.branch(entries[index]);
        });
        const fallback = node.cases.findIndex(item => !item.test);
        asm.jump(fallback >= 0 ? entries[fallback] : end);
        targets.push({ kind: 'switch', labels, breakTo: end });
        node.cases.forEach((item, index) => {
          asm.place(entries[index]);
          body(item.consequent);
        });
        targets.pop();
        asm.place(end);
        return;
      }
      case 'BreakStatement': asm.jump(findTarget(node, node.label, false).breakTo); return;
      case 'ContinueStatement': asm.jump(findTarget(node, node.label, true).continueTo); return;
      case 'ReturnStatement':
        if (!inFunction) fail('return is only allowed in a function', node);
        if (node.argument) value(node.argument); else asm.push(UNDEFINED);
        asm.op(OP.Return);
        return;
      case 'ThrowStatement':
        value(node.argument);
        op(OP.Throw, node);
        return;
      case 'TryStatement': {
        if (swfVersion < 7) fail(`try needs SWF 7 or later (the script is SWF ${swfVersion})`, node);
        const tryEnd = asm.label(), catchEnd = asm.label(), finallyEnd = asm.label();
        const name = node.param ? asm.string(node.param.name) : [0];
        const flags = (node.handler ? 1 : 0) | (node.finalizer ? 2 : 0);
        asm.sized(OP.Try, 7 + name.length, (offsetOf, after) => {
          const sizes = [offsetOf(tryEnd) - after, offsetOf(catchEnd) - offsetOf(tryEnd), offsetOf(finallyEnd) - offsetOf(catchEnd)];
          return [flags, ...sizes.flatMap(size => [size & 0xff, size >> 8]), ...name];
        });
        targets.push({ kind: 'try', labels: [] });
        body(node.block.body);
        asm.place(tryEnd);
        if (node.handler) body(node.handler.body);
        asm.place(catchEnd);
        if (node.finalizer) body(node.finalizer.body);
        asm.place(finallyEnd);
        targets.pop();
        return;
      }
      case 'WithStatement': {
        const end = asm.label();
        value(node.object);
        asm.sized(OP.With, 2, (offsetOf, after) => { const size = offsetOf(end) - after; return [size & 0xff, size >> 8]; });
        targets.push({ kind: 'with', labels: [] });
        emitStatement(node.body);
        targets.pop();
        asm.place(end);
        return;
      }
      case 'TellTargetStatement': {
        value(node.target);
        asm.op(OP.SetTarget2);
        emitStatement(node.body);
        asm.op(OP.SetTarget, asm.string(''));
        return;
      }
      default:
        fail(`${node.type} is not supported`, node);
    }
  }

  function functionDefinition(node) {
    const end = asm.label();
    // A function expression always leaves its value, even when it has a name.
    const name = asm.string(node.type === 'FunctionDeclaration' ? node.id.name : '');
    const count = [node.params.length & 0xff, node.params.length >> 8];
    // From SWF 7, DefineFunction2 as Flash writes it: four local registers (the compiler's
    // scratch and switch registers stay local to the call), `arguments` preloaded when used.
    // Parameters stay named variables.
    const modern = swfVersion >= 7;
    const usesArguments = modern && mentionsName(node.body, 'arguments');
    const usesSuper = modern && mentionsName(node.body, 'super');
    const header = modern
      ? [...name, ...count, 4, (usesArguments ? PRELOAD_ARGUMENTS : 0) | (usesSuper ? 0x10 : 0), 0, ...node.params.flatMap(param => [0, ...asm.string(param.name)])]
      : [...name, ...count, ...node.params.flatMap(param => asm.string(param.name))];
    asm.sized(modern ? OP.DefineFunction2 : OP.DefineFunction, header.length + 2, (offsetOf, after) => {
      const size = offsetOf(end) - after;
      if (size > 0xffff) throw new CompileError('Function too long (more than 64 KB)', node.line, node.column);
      return [...header, size & 0xff, size >> 8];
    });
    const saved = [targets, inFunction, argumentsRegister, superRegister];
    targets = [{ kind: 'function' }];
    inFunction = true;
    argumentsRegister = usesArguments;
    superRegister = usesSuper ? (usesArguments ? 2 : 1) : 0;
    body(node.body);
    [targets, inFunction, argumentsRegister, superRegister] = saved;
    asm.place(end);
  }

  /** Whether a function body reads `arguments` (not counting nested functions, which have their own). */
  function mentionsName(statements, name) {
    let found = false;
    const visit = value => {
      if (found || !value || typeof value !== 'object') return;
      if (Array.isArray(value)) { value.forEach(visit); return; }
      if (value.type === 'FunctionDeclaration' || value.type === 'FunctionExpression') return;
      if (value.type === 'Identifier' && value.name === name) { found = true; return; }
      for (const key of Object.keys(value)) if (key !== 'line' && key !== 'column') visit(value[key]);
    };
    visit(statements);
    return found;
  }

  // ---- Expressions ----

  /** Compile a condition (any value; If converts it to a boolean). */
  function condition(node) { value(node); }

  /** Evaluate for side effects only. */
  function discard(node) {
    switch (node.type) {
      case 'AssignmentExpression': assignment(node, false); return;
      case 'UpdateExpression': update(node, false); return;
      case 'SequenceExpression': node.expressions.forEach(discard); return;
      case 'CallExpression': if (call(node, false)) asm.op(OP.Pop); return;
      case 'UnaryExpression':
        if (node.operator === 'void' || node.operator === 'delete') { value(node); asm.op(OP.Pop); return; }
        break;
      default:
    }
    value(node);
    asm.op(OP.Pop);
  }

  function propertyIndex(name) { return CLIP_PROPERTIES.indexOf(name); }

  /** Push the value of `node`. */
  function value(node) {
    switch (node.type) {
      case 'Literal': pushLiteral(node.value); return;
      case 'ThisExpression': asm.push(str('this')); asm.op(OP.GetVariable); return;
      case 'Identifier': {
        if (node.name === 'super' && superRegister) { asm.push({ type: 'register', value: superRegister }); return; }
        if (node.name === 'NaN') { asm.push(num(NaN)); return; }
        if (node.name === 'Infinity') { asm.push(num(Infinity)); return; }
        if (node.name === 'newline') { asm.push(str('\n')); return; }
        if (node.name === 'arguments' && argumentsRegister) { asm.push({ type: 'register', value: ARGUMENTS }); return; }
        const property = propertyIndex(node.name);
        if (property >= 0) { asm.push(str(''), num(property)); asm.op(OP.GetProperty); return; }
        asm.push(str(node.name));
        asm.op(OP.GetVariable);
        return;
      }
      case 'MemberExpression':
        value(node.object);
        memberName(node);
        asm.op(OP.GetMember);
        return;
      case 'ArrayExpression':
        for (let i = node.elements.length - 1; i >= 0; i--) value(node.elements[i]);
        asm.push(num(node.elements.length));
        asm.op(OP.InitArray);
        return;
      case 'ObjectExpression':
        for (const property of node.properties) { asm.push(str(property.key)); value(property.value); }
        asm.push(num(node.properties.length));
        asm.op(OP.InitObject);
        return;
      case 'FunctionExpression': functionDefinition(node); return;
      case 'SequenceExpression':
        node.expressions.slice(0, -1).forEach(discard);
        value(node.expressions.at(-1));
        return;
      case 'AssignmentExpression': assignment(node, true); return;
      case 'UpdateExpression': update(node, true); return;
      case 'CallExpression': if (!call(node, true)) asm.push(UNDEFINED); return;
      case 'NewExpression': {
        argumentsOf(node.arguments);
        if (node.callee.type === 'Identifier') {
          asm.push(str(node.callee.name));
          asm.op(OP.NewObject);
        } else if (node.callee.type === 'MemberExpression') {
          value(node.callee.object);
          memberName(node.callee);
          asm.op(OP.NewMethod);
        } else {
          value(node.callee);
          asm.push(UNDEFINED);
          asm.op(OP.NewMethod);
        }
        return;
      }
      case 'ConditionalExpression': {
        const yes = asm.label(), end = asm.label();
        condition(node.test);
        asm.branch(yes);
        value(node.alternate);
        asm.jump(end);
        asm.place(yes);
        value(node.consequent);
        asm.place(end);
        return;
      }
      case 'LogicalExpression': {
        // Keep the left value when it decides the result, as Flash does.
        const end = asm.label();
        value(node.left);
        asm.op(OP.PushDuplicate);
        if (node.operator === '&&') asm.op(OP.Not);
        asm.branch(end);
        asm.op(OP.Pop);
        value(node.right);
        asm.place(end);
        return;
      }
      case 'BinaryExpression': {
        const ops = BINARY_OPS[node.operator];
        if (!ops) fail(`The ${node.operator} operator is not supported`, node);
        value(node.left);
        value(node.right);
        for (const code of ops) op(code, node);
        return;
      }
      case 'UnaryExpression':
        switch (node.operator) {
          case '!': value(node.argument); asm.op(OP.Not); return;
          case '-':
            if (node.argument.type === 'Literal' && typeof node.argument.value === 'number') { asm.push(num(-node.argument.value)); return; }
            asm.push(num(0)); value(node.argument); asm.op(OP.Subtract); return;
          case '+': value(node.argument); asm.op(OP.ToNumber); return;
          case '~': value(node.argument); asm.push(num(4294967295)); asm.op(OP.BitXor); return;
          case 'typeof': value(node.argument); asm.op(OP.TypeOf); return;
          case 'void': value(node.argument); asm.op(OP.Pop); asm.push(UNDEFINED); return;
          case 'delete':
            if (node.argument.type === 'Identifier') { asm.push(str(node.argument.name)); asm.op(OP.Delete2); return; }
            value(node.argument.object);
            memberName(node.argument);
            asm.op(OP.Delete);
            return;
          default:
        }
        break;
      default:
    }
    fail(`${node.type} is not supported`, node);
  }

  function memberName(node) {
    if (node.computed) value(node.property);
    else asm.push(str(node.property.name));
  }

  function argumentsOf(list) {
    for (let i = list.length - 1; i >= 0; i--) value(list[i]);
    asm.push(num(list.length));
  }

  /**
   * Store into `target` the value pushed by `emitValue`. With `keep`, the stored value is left
   * on the stack (read back from a register, as Flash does).
   */
  function assign(target, emitValue, keep) {
    const finish = () => { if (keep) asm.op(OP.StoreRegister, [SCRATCH]); };
    if (target.type === 'Identifier') {
      const property = propertyIndex(target.name);
      if (property >= 0) {
        asm.push(str(''), num(property));
        emitValue(); finish();
        asm.op(OP.SetProperty);
      } else {
        asm.push(str(target.name));
        emitValue(); finish();
        asm.op(OP.SetVariable);
      }
    } else {
      value(target.object);
      memberName(target);
      emitValue(); finish();
      asm.op(OP.SetMember);
    }
    if (keep) asm.push({ type: 'register', value: SCRATCH });
  }

  /**
   * The current value of a read-modify-write target (`+=`, `++`). As in Flash, a member target's
   * object and property name are evaluated again for the read.
   */
  function current(target) { value(target); }

  function assignment(node, keep) {
    if (node.operator === '=') {
      assign(node.left, () => value(node.right), keep);
      return;
    }
    const operator = node.operator.slice(0, -1);
    assign(node.left, () => {
      current(node.left);
      value(node.right);
      for (const code of BINARY_OPS[operator]) op(code, node);
    }, keep);
  }

  function update(node, keep) {
    const step = node.operator === '++' ? OP.Increment : OP.Decrement;
    if (node.prefix || !keep) {
      assign(node.argument, () => { current(node.argument); asm.op(step); }, keep);
      return;
    }
    // Postfix with its value used: the old value is the result.
    assign(node.argument, () => {
      current(node.argument);
      asm.op(OP.StoreRegister, [SCRATCH]);
      asm.op(step);
    }, false);
    asm.push({ type: 'register', value: SCRATCH });
  }

  /** Compile a call. Returns whether it pushed a value. */
  function call(node, wantValue) {
    const { callee } = node;
    if (callee.type === 'Identifier' && !callee.parenthesized && !(callee.name === 'super' && superRegister)) {
      const builtin = BUILTINS[callee.name];
      if (builtin) return builtin(node.arguments, node, wantValue);
      argumentsOf(node.arguments);
      asm.push(str(callee.name));
      asm.op(OP.CallFunction);
      return true;
    }
    argumentsOf(node.arguments);
    if (callee.type === 'MemberExpression') {
      value(callee.object);
      memberName(callee);
    } else {
      value(callee);
      asm.push(UNDEFINED);
    }
    asm.op(OP.CallMethod);
    return true;
  }

  // ---- Global functions that are actions ----

  const literal = node => node?.type === 'Literal' ? node.value : node?.type === 'UnaryExpression' && node.operator === '-' && typeof node.argument.value === 'number' ? -node.argument.value : undefined;
  const arity = (args, node, name, min, max = min) => {
    if (args.length < min || args.length > max) fail(`${name} takes ${min === max ? min : `${min} to ${max}`} argument${max === 1 ? '' : 's'}`, node);
  };
  const action = (name, code, count) => (args, node) => {
    arity(args, node, name, count);
    args.forEach(value);
    op(code, node);
    return false;
  };
  const valueAction = (name, code, count) => (args, node) => {
    arity(args, node, name, count);
    args.forEach(value);
    op(code, node);
    return true;
  };
  const levelTarget = level => {
    const n = literal(level);
    if (typeof n === 'number') { asm.push(str(`_level${n}`)); return; }
    asm.push(str('_level'));
    value(level);
    asm.op(OP.Add2);
  };
  const methodFlag = (method, node) => {
    if (!method) return 0;
    const text = literal(method);
    if (typeof text !== 'string' || !/^(get|post)$/i.test(text)) fail('The method must be "GET" or "POST"', node);
    return /^get$/i.test(text) ? 1 : 2;
  };
  const goto = play => (args, node) => {
    const name = play ? 'gotoAndPlay' : 'gotoAndStop';
    arity(args, node, name, 1, 2);
    const frame = args.at(-1);
    let bias = null;
    if (args.length === 2) {
      const scene = literal(args[0]);
      if (typeof scene !== 'string') fail(`${name}: the scene must be a name in quotes`, args[0]);
      if (!scenes || !(scene in scenes)) fail(`${name}: no scene named "${scene}"`, args[0]);
      bias = scenes[scene];
    }
    const constant = literal(frame);
    if (typeof constant === 'number' && Number.isInteger(constant) && constant >= 1 && bias === null) {
      asm.op(OP.GotoFrame, [(constant - 1) & 0xff, (constant - 1) >> 8]);
      if (play) asm.op(OP.Play);
    } else if (typeof constant === 'string' && bias === null) {
      asm.op(OP.GotoLabel, asm.string(constant));
      if (play) asm.op(OP.Play);
    } else {
      value(frame);
      asm.op(OP.GotoFrame2, bias === null ? [play ? 1 : 0] : [(play ? 1 : 0) | 2, bias & 0xff, bias >> 8]);
    }
    return false;
  };
  const load = (name, { variables, level }) => (args, node) => {
    arity(args, node, name, 2, 3);
    value(args[0]);
    if (level) levelTarget(args[1]); else value(args[1]);
    asm.op(OP.GetURL2, [(variables ? 0x80 : 0) | (level ? 0 : 0x40) | methodFlag(args[2], node)]);
    return false;
  };
  const BUILTINS = {
    trace: action('trace', OP.Trace, 1),
    stop: action('stop', OP.Stop, 0),
    play: action('play', OP.Play, 0),
    nextFrame: action('nextFrame', OP.NextFrame, 0),
    prevFrame: action('prevFrame', OP.PrevFrame, 0),
    stopAllSounds: action('stopAllSounds', OP.StopSounds, 0),
    toggleHighQuality: action('toggleHighQuality', OP.ToggleQuality, 0),
    stopDrag: action('stopDrag', OP.StopDrag, 0),
    removeMovieClip: action('removeMovieClip', OP.RemoveSprite, 1),
    call: action('call', OP.CallFrame, 1),
    random: valueAction('random', OP.RandomNumber, 1),
    getTimer: valueAction('getTimer', OP.GetTime, 0),
    int: valueAction('int', OP.ToInteger, 1),
    chr: valueAction('chr', OP.Chr, 1),
    ord: valueAction('ord', OP.Ord, 1),
    mbchr: valueAction('mbchr', OP.MBAsciiToChar, 1),
    mbord: valueAction('mbord', OP.MBCharToAscii, 1),
    length: valueAction('length', OP.StringLength, 1),
    mblength: valueAction('mblength', OP.MBStringLength, 1),
    substring: valueAction('substring', OP.StringExtract, 3),
    mbsubstring: valueAction('mbsubstring', OP.MBStringExtract, 3),
    targetPath: valueAction('targetPath', OP.TargetPath, 1),
    eval: valueAction('eval', OP.GetVariable, 1),
    gotoAndPlay: goto(true),
    gotoAndStop: goto(false),
    getVersion(args, node) {
      arity(args, node, 'getVersion', 0);
      asm.push(str('/:$version'));
      asm.op(OP.GetVariable);
      return true;
    },
    set(args, node) {
      arity(args, node, 'set', 2);
      value(args[0]);
      value(args[1]);
      asm.op(OP.SetVariable);
      return false;
    },
    getURL(args, node) {
      arity(args, node, 'getURL', 1, 3);
      const url = literal(args[0]), target = args[1] ? literal(args[1]) : '';
      if (typeof url === 'string' && typeof target === 'string' && !args[2]) {
        asm.op(OP.GetURL, [...asm.string(url), ...asm.string(target)]);
        return false;
      }
      value(args[0]);
      if (args[1]) value(args[1]); else asm.push(str(''));
      asm.op(OP.GetURL2, [methodFlag(args[2], node)]);
      return false;
    },
    fscommand(args, node) {
      arity(args, node, 'fscommand', 1, 2);
      const command = literal(args[0]), parameters = args[1] ? literal(args[1]) : '';
      if (typeof command === 'string' && typeof parameters === 'string') {
        asm.op(OP.GetURL, [...asm.string(`FSCommand:${command}`), ...asm.string(parameters)]);
        return false;
      }
      asm.push(str('FSCommand:'));
      value(args[0]);
      asm.op(OP.Add2);
      if (args[1]) value(args[1]); else asm.push(str(''));
      asm.op(OP.GetURL2, [0]);
      return false;
    },
    loadMovie: load('loadMovie', { variables: false, level: false }),
    loadMovieNum: load('loadMovieNum', { variables: false, level: true }),
    loadVariables: load('loadVariables', { variables: true, level: false }),
    loadVariablesNum: load('loadVariablesNum', { variables: true, level: true }),
    unloadMovie(args, node) {
      arity(args, node, 'unloadMovie', 1);
      asm.push(str(''));
      value(args[0]);
      asm.op(OP.GetURL2, [0x40]);
      return false;
    },
    unloadMovieNum(args, node) {
      arity(args, node, 'unloadMovieNum', 1);
      asm.push(str(''));
      levelTarget(args[0]);
      asm.op(OP.GetURL2, [0]);
      return false;
    },
    duplicateMovieClip(args, node) {
      arity(args, node, 'duplicateMovieClip', 3);
      value(args[0]);
      value(args[1]);
      value(args[2]);
      asm.push(num(16384));
      asm.op(OP.Add2);
      asm.op(OP.CloneSprite);
      return false;
    },
    startDrag(args, node) {
      if (args.length !== 1 && args.length !== 2 && args.length !== 6) fail('startDrag takes 1, 2 or 6 arguments', node);
      if (args.length === 6) {
        args.slice(2).forEach(value);
        asm.push({ type: 'boolean', value: true });
      } else {
        asm.push(num(0));
      }
      if (args[1]) value(args[1]); else asm.push(num(0));
      value(args[0]);
      asm.op(OP.StartDrag);
      return false;
    },
    setProperty(args, node) {
      arity(args, node, 'setProperty', 3);
      value(args[0]);
      clipProperty(args[1]);
      value(args[2]);
      asm.op(OP.SetProperty);
      return false;
    },
    getProperty(args, node) {
      arity(args, node, 'getProperty', 2);
      value(args[0]);
      clipProperty(args[1]);
      asm.op(OP.GetProperty);
      return true;
    },
  };
  function clipProperty(node) {
    const name = node.type === 'Identifier' ? node.name : literal(node);
    const index = propertyIndex(String(name));
    if (index < 0) fail('Expected a clip property such as _x or _alpha', node);
    asm.push(num(index));
  }

  // Wrap builtins so that a value is pushed when the call's value is used.
  for (const [name, emit] of Object.entries(BUILTINS)) {
    BUILTINS[name] = (args, node, wantValue) => {
      const pushed = emit(args, node);
      if (!pushed && wantValue) asm.push(UNDEFINED);
      return pushed || wantValue;
    };
  }

  body(program.body);
  return new Uint8Array([...asm.assemble(), 0]);
}
