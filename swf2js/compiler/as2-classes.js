// AS2 classes publish ordinary AVM1 constructor functions under _global. Their instance
// methods live on the prototype and inherited methods use ActionExtends' super reference.
import { CompileError } from './as2-parser.js';

const id = name => ({ type: 'Identifier', name });
const lit = value => ({ type: 'Literal', value });
const member = (object, name) => ({ type: 'MemberExpression', object, property: id(name), computed: false });
const globalPath = names => names.reduce(member, id('_global'));
const assign = (left, right) => ({ type: 'ExpressionStatement', expression: { type: 'AssignmentExpression', operator: '=', left, right } });
const invoke = (callee, args) => ({ type: 'ExpressionStatement', expression: { type: 'CallExpression', callee, arguments: args } });
const block = body => ({ type: 'BlockStatement', body });
const missing = (target, body) => ({ type: 'IfStatement', test: { type: 'UnaryExpression', operator: '!', argument: target }, consequent: block(body) });
const functionNode = node => ({ ...node, type: 'FunctionExpression', id: null });

export function lowerClasses(program, version) {
  if (!program.body.some(node => ['ImportDeclaration', 'ClassDeclaration'].includes(node.type))) return program;
  const classes = new Map(), imports = new Map(), wildcards = [], packages = new Set();
  for (const node of program.body) {
    if (['ClassDeclaration', 'ImportDeclaration'].includes(node.type) && node.name.length > 1) packages.add(node.name[0]);
    if (node.type === 'ClassDeclaration') {
      if (version < 7) throw new CompileError('Class declarations need SWF 7 or later', node.line, node.column);
      const key = node.name.join('.');
      if (classes.has(key)) throw new CompileError(`Duplicate class ${key}`, node.line, node.column);
      classes.set(key, node);
    }
    if (node.type === 'ImportDeclaration') {
      if (node.name.at(-1) === '*') wildcards.push(node.name.slice(0, -1));
      else imports.set(node.name.at(-1), node.name);
    }
  }
  function resolve(name, owner) {
    if (name.length > 1) return name;
    const packageName = [...(owner?.name.slice(0, -1) ?? []), ...name];
    if (classes.has(packageName.join('.'))) return packageName;
    if (imports.has(name[0])) return imports.get(name[0]);
    for (const prefix of wildcards) {
      const candidate = [...prefix, ...name];
      if (classes.has(candidate.join('.'))) return candidate;
    }
    if (classes.has(name[0])) return name;
    return null;
  }
  function classRef(name, owner) {
    const resolved = resolve(name, owner);
    if (resolved) return globalPath(resolved);
    // A separately compiled class can be provided by an imported package at runtime.
    const prefixes = [...(owner?.name.length > 1 ? [owner.name.slice(0, -1)] : []), ...wildcards];
    return prefixes.reduceRight((fallback, prefix) => ({
      type: 'LogicalExpression', operator: '||', left: globalPath([...prefix, ...name]), right: fallback,
    }), id(name[0]));
  }
  function localsOf(value, names) {
    if (!value || typeof value !== 'object') return;
    if (value.type === 'ClassDeclaration' || value.type === 'ImportDeclaration') return;
    if (value.type === 'FunctionDeclaration') names.add(value.id.name);
    if (value.type === 'FunctionDeclaration' || value.type === 'FunctionExpression') return;
    if (value.type === 'VariableDeclarator') names.add(value.id.name);
    Object.values(value).forEach(child => localsOf(child, names));
  }
  function rewrite(node, ctx) {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(item => rewrite(item, ctx));
    if (node.type === 'Identifier') {
      if (ctx.locals.has(node.name)) return node;
      if (packages.has(node.name)) return globalPath([node.name]);
      const declaring = ctx.fields?.get(node.name);
      if (declaring) return member(declaring.staticOwner || { type: 'ThisExpression' }, node.name);
      const resolved = resolve([node.name], ctx.owner);
      return resolved ? globalPath(resolved) : node;
    }
    if (node.type === 'NewExpression' && node.callee.type === 'Identifier' && !ctx.locals.has(node.callee.name)) {
      return { ...node, callee: classRef([node.callee.name], ctx.owner), arguments: rewrite(node.arguments, ctx) };
    }
    if (node.type === 'MemberExpression' && node.object.type === 'Identifier' &&
        !ctx.locals.has(node.object.name) && !ctx.fields?.has(node.object.name) &&
        !packages.has(node.object.name) && (wildcards.length || ctx.owner?.name.length > 1) &&
        /^[A-Z]/.test(node.object.name)) {
      return { ...node, object: classRef([node.object.name], ctx.owner),
        property: node.computed ? rewrite(node.property, ctx) : node.property };
    }
    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') {
      const locals = new Set(ctx.locals);
      node.params.forEach(param => locals.add(param.name));
      if (node.id) locals.add(node.id.name);
      localsOf(node.body, locals);
      return { ...node, body: rewrite(node.body, { ...ctx, locals }) };
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key,
      key === 'id' || key === 'param' || (key === 'property' && !node.computed) ? value : rewrite(value, ctx)]));
  }

  function lower(node) {
    const target = globalPath(node.name), proto = member(target, 'prototype');
    const fields = new Map(), chain = new Set();
    for (let owner = node; owner && !chain.has(owner); owner = owner.base && classes.get(resolve(owner.base, owner)?.join('.'))) {
      chain.add(owner);
      for (const field of owner.members) {
        if (field.type === 'FunctionDeclaration' && field.id.name === owner.name.at(-1)) continue;
        if (!fields.has(field.id.name)) fields.set(field.id.name, { staticOwner: field.isStatic && globalPath(owner.name) });
      }
    }
    const ctx = { owner: node, fields, locals: new Set() };
    const name = node.name.at(-1);
    const ctor = node.members.find(m => m.type === 'FunctionDeclaration' && m.id.name === name && !m.accessor);
    const constructor = ctor ? rewrite(functionNode(ctor), ctx) : { type: 'FunctionExpression', params: [], body: [] };
    const initializers = node.members.filter(m => m.type === 'VariableDeclarator' && !m.isStatic && m.init)
      .map(m => assign(member({ type: 'ThisExpression' }, m.id.name), rewrite(m.init, ctx)));
    const superIndex = constructor.body.findIndex(s => s.expression?.callee?.name === 'super');
    if (node.base && superIndex < 0) constructor.body.unshift(invoke(id('super'), []));
    constructor.body.splice(node.base ? Math.max(1, superIndex + 1) : 0, 0, ...initializers);
    const body = [assign(target, constructor)];
    if (node.base) body.push({ ...node, type: 'ClassExtends', child: target, parent: classRef(node.base, node) });
    if (node.interfaces.length) body.push({ ...node, type: 'ClassImplements', child: target, interfaces: node.interfaces.map(i => classRef(i, node)) });
    const accessors = new Map(), staticInitializers = [];
    for (const m of node.members) {
      if (m === ctor || node.isInterface) continue;
      const holder = m.isStatic ? target : proto;
      if (m.type === 'VariableDeclarator') {
        if (m.isStatic && m.init) staticInitializers.push(assign(member(holder, m.id.name), rewrite(m.init, ctx)));
      } else if (m.accessor) {
        const key = (m.isStatic ? 'static ' : '') + m.id.name;
        if (!accessors.has(key)) accessors.set(key, { holder, name: m.id.name });
        accessors.get(key)[m.accessor] = rewrite(functionNode(m), ctx);
      } else body.push(assign(member(holder, m.id.name), rewrite(functionNode(m), ctx)));
    }
    for (const a of accessors.values()) body.push(invoke(member(a.holder, 'addProperty'), [lit(a.name), a.get ?? lit(null), a.set ?? lit(null)]));
    body.push(...staticInitializers);
    const setup = [];
    for (let i = 1; i < node.name.length; i++) {
      const ns = globalPath(node.name.slice(0, i));
      setup.push(missing(ns, [assign(ns, { type: 'ObjectExpression', properties: [] })]));
    }
    return [...setup, missing(target, body)];
  }
  const top = { locals: new Set() };
  localsOf(program.body, top.locals);
  const body = [];
  const emitted = new Set(), pending = new Set();
  function emitClass(node) {
    if (emitted.has(node)) return;
    if (pending.has(node)) throw new CompileError('Circular class inheritance', node.line, node.column);
    pending.add(node);
    for (const name of [node.base, ...node.interfaces].filter(Boolean)) {
      const dependency = classes.get(resolve(name, node)?.join('.'));
      if (dependency) emitClass(dependency);
    }
    pending.delete(node);
    emitted.add(node);
    body.push(...lower(node));
  }
  for (const node of classes.values()) emitClass(node);
  for (const node of program.body) {
    if (!['ClassDeclaration', 'ImportDeclaration'].includes(node.type)) body.push(rewrite(node, top));
  }
  return { ...program, body };
}
