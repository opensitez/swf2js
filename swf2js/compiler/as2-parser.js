/**
 * @fileoverview ActionScript 1/2 lexer and parser (studiospec/actionscript.md §4).
 *
 * Produces an ESTree-shaped tree with `line`/`column` on every node. Type annotations
 * (`var x:Number`, `function f(a:String):Void`, `catch (e:Error)`) are accepted and dropped, as
 * Flash's compiler does for code generation. Studio extensions: labeled statements, so the
 * decompiler can write control flow that has no plain AS2 form.
 */

export class CompileError extends Error {
  constructor(message, line, column) {
    super(line ? `${message} (line ${line}, column ${column})` : message);
    this.name = 'CompileError';
    this.reason = message;
    this.line = line;
    this.column = column;
  }
}

const KEYWORDS = new Set([
  'break', 'case', 'catch', 'continue', 'default', 'delete', 'do', 'else', 'false', 'finally', 'for',
  'function', 'if', 'in', 'instanceof', 'new', 'null', 'return', 'switch', 'this', 'throw', 'true',
  'try', 'typeof', 'var', 'void', 'while', 'with',
  'class', 'interface', 'extends', 'implements', 'import',
]);

const PUNCTUATORS = [
  '>>>=', '===', '!==', '>>>', '<<=', '>>=',
  '==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>',
  '{', '}', '(', ')', '[', ']', ';', ',', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^', '!', '~', '?', ':', '=', '.',
];

const isIdStart = ch => /[A-Za-z_$\u0080-￿]/.test(ch);
const isIdPart = ch => /[A-Za-z0-9_$\u0080-￿]/.test(ch);

/** Split source into tokens: { type: 'name'|'keyword'|'num'|'string'|'punct'|'eof', value, line, column, newline }. */
export function tokenize(source) {
  const tokens = [];
  let pos = 0, line = 1, lineStart = 0, newline = false;
  const error = message => { throw new CompileError(message, line, pos - lineStart + 1); };
  while (pos < source.length) {
    const ch = source[pos];
    if (ch === '\n') { pos++; line++; lineStart = pos; newline = true; continue; }
    if (/\s/.test(ch)) { pos++; continue; }
    if (ch === '/' && source[pos + 1] === '/') {
      while (pos < source.length && source[pos] !== '\n') pos++;
      continue;
    }
    if (ch === '/' && source[pos + 1] === '*') {
      const end = source.indexOf('*/', pos + 2);
      if (end < 0) error('Unclosed comment');
      for (let i = pos; i < end; i++) if (source[i] === '\n') { line++; lineStart = i + 1; newline = true; }
      pos = end + 2;
      continue;
    }
    // Flash pragmas: `#initclip` blocks are attached by Studio; the markers themselves are ignored.
    if (ch === '#' && (pos === lineStart || /^\s*$/.test(source.slice(lineStart, pos)))) {
      const end = source.indexOf('\n', pos);
      const pragma = source.slice(pos, end < 0 ? source.length : end).trim();
      if (!/^#(initclip|endinitclip)\b/.test(pragma)) error(`${pragma.split(/\s/)[0]} is not supported`);
      pos = end < 0 ? source.length : end;
      continue;
    }
    const start = { line, column: pos - lineStart + 1, newline };
    newline = false;
    if (isIdStart(ch)) {
      let end = pos + 1;
      while (end < source.length && isIdPart(source[end])) end++;
      const word = source.slice(pos, end);
      tokens.push({ type: KEYWORDS.has(word) ? 'keyword' : 'name', value: word, ...start });
      pos = end;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[pos + 1] ?? ''))) {
      const match = /^0[xX][0-9a-fA-F]+/.exec(source.slice(pos)) ?? /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(source.slice(pos));
      const text = match[0];
      if (isIdStart(source[pos + text.length] ?? '')) error(`Invalid number ${text}${source[pos + text.length]}`);
      tokens.push({ type: 'num', value: Number(text), ...start });
      pos += text.length;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let value = '';
      pos++;
      for (;;) {
        if (pos >= source.length || source[pos] === '\n') error('Unclosed string');
        const c = source[pos++];
        if (c === ch) break;
        if (c !== '\\') { value += c; continue; }
        const e = source[pos++];
        const simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };
        if (e in simple) value += simple[e];
        else if (e === 'x' || e === 'u') {
          const digits = e === 'x' ? 2 : 4;
          const hex = source.slice(pos, pos + digits);
          if (!new RegExp(`^[0-9a-fA-F]{${digits}}$`).test(hex)) error(`Invalid escape \\${e}${hex}`);
          value += String.fromCharCode(parseInt(hex, 16));
          pos += digits;
        } else if (e === '\n') { line++; lineStart = pos; }
        else value += e;
      }
      tokens.push({ type: 'string', value, ...start });
      continue;
    }
    const punct = PUNCTUATORS.find(p => source.startsWith(p, pos));
    if (!punct) error(`Unexpected character ${JSON.stringify(ch)}`);
    tokens.push({ type: 'punct', value: punct, ...start });
    pos += punct.length;
  }
  tokens.push({ type: 'eof', value: '', line, column: pos - lineStart + 1, newline: true });
  return tokens;
}

const BINARY_PRECEDENCE = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5,
  '==': 6, '!=': 6, '===': 6, '!==': 6,
  '<': 7, '>': 7, '<=': 7, '>=': 7, instanceof: 7,
  '<<': 8, '>>': 8, '>>>': 8,
  '+': 9, '-': 9, '*': 10, '/': 10, '%': 10,
};
const ASSIGNMENT = new Set(['=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '>>>=', '&=', '|=', '^=']);

/** Parse ActionScript source into a `Program` node. Throws CompileError. */
export function parse(source) {
  const tokens = tokenize(source);
  let index = 0;
  const peek = (offset = 0) => tokens[Math.min(index + offset, tokens.length - 1)];
  const next = () => tokens[index++];
  const at = (value, type) => peek().value === value && (type ? peek().type === type : peek().type === 'punct' || peek().type === 'keyword');
  const fail = (message, token = peek()) => { throw new CompileError(message, token.line, token.column); };
  const describe = token => token.type === 'eof' ? 'end of script' : token.type === 'string' ? 'a string' : `"${token.value}"`;
  // In a list: a comma, or the closing bracket.
  const separator = close => {
    if (at(',')) { next(); return; }
    if (!at(close)) fail(`Expected "," or "${close}" but found ${describe(peek())}`);
  };
  const expect = value => {
    if (!at(value)) fail(`Expected "${value}" but found ${describe(peek())}`);
    return next();
  };
  const node = (type, token, props) => ({ type, line: token.line, column: token.column, ...props });
  const identifier = () => {
    const token = peek();
    if (token.type !== 'name') fail(`Expected a name but found ${describe(token)}`);
    next();
    return node('Identifier', token, { name: token.value });
  };
  // `:Type` or `:mx.controls.Button`, dropped.
  const typeAnnotation = () => {
    if (!at(':')) return;
    next();
    if (peek().type !== 'name' && !at('void') && !at('Function', 'name')) fail('Expected a type name');
    next();
    while (at('.')) { next(); identifier(); }
  };
  // Statement end: a semicolon, or a line break, `}` or the end of the script before the next token.
  const semicolon = () => {
    if (at(';')) { next(); return; }
    if (at('}') || peek().type === 'eof' || peek().newline) return;
    fail(`Expected ";" but found ${describe(peek())}`);
  };

  function program() {
    const body = [];
    while (peek().type !== 'eof') body.push(statement());
    return { type: 'Program', line: 1, column: 1, body };
  }

  function block() {
    const token = expect('{');
    const body = [];
    while (!at('}')) {
      if (peek().type === 'eof') fail('Missing "}"', token);
      body.push(statement());
    }
    next();
    return node('BlockStatement', token, { body });
  }

  function variableDeclaration(token, { inFor = false } = {}) {
    const declarations = [];
    do {
      const id = identifier();
      typeAnnotation();
      let init = null;
      if (at('=')) { next(); init = assignment({ noIn: inFor }); }
      declarations.push(node('VariableDeclarator', id, { id, init }));
    } while (at(',') && next());
    return node('VariableDeclaration', token, { declarations });
  }

  function functionRest(token, { declaration, signature = false }) {
    let id = null;
    if (peek().type === 'name') id = identifier();
    else if (declaration) fail('Expected a function name');
    expect('(');
    const params = [];
    while (!at(')')) {
      params.push(identifier());
      typeAnnotation();
      separator(')');
    }
    next();
    typeAnnotation();
    const body = signature ? (semicolon(), []) : block().body;
    return node(declaration ? 'FunctionDeclaration' : 'FunctionExpression', token, { id, params, body });
  }

  function qualifiedName(wildcard = false) {
    const parts = [identifier().name];
    while (at('.')) {
      next();
      if (wildcard && at('*')) { next(); parts.push('*'); break; }
      parts.push(identifier().name);
    }
    return parts;
  }

  function classDeclaration(token) {
    const name = qualifiedName(), interfaces = [], members = [];
    const isInterface = token.value === 'interface';
    let base = null;
    if (at('extends')) {
      next();
      if (isInterface) { do { interfaces.push(qualifiedName()); } while (at(',') && next()); }
      else base = qualifiedName();
    }
    if (!isInterface && at('implements')) {
      next();
      do { interfaces.push(qualifiedName()); } while (at(',') && next());
    }
    expect('{');
    while (!at('}')) {
      if (at(';')) { next(); continue; }
      let isStatic = false;
      while (peek().type === 'name' && ['public', 'private', 'static'].includes(peek().value)) {
        if (next().value === 'static') isStatic = true;
      }
      const member = peek();
      if (at('var')) {
        next();
        for (const field of variableDeclaration(member).declarations) members.push({ ...field, isStatic });
        semicolon();
      } else if (at('function')) {
        next();
        const accessor = ['get', 'set'].includes(peek().value) && peek(1).type === 'name' ? next().value : null;
        members.push({ ...functionRest(member, { declaration: true, signature: isInterface }), accessor, isStatic });
      } else fail('Expected a class field or method');
    }
    next();
    return node('ClassDeclaration', token, { name, base, interfaces, members, isInterface });
  }

  function statement() {
    const token = peek();
    if (token.type === 'punct') {
      if (token.value === '{') return block();
      if (token.value === ';') { next(); return node('EmptyStatement', token); }
    }
    if (token.type === 'name' && peek(1).value === ':' && peek(1).type === 'punct') {
      next(); next();
      return node('LabeledStatement', token, { label: token.value, body: statement() });
    }
    if (token.type === 'name' && (token.value === 'on' || token.value === 'onClipEvent') && peek(1).value === '(') {
      fail(`${token.value} handlers are set in the object's events, not in script code`);
    }
    if (token.type === 'name' && token.value === 'tellTarget' && peek(1).value === '(') {
      next(); expect('(');
      const target = expression();
      expect(')');
      return node('TellTargetStatement', token, { target, body: statement() });
    }
    if (at('ifFrameLoaded', 'name') && peek(1).value === '(') {
      next();
      const list = args();
      if (list.length < 1 || list.length > 2) fail('ifFrameLoaded takes a frame and an optional scene', token);
      const body = statement();
      const alternate = at('else') ? (next(), statement()) : null;
      return node('IfFrameLoadedStatement', token, { frame: list.at(-1), scene: list.length === 2 ? list[0] : null, body, alternate });
    }
    if (at('dynamic', 'name') && peek(1).value === 'class') { next(); return classDeclaration(next()); }
    if (token.type !== 'keyword') return expressionStatement();
    switch (token.value) {
      case 'var': {
        next();
        const declaration = variableDeclaration(token);
        semicolon();
        return declaration;
      }
      case 'function':
        // A named function at statement level is a declaration; `function () {}()` is not.
        if (peek(1).type === 'name') { next(); return functionRest(token, { declaration: true }); }
        return expressionStatement();
      case 'if': {
        next(); expect('(');
        const test = expression();
        expect(')');
        const consequent = statement();
        let alternate = null;
        if (at('else')) { next(); alternate = statement(); }
        return node('IfStatement', token, { test, consequent, alternate });
      }
      case 'while': {
        next(); expect('(');
        const test = expression();
        expect(')');
        return node('WhileStatement', token, { test, body: statement() });
      }
      case 'do': {
        next();
        const body = statement();
        expect('while'); expect('(');
        const test = expression();
        expect(')');
        if (at(';')) next();
        return node('DoWhileStatement', token, { body, test });
      }
      case 'for': {
        next(); expect('(');
        let init = null;
        if (at('var')) {
          const varToken = next();
          init = variableDeclaration(varToken, { inFor: true });
        } else if (!at(';')) {
          init = expression({ noIn: true });
        }
        if (at('in')) {
          next();
          const right = expression();
          expect(')');
          const left = init;
          if (left.type === 'VariableDeclaration' && (left.declarations.length !== 1 || left.declarations[0].init)) fail('Expected one variable in for…in', left);
          if (left.type !== 'VariableDeclaration' && left.type !== 'Identifier' && left.type !== 'MemberExpression') fail('Invalid for…in variable', left);
          return node('ForInStatement', token, { left, right, body: statement() });
        }
        expect(';');
        const test = at(';') ? null : expression();
        expect(';');
        const update = at(')') ? null : expression();
        expect(')');
        return node('ForStatement', token, { init, test, update, body: statement() });
      }
      case 'break': case 'continue': {
        next();
        let label = null;
        if (peek().type === 'name' && !peek().newline) label = next().value;
        semicolon();
        return node(token.value === 'break' ? 'BreakStatement' : 'ContinueStatement', token, { label });
      }
      case 'return': {
        next();
        let argument = null;
        if (!at(';') && !at('}') && peek().type !== 'eof' && !peek().newline) argument = expression();
        semicolon();
        return node('ReturnStatement', token, { argument });
      }
      case 'throw': {
        next();
        const argument = expression();
        semicolon();
        return node('ThrowStatement', token, { argument });
      }
      case 'try': {
        next();
        const tryBlock = block();
        let param = null, handler = null, finalizer = null;
        if (at('catch')) {
          next(); expect('(');
          param = identifier();
          typeAnnotation();
          expect(')');
          handler = block();
        }
        if (at('finally')) { next(); finalizer = block(); }
        if (!handler && !finalizer) fail('Expected catch or finally');
        return node('TryStatement', token, { block: tryBlock, param, handler, finalizer });
      }
      case 'switch': {
        next(); expect('(');
        const discriminant = expression();
        expect(')'); expect('{');
        const cases = [];
        let hasDefault = false;
        while (!at('}')) {
          const caseToken = peek();
          let test = null;
          if (at('case')) { next(); test = expression(); }
          else if (at('default')) {
            if (hasDefault) fail('A switch can have one default');
            hasDefault = true;
            next();
          } else fail(`Expected case or default but found ${describe(peek())}`);
          expect(':');
          const consequent = [];
          while (!at('case') && !at('default') && !at('}')) {
            if (peek().type === 'eof') fail('Missing "}"', token);
            consequent.push(statement());
          }
          cases.push(node('SwitchCase', caseToken, { test, consequent }));
        }
        next();
        return node('SwitchStatement', token, { discriminant, cases });
      }
      case 'with': {
        next(); expect('(');
        const object = expression();
        expect(')');
        return node('WithStatement', token, { object, body: statement() });
      }
      case 'class': case 'interface':
        next(); return classDeclaration(token);
      case 'import': {
        next(); const name = qualifiedName(true); semicolon();
        return node('ImportDeclaration', token, { name });
      }
      default:
        return expressionStatement();
    }
  }

  function expressionStatement() {
    const token = peek();
    const expr = expression();
    semicolon();
    return node('ExpressionStatement', token, { expression: expr });
  }

  function expression(options = {}) {
    const token = peek();
    const first = assignment(options);
    if (!at(',')) return first;
    const expressions = [first];
    while (at(',')) { next(); expressions.push(assignment(options)); }
    return node('SequenceExpression', token, { expressions });
  }

  function assignment(options = {}) {
    const token = peek();
    const left = conditional(options);
    if (peek().type === 'punct' && ASSIGNMENT.has(peek().value)) {
      const operator = next().value;
      if (left.type !== 'Identifier' && left.type !== 'MemberExpression') fail('Invalid assignment target', left);
      return node('AssignmentExpression', token, { operator, left, right: assignment(options) });
    }
    return left;
  }

  function conditional(options) {
    const token = peek();
    const test = binary(0, options);
    if (!at('?')) return test;
    next();
    const consequent = assignment();
    expect(':');
    return node('ConditionalExpression', token, { test, consequent, alternate: assignment(options) });
  }

  function binary(minimum, options) {
    let left = unary();
    for (;;) {
      const token = peek();
      const operator = token.value;
      const precedence = (token.type === 'punct' || operator === 'instanceof') ? BINARY_PRECEDENCE[operator] : undefined;
      if (precedence === undefined || precedence <= minimum) break;
      if (operator === 'in' && options.noIn) break;
      next();
      const right = binary(precedence, options);
      const type = operator === '&&' || operator === '||' ? 'LogicalExpression' : 'BinaryExpression';
      left = node(type, left, { operator, left, right });
    }
    return left;
  }

  function unary() {
    const token = peek();
    if ((token.type === 'punct' && ['!', '-', '+', '~'].includes(token.value)) || (token.type === 'keyword' && ['typeof', 'void', 'delete'].includes(token.value))) {
      next();
      const argument = unary();
      if (token.value === 'delete' && argument.type !== 'Identifier' && argument.type !== 'MemberExpression') fail('delete needs a variable or a property', argument);
      return node('UnaryExpression', token, { operator: token.value, argument });
    }
    if (token.type === 'punct' && (token.value === '++' || token.value === '--')) {
      next();
      const argument = unary();
      if (argument.type !== 'Identifier' && argument.type !== 'MemberExpression') fail(`${token.value} needs a variable or a property`, argument);
      return node('UpdateExpression', token, { operator: token.value, prefix: true, argument });
    }
    const expr = postfixTarget();
    if (peek().type === 'punct' && (peek().value === '++' || peek().value === '--') && !peek().newline) {
      if (expr.type !== 'Identifier' && expr.type !== 'MemberExpression') fail(`${peek().value} needs a variable or a property`);
      return node('UpdateExpression', token, { operator: next().value, prefix: false, argument: expr });
    }
    return expr;
  }

  function args() {
    expect('(');
    const list = [];
    while (!at(')')) {
      list.push(assignment());
      separator(')');
    }
    next();
    return list;
  }

  function postfixTarget() {
    const token = peek();
    let expr;
    if (at('new')) {
      next();
      // `new a.b.C(…)`: the callee is a member chain without calls.
      let callee = primary();
      while (at('.') || at('[')) callee = member(callee);
      const list = at('(') ? args() : [];
      expr = node('NewExpression', token, { callee, arguments: list });
    } else {
      expr = primary();
    }
    for (;;) {
      if (at('.') || at('[')) expr = member(expr);
      else if (at('(')) expr = node('CallExpression', expr, { callee: expr, arguments: args() });
      else return expr;
    }
  }

  function member(object) {
    if (at('.')) {
      next();
      const token = peek();
      // Any word is a property name after a dot, keywords included (`o.delete`, `xml.new`).
      if (token.type !== 'name' && token.type !== 'keyword') fail('Expected a property name');
      next();
      return node('MemberExpression', object, { object, property: node('Identifier', token, { name: token.value }), computed: false });
    }
    next();
    const property = expression();
    expect(']');
    return node('MemberExpression', object, { object, property, computed: true });
  }

  function primary() {
    const token = peek();
    switch (token.type) {
      case 'num': next(); return node('Literal', token, { value: token.value });
      case 'string': next(); return node('Literal', token, { value: token.value });
      case 'name':
        next();
        if (token.value === 'undefined') return node('Literal', token, { value: undefined });
        return node('Identifier', token, { name: token.value });
      case 'keyword':
        if (token.value === 'true' || token.value === 'false') { next(); return node('Literal', token, { value: token.value === 'true' }); }
        if (token.value === 'null') { next(); return node('Literal', token, { value: null }); }
        if (token.value === 'this') { next(); return node('ThisExpression', token); }
        if (token.value === 'function') { next(); return functionRest(token, { declaration: false }); }
        break;
      case 'punct':
        if (token.value === '(') {
          next();
          const inner = expression();
          expect(')');
          // `(f)()` calls the value of f (CallMethod), not the function named f (CallFunction).
          return { ...inner, parenthesized: true };
        }
        if (token.value === '[') {
          next();
          const elements = [];
          while (!at(']')) {
            elements.push(assignment());
            separator(']');
          }
          next();
          return node('ArrayExpression', token, { elements });
        }
        if (token.value === '{') {
          next();
          const properties = [];
          while (!at('}')) {
            const keyToken = next();
            let key;
            if (keyToken.type === 'name' || keyToken.type === 'keyword' || keyToken.type === 'string') key = String(keyToken.value);
            else if (keyToken.type === 'num') key = String(keyToken.value);
            else fail('Expected a property name', keyToken);
            expect(':');
            properties.push({ key, value: assignment(), line: keyToken.line, column: keyToken.column });
            separator('}');
          }
          next();
          return node('ObjectExpression', token, { properties });
        }
        break;
      default:
    }
    fail(`Unexpected ${describe(token)}`);
  }

  return program();
}
