  // Base type identity for AVM2 type checks. The browser's Proxy is a
  // separate host primitive used by ByteArray and other runtime objects.
  function FlashProxy() {}

  var Endian = {
    BIG_ENDIAN: 'bigEndian',
    LITTLE_ENDIAN: 'littleEndian',
  };

  var linkedBinaryData = new Map();
  function decodeBase64Bytes(encoded) {
    var text = atob(encoded);
    var bytes = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes;
  }
  function bytesForLinkedClass(ctor) {
    if (!ctor) return null;
    var localData = Object.prototype.hasOwnProperty.call(ctor, '__swoofBinaryData');
    if (!localData && !Object.prototype.hasOwnProperty.call(ctor, '__swoofQualifiedName')) return null;
    var name = ctor.__swoofQualifiedName;
    var bytes = localData ? ctor.__swoofBinaryData : linkedBinaryData.get(name);
    if (typeof bytes === 'string') {
      bytes = decodeBase64Bytes(bytes);
      if (localData) ctor.__swoofBinaryData = bytes;
      else linkedBinaryData.set(name, bytes);
    }
    return bytes || null;
  }

  /**
   * flash.utils.ByteArray — growable binary buffer with AS3 read/write API.
   * Indexed access `ba[i]` reads/writes unsigned bytes (0..255).
   */
  function ByteArray(value) {
    if (!new.target) {
      if (value == null || value instanceof ByteArray) return value == null ? null : value;
      throw new TypeError('Cannot coerce value to ByteArray');
    }
    var ctor = new.target;
    var initialBytes = compiledSwfEntries.has(value) ? value : bytesForLinkedClass(ctor);
    var compiled = compiledSwfEntries.has(initialBytes) ? initialBytes : null;
    var u8 = compiled ? null : new Uint8Array(initialBytes || 0);
    var buf = u8 && u8.buffer;
    var view = buf && new DataView(buf);
    var pos = 0;
    var len = compiled ? compiled.length : u8.length;
    var byteArray, domainView;
    var little = false; // AS3 default: BIG_ENDIAN
    var objectEncoding = 3;

    function setBuffer(bytes) {
      u8 = bytes;
      buf = u8.buffer;
      view = new DataView(buf, u8.byteOffset, u8.length);
      domainView = null;
    }

    function readableBytes() {
      if (!u8) setBuffer(compiled.getBytes());
      return u8;
    }

    function writableBytes() {
      if (compiled) {
        setBuffer(readableBytes().slice());
        compiledSwfByteArrays.delete(byteArray);
        compiled = null;
      }
      return u8;
    }

    function ensure(writeEnd) {
      writableBytes();
      if (writeEnd <= buf.byteLength) return;
      var cap = buf.byteLength || 16;
      while (cap < writeEnd) cap = cap < 1024 ? cap * 2 : (cap + (cap >> 1));
      var next = new ArrayBuffer(cap);
      new Uint8Array(next).set(u8);
      setBuffer(new Uint8Array(next));
    }

    function setLen(n) {
      n = n | 0;
      if (n < 0) n = 0;
      checkDomainMemoryLength(byteArray, n);
      if (n !== len) ensure(n);
      len = n;
      if (pos > len) pos = len;
    }

    function writeBytesRaw(src, offset, length) {
      offset = offset | 0;
      length = length == null ? src.length - offset : length | 0;
      ensure(pos + length);
      for (var i = 0; i < length; i++) u8[pos + i] = src[offset + i] & 0xff;
      pos += length;
      if (pos > len) len = pos;
    }

    var api = {
      get position() { return pos; },
      set position(v) {
        v = v | 0;
        if (v < 0) v = 0;
        pos = v;
      },
      get length() { return len; },
      set length(v) { setLen(v); },
      get bytesAvailable() { return len - pos; },
      get endian() { return little ? Endian.LITTLE_ENDIAN : Endian.BIG_ENDIAN; },
      set endian(v) { little = v === Endian.LITTLE_ENDIAN || v === 'littleEndian'; },
      get objectEncoding() { return objectEncoding; },
      set objectEncoding(v) {
        v = Number(v) | 0;
        if (v !== 0 && v !== 3) throw new RangeError('Unsupported ByteArray objectEncoding');
        objectEncoding = v;
      },

      clear: function () {
        checkDomainMemoryLength(byteArray, 0);
        compiledSwfByteArrays.delete(byteArray);
        compiled = null;
        setBuffer(new Uint8Array(0));
        pos = 0;
        len = 0;
      },

      writeBoolean: function (v) { this.writeByte(v ? 1 : 0); },
      writeByte: function (v) {
        ensure(pos + 1);
        u8[pos++] = v & 0xff;
        if (pos > len) len = pos;
      },
      writeUnsignedByte: function (v) { this.writeByte(v); },
      writeShort: function (v) {
        ensure(pos + 2);
        view.setInt16(pos, v | 0, little);
        pos += 2;
        if (pos > len) len = pos;
      },
      writeUnsignedShort: function (v) {
        ensure(pos + 2);
        view.setUint16(pos, v >>> 0, little);
        pos += 2;
        if (pos > len) len = pos;
      },
      writeInt: function (v) {
        ensure(pos + 4);
        view.setInt32(pos, v | 0, little);
        pos += 4;
        if (pos > len) len = pos;
      },
      writeUnsignedInt: function (v) {
        ensure(pos + 4);
        view.setUint32(pos, v >>> 0, little);
        pos += 4;
        if (pos > len) len = pos;
      },
      writeFloat: function (v) {
        ensure(pos + 4);
        view.setFloat32(pos, +v, little);
        pos += 4;
        if (pos > len) len = pos;
      },
      writeDouble: function (v) {
        ensure(pos + 8);
        view.setFloat64(pos, +v, little);
        pos += 8;
        if (pos > len) len = pos;
      },
      writeBytes: function (bytes, offset, length) {
        if (!bytes) return;
        offset = offset | 0;
        if (bytes instanceof Uint8Array) {
          length = length == null ? bytes.length - offset : length | 0;
          writeBytesRaw(bytes, offset, length);
          return;
        }
        if (typeof bytes._getU8 === 'function') {
          var raw = bytes._getU8();
          length = length == null ? raw.length - offset : length | 0;
          writeBytesRaw(raw, offset, length);
          return;
        }
        // Indexable (another ByteArray proxy or array-like)
        length = length == null ? (bytes.length | 0) - offset : length | 0;
        ensure(pos + length);
        for (var i = 0; i < length; i++) u8[pos + i] = (bytes[offset + i] | 0) & 0xff;
        pos += length;
        if (pos > len) len = pos;
      },
      writeUTFBytes: function (str) {
        str = str == null ? '' : String(str);
        var encoded = typeof TextEncoder !== 'undefined'
          ? new TextEncoder().encode(str)
          : (function () {
              var out = [];
              for (var i = 0; i < str.length; i++) {
                var c = str.charCodeAt(i);
                if (c < 0x80) out.push(c);
                else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
                else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
              }
              return new Uint8Array(out);
            })();
        writeBytesRaw(encoded, 0, encoded.length);
      },
      writeMultiByte: function (str, charSet) {
        str = str == null ? '' : String(str);
        // iso-8859-1 / latin1: one byte per char code & 0xff
        charSet = (charSet || '').toLowerCase();
        if (!charSet || charSet === 'iso-8859-1' || charSet === 'latin1' || charSet === 'ascii') {
          ensure(pos + str.length);
          for (var i = 0; i < str.length; i++) u8[pos + i] = str.charCodeAt(i) & 0xff;
          pos += str.length;
          if (pos > len) len = pos;
          return;
        }
        this.writeUTFBytes(str);
      },
      writeUTF: function (str) {
        str = str == null ? '' : String(str);
        var start = pos;
        this.writeUnsignedShort(0); // placeholder
        var before = pos;
        this.writeUTFBytes(str);
        var nbytes = pos - before;
        var save = pos;
        pos = start;
        this.writeUnsignedShort(nbytes);
        pos = save;
      },

      readBoolean: function () { return this.readUnsignedByte() !== 0; },
      readByte: function () {
        if (pos >= len) return 0;
        readableBytes();
        var v = view.getInt8(pos);
        pos += 1;
        return v;
      },
      readUnsignedByte: function () {
        if (pos >= len) return 0;
        return readableBytes()[pos++];
      },
      readShort: function () {
        if (pos + 2 > len) return 0;
        readableBytes();
        var v = view.getInt16(pos, little);
        pos += 2;
        return v;
      },
      readUnsignedShort: function () {
        if (pos + 2 > len) return 0;
        readableBytes();
        var v = view.getUint16(pos, little);
        pos += 2;
        return v;
      },
      readInt: function () {
        if (pos + 4 > len) return 0;
        readableBytes();
        var v = view.getInt32(pos, little);
        pos += 4;
        return v;
      },
      readUnsignedInt: function () {
        if (pos + 4 > len) return 0;
        readableBytes();
        var v = view.getUint32(pos, little);
        pos += 4;
        return v;
      },
      readFloat: function () {
        if (pos + 4 > len) return 0;
        readableBytes();
        var v = view.getFloat32(pos, little);
        pos += 4;
        return v;
      },
      readDouble: function () {
        if (pos + 8 > len) return 0;
        readableBytes();
        var v = view.getFloat64(pos, little);
        pos += 8;
        return v;
      },
      readBytes: function (bytes, offset, length) {
        offset = offset | 0;
        length = length == null ? (len - pos) : length | 0;
        if (!bytes) return;
        readableBytes();
        for (var i = 0; i < length; i++) {
          bytes[offset + i] = pos < len ? u8[pos++] : 0;
        }
        if (typeof bytes.length === 'number' && offset + length > bytes.length) {
          try { bytes.length = offset + length; } catch (_) {}
        }
      },
      readUTFBytes: function (length) {
        length = length | 0;
        if (length < 0) length = 0;
        var end = Math.min(pos + length, len);
        var slice = readableBytes().subarray(pos, end);
        pos = end;
        if (typeof TextDecoder !== 'undefined') {
          return new TextDecoder('utf-8').decode(slice);
        }
        var s = '';
        for (var i = 0; i < slice.length; i++) s += String.fromCharCode(slice[i]);
        return s;
      },
      readMultiByte: function (length, charSet) {
        length = length | 0;
        var end = Math.min(pos + length, len);
        charSet = (charSet || '').toLowerCase();
        if (!charSet || charSet === 'iso-8859-1' || charSet === 'latin1' || charSet === 'ascii') {
          var s = '';
          readableBytes();
          for (var i = pos; i < end; i++) s += String.fromCharCode(u8[i]);
          pos = end;
          return s;
        }
        return this.readUTFBytes(length);
      },
      readUTF: function () {
        var n = this.readUnsignedShort();
        return this.readUTFBytes(n);
      },

      writeObject: function (value) {
        if (objectEncoding === 0) {
          var self0 = this, refs0 = new Map(), previousEndian0 = little;
          function amf0ShortString(text) {
            text = String(text);
            var encoded = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text) : new Uint8Array(unescape(encodeURIComponent(text)).split('').map(function (c) { return c.charCodeAt(0); }));
            if (encoded.length > 0xffff) throw new RangeError('AMF0 short string is too long');
            self0.writeUnsignedShort(encoded.length); self0.writeBytes(encoded);
          }
          function amf0String(text) {
            text = String(text);
            var encoded = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text) : new Uint8Array(unescape(encodeURIComponent(text)).split('').map(function (c) { return c.charCodeAt(0); }));
            if (encoded.length <= 0xffff) { self0.writeUnsignedByte(2); self0.writeUnsignedShort(encoded.length); }
            else { self0.writeUnsignedByte(12); self0.writeUnsignedInt(encoded.length); }
            self0.writeBytes(encoded);
          }
          function amf0Reference(object) {
            if (refs0.has(object)) {
              var ref = refs0.get(object);
              if (ref > 0xffff) throw new RangeError('AMF0 reference table is full');
              self0.writeUnsignedByte(7); self0.writeUnsignedShort(ref); return true;
            }
            if (refs0.size > 0xffff) throw new RangeError('AMF0 reference table is full');
            refs0.set(object, refs0.size); return false;
          }
          function amf0Properties(object, keys, depth) {
            for (var pi = 0; pi < keys.length; pi++) {
              amf0ShortString(keys[pi]); amf0Write(object[keys[pi]], depth + 1);
            }
            self0.writeUnsignedShort(0); self0.writeUnsignedByte(9);
          }
          function amf0Write(item, depth) {
            if (depth > 100) throw new RangeError('AMF0 object nesting is too deep');
            if (item === undefined) { self0.writeUnsignedByte(6); return; }
            if (item === null) { self0.writeUnsignedByte(5); return; }
            if (typeof item === 'boolean') { self0.writeUnsignedByte(1); self0.writeUnsignedByte(item ? 1 : 0); return; }
            if (typeof item === 'number') { self0.writeUnsignedByte(0); self0.writeDouble(item); return; }
            if (typeof item === 'string') { amf0String(item); return; }
            if (typeof item !== 'object') { self0.writeUnsignedByte(6); return; }
            if (item instanceof Date) {
              if (amf0Reference(item)) return;
              self0.writeUnsignedByte(11); self0.writeDouble(item.getTime()); self0.writeUnsignedShort(0); return;
            }
            if (item instanceof XML || item instanceof XMLDocument) {
              if (amf0Reference(item)) return;
              var xmlText = item.toXMLString(), xmlBytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(xmlText) : new Uint8Array(unescape(encodeURIComponent(xmlText)).split('').map(function (c) { return c.charCodeAt(0); }));
              self0.writeUnsignedByte(15); self0.writeUnsignedInt(xmlBytes.length); self0.writeBytes(xmlBytes); return;
            }
            if (item instanceof ArrayBuffer || ArrayBuffer.isView(item)) {
              item = ArrayBuffer.isView(item) ? Array.from(new Uint8Array(item.buffer, item.byteOffset, item.byteLength)) : Array.from(new Uint8Array(item));
            }
            if (Array.isArray(item)) {
              if (amf0Reference(item)) return;
              var arrayKeys = Object.keys(item), dense = arrayKeys.every(function (key) {
                var index = Number(key); return key !== '' && Number.isInteger(index) && index >= 0 && index < item.length && String(index) === key;
              }) && arrayKeys.length === item.length;
              if (dense) {
                self0.writeUnsignedByte(10); self0.writeUnsignedInt(item.length);
                for (var ai = 0; ai < item.length; ai++) amf0Write(item[ai], depth + 1);
              } else {
                self0.writeUnsignedByte(8); self0.writeUnsignedInt(arrayKeys.length + 1);
                for (var ak = 0; ak < arrayKeys.length; ak++) { amf0ShortString(arrayKeys[ak]); amf0Write(item[arrayKeys[ak]], depth + 1); }
                amf0ShortString('length'); amf0Write(item.length, depth + 1);
                self0.writeUnsignedShort(0); self0.writeUnsignedByte(9);
              }
              return;
            }
            if (amf0Reference(item)) return;
            var ctor = item.constructor, alias = ctor && ctor.__swoofQualifiedName;
            if (alias) { self0.writeUnsignedByte(16); amf0ShortString(alias); }
            else self0.writeUnsignedByte(3);
            amf0Properties(item, Object.keys(item), depth);
          }
          little = false;
          try { amf0Write(value, 0); }
          finally { little = previousEndian0; }
          return;
        }
        if (objectEncoding !== 3) throw new Error('Unsupported ByteArray objectEncoding');
        if (this._amf3WriteContext) {
          this._amf3WriteContext.writeValue(value, 0);
          return;
        }
        var strings = new Map(), objects = new Map(), traits = new Map(), self = this;
        function writeU29(n) {
          n = Number(n) >>> 0;
          if (n < 0x80) self.writeUnsignedByte(n);
          else if (n < 0x4000) { self.writeUnsignedByte(((n >> 7) & 0x7f) | 0x80); self.writeUnsignedByte(n & 0x7f); }
          else if (n < 0x200000) { self.writeUnsignedByte(((n >> 14) & 0x7f) | 0x80); self.writeUnsignedByte(((n >> 7) & 0x7f) | 0x80); self.writeUnsignedByte(n & 0x7f); }
          else { self.writeUnsignedByte(((n >> 22) & 0x7f) | 0x80); self.writeUnsignedByte(((n >> 15) & 0x7f) | 0x80); self.writeUnsignedByte(((n >> 8) & 0x7f) | 0x80); self.writeUnsignedByte(n & 0xff); }
        }
        function writeAmfString(s) {
          s = String(s);
          if (!s.length) { writeU29(1); return; }
          if (strings.has(s)) { writeU29(strings.get(s) << 1); return; }
          var bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s) : new Uint8Array(unescape(encodeURIComponent(s)).split('').map(function (c) { return c.charCodeAt(0); }));
          strings.set(s, strings.size);
          writeU29((bytes.length << 1) | 1);
          self.writeBytes(bytes);
        }
        function writeValue(v, depth) {
          if (depth > 100) throw new RangeError('AMF3 object nesting is too deep');
          if (v === undefined) { self.writeUnsignedByte(0); return; }
          if (v === null) { self.writeUnsignedByte(1); return; }
          if (v === false) { self.writeUnsignedByte(2); return; }
          if (v === true) { self.writeUnsignedByte(3); return; }
          if (typeof v === 'number') {
            if (Number.isInteger(v) && v >= -0x10000000 && v <= 0x0fffffff) { self.writeUnsignedByte(4); writeU29(v & 0x1fffffff); }
            else { self.writeUnsignedByte(5); self.writeDouble(v); }
            return;
          }
          if (typeof v === 'string') { self.writeUnsignedByte(6); writeAmfString(v); return; }
          if (typeof v !== 'object') { self.writeUnsignedByte(1); return; }
          if (v instanceof Date) {
            self.writeUnsignedByte(8);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            writeU29(1);
            self.writeDouble(v.getTime());
            return;
          }
          if (v instanceof XML || v instanceof XMLDocument) {
            var xmlMarker = v instanceof XMLDocument ? 7 : 11;
            self.writeUnsignedByte(xmlMarker);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            var xmlString = String(v);
            var xmlBytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(xmlString)
              : new Uint8Array(unescape(encodeURIComponent(xmlString)).split('').map(function (c) { return c.charCodeAt(0); }));
            if (xmlBytes.length > 0x0fffffff) throw new RangeError('AMF3 XML value is too large');
            writeU29((xmlBytes.length << 1) | 1);
            self.writeBytes(xmlBytes);
            return;
          }
          if (v.__swoofDictionary === true) {
            self.writeUnsignedByte(17);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            var dictionaryEntries = v._getEntries();
            writeU29((dictionaryEntries.length << 1) | 1);
            self.writeUnsignedByte(v.weakKeys ? 1 : 0);
            for (var di = 0; di < dictionaryEntries.length; di++) {
              writeValue(dictionaryEntries[di][0], depth + 1);
              writeValue(dictionaryEntries[di][1], depth + 1);
            }
            return;
          }
          var vectorType = v.__swoofVectorType;
          if (vectorType) {
            var vectorMarker = vectorType === 'int' ? 13 : vectorType === 'uint' ? 14 :
              vectorType === 'Number' ? 15 : vectorType === 'Object' ? 16 : 0;
            if (!vectorMarker) throw new Error('Unsupported AMF3 Vector element type: ' + vectorType);
            self.writeUnsignedByte(vectorMarker);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            writeU29((v.length << 1) | 1);
            self.writeUnsignedByte(v.fixed ? 1 : 0);
            if (vectorMarker === 16) writeAmfString(v.__swoofVectorTypeName || 'Object');
            for (var vi = 0; vi < v.length; vi++) {
              if (vectorMarker === 13) self.writeInt(Number(v[vi]) | 0);
              else if (vectorMarker === 14) self.writeUnsignedInt(Number(v[vi]) >>> 0);
              else if (vectorMarker === 15) self.writeDouble(Number(v[vi]));
              else writeValue(v[vi], depth + 1);
            }
            return;
          }
          if (Array.isArray(v)) {
            self.writeUnsignedByte(9);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            writeU29((v.length << 1) | 1);
            var arrayKeys = Object.keys(v);
            for (var ak = 0; ak < arrayKeys.length; ak++) {
              var arrayKey = arrayKeys[ak], arrayIndex = Number(arrayKey);
              if (arrayKey !== '' && Number.isInteger(arrayIndex) && arrayIndex >= 0 &&
                  arrayIndex < v.length && String(arrayIndex) === arrayKey) continue;
              writeAmfString(arrayKey);
              writeValue(v[arrayKey], depth + 1);
            }
            writeAmfString('');
            for (var i = 0; i < v.length; i++) writeValue(v[i], depth + 1);
          } else {
            self.writeUnsignedByte(10);
            if (objects.has(v)) { writeU29(objects.get(v) << 1); return; }
            objects.set(v, objects.size);
            var ctor = v.constructor, className = ctor && ctor.__swoofQualifiedName || '';
            var hasWriteExternal = typeof v.writeExternal === 'function';
            var hasReadExternal = typeof v.readExternal === 'function';
            if (className && (hasWriteExternal || hasReadExternal) && !(hasWriteExternal && hasReadExternal)) {
              throw new TypeError('AMF3 externalizable class must implement both writeExternal and readExternal: ' + className);
            }
            var externalizable = !!(className && hasWriteExternal && hasReadExternal);
            var dynamic = !externalizable && (className ? ctor.__swoofDynamic !== false : true);
            var sealedNames = [], slotMap = !externalizable && className && ctor.__avm2InstanceSlots;
            if (slotMap) for (var slotName in slotMap) if (Object.prototype.hasOwnProperty.call(v, slotName)) sealedNames.push(slotName);
            var dynamicKeys = dynamic ? Object.keys(v).filter(function (key) { return sealedNames.indexOf(key) < 0; }) : [];
            var traitKey = JSON.stringify([className, externalizable, dynamic, sealedNames]);
            var traitIndex = traits.get(traitKey);
            if (traitIndex != null) {
              writeU29((traitIndex << 2) | 1);
            } else {
              traitIndex = traits.size;
              traits.set(traitKey, traitIndex);
              writeU29((sealedNames.length << 4) | (externalizable ? 4 : 0) | (dynamic ? 8 : 0) | 3);
              writeAmfString(className);
              for (var sn = 0; sn < sealedNames.length; sn++) writeAmfString(sealedNames[sn]);
            }
            if (externalizable) {
              v.writeExternal(self);
              return;
            }
            for (var si = 0; si < sealedNames.length; si++) writeValue(v[sealedNames[si]], depth + 1);
            if (dynamic) {
              for (var j = 0; j < dynamicKeys.length; j++) {
                writeAmfString(dynamicKeys[j]);
                writeValue(v[dynamicKeys[j]], depth + 1);
              }
              writeAmfString('');
            }
          }
        }
        var previousEndian = little;
        little = false;
        this._amf3WriteContext = { writeValue: writeValue };
        try { writeValue(value, 0); }
        finally { delete this._amf3WriteContext; little = previousEndian; }
      },
      readObject: function () {
        if (objectEncoding === 0) {
          var self0 = this, refs0 = [], previousEndian0 = little;
          function amf0Require(count, kind) {
            if (self0.bytesAvailable < count) throw new RangeError('Unexpected end of AMF0 ' + kind);
          }
          function amf0String(long) {
            var length = long ? self0.readUnsignedInt() : self0.readUnsignedShort();
            amf0Require(length, 'string');
            return self0.readUTFBytes(length);
          }
          function amf0Properties(target, depth) {
            while (true) {
              amf0Require(2, 'object property name');
              var length = self0.readUnsignedShort();
              if (length === 0) {
                amf0Require(1, 'object terminator');
                var next = self0.readUnsignedByte();
                if (next === 9) return;
                target[''] = amf0Read(depth + 1, next);
                continue;
              }
              amf0Require(length, 'object property name');
              var key = self0.readUTFBytes(length);
              target[key] = amf0Read(depth + 1);
            }
          }
          function amf0Class(name) {
            if (!name) return Object;
            try { return ApplicationDomain.currentDomain.getDefinition(name); } catch (_) {}
            return Object;
          }
          function amf0Read(depth, marker) {
            if (depth > 100) throw new RangeError('AMF0 object nesting is too deep');
            if (marker == null) { amf0Require(1, 'value marker'); marker = self0.readUnsignedByte(); }
            switch (marker) {
              case 0: amf0Require(8, 'number'); return self0.readDouble();
              case 1: amf0Require(1, 'boolean'); return self0.readUnsignedByte() !== 0;
              case 2: return amf0String(false);
              case 3: {
                var object = {}; refs0.push(object); amf0Properties(object, depth); return object;
              }
              case 5: return null;
              case 6: return undefined;
              case 7: {
                amf0Require(2, 'object reference');
                var reference = refs0[self0.readUnsignedShort()];
                if (reference === undefined) throw new Error('Invalid AMF0 object reference');
                return reference;
              }
              case 8: {
                amf0Require(4, 'ECMA array length');
                var associativeLength = self0.readUnsignedInt();
                if (associativeLength > 0x1000000) throw new RangeError('AMF0 ECMA array is too large');
                var associative = []; refs0.push(associative);
                amf0Properties(associative, depth);
                return associative;
              }
              case 10: {
                amf0Require(4, 'strict array length');
                var denseLength = self0.readUnsignedInt();
                if (denseLength > 0x1000000 || denseLength > self0.bytesAvailable) throw new RangeError('Invalid AMF0 strict array length');
                var array = new Array(denseLength); refs0.push(array);
                for (var ai = 0; ai < denseLength; ai++) array[ai] = amf0Read(depth + 1);
                return array;
              }
              case 11: {
                amf0Require(10, 'date');
                var date = new Date(self0.readDouble()); self0.readShort(); refs0.push(date); return date;
              }
              case 12: return amf0String(true);
              case 15: {
                amf0Require(4, 'XML length');
                var xmlLength = self0.readUnsignedInt(); amf0Require(xmlLength, 'XML value');
                var xml = new XMLDocument(self0.readUTFBytes(xmlLength)); refs0.push(xml); return xml;
              }
              case 16: {
                var className = amf0String(false), Class = amf0Class(className);
                var typed = Class === Object ? {} : Object.create(Class.prototype || Object.prototype);
                refs0.push(typed); amf0Properties(typed, depth); return typed;
              }
              case 17: {
                var previousEncoding = objectEncoding;
                objectEncoding = 3;
                try { return self0.readObject(); }
                finally { objectEncoding = previousEncoding; }
              }
              default: throw new Error('Unsupported AMF0 value marker: ' + marker);
            }
          }
          little = false;
          try { return amf0Read(0); }
          finally { little = previousEndian0; }
        }
        if (objectEncoding !== 3) throw new Error('Unsupported ByteArray objectEncoding');
        if (this._amf3ReadContext) return this._amf3ReadContext.readValue(0);
        var strings = [], objects = [], traits = [], self = this;
        function requireBytes(count, description) {
          if (self.bytesAvailable < count) throw new RangeError('Unexpected end of AMF3 ' + description);
        }
        function readU29() {
          requireBytes(1, 'U29');
          var b = self.readUnsignedByte();
          if (!(b & 0x80)) return b;
          requireBytes(1, 'U29');
          var n = (b & 0x7f) << 7; b = self.readUnsignedByte();
          if (!(b & 0x80)) return n | b;
          requireBytes(1, 'U29');
          n = (n | (b & 0x7f)) << 7; b = self.readUnsignedByte();
          if (!(b & 0x80)) return n | b;
          requireBytes(1, 'U29');
          return ((n | (b & 0x7f)) << 8) | self.readUnsignedByte();
        }
        function readAmfString() {
          var header = readU29();
          if (!(header & 1)) {
            var stringRef = strings[header >> 1];
            if (stringRef === undefined) throw new Error('Invalid AMF3 string reference');
            return stringRef;
          }
          var length = header >> 1;
          if (!length) return '';
          requireBytes(length, 'string');
          var bytes = new Uint8Array(length);
          self.readBytes(bytes, 0, length);
          var value = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8').decode(bytes) : decodeURIComponent(escape(String.fromCharCode.apply(null, bytes)));
          strings.push(value);
          return value;
        }
        function resolveAmfClass(typeName, kind) {
          if (!typeName || typeName === 'Object' || typeName === '*') return Object;
          var resolved;
          try { resolved = ApplicationDomain.currentDomain.getDefinition(typeName); } catch (_) {}
          if (typeof resolved !== 'function') throw new ReferenceError('AMF3 ' + kind + ' type not found: ' + typeName);
          return resolved;
        }
        function readXmlValue(xmlDocument) {
          var header = readU29();
          if (!(header & 1)) {
            var xmlRef = objects[header >> 1];
            if (xmlRef === undefined) throw new Error('Invalid AMF3 object reference');
            return xmlRef;
          }
          var xmlLength = header >> 1;
          requireBytes(xmlLength, 'XML value');
          var xmlBytes = new Uint8Array(xmlLength);
          self.readBytes(xmlBytes, 0, xmlLength);
          var xmlString;
          try {
            xmlString = typeof TextDecoder !== 'undefined'
              ? new TextDecoder('utf-8', { fatal: true }).decode(xmlBytes)
              : decodeURIComponent(escape(String.fromCharCode.apply(null, xmlBytes)));
          } catch (_) { throw new TypeError('Invalid UTF-8 in AMF3 XML value'); }
          var xml = xmlDocument ? new XMLDocument(xmlString) : new XML(xmlString);
          objects.push(xml);
          return xml;
        }
        function coerceVectorObject(value, type) {
          if (value == null || type === Object) return value;
          if (type === String && typeof value === 'string' || type === Number && typeof value === 'number' || type === Boolean && typeof value === 'boolean') return value;
          if (typeof type !== 'function') throw new TypeError('Invalid AMF3 Vector element type');
          if (value instanceof type) return value;
          if (typeof value === 'object' && type.prototype && Object.getPrototypeOf(value) === Object.prototype) {
            try { Object.setPrototypeOf(value, type.prototype); } catch (_) {}
            if (value instanceof type) return value;
          }
          throw new TypeError('AMF3 Vector element does not match ' + (type.name || 'class'));
        }
        function readValue(depth) {
          if (depth > 100) throw new RangeError('AMF3 object nesting is too deep');
          requireBytes(1, 'value marker');
          var marker = self.readUnsignedByte();
          switch (marker) {
            case 0: return undefined;
            case 1: return null;
            case 2: return false;
            case 3: return true;
            case 4: var integer = readU29(); return integer & 0x10000000 ? integer | 0xe0000000 : integer;
            case 5: requireBytes(8, 'double'); return self.readDouble();
            case 6: return readAmfString();
            case 7: return readXmlValue(true);
            case 8: {
              var dateHeader = readU29();
              if (!(dateHeader & 1)) {
                var dateRef = objects[dateHeader >> 1];
                if (dateRef === undefined) throw new Error('Invalid AMF3 object reference');
                return dateRef;
              }
              requireBytes(8, 'date');
              var date = new Date(self.readDouble());
              objects.push(date);
              return date;
            }
            case 13: case 14: case 15: case 16: {
              var vectorMarker = marker;
              var vectorHeader = readU29();
              if (!(vectorHeader & 1)) {
                var vectorRef = objects[vectorHeader >> 1];
                if (vectorRef === undefined) throw new Error('Invalid AMF3 object reference');
                return vectorRef;
              }
              var vectorLength = vectorHeader >> 1;
              requireBytes(1, 'Vector fixed flag');
              var vectorFixed = self.readUnsignedByte() !== 0;
              var vectorTypeName = vectorMarker === 16 ? readAmfString() :
                (vectorMarker === 13 ? 'int' : vectorMarker === 14 ? 'uint' : 'Number');
              var vectorElementClass = vectorMarker === 16 ? resolveAmfClass(vectorTypeName, 'Vector') : null;
              var minBytes = vectorMarker === 13 || vectorMarker === 14 ? vectorLength * 4
                : vectorMarker === 15 ? vectorLength * 8 : vectorLength;
              if (vectorLength > self.bytesAvailable || minBytes > self.bytesAvailable) throw new RangeError('Unexpected end of AMF3 Vector');
              var vector = Vector(vectorLength, vectorFixed);
              var vectorTag = vectorMarker === 13 ? 'int' : vectorMarker === 14 ? 'uint' : vectorMarker === 15 ? 'Number' : 'Object';
              Object.defineProperty(vector, '__swoofVectorType', { value: vectorTag, writable: true, configurable: true, enumerable: false });
              Object.defineProperty(vector, '__swoofVectorTypeName', { value: vectorTypeName, writable: true, configurable: true, enumerable: false });
              if (vectorElementClass) Object.defineProperty(vector, '__swoofVectorElementClass', { value: vectorElementClass, writable: true, configurable: true, enumerable: false });
              objects.push(vector);
              for (var vi = 0; vi < vectorLength; vi++) {
                if (vectorMarker === 13) vector[vi] = self.readInt();
                else if (vectorMarker === 14) vector[vi] = self.readUnsignedInt();
                else if (vectorMarker === 15) vector[vi] = self.readDouble();
                else vector[vi] = coerceVectorObject(readValue(depth + 1), vectorElementClass);
              }
              return vector;
            }
            case 17: {
              var dictionaryHeader = readU29();
              if (!(dictionaryHeader & 1)) {
                var dictionaryRef = objects[dictionaryHeader >> 1];
                if (dictionaryRef === undefined) throw new Error('Invalid AMF3 object reference');
                return dictionaryRef;
              }
              var dictionaryLength = dictionaryHeader >> 1;
              requireBytes(1, 'Dictionary weakKeys flag');
              var weakKeys = self.readUnsignedByte() !== 0;
              if (dictionaryLength * 2 > self.bytesAvailable) throw new RangeError('Unexpected end of AMF3 Dictionary');
              var dictionary = new Dictionary(weakKeys);
              objects.push(dictionary);
              for (var di = 0; di < dictionaryLength; di++) {
                var key = readValue(depth + 1);
                var value = readValue(depth + 1);
                dictionary.set(key, value);
              }
              return dictionary;
            }
            case 9: {
              var arrayHeader = readU29();
              if (!(arrayHeader & 1)) {
                var arrayRef = objects[arrayHeader >> 1];
                if (arrayRef === undefined) throw new Error('Invalid AMF3 object reference');
                return arrayRef;
              }
              var denseLength = arrayHeader >> 1;
              if (denseLength > self.bytesAvailable) throw new RangeError('Unexpected end of AMF3 dense array');
              var array = new Array(denseLength);
              objects.push(array);
              var key = readAmfString();
              while (key) {
                array[key] = readValue(depth + 1);
                key = readAmfString();
              }
              for (var a = 0; a < denseLength; a++) array[a] = readValue(depth + 1);
              return array;
            }
            case 11: return readXmlValue(false);
            case 10: {
              var objectHeader = readU29();
              if (!(objectHeader & 1)) {
                var objectRef = objects[objectHeader >> 1];
                if (objectRef === undefined) throw new Error('Invalid AMF3 object reference');
                return objectRef;
              }
              var objectTrait;
              if (!(objectHeader & 2)) {
                var traitRefIndex = objectHeader >> 2;
                objectTrait = traits[traitRefIndex];
                if (!objectTrait) throw new Error('Invalid AMF3 trait reference');
              } else {
                var externalizable = !!(objectHeader & 4);
                var dynamic = !!(objectHeader & 8);
                var sealedCount = objectHeader >> 4;
                if (externalizable && (dynamic || sealedCount !== 0)) throw new Error('Invalid AMF3 externalizable trait flags');
                if (sealedCount > self.bytesAvailable) throw new RangeError('Unexpected end of AMF3 sealed trait names');
                var className = readAmfString(), sealedNames = [], seenNames = Object.create(null);
                for (var tn = 0; tn < sealedCount; tn++) {
                  var sealedName = readAmfString();
                  if (!sealedName || seenNames[sealedName]) throw new Error('Invalid AMF3 sealed trait name');
                  seenNames[sealedName] = true;
                  sealedNames.push(sealedName);
                }
                objectTrait = { className: className, externalizable: externalizable, dynamic: dynamic, sealedNames: sealedNames };
                traits.push(objectTrait);
              }
              var objectClass = objectTrait.className ? resolveAmfClass(objectTrait.className, 'class') : Object;
              var object = objectClass === Object ? {} : Object.create(objectClass.prototype || Object.prototype);
              if (objectTrait.externalizable) {
                if (typeof object.readExternal !== 'function') throw new TypeError('AMF3 externalizable class lacks readExternal: ' + objectTrait.className);
                objects.push(object);
                object.readExternal(self);
                return object;
              }
              for (var si = 0; si < objectTrait.sealedNames.length; si++) object[objectTrait.sealedNames[si]] = undefined;
              objects.push(object);
              for (var sf = 0; sf < objectTrait.sealedNames.length; sf++) {
                object[objectTrait.sealedNames[sf]] = readValue(depth + 1);
              }
              var name;
              if (!objectTrait.dynamic) return object;
              while ((name = readAmfString()) !== '') object[name] = readValue(depth + 1);
              return object;
            }
            default: throw new Error('Unsupported AMF3 value marker');
          }
        }
        var previousEndian = little;
        little = false;
        this._amf3ReadContext = { readValue: readValue };
        try { return readValue(0); }
        finally { delete this._amf3ReadContext; little = previousEndian; }
      },

      toString: function () {
        var save = pos;
        pos = 0;
        var s = this.readUTFBytes(len);
        pos = save;
        return s;
      },

      /** Internal: expose bytes for writeBytes from another BA. */
      _getU8: function () { return writableBytes().subarray(0, len); },
      _getDomainMemoryView: function () {
        writableBytes();
        if (!domainView || domainView.buffer !== buf || domainView.byteLength !== len) {
          domainView = new DataView(buf, 0, len);
        }
        return domainView;
      },
    };

    // Keep a live _u8 view synced for callers that poke it
    Object.defineProperty(api, '_u8', {
      get: function () { return writableBytes().subarray(0, len); },
      enumerable: false,
    });

    // The AS3 proxy target must retain its class identity for `instanceof`
    // checks emitted by AVM2 coercion and isType operations.
    Object.setPrototypeOf(api, ctor ? ctor.prototype : ByteArray.prototype);
    byteArray = new Proxy(api, {
      get: function (t, p) {
        if (typeof p === 'symbol') return t[p];
        if (p in t) return t[p];
        var i = +p;
        if (p !== '' && Number.isFinite(i) && i === (i | 0) && i >= 0) {
          return i < len ? readableBytes()[i] : 0;
        }
        return undefined;
      },
      set: function (t, p, v) {
        if (p in t) {
          t[p] = v;
          return true;
        }
        var i = +p;
        if (p !== '' && Number.isFinite(i) && i === (i | 0) && i >= 0) {
          ensure(i + 1);
          u8[i] = (v | 0) & 0xff;
          if (i + 1 > len) len = i + 1;
          return true;
        }
        t[p] = v;
        return true;
      },
      has: function (t, p) {
        if (p in t) return true;
        var i = +p;
        return p !== '' && Number.isFinite(i) && i >= 0 && i < len;
      },
    });
    if (compiled) compiledSwfByteArrays.set(byteArray, compiled);
    return byteArray;
  }
  ByteArray.defaultObjectEncoding = 3;

