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
import { hasSwoofBuiltin } from '../../runtime/swflib/flash.js';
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

let _nextAvm2BlockId = 0;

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
function avm2Reflection(abc, instance, cls, classTrait) {
  const { strings, multinames } = abc.constantPool;
  function typeName(index) {
    const name = multinames[index];
    if (!name) return '*';
    if (name.typeBaseIndex !== undefined) {
      return `${typeName(name.typeBaseIndex)}.<${name.typeParameterIndices.map(typeName).join(',')}>`;
    }
    return name.ns ? `${name.ns}::${name.localName}` : name.localName || '*';
  }
  function annotations(trait) {
    return (trait?.metadataIndices || []).map(index => abc.metadata[index]).filter(Boolean)
      .map(({ nameIndex, entries }) => [strings[nameIndex], entries.map(([key, value]) => [strings[key], strings[value]])]);
  }
  function parameters(method) {
    const types = method?.paramTypes || [];
    const required = types.length - (method?.optionalValues?.length || 0);
    return types.map((type, index) => [typeName(type), index >= required]);
  }
  function members(traits) {
    return traits.flatMap(trait => {
      const name = multinames[trait.nameIndex];
      if (!name || name.nsKind !== 0x16 || name.ns) return [];
      const method = abc.methods[trait.methodIndex];
      switch (trait.kind) {
        case 0: case 6: return [[trait.kind, name.localName, typeName(trait.typeNameIndex), annotations(trait)]];
        case 1: return [[1, name.localName, typeName(method?.returnType), annotations(trait), parameters(method)]];
        case 2: return [[2, name.localName, typeName(method?.returnType), annotations(trait)]];
        case 3: return [[3, name.localName, typeName(method?.paramTypes[0]), annotations(trait)]];
        default: return [];
      }
    });
  }
  return [instance.flags, parameters(abc.methods[instance.iinit]), members(instance.traits), members(cls.traits), annotations(classTrait)];
}

export function transpileAvm2(abcData, diagnostics, opts = {}) {
  let abc;
  try {
    abc = new AbcReader(abcData).read();
  } catch (err) {
    diagnostics.error(`ABC parse failed: ${err.message}`, 'transpile');
    return `/* ABC parse failed: ${err.message} */`;
  }

  const cp = abc.constantPool;
  abc.usesDefaultXmlNamespace = abc.methods.some(method => method.flags & 0x40); // SET_DXNS
  const blockId = opts.blockId ?? _nextAvm2BlockId++;
  const blockHash = _hashAbc(abcData);
  const methodTableName = `_avm2MethodTable_${blockHash}_${blockId}`;
  // ABC class indices are block-local. Keep their numeric table local to this
  // ABC instead of sharing `_classes[index]` across unrelated DoABC blocks.
  const classTableName = `_avm2ClassTable_${blockHash}_${blockId}`;
  const namespaceKeys = new NamespaceKeyTable(`_ns${blockHash}_${blockId}`, cp, methodTableName);
  const out = [];
  const classInitializers = [];
  const classScriptScopes = new Map();
  const methodScriptScopes = new Map();
  for (let scriptIndex = 0; scriptIndex < abc.scripts.length; scriptIndex++) {
    for (const trait of abc.scripts[scriptIndex].traits) {
      if ([1, 2, 3, 5].includes(trait.kind) && trait.methodIndex !== undefined) {
        methodScriptScopes.set(trait.methodIndex, scriptIndex);
      } else if (trait.kind === 4 && trait.classIndex !== undefined) {
        classScriptScopes.set(trait.classIndex, scriptIndex);
      }
    }
  }
  for (let classIndex = 0; classIndex < abc.instances.length; classIndex++) {
    const scriptIndex = classScriptScopes.get(classIndex);
    if (scriptIndex === undefined) continue;
    const instance = abc.instances[classIndex];
    const cls = abc.classes[classIndex];
    methodScriptScopes.set(instance.iinit, scriptIndex);
    methodScriptScopes.set(cls.cinit, scriptIndex);
    for (const trait of [...instance.traits, ...cls.traits]) {
      if ([1, 2, 3, 5].includes(trait.kind) && trait.methodIndex !== undefined) {
        methodScriptScopes.set(trait.methodIndex, scriptIndex);
      }
    }
  }
  // Function traits declared inside a method close over that method's script.
  for (let methodIndex = 0; methodIndex < abc.methods.length; methodIndex++) {
    const scriptIndex = methodScriptScopes.get(methodIndex);
    if (scriptIndex === undefined) continue;
    for (const trait of abc.methods[methodIndex].body?.traits || []) {
      if (trait.kind === 5 && trait.methodIndex !== undefined) methodScriptScopes.set(trait.methodIndex, scriptIndex);
    }
  }
  const skeletonOnly = Boolean(opts.skeletonOnly);
  const maxMethods = opts.maxMethods ?? Infinity;
  let transpiledMethodCount = 0;

  // A script owns its global traits and global slot-number space. Preserve
  // that scope separately even when multiple scripts reuse a slot ID.
  const scriptScopeNames = abc.scripts.map((_, i) => `${methodTableName}_script_${i}`);
  const scriptTraits = abc.scripts.map(script => script.traits.flatMap(trait => {
    const multiname = cp.multinames[trait.nameIndex];
    const name = _avm2PropertyName(multiname, `_trait${trait.nameIndex}`, methodTableName);
    if (!name) return [];
    const qualified = _avm2TypeTraitName(multiname, name, methodTableName);
    if ((trait.kind === 0 || trait.kind === 6) && trait.valueIndex && _isNamespaceKind(trait.valueKind)) {
      return [`[${JSON.stringify(name)}, ${trait.slotId || 0}, ${trait.kind}, ${JSON.stringify(qualified)}, ${_namespaceLiteral(cp, trait.valueIndex, methodTableName)}]`];
    }
    if (!trait.slotId || ![0, 4, 5, 6].includes(trait.kind)) return [JSON.stringify(name)];
    const slot = [name, trait.slotId, trait.kind];
    if (trait.kind === 4 && qualified !== name) slot.push(qualified);
    return [JSON.stringify(slot)];
  }));
  if (scriptScopeNames.length) {
    const scopes = scriptTraits.map(traits => `[${traits.join(',')}]`).join(',');
    out.push(`var [${scriptScopeNames.join(', ')}] = _createAvm2ScriptScopes(${JSON.stringify(methodTableName)}, [${scopes}]);`);
  }

  // Disambiguate duplicate class names across packages in the same ABC block
  const seenClasses = new Set();
  const classNames = abc.instances.map((inst, i) => {
    const name = cp.multinames[inst.nameIndex];
    const rawName = name?.localName || `_Class${i}`;
    let safe = _safeClass(rawName);
    if (_avm2UsesNamespaceIdentity(name)) safe += `_abc_${blockHash}_${blockId}_${i}`;
    if (seenClasses.has(safe)) {
      const ns = cp.multinames[inst.nameIndex]?.ns;
      const pkg = ns ? _safeIdent(ns) : '';
      safe = pkg && !seenClasses.has(`${pkg}_${safe}`) ? `${pkg}_${safe}` : `${safe}_${i}`;
    }
    seenClasses.add(safe);
    return safe;
  });

  const emitBody = (method, isCtor, hasSuper, scriptScopeId, isInitializer = false, lexicalClass, ownerClass, instanceMethod = false) => {
    if (!method?.body) return '// native or abstract';
    if (skeletonOnly || transpiledMethodCount >= maxMethods) {
      return '/* body omitted */';
    }
    transpiledMethodCount++;
    const methodIndex = abc.methods.indexOf(method);
    const scopeId = scriptScopeId ?? methodScriptScopes.get(methodIndex) ?? 0;
    return transpileMethodBody(method, abc, diagnostics, isCtor, hasSuper, methodTableName, classTableName, namespaceKeys, scopeId, isInitializer, lexicalClass, ownerClass, false, instanceMethod);
  };

  // Emit each class as an ES6 class declaration
  for (let i = 0; i < abc.instances.length; i++) {
    const inst = abc.instances[i];
    const cls = abc.classes[i];

    const className = classNames[i];
    const superMn = inst.superNameIndex ? cp.multinames[inst.superNameIndex] : null;
    const superRaw = superMn?.localName || null;
    const superQualified = _avm2TypeTraitName(superMn, superRaw, methodTableName);
    const hasSuper = Boolean(superQualified && superQualified !== 'Object');
    const superBinding = swoofBuiltinBinding(superMn);
    // Unqualified player classes are page globals. Anything else is resolved when
    // the class statement runs, because the name may be a movie class.
    const nativeSuperNames = new Set(['Sprite', 'MovieClip', 'Shape', 'Bitmap', 'DisplayObject',
      'DisplayObjectContainer', 'EventDispatcher', 'ByteArray', 'Point', 'Rectangle', 'Matrix', 'TextField']);
    const superFallback = _avm2UsesNamespaceIdentity(superMn) ? 'Object' : nativeSuperNames.has(superRaw) ? superRaw : `_getlex(${JSON.stringify(superRaw)}) || Object`;
    const extendsClause = !hasSuper ? ''
      : superBinding ? ` extends _swoofPackage(function () { return ${superBinding}; }, function () { return ${superFallback}; })`
      : superQualified !== superRaw
        ? ` extends (_getDefinition(${JSON.stringify(superQualified)}) || ${superFallback})`
        : nativeSuperNames.has(superRaw) ? ` extends ${superRaw}` : ` extends (${superFallback})`;

    const classLines = [];
    classLines.push(`class ${className}${extendsClause} {`);

    const instanceValues = [];
    const instanceSlotNames = Object.create(null);
    const instanceConstSlots = Object.create(null);
    const staticSlots = [];
    const staticSlotNames = Object.create(null);
    const staticConstSlots = Object.create(null);
    const methodLines = [];
    const methodBindings = [];
    const dispatchBindings = [];
    const lexicalStaticNames = cls.traits
      .filter(trait => trait.kind <= 3 || trait.kind === 6)
      .map(trait => _avm2PropertyName(cp.multinames[trait.nameIndex], `_trait${trait.nameIndex}`, methodTableName));
    const emitInstanceBody = (method, isCtor, hasSuper) =>
      emitBody(method, isCtor, hasSuper, undefined, false,
        lexicalStaticNames.length ? className : undefined, className, true);

    const emitStaticBody = (method) => emitBody(method, false, false, undefined, false, undefined, className);

    // Instance traits
    for (const trait of inst.traits) {
      if (trait.kind === 0 || trait.kind === 6) {
        const rawName = _avm2PropertyName(cp.multinames[trait.nameIndex], `_trait${trait.nameIndex}`, methodTableName);
        instanceValues.push(`[${JSON.stringify(rawName)}, ${_slotDefaultLiteral(cp, trait, methodTableName)}]`);
        if (trait.slotId) {
          instanceSlotNames[trait.slotId] = rawName;
          if (trait.kind === 6) instanceConstSlots[trait.slotId] = true;
        }
      } else {
        emitTrait(trait, false, methodLines, abc, cp, emitInstanceBody, hasSuper, methodBindings, dispatchBindings, methodTableName, inst.protectedNsIndex);
      }
    }

    // Static traits
    for (const trait of cls.traits) {
      if (trait.kind === 0 || trait.kind === 6) {
        const rawName = _avm2PropertyName(cp.multinames[trait.nameIndex], `_trait${trait.nameIndex}`, methodTableName);
        if (trait.slotId) {
          staticSlotNames[trait.slotId] = rawName;
          if (trait.kind === 6) staticConstSlots[trait.slotId] = true;
        }
        staticSlots.push(`[${JSON.stringify(rawName)}, ${_slotDefaultLiteral(cp, trait, methodTableName)}]`);
      } else {
        emitTrait(trait, true, methodLines, abc, cp, emitStaticBody, false, methodBindings, dispatchBindings, methodTableName);
      }
    }

    // Constructor
    const ctorMethod = abc.methods[inst.iinit];
    const ctorParams = buildParamList(ctorMethod);
    classLines.push(`  constructor(${ctorParams}) {`);
    const ctorBody = emitInstanceBody(ctorMethod, true, hasSuper);
    classLines.push(indent(ctorBody, 2));
    classLines.push(`  }`);

    classLines.push(...methodLines);
    classLines.push(`}`);
    const classMn = cp.multinames[inst.nameIndex];
    const classRawName = classMn?.localName || className;
    const classMetadata = [];
    if (_avm2UsesNamespaceIdentity(classMn)) {
      classMetadata.push(`definitionKey: ${JSON.stringify(_avm2TypeTraitName(classMn, classRawName, methodTableName))}`);
      classMetadata.push(`propertyKey: ${JSON.stringify(_avm2PropertyName(classMn, classRawName, methodTableName))}`);
    }
    const classTrait = abc.scripts[classScriptScopes.get(i)]?.traits.find(trait => trait.kind === 4 && trait.classIndex === i);
    classMetadata.push(`reflection: ${JSON.stringify(avm2Reflection(abc, inst, cls, classTrait))}`);
    if (classMn?.ns) classMetadata.push(`namespace: ${JSON.stringify(classMn.ns)}`);
    if (inst.flags & 0x01) classMetadata.push('sealed: true');
    if (instanceValues.length) classMetadata.push(`instanceValues: [${instanceValues.join(', ')}]`);
    if (staticSlots.length) classMetadata.push(`staticValues: [${staticSlots.join(', ')}]`);
    if (lexicalStaticNames.length) classMetadata.push(`lexical: ${JSON.stringify(lexicalStaticNames)}`);
    for (const [key, slots] of Object.entries({ instanceSlotNames, staticSlotNames, instanceConstSlots, staticConstSlots })) {
      if (Object.keys(slots).length) classMetadata.push(`${key}: ${JSON.stringify(slots)}`);
    }
    if (superQualified === 'Object') classMetadata.push('objectDispatchBase: true');
    if (dispatchBindings.length) classMetadata.push(`dispatch: ${JSON.stringify(dispatchBindings)}`);
    const metadata = classMetadata.length ? `, { ${classMetadata.join(', ')} }` : '';
    classLines.push(`_registerAvm2Class(${className}, ${classTableName}, ${i}, ${JSON.stringify(classRawName)}${metadata});`);
    const protectedNamespace = cp.namespaces[inst.protectedNsIndex];
    if (protectedNamespace?.kind === 0x18) {
      const prefix = _avm2PropertyName({
        nsKind: 0x18, nsIndex: inst.protectedNsIndex, ns: cp.strings[protectedNamespace.nameIndex],
      }, '', methodTableName);
      const protectedMembers = new Map();
      const protectedSlots = [];
      for (const trait of inst.traits) {
        const name = cp.multinames[trait.nameIndex];
        if (!name?.localName || name.nsKind !== 0x18 || !_avm2PropertyName(name, '', methodTableName).startsWith(prefix)) continue;
        if (trait.kind === 0 || trait.kind === 6) protectedSlots.push(name.localName);
        else if (trait.kind >= 1 && trait.kind <= 3) {
          protectedMembers.set(name.localName, Boolean((trait.attrs & 0x02) || protectedMembers.get(name.localName)));
        }
      }
      const slots = protectedSlots.length ? `, ${JSON.stringify(protectedSlots)}` : '';
      classLines.push(`_registerAvm2ProtectedTraits(${className}, ${JSON.stringify(prefix)}, ${JSON.stringify([...protectedMembers])}${slots});`);
    }
    const isInterface = Boolean(inst.flags & 0x04);
    if (isInterface || inst.interfaces.length) {
      const interfaces = inst.interfaces.map(index => {
        const name = cp.multinames[index];
        return _avm2TypeTraitName(name, name?.localName || `_mn${index}`, methodTableName);
      });
      const traits = isInterface ? _avm2InterfaceTraits(inst.traits, cp, methodTableName) : null;
      classLines.push(`_registerAvm2Interfaces(${className}, ${JSON.stringify(interfaces)}, ${JSON.stringify(traits)});`);
    }
    if (methodBindings.length) {
      classLines.push(`_registerAvm2Methods(${className}, ${methodTableName}, ${JSON.stringify(methodBindings)});`);
    }
    out.push(classLines.join('\n'));
    const classInitMethod = abc.methods[cls.cinit];
    if (classInitMethod?.body) {
      const body = emitBody(classInitMethod, false, false, undefined, true, undefined, className);
      classInitializers.push(
        `_queueAvm2ClassInitializer(/* ${className} cinit */ function() {\n${indent(body, 1)}\n}.bind(${className}));`
      );
    }
  }

  // Script Class traits shadow the registry during scope lookup. Populate
  // them with their ABC class index before a cinit constructs other classes.
  for (const [scriptIndex, script] of abc.scripts.entries()) {
    for (const trait of script.traits) {
      const className = trait.kind === 4 && classNames[trait.classIndex];
      if (!className) continue;
      const multiname = cp.multinames[trait.nameIndex];
      const name = _avm2PropertyName(multiname, `_trait${trait.nameIndex}`, methodTableName);
      if (!name) continue;
      const qualified = _avm2TypeTraitName(multiname, name, methodTableName);
      const scope = scriptScopeNames[scriptIndex];
      out.push(`_seedScriptTrait(${scope}, ${JSON.stringify(name)}, ${className});`);
      if (qualified !== name) out.push(`_seedScriptTrait(${scope}, ${JSON.stringify(qualified)}, ${className});`);
    }
  }

  // Script method traits are installed by ABC linking, even when their
  // initializer has no bytecode that assigns the method.
  for (const [scriptIndex, script] of abc.scripts.entries()) {
    for (const trait of script.traits) {
      if (trait.kind !== 1) continue;
      const method = abc.methods[trait.methodIndex];
      if (!method?.body) continue;
      const multiname = cp.multinames[trait.nameIndex];
      const name = _avm2PropertyName(multiname, `_trait${trait.nameIndex}`, methodTableName);
      const params = method.paramTypes.map((_, index) => `_l${index + 1}`).join(', ');
      const body = emitBody(method, false, false, scriptIndex);
      const scope = scriptScopeNames[scriptIndex];
      const qualified = multiname?.nsKind === 0x16 && multiname.ns ? `, ${JSON.stringify(multiname.ns + '.' + name)}` : '';
      out.push(`_registerAvm2ScriptMethod(${scope}, ${JSON.stringify(name)}, function(${params}) {\n${indent(body, 1)}\n}${qualified});`);
    }
  }

  // Class declarations and script Class traits now exist before cinit runs.
  out.push(...classInitializers);

  // Script init functions — local0/`this` is the script/global scope in AVM2
  for (let i = 0; i < abc.scripts.length; i++) {
    const script = abc.scripts[i];
    const initMethod = abc.methods[script.init];
    if (initMethod?.body) {
      const body = emitBody(initMethod, false, false, i);
      out.push(
        `_queueAvm2ScriptInitializer(/* script ${i} init */ function() {\n${indent(body, 1)}\n}.bind(${scriptScopeNames[i]}));`
      );
    }
  }

  return [
    `var ${methodTableName} = Object.create(null);`,
    `var ${classTableName} = Object.create(null);`,
    ...namespaceKeys.declarations(),
    ...out,
  ].join('\n\n');
}

// Multiple multinames can share an ordered namespace set, and each may be used
// at many call sites. Store its key prefixes and member name once per ABC.
class NamespaceKeyTable {
  constructor(name, cp, methodTableName) {
    this.name = name;
    this.cp = cp;
    this.methodTableName = methodTableName;
    this.references = new Map();
    this.callReferences = new Map();
    this.lexicalReferences = new Map();
    this.typeReferences = new Map();
    this.sets = new Map();
    this.entries = new Map();
  }

  lookup(index) {
    if (!this.references.has(index)) this.references.set(index, this.buildReference(index));
    return this.references.get(index);
  }

  lexical(index) {
    if (!this.lexicalReferences.has(index)) this.lexicalReferences.set(index, this.buildReference(index, true));
    return this.lexicalReferences.get(index);
  }

  exactType(index) {
    if (this.typeReferences.has(index)) return this.typeReferences.get(index);
    const multiname = this.cp.multinames[index];
    const name = multiname?.localName;
    const namespaces = multiname?.nsSet?.filter(ns => ns.kind)
      .map(ns => ({ ...ns, nsKind: ns.kind, localName: name }));
    const exact = namespaces?.some(_avm2UsesNamespaceIdentity) ? namespaces
      : _avm2UsesNamespaceIdentity(multiname) ? [multiname] : null;
    const reference = name && exact
      ? this.reference(name, [...new Set(exact.map(ns => _avm2TypeTraitName(ns, name, this.methodTableName)))])
      : null;
    this.typeReferences.set(index, reference);
    return reference;
  }

  buildReference(index, lexical = false) {
    const multiname = this.cp.multinames[index];
    const name = multiname?.localName;
    if (!name) return null;
    const builtinNamespace = 'http://adobe.com/AS3/2006/builtin';
    if (!multiname.nsSet) {
      if (multiname.nsKind !== 0x08 || multiname.ns !== builtinNamespace) return null;
      return this.reference(name, [_avm2PropertyName(multiname, name, this.methodTableName), name]);
    }
    const keys = new Set();
    for (const ns of multiname.nsSet) {
      if (ns.kind === 0) continue;
      if (lexical && ns.kind === 0x16 && ns.ns) keys.add(`${ns.ns}.${name}`);
      keys.add(_avm2PropertyName({ ...ns, nsKind: ns.kind, localName: name }, name, this.methodTableName));
      if (ns.kind === 0x08 && ns.ns === builtinNamespace) keys.add(name);
    }
    return this.reference(name, [...keys]);
  }

  call(index) {
    const multiname = this.cp.multinames[index];
    if (multiname?.nsKind !== 0x16 || !multiname.ns || !multiname.localName) return this.lookup(index);
    if (!this.callReferences.has(index)) {
      const name = multiname.localName;
      this.callReferences.set(index, this.reference(name, [`${multiname.ns}.${name}`, name]));
    }
    return this.callReferences.get(index);
  }

  reference(name, keys) {
    if (!keys.length) return null;
    const set = this.prefixSet(keys.map(key => key.slice(0, key.length - name.length)));
    const entry = JSON.stringify([set, name]);
    if (!this.entries.has(entry)) this.entries.set(entry, this.entries.size);
    return `${this.name}(${this.entries.get(entry)})`;
  }

  prefixSet(prefixes) {
    const serialized = JSON.stringify(prefixes);
    if (!this.sets.has(serialized)) this.sets.set(serialized, this.sets.size);
    return this.sets.get(serialized);
  }

  lateSet(multiname) {
    const prefixes = new Set();
    for (const namespace of multiname.nsSet || []) {
      if (!namespace.kind) continue;
      prefixes.add(_avm2PropertyName({ ...namespace, nsKind: namespace.kind }, '', this.methodTableName));
      if (namespace.kind === 0x08 && namespace.ns === 'http://adobe.com/AS3/2006/builtin') prefixes.add('');
    }
    return `${this.name}.prefixes(${this.prefixSet([...prefixes])})`;
  }

  declarations() {
    if (!this.sets.size) return [];
    return [`var ${this.name} = _createAvm2NamespaceKeys(
  [${[...this.sets.keys()].join(',\n   ')}],
  [${[...this.entries.keys()].join(',\n   ')}]
);`];
  }
}

function _hashAbc(data) {
  let hash = 0x811c9dc5;
  for (const byte of data) hash = Math.imul(hash ^ byte, 0x01000193);
  return (hash >>> 0).toString(16);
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
function transpileMethodBody(method, abc, diagnostics, isCtor, hasSuper, methodTableName, classTableName, namespaceKeys, scriptScopeId = 0, isInitializer = false, lexicalClass, ownerClass, capturesOuterScope = false, instanceMethod = false) {
  if (!method?.body) return '// native or abstract';
  try {
    return new Avm2Context(method, abc, diagnostics, isCtor, hasSuper, methodTableName, classTableName, namespaceKeys, scriptScopeId, isInitializer, lexicalClass, ownerClass, capturesOuterScope, instanceMethod).transpile();
  } catch (err) {
    diagnostics.warn(`Method body transpilation failed: ${err.message}`, 'transpile');
    return `// transpilation error: ${err.message}`;
  }
}

/**
 * Emit a single trait (method, getter, setter, slot) into classLines.
 */
function emitTrait(trait, isStatic, classLines, abc, cp, emitBody, hasSuper, methodBindings, dispatchBindings, methodTableName, protectedNsIndex = 0) {
  const mn = cp.multinames[trait.nameIndex];
  if (mn?.ns) {
    // Package/custom namespace noted for debugging; localName used as JS property
  }
  const rawName = _avm2PropertyName(mn, `_trait${trait.nameIndex}`, methodTableName);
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
    const key = propKey.startsWith('[') ? rawName : propKey;
    if (trait.kind === 1) {
      methodBindings.push(isStatic ? [trait.methodIndex, key, true] : [trait.methodIndex, key]);
    }
    if (!isStatic) {
      const protectedUri = cp.strings[cp.namespaces[protectedNsIndex]?.nameIndex];
      const protectedMethod = protectedNsIndex && mn?.nsKind === 0x18 &&
        (mn.nsIndex === protectedNsIndex || (mn.ns && mn.ns === protectedUri));
      const overrides = Boolean(trait.attrs & 0x02);
      const binding = [trait.dispId, key, _avm2TypeTraitName(mn, rawName, methodTableName)];
      if (protectedMethod || trait.kind !== 1 || (!trait.dispId && !overrides)) {
        binding.push(protectedMethod ? mn.localName : null, overrides);
      }
      if (trait.kind !== 1) binding.push(trait.kind);
      dispatchBindings.push(binding);
    }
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

function _isNamespaceKind(kind) {
  return kind === 0x05 || kind === 0x08 || (kind >= 0x16 && kind <= 0x1A);
}

function _namespaceLiteral(cp, index, abcId) {
  const namespace = cp.namespaces[index];
  const uri = cp.strings[namespace?.nameIndex ?? 0] || '';
  const kind = namespace?.kind ?? 0;
  const key = (kind === 0x08 || kind === 0x16) && !uri ? ''
    : kind === 0x16 ? uri + '.' : _avm2PropertyName({ ns: uri, nsKind: kind, nsIndex: index }, '', abcId);
  const prefixes = uri === 'http://adobe.com/AS3/2006/builtin' && kind === 0x08 ? [key, ''] : [key];
  return `_avm2NamespaceConstant(${JSON.stringify(uri)}, ${JSON.stringify(prefixes)}, ${kind})`;
}

function _optionalDefaultLiteral(cp, optional, abcId) {
  const idx = optional.valueIndex;
  switch (optional.kind) {
    case 0x00: return 'undefined';
    case 0x01: return JSON.stringify(cp.strings[idx] ?? '');
    case 0x03: return String(cp.ints[idx] ?? 0);
    case 0x04: return String(cp.uints[idx] ?? 0);
    case 0x05: case 0x08: case 0x16: case 0x17: case 0x18: case 0x19: case 0x1A:
      return _namespaceLiteral(cp, idx, abcId);
    case 0x06: {
      const value = cp.doubles[idx];
      if (Number.isNaN(value)) return 'NaN';
      if (value === Infinity) return 'Infinity';
      if (value === -Infinity) return '-Infinity';
      return String(value);
    }
    case 0x0A: return 'false';
    case 0x0B: return 'true';
    case 0x0C: return 'null';
    default: return 'undefined';
  }
}

function _slotDefaultLiteral(cp, trait, abcId) {
  if (trait.valueIndex) {
    return _optionalDefaultLiteral(cp, { valueIndex: trait.valueIndex, kind: trait.valueKind }, abcId);
  }
  const typeName = cp.multinames[trait.typeNameIndex]?.localName;
  if (typeName === 'int' || typeName === 'uint') return '0';
  if (typeName === 'Number') return 'NaN';
  if (typeName === 'Boolean') return 'false';
  if (!typeName || typeName === '*') return 'undefined';
  if (typeName === 'String' || typeName === 'Object') return 'null';
  return 'null';
}

class Avm2Context {
  constructor(method, abc, diagnostics, isCtor, hasSuper, methodTableName, classTableName, namespaceKeys, scriptScopeId, isInitializer, lexicalClass, ownerClass, capturesOuterScope, instanceMethod) {
    this.method = method;
    this.abc = abc;
    this.cp = abc.constantPool;
    this.diag = diagnostics;
    this.isCtor = isCtor;
    this.isInitializer = isInitializer;
    this.hasSuper = hasSuper;
    this.methodTableName = methodTableName;
    this.classTableName = classTableName;
    this.namespaceKeys = namespaceKeys;
    this.scriptScopeId = scriptScopeId;
    this.lexicalClass = lexicalClass;
    this.ownerClass = ownerClass;
    this.capturesOuterScope = capturesOuterScope;
    this.instanceMethod = instanceMethod;
    this.outerDepth = Math.min(method.body?.initScopeDepth || 0, MAX_STACK_ARGS);
    this.usesOuterScopes = false;
    this.code = method.body?.code ?? new Uint8Array(0);
    /** @type {string[]} */
    this.stack = [];
    /** @type {string[]} */
    this.lines = [];
    /** @type {string[]} - scope object stack */
    this.scopes = [];
    this._tmp = 0;
    this._dynamicStack = false;
    this._stackDepthConflict = false;
    this._locals = method.body?.localCount ?? 4;
    this._paramCount = method.paramTypes?.length ?? 0;
    this._emittedSuper = false;
    /** @type {boolean} Buffer pre-constructsuper `this` on `_pre` (AS3 vs ES6). */
    this._usePreSuper = false;
  }

  /** Receiver for getlocal0: `_pre` until constructsuper runs in extending ctors. */
  _thisRef() {
    if (this._usePreSuper && this._runtimeScopes) return '(_avm2SuperReady ? this : _pre)';
    return this._usePreSuper && !this._emittedSuper ? '_pre' : 'this';
  }

  _classScopeArg(namespaceKeys, globalOnly = false, nameIndex) {
    const name = this.cp.multinames[nameIndex];
    const protectedStatic = name?.nsKind === 0x1A || name?.nsSet?.some(ns => ns.kind === 0x1A);
    const lexicalClass = !globalOnly && (this.lexicalClass || (protectedStatic && this.ownerClass));
    const scriptScope = !globalOnly && !this.capturesOuterScope && this.abc.scripts.length > 1
      ? this._scriptScopeName() : null;
    if (scriptScope) return `, ${lexicalClass || 'undefined'}, ${namespaceKeys || 'undefined'}, ${scriptScope}`;
    if (namespaceKeys) return `, ${lexicalClass || 'undefined'}, ${namespaceKeys}`;
    return lexicalClass ? `, ${lexicalClass}` : '';
  }

  _getlexExpression(name, namespaceKeys, nameIndex, receiver = this._lookupReceiver(), scopes = this._scopeExpression()) {
    const multiname = this.cp.multinames[nameIndex];
    const builtin = swoofBuiltinBinding(multiname);
    if (builtin) {
      const redirect = `_getlexScoped(${JSON.stringify(name)}, ${receiver}, ${scopes}${this._classScopeArg(namespaceKeys, false, nameIndex)})`;
      return `_swoofPackage(function () { return ${builtin}; }, function () { return ${redirect}; })`;
    }
    if (_avm2UsesNamespaceIdentity(multiname)) {
      const exact = _avm2TypeTraitName(multiname, name, this.methodTableName);
      const lexicalClass = this.lexicalClass || (multiname.nsKind === 0x1A && this.ownerClass) || 'undefined';
      return `_getlexScoped(${JSON.stringify(name)}, ${receiver}, ${scopes}, ${lexicalClass}, ${namespaceKeys || 'undefined'}, ${this._scriptScopeExpression()}, false, ${JSON.stringify(exact)})`;
    }
    return `_getlexScoped(${JSON.stringify(name)}, ${receiver}, ${scopes}${this._classScopeArg(namespaceKeys, false, nameIndex)})`;
  }

  _lookupReceiver() {
    return this.capturesOuterScope ? 'null' : this._thisRef();
  }

  _outerScopesExpression() {
    if (!this.capturesOuterScope && !this.outerDepth) return null;
    this.usesOuterScopes = true;
    return '_avm2OuterScopes';
  }

  _scopeExpression() {
    const outer = this._outerScopesExpression();
    if (this._runtimeScopes) return outer ? `${outer}.concat(_avm2Scopes)` : '_avm2Scopes.slice()';
    const local = `[${this.scopes.join(', ')}]`;
    return outer ? (this.scopes.length ? `${outer}.concat(${local})` : outer) : local;
  }

  _scriptScopeName() {
    return `${this.methodTableName}_script_${this.scriptScopeId}`;
  }

  _scriptScopeExpression() {
    return this.abc.scripts.length ? this._scriptScopeName() : 'globalThis';
  }

  _superCall(args) {
    const owner = this.ownerClass;
    return [
      'var _superFrame;',
      `try { super(...(_superFrame = _beginAvm2Super(${owner}, new.target, _pre, [${args.join(', ')}])).args); }`,
      'finally { _endAvm2Super(_superFrame); }',
      ...(this._runtimeScopes && this._usePreSuper ? ['_avm2SuperReady = true;'] : []),
      `_applyAvm2Super(this, ${owner}, new.target, _superFrame);`,
    ];
  }

  transpile() {
    const headerLines = [];
    let firstLocal = this._paramCount + 1;
    if (this.method.flags & 0x04) { // NEED_REST
      headerLines.push(`var _l${firstLocal} = [...arguments].slice(${this._paramCount});`);
      firstLocal++;
    }
    const localDecls = [];
    for (let r = firstLocal; r < this._locals; r++) {
      localDecls.push(`_l${r}`);
    }
    if (localDecls.length > 0) {
      headerLines.push(`var ${localDecls.join(', ')};`);
    }

    const optionalValues = this.method.optionalValues || [];
    const firstOptionalParam = this._paramCount - optionalValues.length + 1;
    for (let i = 0; i < optionalValues.length; i++) {
      const paramIndex = firstOptionalParam + i;
      if (paramIndex < 1) continue;
      const value = _optionalDefaultLiteral(this.cp, optionalValues[i], this.methodTableName);
      headerLines.push(`if (arguments.length < ${paramIndex}) _l${paramIndex} = ${value};`);
    }
    // Incoming integer arguments are converted before bytecode reads the local registers.
    for (let i = 0; i < this._paramCount; i++) {
      const type = this.cp.multinames[this.method.paramTypes[i]];
      if (type?.nsKind !== 0x16 || type.ns || (type.localName !== 'int' && type.localName !== 'uint')) continue;
      const local = `_l${i + 1}`;
      const conversion = type.localName === 'int' ? '| 0' : '>>> 0';
      headerLines.push(`${local} = ${local} ${conversion};`);
    }

    const bytes = this.code;
    const exceptions = (this.method.body?.exceptions ?? []).filter(({ from, to, target }) =>
      from < to && to <= bytes.length && target < bytes.length);
    this._runtimeScopes = exceptions.length > 0;
    this._dynamicStack = this._runtimeScopes;
    const { instructions, blockStarts } = this._collectReachable(bytes, exceptions);

    this.usesDefaultXmlNamespace = this.abc.usesDefaultXmlNamespace ||
      instructions.some(({ op }) => op === ABC.dxns || op === ABC.dxnslate);
    if (this.usesDefaultXmlNamespace) {
      const initial = this.capturesOuterScope ? '(typeof _avm2CapturedDxns === "undefined" ? undefined : _avm2CapturedDxns)'
        : this.ownerClass ? `_avm2ClassDefaultXmlNamespace(${this.ownerClass})` : 'undefined';
      headerLines.push(`var _avm2Dxns = ${initial};`);
    }

    if (this.isCtor && this.hasSuper) {
      const hasConstructSuper = instructions.some(insn => insn.op === ABC.constructsuper);
      // AS3 allows reading/writing slots before constructsuper; ES6 does not.
      headerLines.push(`var _pre = _createAvm2PreSuper(${this.ownerClass}, new.target);`);
      if (!hasConstructSuper) {
        headerLines.push(...this._superCall([]));
        this._emittedSuper = true;
        headerLines.push('_bindAvm2Symbol(this);');
      } else {
        this._usePreSuper = true;
        if (this._runtimeScopes) headerLines.push('var _avm2SuperReady = false;');
      }
    } else if (this.isCtor && !this.hasSuper) {
      headerLines.push(`_initializeAvm2Instance(this, ${this.ownerClass}, new.target);`);
    }

    if (instructions.length === 0) {
      return headerLines.join('\n');
    }

    // Split instructions into basic blocks
    const rawBlocks = this._splitBasicBlocks(instructions, blockStarts);
    let { blocks, maxSpill } = this._simulateBlocks(rawBlocks, exceptions);

    // Malformed or obfuscated ABC can reach a block with different operand
    // stack heights. Static slot names then bind the block to the first path.
    // Re-emit in a runtime stack dispatcher when the CFG proves such a join.
    if (!this._dynamicStack && this._stackDepthConflict) {
      this._dynamicStack = true;
      this._stackDepthConflict = false;
      this._tmp = 0;
      this._emittedSuper = false;
      this.scopes = [];
      ({ blocks, maxSpill } = this._simulateBlocks(rawBlocks));
    }

    if (maxSpill > 0) {
      const stackVars = Array.from({ length: maxSpill }, (_, k) => `_s${k}`);
      headerLines.push(`var ${stackVars.join(', ')};`);
    }
    if (this._dynamicStack) headerLines.push('var _avm2Stack = [];');
    if (this._runtimeScopes) headerLines.push('var _avm2Scopes = [];');

    // A synchronous AVM2 handler cannot yield to the browser while running.
    // Bound basic-block visits so malformed or non-terminating loops return
    // control instead of locking the tab indefinitely.
    headerLines.push('var _avm2CheckBudget = _createAvm2ExecutionBudget();');
    if (!exceptions.length) {
      for (const block of blocks) block.stmts.unshift('_avm2CheckBudget();');
    }

    const entryId = blocks[0]?.id;
    const emitDispatcher = () => this._emitRuntimeStackDispatcher(blocks, entryId, exceptions);
    const structuredLines = this._dynamicStack ? emitDispatcher()
      : structureCfg(blocks, entryId, undefined, emitDispatcher);
    if (this.usesOuterScopes && !this.capturesOuterScope) {
      headerLines.unshift(`var _avm2OuterScopes = _getAvm2OuterScopes(${this.ownerClass || 'null'}, ${this._scriptScopeExpression()}, ${this.outerDepth}, ${this.instanceMethod});`);
    }
    return [...headerLines, ...structuredLines].join('\n');
  }

  _emitRuntimeStackDispatcher(blocks, entryId, exceptions) {
    if (!blocks.length) return [];
    const byId = new Map(blocks.map(block => [block.id, block]));
    const dispatch = [`var _avm2Pc = ${entryId};`, '_avm2Dispatch: while (_avm2Pc !== -1) {'];
    const lines = ['  switch (_avm2Pc) {'];
    for (const block of blocks) {
      lines.push(`    case ${block.id}: {`);
      for (const stmt of block.stmts) lines.push(`      ${stmt}`);
      if (block.term === 'jump' || block.term === 'fallthrough') {
        const next = block.next != null && byId.has(block.next) ? block.next : -1;
        lines.push(`      _avm2Pc = ${next}; break;`);
      } else if (block.term === 'branch') {
        const t = block.trueTarget != null && byId.has(block.trueTarget) ? block.trueTarget : -1;
        const f = block.falseTarget != null && byId.has(block.falseTarget) ? block.falseTarget : -1;
        lines.push(`      _avm2Pc = (${block.cond || 'false'}) ? ${t} : ${f}; break;`);
      } else if (block.term === 'switch') {
        lines.push(`      switch (${block.switchExpr || '0'}) {`);
        for (const entry of block.switchCases || []) {
          const target = entry.target != null && byId.has(entry.target) ? entry.target : -1;
          for (const value of entry.values) lines.push(`        case ${value}:`);
          lines.push(`          _avm2Pc = ${target}; break;`);
        }
        const def = block.switchDefault != null && byId.has(block.switchDefault) ? block.switchDefault : -1;
        lines.push(`        default: _avm2Pc = ${def}; break;`, '      }', '      break;');
      } else {
        if (block.term !== 'return' && block.term !== 'throw') lines.push('      _avm2Pc = -1;');
        lines.push('      break;');
      }
      lines.push('    }');
    }
    lines.push('    default: _avm2Pc = -1; break;', '  }');
    if (!exceptions.length) return [...dispatch, ...lines, '}'];
    dispatch.push('  _avm2CheckBudget();', '  try {', ...lines.map(line => `  ${line}`),
      '  } catch (_avm2Caught) {', '    _avm2Scopes.length = 0;');
    for (const { from, to, target, excType } of exceptions) {
      if (!byId.has(target)) continue;
      const typed = excType ? ` && _isType(_avm2Caught, ${this._typeOperand(excType, undefined, true).expression})` : '';
      dispatch.push(
        `    if (_avm2Pc >= ${from} && _avm2Pc < ${to}${typed}) {`,
        '      _avm2Stack.length = 0;',
        '      _avm2Stack.push(_avm2Caught);',
        `      _avm2Pc = ${target};`,
        '      continue _avm2Dispatch;',
        '    }',
      );
    }
    dispatch.push('    throw _avm2Caught;', '  }', '}');
    return dispatch;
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
      blockStarts.add(exc.from);
      blockStarts.add(exc.to);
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

  _simulateBlocks(rawBlocks, exceptions = []) {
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
    for (const { target } of exceptions) {
      if (rawMap.has(target) && !entryDepth.has(target)) {
        entryDepth.set(target, 1);
        queue.push(target);
      }
    }
    let maxSpill = 0;
    const visitTarget = (target, outDepth) => {
      if (target == null || !rawMap.has(target)) return;
      if (!entryDepth.has(target)) {
        entryDepth.set(target, outDepth);
        queue.push(target);
      } else if (entryDepth.get(target) !== outDepth) {
        this._stackDepthConflict = true;
      }
    };

    while (queue.length > 0) {
      const bid = queue.shift();
      if (simulated.has(bid)) continue;
      const raw = rawMap.get(bid);
      if (!raw) continue;

      const d = entryDepth.get(bid) ?? 0;
      this.stack = this._dynamicStack ? this._createRuntimeStack() : Array.from({ length: d }, (_, k) => `_s${k}`);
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
        visitTarget(bb.next, outDepth);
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
        for (const t of [defTarget, ...switchCases.map(c => c.target)]) visitTarget(t, outDepth);
      } else if (last.isBranch) {
        const target = last.nextPc + last.offset;
        const fall = raw.fallthroughId;
        if (last.opaque === 'taken') {
          this._pop();
          const outDepth = this._spillStack();
          if (outDepth > maxSpill) maxSpill = outDepth;
          bb = { id: bid, stmts: this.lines, term: 'jump', next: rawMap.has(target) ? target : null };
          visitTarget(bb.next, outDepth);
        } else if (last.opaque === 'not-taken') {
          this._pop();
          const outDepth = this._spillStack();
          if (outDepth > maxSpill) maxSpill = outDepth;
          bb = { id: bid, stmts: this.lines, term: 'fallthrough', next: fall };
          visitTarget(fall, outDepth);
        } else {
          const cond = this._branchCond(last);
          const outDepth = this._spillStack();
          if (outDepth > maxSpill) maxSpill = outDepth;
          const tTarget = rawMap.has(target) ? target : null;
          const fTarget = fall !== null && rawMap.has(fall) ? fall : null;
          bb = { id: bid, stmts: this.lines, term: 'branch', cond, trueTarget: tTarget, falseTarget: fTarget };
          for (const t of [fTarget, tTarget]) visitTarget(t, outDepth);
        }
      } else {
        this._emitInstruction(last);
        const outDepth = this._spillStack();
        if (outDepth > maxSpill) maxSpill = outDepth;
        const nxt = raw.fallthroughId !== null && rawMap.has(raw.fallthroughId) ? raw.fallthroughId : null;
        bb = { id: bid, stmts: this.lines, term: 'fallthrough', next: nxt };
        visitTarget(nxt, outDepth);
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

  _branchCond(insn) {
    switch (insn.op) {
      case ABC.iftrue:     return _simplifyCond(this._pop());
      case ABC.iffalse:    return _negateCond(this._pop());
      case ABC.ifeq:       { const b = this._pop(); const a = this._pop(); return `_avm2Equals(${a}, ${b})`; }
      case ABC.ifne:       { const b = this._pop(); const a = this._pop(); return `!_avm2Equals(${a}, ${b})`; }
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
        this.stack.push(_namespaceLiteral(this.cp, insn.a, this.methodTableName));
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
        if (this._dynamicStack) {
          const value = this._pop();
          this.stack.push(value, value);
          return false;
        }
        // dup copies a value, so a deferred read must only run once even
        // when a following instruction updates its source before either use.
        if (!/^(?:_[lst]\d+|this|_pre|undefined|null|true|false|NaN|[-\d.]+)$/.test(v)) {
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
      case ABC.setlocal1: case ABC.setlocal2: case ABC.setlocal3:
      case ABC.setlocal: {
        const local = op === ABC.setlocal ? insn.a : op - ABC.setlocal0;
        const value = this._pop();
        if (local !== 0) {
          this._preserveStackBeforeLocalWrite(local);
          this.lines.push(`_l${local} = ${value};`);
        }
        return false;
      }
      case ABC.kill:
        if (insn.a !== 0) {
          this._preserveStackBeforeLocalWrite(insn.a);
          this.lines.push(`_l${insn.a} = undefined;`);
        }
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
      case ABC.inclocal:
        if (insn.a !== 0) {
          this._preserveStackBeforeLocalWrite(insn.a);
          this.lines.push(`_l${insn.a}++;`);
        }
        return false;
      case ABC.declocal:
        if (insn.a !== 0) {
          this._preserveStackBeforeLocalWrite(insn.a);
          this.lines.push(`_l${insn.a}--;`);
        }
        return false;
      case ABC.inclocal_i:
        if (insn.a !== 0) {
          this._preserveStackBeforeLocalWrite(insn.a);
          this.lines.push(`_l${insn.a} = (_l${insn.a}|0) + 1;`);
        }
        return false;
      case ABC.declocal_i:
        if (insn.a !== 0) {
          this._preserveStackBeforeLocalWrite(insn.a);
          this.lines.push(`_l${insn.a} = (_l${insn.a}|0) - 1;`);
        }
        return false;

      // --- Comparison ---
      case ABC.equals: {
        const right = this._pop(), left = this._pop();
        this.stack.push(`_avm2Equals(${left}, ${right})`);
        return false;
      }
      case ABC.strictequals:  this._binop('==='); return false;
      case ABC.lessthan:      this._binop('<'); return false;
      case ABC.lessequals:    this._binop('<='); return false;
      case ABC.greaterthan:   this._binop('>'); return false;
      case ABC.greaterequals: this._binop('>='); return false;
      case ABC.in: {
        const object = this._pop();
        const key = this._pop();
        this.stack.push(`_avm2In(${key}, ${object})`);
        return false;
      }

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
      case ABC.pushwith: {
        const value = this._pop();
        if (this._runtimeScopes) {
          this.lines.push(`_avm2Scopes.push(_convertObject(${value}));`);
          return false;
        }
        const scope = this._tmpVar();
        this.lines.push(`var ${scope} = ${value};`);
        this.scopes.push(scope);
        return false;
      }
      case ABC.popscope:
        if (this._runtimeScopes) this.lines.push('_avm2Scopes.pop();');
        else this.scopes.pop();
        return false;
      case ABC.getscopeobject:
        this.stack.push(this._runtimeScopes ? `_avm2Scopes[${insn.a}]` : this.scopes[insn.a] ?? 'globalThis');
        return false;
      case ABC.getouterscope: {
        const outer = this._outerScopesExpression();
        this.stack.push(outer ? `${outer}[${insn.a}]` : 'undefined');
        return false;
      }
      case ABC.getglobalscope: {
        const outer = this._outerScopesExpression();
        const fallback = this._runtimeScopes ? `(_avm2Scopes[0] ?? ${this._scriptScopeExpression()})`
          : this.scopes[0] || this._scriptScopeExpression();
        this.stack.push(outer ? `(${outer}[0] ?? ${fallback})` : fallback);
        return false;
      }

      // --- Property access ---
      case ABC.getproperty: {
        const xml = this._popXmlSelector(insn.a);
        if (xml) {
          this.stack.push(`_avm2E4XProperty(${this._pop()}, "get", ${xml}${this._xmlNamespaceArg(true)})`);
          return false;
        }
        const late = this._popRuntimeName(insn.a);
        const key = late ? '""' : this._popMultinameAccess(insn.a, true);
        const obj = this._pop();
        const candidates = this.namespaceKeys.lookup(insn.a);
        if (late) {
          this.stack.push(`_avm2GetLateProperty(${obj}, [${late}], ${this._xmlUris(insn.a)}${this._xmlNamespaceArg()})`);
          return false;
        }
        const name = candidates ? JSON.stringify(this.cp.multinames[insn.a]?.localName || '') : key;
        this.stack.push(this.usesDefaultXmlNamespace
          ? `_avm2NamedXmlProperty(${obj}, "get", ${name}, ${candidates || 'null'}, ${JSON.stringify(this.cp.multinames[insn.a]?.localName || '')}, ${this._xmlUris(insn.a)}, _avm2Dxns)`
          : `_avm2GetProperty(${obj}, ${name}${candidates ? `, ${candidates}` : ''})`);
        return false;
      }
      case ABC.setproperty:
      case ABC.initproperty: {
        const val = this._pop();
        const xml = this._popXmlSelector(insn.a);
        if (xml) {
          this.lines.push(`_avm2E4XProperty(${this._pop()}, "set", ${xml}, ${val}${this._xmlNamespaceArg()});`);
          return false;
        }
        const late = this._popRuntimeName(insn.a);
        const prop = late ? '' : this._popMultinameAccess(insn.a);
        const obj = this._pop();
        // Pre-super ctor body writes go to `_pre`.
        const candidates = this.namespaceKeys.lookup(insn.a);
        if (late) {
          const extra = this.usesDefaultXmlNamespace ? `, ${this._xmlUris(insn.a)}, _avm2Dxns` : '';
          this.lines.push(`_avm2SetLateProperty(${obj}, [${late}], ${val}${extra});`);
        } else if (this.usesDefaultXmlNamespace) {
          const name = this.cp.multinames[insn.a]?.localName || '';
          const key = candidates ? JSON.stringify(name) : this._popMultinameAccess(insn.a, true);
          this.lines.push(`_avm2NamedXmlProperty(${obj === 'this' ? '(this || globalThis)' : obj}, "set", ${key}, ${candidates || 'null'}, ${JSON.stringify(name)}, ${this._xmlUris(insn.a)}, _avm2Dxns, ${val});`);
        } else if (candidates) {
          this.lines.push(`_avm2SetProperty(${obj}, ${JSON.stringify(this.cp.multinames[insn.a]?.localName || '')}, ${val}, ${candidates});`);
        } else if (obj === '_pre') {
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
        const xml = this._popXmlSelector(insn.a);
        if (xml) {
          this.stack.push(`_avm2E4XProperty(${this._pop()}, "delete", ${xml}${this._xmlNamespaceArg(true)})`);
          return false;
        }
        const late = this._popRuntimeName(insn.a);
        const prop = late ? '' : this._popMultinameAccess(insn.a);
        const obj = this._pop();
        const candidates = this.namespaceKeys.lookup(insn.a);
        if (late) {
          this.stack.push(`_avm2DeleteLateProperty(${obj}, [${late}], ${this._xmlUris(insn.a)}${this._xmlNamespaceArg()})`);
          return false;
        }
        if (this.usesDefaultXmlNamespace) {
          const name = this.cp.multinames[insn.a]?.localName || '';
          const key = candidates ? JSON.stringify(name) : this._popMultinameAccess(insn.a, true);
          this.stack.push(`_avm2NamedXmlProperty(${obj}, "delete", ${key}, ${candidates || 'null'}, ${JSON.stringify(name)}, ${this._xmlUris(insn.a)}, _avm2Dxns)`);
          return false;
        }
        this.stack.push(candidates
          ? `_avm2DeleteProperty(${obj}, ${JSON.stringify(this.cp.multinames[insn.a]?.localName || '')}, ${candidates})`
          : `delete (${obj})${prop}`);
        return false;
      }
      case ABC.deletepropertylate: {
        const key = this._pop();
        const obj = this._pop();
        this.stack.push(`delete (${obj})[${key}]`);
        return false;
      }
      case ABC.getsuper: {
        const key = this._popSuperAccess(insn.a, true);
        const obj = this._pop();
        this.stack.push(this.hasSuper
          ? `_avm2BindMethod(${obj}, super[${key}])`
          : `_avm2GetProperty(${obj}, ${key})`);
        return false;
      }
      case ABC.setsuper: {
        const val = this._pop();
        const prop = this._popSuperAccess(insn.a);
        const obj = this._pop();
        this.lines.push(this.hasSuper ? `super${prop} = ${val};` : `(${obj})${prop} = ${val};`);
        return false;
      }
      case ABC.getdescendants: {
        const selector = this._popXmlSelector(insn.a, true);
        this.stack.push(`_avm2E4XProperty(${this._pop()}, "descendants", ${selector}${this._xmlNamespaceArg(true)})`);
        return false;
      }
      case ABC.getslot: {
        const obj = this._pop();
        this.stack.push(`_getSlot(${obj}, ${insn.a})`);
        return false;
      }
      case ABC.setslot: {
        const val = this._pop();
        const obj = this._pop();
        this.lines.push(`_setSlot(${obj}, ${insn.a}, ${val}, ${(this.isCtor || this.isInitializer) ? 'true' : 'false'});`);
        return false;
      }
      case ABC.getglobalslot:
        this.stack.push(`_getGlobalSlot(${JSON.stringify(this.methodTableName)}, ${this.scriptScopeId}, ${insn.a})`);
        return false;
      case ABC.setglobalslot: {
        const val = this._pop();
        this.lines.push(`_setGlobalSlot(${JSON.stringify(this.methodTableName)}, ${this.scriptScopeId}, ${insn.a}, ${val});`);
        return false;
      }

      // --- Find property ---
      case ABC.findpropstrict:
      case ABC.findpropglobalstrict: {
        const late = this._popRuntimeName(insn.a);
        const name = late ? '""' : JSON.stringify(this._multinameLookupName(insn.a));
        const candidates = late ? `_avm2RuntimeKeys(${late})` : this.namespaceKeys.lexical(insn.a);
        const globalOnly = op === ABC.findpropglobalstrict;
        const scopes = globalOnly ? '[]' : this._scopeExpression();
        const receiver = globalOnly ? 'globalThis' : this._lookupReceiver();
        this.stack.push(`_findProp(${name}, ${receiver}, ${scopes}, true, ${globalOnly}${this._classScopeArg(candidates, globalOnly, insn.a)})`);
        return false;
      }
      case ABC.findproperty:
      case ABC.findpropglobal:
      case ABC.finddef: {
        const late = this._popRuntimeName(insn.a);
        const name = late ? '""' : JSON.stringify(this._multinameLookupName(insn.a));
        const candidates = late ? `_avm2RuntimeKeys(${late})` : this.namespaceKeys.lexical(insn.a);
        const globalOnly = op === ABC.findpropglobal || op === ABC.finddef;
        const strict = op === ABC.finddef;
        const scopes = globalOnly ? '[]' : this._scopeExpression();
        const receiver = globalOnly ? 'globalThis' : this._lookupReceiver();
        this.stack.push(`_findProp(${name}, ${receiver}, ${scopes}, ${strict}, ${globalOnly}${this._classScopeArg(candidates, globalOnly, insn.a)})`);
        return false;
      }
      case ABC.getlex: {
        const kind = this.cp.multinames[insn.a]?.kind;
        if (kind === 0x0D || kind === 0x0E) {
          const selector = this._popXmlSelector(insn.a);
          this.stack.push(`_avm2GetLexicalXmlAttribute(${this._scopeExpression()}, ${selector})`);
          return false;
        }
        if (this.cp.multinames[insn.a]?.kind === 0x1D) {
          this.stack.push(this._typeOperand(insn.a).expression);
          return false;
        }
        const late = this._popRuntimeName(insn.a);
        const name = late ? '' : this._multiname(insn.a);
        this.stack.push(this._getlexExpression(name, late ? `_avm2RuntimeKeys(${late})` : this.namespaceKeys.lexical(insn.a), insn.a));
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
        const traits = (this.method.body?.traits || []).filter(trait => trait.kind === 0 || trait.kind === 6);
        const explicitIds = new Set(traits.map(trait => trait.slotId).filter(Boolean));
        let nextId = 1;
        const slots = traits.map(trait => {
          const rawName = _avm2PropertyName(this.cp.multinames[trait.nameIndex], `_trait${trait.nameIndex}`, this.methodTableName);
          while (explicitIds.has(nextId)) nextId++;
          const slotId = trait.slotId || nextId++;
          return `[${slotId}, ${JSON.stringify(rawName)}, ${_slotDefaultLiteral(this.cp, trait, this.methodTableName)}]`;
        });
        this.lines.push(`var ${tmp} = _createAvm2Activation([${slots.join(', ')}]);`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.newcatch: {
        const entry = this.method.body?.exceptions[insn.a];
        const key = entry?.varName ? _avm2PropertyName(this.cp.multinames[entry.varName], `_catch${entry.varName}`, this.methodTableName) : null;
        const slots = key === null ? '' : `[1, ${JSON.stringify(key)}, ${_slotDefaultLiteral(this.cp, { typeNameIndex: entry.excType }, this.methodTableName)}]`;
        this.stack.push(`_createAvm2Activation([${slots}])`);
        return false;
      }
      case ABC.newclass: {
        this._pop(); // emitted classes already resolve their base at registration
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = _captureAvm2ClassScopes(${this.classTableName}[${insn.a}], ${this._scopeExpression()}${this._xmlNamespaceArg()});`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.newfunction: {
        const m = this.abc.methods[insn.a];
        const params = buildParamList(m);
        const body = m?.body
          ? transpileMethodBody(m, this.abc, this.diag, false, false, this.methodTableName, this.classTableName, this.namespaceKeys,
            this.scriptScopeId, false, this.lexicalClass, this.ownerClass, true)
          : '// empty';
        const tmp = this._tmpVar();
        const dxnsParameter = this.usesDefaultXmlNamespace ? ', _avm2CapturedDxns' : '';
        this.lines.push(`var ${tmp} = (function(_avm2OuterScopes${dxnsParameter}) { return function(${params}) {\n${indent(body, 1)}\n}; })(${this._scopeExpression()}${this._xmlNamespaceArg()});`);
        this.stack.push(tmp);
        return false;
      }

      // --- Construct / Call ---
      case ABC.construct: {
        const args = this._popN(insn.a);
        const ctor = this._pop();
        this.stack.push(this._constructExpression(ctor, args));
        return false;
      }
      case ABC.constructsuper: {
        const args = this._popN(insn.a);
        this._pop(); // receiver
        if (this.hasSuper && (this._runtimeScopes || !this._emittedSuper)) {
          this.lines.push(...this._superCall(args));
          this._emittedSuper = true;
          if (this._usePreSuper) {
            if (this._runtimeScopes) this.lines.push('_avm2Scopes = _avm2Scopes.map(scope => scope === _pre ? this : scope);');
            else for (const scope of this.scopes) this.lines.push(`if (${scope} === _pre) ${scope} = this;`);
          }
          // Flash attaches a linked symbol's frame children before its AS3
          // constructor body accesses them. The callback maps this class name
          // back to its SymbolClass character and binds those child instances.
          this.lines.push('_bindAvm2Symbol(this);');
        }
        return false;
      }
      case ABC.constructprop: {
        const args = this._popN(insn.b);
        const late = this._popRuntimeName(insn.a);
        const prop = late ? '' : this._popMultinameAccess(insn.a);
        const obj = this._pop();
        const multiname = this.cp.multinames[insn.a];
        if (late) {
          this.stack.push(`_avm2ConstructLateProperty(${obj}, [${late}], [${args.join(', ')}]${this._xmlNamespaceArg()})`);
        } else if (_avm2UsesNamespaceIdentity(multiname)) {
          const key = this._popMultinameAccess(insn.a, true);
          const exact = this._multinameTypeName(insn.a);
          this.stack.push(this._constructExpression(`_avm2NamespacedConstructor(${obj}, ${key}, ${JSON.stringify(exact)})`, args));
        } else if (multiname?.nsKind === 0x16 && multiname.ns) {
          const name = this._multinameTypeName(insn.a);
          const receiver = this._lookupReceiver();
          const scopes = this._scopeExpression();
          const runtime = `(_findProp(${JSON.stringify(name)}, ${receiver}, ${scopes}, true, false${this._classScopeArg()})[${JSON.stringify(name)}] || _getlexScoped(${JSON.stringify(name)}, ${receiver}, ${scopes}${this._classScopeArg(undefined, false, insn.a)}))`;
          const builtin = swoofBuiltinBinding(multiname);
          const ctor = builtin
            ? `_swoofPackage(function () { return ${builtin}; }, function () { return ${runtime}; })`
            : runtime;
          this.stack.push(this._constructExpression(ctor, args));
        } else {
          const candidates = this.namespaceKeys.lookup(insn.a);
          const ctor = candidates
            ? `_avm2GetProperty(${obj}, ${JSON.stringify(multiname?.localName || '')}, ${candidates})`
            : `((${obj})${prop})`;
          this.stack.push(this._constructExpression(ctor, args));
        }
        return false;
      }
      case ABC.callproperty:
      case ABC.callproplex:
      case ABC.callpropvoid: {
        const args = this._popN(insn.b);
        const late = this._popRuntimeName(insn.a);
        const key = late ? '""' : this._popMultinameAccess(insn.a, true);
        const obj = this._pop();
        const candidates = this.namespaceKeys.call(insn.a);
        const extra = this.usesDefaultXmlNamespace
          ? `, ${candidates ?? 'null'}, ${op === ABC.callproplex}, _avm2Dxns`
          : op === ABC.callproplex ? `, ${candidates ?? 'null'}, true` : candidates ? `, ${candidates}` : '';
        const call = late
          ? `_avm2CallLateProperty(${obj}, [${late}], [${args.join(', ')}], ${op === ABC.callproplex}${this._xmlNamespaceArg()})`
          : `_avm2CallProperty(${obj}, ${key}, [${args.join(', ')}]${extra})`;
        if (op === ABC.callpropvoid) {
          this.lines.push(`${call};`);
        } else {
          const tmp = this._tmpVar();
          this.lines.push(`var ${tmp} = ${call};`);
          this.stack.push(tmp);
        }
        return false;
      }
      case ABC.callsuper: {
        const args = this._popN(insn.b);
        const prop = this._popSuperAccess(insn.a);
        const obj = this._pop();
        const tmp = this._tmpVar();
        const target = this.hasSuper ? `super${prop}` : `(${obj})${prop}`;
        this.lines.push(`var ${tmp} = ${target}(${args.join(', ')});`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.callsupervoid: {
        const args = this._popN(insn.b);
        const prop = this._popSuperAccess(insn.a);
        const obj = this._pop();
        const target = this.hasSuper ? `super${prop}` : `(${obj})${prop}`;
        this.lines.push(`${target}(${args.join(', ')});`);
        return false;
      }
      case ABC.callmethod: {
        const args = this._popN(insn.b);
        const obj = this._pop();
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = _callMethodById(${obj}, ${insn.a}, [${args.join(', ')}]);`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.callsuperid: {
        const args = this._popN(insn.b);
        const obj = this._pop();
        const tmp = this._tmpVar();
        const owner = this.hasSuper && this.ownerClass ? `, ${this.ownerClass}` : '';
        this.lines.push(`var ${tmp} = _callSuperById(${obj}, ${insn.a}, [${args.join(', ')}]${owner});`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.callstatic: {
        const args = this._popN(insn.b);
        const recv = this._pop();
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = _callStatic(${this.methodTableName}, ${insn.a}, ${recv}, [${args.join(', ')}]);`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.call: {
        const args = this._popN(insn.a);
        const receiver = this._pop();
        const fn = this._pop();
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = _avm2Call(${fn}, ${receiver}, [${args.join(', ')}]${this._xmlNamespaceArg()});`);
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
      case ABC.ifeq:       { const b = this._pop(); const a = this._pop(); this.lines.push(`if (_avm2Equals(${a}, ${b})) { /* ifeq */ }`); return false; }
      case ABC.ifne:       { const b = this._pop(); const a = this._pop(); this.lines.push(`if (!_avm2Equals(${a}, ${b})) { /* ifne */ }`); return false; }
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
      case ABC.coerce_a:
      case ABC.checkfilter:
        return false;
      case ABC.convert_o: {
        const v = this._pop();
        this.stack.push(`_convertObject(${v})`);
        return false;
      }
      case ABC.coerce: {
        const v = this._pop();
        const { name, expression } = this._typeOperand(insn.a);
        this.stack.push(`_coerceType(${v}, ${expression}, ${JSON.stringify(name)})`);
        return false;
      }
      case ABC.coerce_o: {
        const v = this._pop();
        this.stack.push(`((${v}) ?? null)`);
        return false;
      }
      case ABC.coerce_s:   { const v = this._pop(); this.stack.push(`_coerceString(${v})`); return false; }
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
      case ABC.astype: {
        const v = this._pop();
        const { expression: type } = this._typeOperand(insn.a);
        this.stack.push(`_asType(${v}, ${type})`);
        return false;
      }
      case ABC.astypelate: { const t = this._pop(); const v = this._pop(); this.stack.push(`_asType(${v}, _requireAvm2Class(${t}))`); return false; }
      case ABC.instanceof: { const t = this._pop(); const v = this._pop(); this.stack.push(`((${v}) instanceof (${t}))`); return false; }
      case ABC.istype:     { const v = this._pop(); this.stack.push(`_isType(${v}, ${this._typeOperand(insn.a).expression})`); return false; }
      case ABC.istypelate: { const t = this._pop(); const v = this._pop(); this.stack.push(`_isType(${v}, _requireAvm2Class(${t}))`); return false; }
      case ABC.typeof:     { const v = this._pop(); this.stack.push(`_avm2TypeOf(${v})`); return false; }

      // --- Iteration ---
      // hasnext2 updates the index register to the next live entry, or zero at exhaustion.
      case ABC.hasnext2: {
        this._preserveStackBeforeLocalWrite(insn.b);
        const tmp = this._tmpVar();
        this.lines.push(`var ${tmp} = (_l${insn.b} = _avm2HasNext(_l${insn.b}, _l${insn.a})) !== 0;`);
        this.stack.push(tmp);
        return false;
      }
      case ABC.hasnext: {
        const idx = this._pop();
        const obj = this._pop();
        this.stack.push(`_avm2HasNext(${idx}, ${obj})`);
        return false;
      }
      case ABC.nextname: {
        const idx = this._pop();
        const obj = this._pop();
        this.stack.push(`_avm2NextName(${obj}, ${idx})`);
        return false;
      }
      case ABC.nextvalue: {
        const idx = this._pop();
        const obj = this._pop();
        this.stack.push(`_avm2NextValue(${obj}, ${idx})`);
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
        const bits = op === ABC.sxi1 ? 1 : op === ABC.sxi8 ? 8 : 16;
        this.stack.push(`_signExtend(${v}, ${bits})`);
        return false;
      }

      // --- XML / NOP / Debug ---
      case ABC.nop: case ABC.bkpt: case ABC.label:
      case ABC.debug: case ABC.debugline: case ABC.debugfile:
      case ABC.bkptline: case ABC.timestamp:
        return false;
      case ABC.dxns:
      case ABC.dxnslate: {
        const uri = op === ABC.dxns ? JSON.stringify(this.cp.strings[insn.a] ?? '') : `String(${this._pop()})`;
        if (!this._dynamicStack) {
          this.stack = this.stack.map(value => {
            if (!value.includes('_avm2Dxns')) return value;
            const tmp = this._tmpVar();
            this.lines.push(`var ${tmp} = ${value};`);
            return tmp;
          });
        }
        this.lines.push(`_avm2Dxns = ${uri};`);
        return false;
      }

      // --- Generics ---
      case ABC.applytype: {
        const typeArgs = this._popN(insn.a);
        const type = this._pop();
        this.stack.push(`_applyType(${type}, [${typeArgs.join(', ')}])`);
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

  _preserveStackBeforeLocalWrite(local) {
    if (this._dynamicStack) return;
    const reference = new RegExp(`\\b_l${local}\\b`);
    const last = this.stack.findLastIndex(value => reference.test(value));
    // Locals are read when pushed in AVM2. Save deferred expressions that
    // would otherwise see the new value, keeping earlier operands in order.
    for (let index = 0; index <= last; index++) {
      const value = this.stack[index];
      if (/^_(?:s|t)\d+$/.test(value)) continue;
      const saved = this._tmpVar();
      this.lines.push(`var ${saved} = ${value};`);
      this.stack[index] = saved;
    }
  }

  _pop() {
    if (this._dynamicStack) {
      const tmp = this._tmpVar();
      this.lines.push(`var ${tmp} = _avm2Stack.pop();`);
      if (this.stack.values.length) this.stack.values.pop();
      return tmp;
    }
    return this.stack.length > 0 ? this.stack.pop() : 'undefined';
  }
  _peek() {
    if (this._dynamicStack) return '_avm2Stack[_avm2Stack.length - 1]';
    return this.stack.length > 0 ? this.stack[this.stack.length - 1] : 'undefined';
  }

  _createRuntimeStack() {
    const context = this;
    return {
      values: [],
      get length() { return this.values.length; },
      push(...values) {
        for (const value of values) {
          context.lines.push(`_avm2Stack.push(${value});`);
          this.values.push(value);
        }
        return this.values.length;
      },
    };
  }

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

  _popSuperAccess(idx, keyOnly = false) {
    const name = this.cp.multinames[idx];
    const late = this._popRuntimeName(idx);
    if (late) {
      const candidates = `_avm2RuntimeKeys(${late})`;
      const key = this.hasSuper && this.ownerClass ? `_avm2SuperKey(${this.ownerClass}, "", ${candidates})` : `${candidates}[0]`;
      return keyOnly ? key : `[${key}]`;
    }
    if (!this.hasSuper || !this.ownerClass || (name?.nsKind !== 0x18 && !name?.nsSet?.some(ns => ns.kind === 0x18))) {
      return this._popMultinameAccess(idx, keyOnly);
    }
    const nameKey = this._popMultinameAccess(idx, true);
    const candidates = this.namespaceKeys.lookup(idx);
    const key = `_avm2SuperKey(${this.ownerClass}, ${nameKey}${candidates ? `, ${candidates}` : ''})`;
    return keyOnly ? key : `[${key}]`;
  }

  /** @param {number} idx @returns {string} */
  _multiname(idx) {
    return this._multinameLookupName(idx);
  }

  _multinameLookupName(idx) {
    const mn = this.cp.multinames[idx];
    if (mn?.nsKind === 0x16 && mn.ns) {
      return `${mn.ns}.${mn.localName}`;
    }
    return _avm2PropertyName(mn, `_mn${idx}`, this.methodTableName);
  }

  _typeOperand(index, seen, catchType = false) {
    if (!index) return { name: '*', expression: 'null' };
    if (seen?.has(index)) throw new RangeError('Cyclic AVM2 parameterized type');
    const multiname = this.cp.multinames[index];
    if (multiname?.kind === 0x1D) {
      const path = new Set(seen).add(index);
      const base = this._typeOperand(multiname.typeBaseIndex, path, catchType);
      const args = multiname.typeParameterIndices.map(parameter => this._typeOperand(parameter, path, catchType));
      return {
        name: `${base.name}.<${args.map(arg => arg.name).join(', ')}>`,
        expression: `_applyType(${base.expression}, [${args.map(arg => arg.expression).join(', ')}])`,
      };
    }
    const name = this._multinameTypeName(index);
    const keys = this.namespaceKeys.exactType(index);
    const receiver = catchType ? 'null' : this._lookupReceiver();
    const scopes = catchType ? this._outerScopesExpression() || '[]' : this._scopeExpression();
    const expression = keys
      ? `_getlexScoped(${JSON.stringify(name)}, ${receiver}, ${scopes}, ${this.lexicalClass || 'undefined'}, ${keys}, ${this._scriptScopeExpression()}, true)`
      : this._getlexExpression(name, this.namespaceKeys.lexical(index), index, receiver, scopes);
    return { name, expression };
  }

  _multinameTypeName(idx) {
    const mn = this.cp.multinames[idx];
    return _avm2TypeTraitName(mn, mn?.localName || `_mn${idx}`, this.methodTableName);
  }

  _xmlNamespaceArg(skipValue = false) {
    return this.usesDefaultXmlNamespace ? (skipValue ? ', undefined, _avm2Dxns' : ', _avm2Dxns') : '';
  }

  _constructExpression(ctor, args) {
    return this.usesDefaultXmlNamespace ? `_avm2Construct(${ctor}, [${args.join(', ')}], _avm2Dxns)`
      : `new (${ctor})(${args.join(', ')})`;
  }

  _xmlUris(index) {
    const multiname = this.cp.multinames[index];
    if (!multiname) return '[""]';
    if (multiname.nsSet) {
      return JSON.stringify([...new Set(multiname.nsSet.map(ns => ns.kind ? ns.ns || '' : null))]);
    }
    if (multiname.nsIndex !== undefined) return JSON.stringify([multiname.nsKind ? multiname.ns || '' : null]);
    return 'null'; // Runtime QName supplies the namespace.
  }

  _popXmlSelector(index, descendants = false) {
    const multiname = this.cp.multinames[index];
    const kind = multiname?.kind;
    const attribute = kind === 0x0D || kind === 0x0E || kind === MN_RTQNAME_A ||
      kind === MN_RTQNAME_LA || kind === MN_MULTINAME_LA;
    const lateName = kind === MN_RTQNAME_L || kind === MN_RTQNAME_LA ||
      kind === MN_MULTINAME_L || kind === MN_MULTINAME_LA;
    const runtimeNamespace = kind === MN_RTQNAME || kind === MN_RTQNAME_A ||
      kind === MN_RTQNAME_L || kind === MN_RTQNAME_LA;
    const wildcard = multiname?.nsIndex === 0 || !lateName && (!multiname?.localName || multiname.localName === '*');
    if (!descendants && !attribute && !wildcard) return null;
    if (!multiname && !descendants) return null;
    const name = lateName ? this._pop() : JSON.stringify(multiname?.localName || '*');
    const namespace = runtimeNamespace ? this._pop() : 'null';
    return `${attribute}, ${namespace}, ${name}, ${this._xmlUris(index)}`;
  }

  _popRuntimeName(idx) {
    const multiname = this.cp.multinames[idx];
    switch (multiname?.kind) {
      case MN_MULTINAME_L:
      case MN_MULTINAME_LA:
        return `null, ${this._pop()}, ${this.namespaceKeys.lateSet(multiname)}`;
      case MN_RTQNAME_L:
      case MN_RTQNAME_LA: {
        const name = this._pop();
        return `${this._pop()}, ${name}`;
      }
      case MN_RTQNAME:
      case MN_RTQNAME_A:
        return `${this._pop()}, ${JSON.stringify(multiname.localName)}`;
      default:
        return null;
    }
  }

  _popMultinameAccess(idx, keyOnly = false) {
    const key = _avm2PropertyName(this.cp.multinames[idx], `_mn${idx}`, this.methodTableName);
    return keyOnly ? JSON.stringify(key) : _propAccess(key);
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

export { AVM2_RUNTIME_STUB, AVM2_RUNTIME_BOOTSTRAP } from '../../runtime/avm2-runtime.js';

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

function _avm2PropertyName(multiname, fallback, abcId) {
  const name = multiname?.localName || fallback;
  if (!multiname || typeof multiname.nsKind !== 'number' || multiname.nsKind === 0 || multiname.nsKind === 0x16 || (multiname.nsKind === 0x08 && !multiname.ns)) return name;
  const nsKind = multiname.nsKind;
  let identity;
  if (nsKind === 0x18 || nsKind === 0x1A) {
    // A declaring class keeps its namespace identity across ABC blocks.
    // Protected overrides are linked separately using the class hierarchy.
    identity = multiname.ns
      ? `uri_${_hashAvm2Namespace(multiname.ns)}`
      : `abc_${String(abcId || 'local').replace(/^_avm2MethodTable_/, '')}_ns_${multiname.nsIndex ?? 0}`;
  } else if (nsKind === 0x05) {
    // Private namespace-pool indices are identities. Namespace indices can
    // repeat in a separate ABC, so include that ABC's unique block ID.
    const abcKey = String(abcId || 'local').replace(/^_avm2MethodTable_/, '');
    identity = `abc_${abcKey}_ns_${multiname.nsIndex ?? 0}`;
  } else {
    // Named custom/package-internal namespaces with the same kind and URI
    // represent the same namespace even when their pool indices differ.
    identity = `uri_${_hashAvm2Namespace(multiname.ns || '')}`;
  }
  return `__avm2ns_${nsKind}_${identity}_${name}`;
}

function _hashAvm2Namespace(value) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16);
}

/**
 * A package multiname such as `flash.display.Sprite` is `globalThis.swoof.display.Sprite`
 * only when that property is on the catalog. The `globalThis` receiver is required
 * because a split movie is an ES module. A name the catalog does not have returns
 * null so the caller keeps `_getlex`, which resolves the movie's own class.
 */
function swoofBuiltinBinding(multiname) {
  if (!multiname || multiname.nsKind !== 0x16 || typeof multiname.ns !== 'string') return null;
  const local = multiname.localName;
  if (!local || !/^[A-Za-z_$][\w$]*$/.test(local)) return null;
  if (multiname.ns === 'flash') {
    return local === 'Vector' && hasSwoofBuiltin('', 'Vector') ? 'globalThis.swoof.Vector' : null;
  }
  if (!multiname.ns.startsWith('flash.')) return null;
  const rest = multiname.ns.slice('flash.'.length);
  if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(rest)) return null;
  if (!hasSwoofBuiltin(rest, local)) return null;
  return `globalThis.swoof.${rest}.${local}`;
}

function _avm2UsesNamespaceIdentity(multiname) {
  const kind = multiname?.nsKind;
  return Boolean(kind && kind !== 0x16 && (kind !== 0x08 || multiname.ns));
}

function _avm2TypeTraitName(multiname, fallback, abcId) {
  if (_avm2UsesNamespaceIdentity(multiname)) {
    const kind = multiname.nsKind;
    const uri = multiname.ns || '';
    // Keep the full URI in definition keys so colliding property-key hashes
    // cannot make two types interchangeable. Anonymous protected and private
    // namespaces are identified by their ABC pool entries instead.
    const identity = kind === 0x05 || (!uri && (kind === 0x18 || kind === 0x1A))
      ? `abc:${abcId}:${multiname.nsIndex ?? 0}` : `uri:${uri.length}:${uri}`;
    return `__avm2type_${kind}_${identity}_${multiname.localName || fallback}`;
  }
  return multiname?.nsKind === 0x16 && multiname.ns ? `${multiname.ns}.${multiname.localName}` : fallback;
}

function _avm2InterfaceTraits(traits, cp, abcId) {
  const members = new Map();
  for (const trait of traits) {
    if (trait.kind < 1 || trait.kind > 3) continue;
    const name = cp.multinames[trait.nameIndex];
    if (!name?.localName) continue;
    const key = _avm2PropertyName(name, name.localName, abcId);
    const publicKey = name.localName === 'constructor' ? '_constructor' : name.localName;
    const member = members.get(key) || [key, publicKey, 0];
    member[2] |= trait.kind === 3 ? 2 : 1;
    members.set(key, member);
  }
  return [...members.values()];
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
