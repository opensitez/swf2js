/**
 * @fileoverview ABC binary format reader.
 * Parses the ABC (ActionScript Byte Code) format embedded in DoABC tags.
 * Spec: AVM2 Overview — Adobe ActionScript Virtual Machine 2 (AVM2) Overview
 */

/**
 * @typedef {Object} AbcConstantPool
 * @property {number[]} ints
 * @property {number[]} uints
 * @property {number[]} doubles
 * @property {string[]} strings
 * @property {AbcNamespace[]} namespaces
 * @property {AbcNamespace[][]} nsSets
 * @property {AbcMultiname[]} multinames
 */

/**
 * @typedef {Object} AbcNamespace
 * @property {number} kind
 * @property {number} nameIndex
 */

/**
 * @typedef {Object} AbcMultiname
 * @property {number} kind
 * @property {string} localName
 * @property {string} [ns]
 */

/**
 * @typedef {Object} AbcMethod
 * @property {number} returnType
 * @property {number[]} paramTypes
 * @property {number} nameIndex
 * @property {number} flags
 * @property {AbcMethodBody|null} body
 */

/**
 * @typedef {Object} AbcMethodBody
 * @property {number} methodIndex
 * @property {number} maxStack
 * @property {number} localCount
 * @property {number} initScopeDepth
 * @property {number} maxScopeDepth
 * @property {Uint8Array} code
 * @property {AbcException[]} exceptions
 */

/**
 * @typedef {Object} AbcException
 * @property {number} from
 * @property {number} to
 * @property {number} target
 * @property {number} excType
 * @property {number} varName
 */

/**
 * @typedef {Object} AbcInstance
 * @property {number} nameIndex
 * @property {number} superNameIndex
 * @property {number} flags
 * @property {number[]} interfaces
 * @property {number} iinit
 * @property {AbcTrait[]} traits
 */

/**
 * @typedef {Object} AbcClass
 * @property {number} cinit
 * @property {AbcTrait[]} traits
 */

/**
 * @typedef {Object} AbcTrait
 * @property {number} nameIndex
 * @property {number} kind
 * @property {number} [slotId]
 * @property {number} [methodIndex]
 * @property {number} [valueIndex]
 */

/**
 * @typedef {Object} AbcScript
 * @property {number} init
 * @property {AbcTrait[]} traits
 */

/**
 * @typedef {Object} AbcFile
 * @property {AbcConstantPool} constantPool
 * @property {AbcMethod[]} methods
 * @property {AbcInstance[]} instances
 * @property {AbcClass[]} classes
 * @property {AbcScript[]} scripts
 */

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export class AbcReader {
  /** @param {Uint8Array} data */
  constructor(data) {
    this.data = data;
    this.pos = 0;
  }

  /** @returns {AbcFile} */
  read() {
    const minorVersion = this.readU16();
    const majorVersion = this.readU16();

    const constantPool = this.readConstantPool();
    const methods = this.readMethods(constantPool);
    this.readMetadata();
    const { instances, classes } = this.readClassDefs(methods.length);
    const scripts = this.readScripts();
    this.readMethodBodies(methods);

    return { constantPool, methods, instances, classes, scripts };
  }

  readConstantPool() {
    const ints = [0];
    const intCount = this.readU30();
    for (let i = 1; i < intCount; i++) ints.push(this.readS32());

    const uints = [0];
    const uintCount = this.readU30();
    for (let i = 1; i < uintCount; i++) uints.push(this.readU32());

    const doubles = [NaN];
    const doubleCount = this.readU30();
    for (let i = 1; i < doubleCount; i++) doubles.push(this.readF64());

    const strings = [''];
    const stringCount = this.readU30();
    for (let i = 1; i < stringCount; i++) strings.push(this.readString());

    const namespaces = [{ kind: 0, nameIndex: 0 }];
    const nsCount = this.readU30();
    for (let i = 1; i < nsCount; i++) {
      namespaces.push({ kind: this.readU8(), nameIndex: this.readU30() });
    }

    const nsSets = [[]];
    const nsSetCount = this.readU30();
    for (let i = 1; i < nsSetCount; i++) {
      const count = this.readU30();
      const set = [];
      for (let j = 0; j < count; j++) set.push(this.readU30());
      nsSets.push(set);
    }

    const multinames = [{ kind: 0, localName: '' }];
    const multinameCount = this.readU30();
    for (let i = 1; i < multinameCount; i++) {
      multinames.push(this.readMultiname(strings, namespaces, nsSets));
    }

    return { ints, uints, doubles, strings, namespaces, nsSets, multinames };
  }

  /** @param {AbcConstantPool} cp */
  readMultiname(strings, namespaces, nsSets) {
    const kind = this.readU8();
    switch (kind) {
      case 0x07: // QName
      case 0x0D: { // QNameA
        const nsIdx = this.readU30();
        const nameIdx = this.readU30();
        const ns = namespaces[nsIdx];
        return { kind, localName: strings[nameIdx] ?? '', ns: strings[ns?.nameIndex ?? 0] ?? '' };
      }
      case 0x0F: // RTQName
      case 0x10: { // RTQNameA
        const nameIdx = this.readU30();
        return { kind, localName: strings[nameIdx] ?? '' };
      }
      case 0x11: // RTQNameL
      case 0x12: // RTQNameLA
        return { kind, localName: '' };
      case 0x09: // Multiname
      case 0x0E: { // MultinameA
        const nameIdx = this.readU30();
        this.readU30(); // nsSetIdx
        return { kind, localName: strings[nameIdx] ?? '' };
      }
      case 0x1B: // MultinameL
      case 0x1C: // MultinameLA
        this.readU30();
        return { kind, localName: '' };
      case 0x1D: { // Generic type
        this.readU30();
        const count = this.readU30();
        for (let i = 0; i < count; i++) this.readU30();
        return { kind, localName: '' };
      }
      default:
        return { kind, localName: '' };
    }
  }

  /** @param {AbcConstantPool} cp */
  readMethods(cp) {
    const count = this.readU30();
    const methods = [];
    for (let i = 0; i < count; i++) {
      const paramCount = this.readU30();
      const returnType = this.readU30();
      const paramTypes = [];
      for (let p = 0; p < paramCount; p++) paramTypes.push(this.readU30());
      const nameIndex = this.readU30();
      const flags = this.readU8();
      if (flags & 0x08) { // HAS_OPTIONAL
        const optCount = this.readU30();
        for (let o = 0; o < optCount; o++) { this.readU30(); this.readU8(); }
      }
      if (flags & 0x80) { // HAS_PARAM_NAMES
        for (let p = 0; p < paramCount; p++) this.readU30();
      }
      methods.push({ returnType, paramTypes, nameIndex, flags, body: null });
    }
    return methods;
  }

  readMetadata() {
    const count = this.readU30();
    for (let i = 0; i < count; i++) {
      this.readU30(); // nameIndex
      const itemCount = this.readU30();
      for (let j = 0; j < itemCount; j++) { this.readU30(); this.readU30(); }
    }
  }

  readClassDefs(methodCount) {
    const count = this.readU30();
    const instances = [];
    for (let i = 0; i < count; i++) {
      const nameIndex = this.readU30();
      const superNameIndex = this.readU30();
      const flags = this.readU8();
      if (flags & 0x08) this.readU30(); // protected ns
      const ifaceCount = this.readU30();
      const interfaces = [];
      for (let j = 0; j < ifaceCount; j++) interfaces.push(this.readU30());
      const iinit = this.readU30();
      const traits = this.readTraits();
      instances.push({ nameIndex, superNameIndex, flags, interfaces, iinit, traits });
    }
    const classes = [];
    for (let i = 0; i < count; i++) {
      const cinit = this.readU30();
      const traits = this.readTraits();
      classes.push({ cinit, traits });
    }
    return { instances, classes };
  }

  readTraits() {
    const count = this.readU30();
    const traits = [];
    for (let i = 0; i < count; i++) {
      const nameIndex = this.readU30();
      const kindAndAttrs = this.readU8();
      const kind = kindAndAttrs & 0x0F;
      const attrs = (kindAndAttrs >> 4) & 0x0F;
      let trait = { nameIndex, kind, attrs };
      switch (kind) {
        case 0: case 6: // Slot, Const
          trait.slotId = this.readU30();
          trait.typeNameIndex = this.readU30();
          trait.valueIndex = this.readU30();
          if (trait.valueIndex !== 0) this.readU8(); // value kind
          break;
        case 1: case 2: case 3: // Method, Getter, Setter
          this.readU30(); // dispId
          trait.methodIndex = this.readU30();
          break;
        case 4: // Class
          this.readU30(); // slotId
          trait.classIndex = this.readU30();
          break;
        case 5: // Function
          this.readU30(); // slotId
          trait.methodIndex = this.readU30();
          break;
      }
      if (attrs & 0x04) { // ATTR_Metadata
        const metaCount = this.readU30();
        for (let m = 0; m < metaCount; m++) this.readU30();
      }
      traits.push(trait);
    }
    return traits;
  }

  readScripts() {
    const count = this.readU30();
    const scripts = [];
    for (let i = 0; i < count; i++) {
      const init = this.readU30();
      const traits = this.readTraits();
      scripts.push({ init, traits });
    }
    return scripts;
  }

  /** @param {AbcMethod[]} methods */
  readMethodBodies(methods) {
    const count = this.readU30();
    for (let i = 0; i < count; i++) {
      if (this.pos >= this.data.length) break;
      const methodIndex = this.readU30();
      const maxStack = this.readU30();
      const localCount = this.readU30();
      const initScopeDepth = this.readU30();
      const maxScopeDepth = this.readU30();
      const codeLen = this.readU30();
      if (this.pos + codeLen > this.data.length) break;
      const code = this.data.slice(this.pos, this.pos + codeLen);
      this.pos += codeLen;
      const excCount = this.readU30();
      const exceptions = [];
      for (let e = 0; e < excCount; e++) {
        exceptions.push({
          from: this.readU30(), to: this.readU30(), target: this.readU30(),
          excType: this.readU30(), varName: this.readU30(),
        });
      }
      const traits = this.readTraits();
      if (methodIndex < methods.length) {
        methods[methodIndex].body = { methodIndex, maxStack, localCount, initScopeDepth, maxScopeDepth, code, exceptions };
      }
    }
  }

  // ---- Primitive readers ----

  readU8() {
    return this.data[this.pos++];
  }

  readU16() {
    const v = this.data[this.pos] | (this.data[this.pos+1] << 8);
    this.pos += 2;
    return v;
  }

  readU32() {
    const v = (this.data[this.pos] | (this.data[this.pos+1]<<8) | (this.data[this.pos+2]<<16) | (this.data[this.pos+3]<<24)) >>> 0;
    this.pos += 4;
    return v;
  }

  readF64() {
    const buf = new ArrayBuffer(8);
    new Uint8Array(buf).set(this.data.slice(this.pos, this.pos + 8));
    this.pos += 8;
    return new Float64Array(buf)[0];
  }

  /** Variable-length unsigned 32-bit (U30/U32 in ABC spec) */
  readU30() {
    let result = 0, shift = 0;
    while (shift < 35 && this.pos < this.data.length) {
      const b = this.data[this.pos++];
      result |= (b & 0x7F) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
    }
    return result >>> 0;
  }

  /** Variable-length signed 32-bit */
  readS32() {
    let result = 0, shift = 0;
    while (shift < 35 && this.pos < this.data.length) {
      const b = this.data[this.pos++];
      result |= (b & 0x7F) << shift;
      shift += 7;
      if (!(b & 0x80)) {
        if (shift < 32 && (b & 0x40)) result |= -(1 << shift);
        break;
      }
    }
    return result;
  }

  readString() {
    const len = this.readU30();
    const end = Math.min(this.pos + len, this.data.length);
    const s = utf8Decoder.decode(this.data.subarray(this.pos, end));
    this.pos = end;
    return s;
  }
}
