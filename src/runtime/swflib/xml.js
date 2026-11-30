  function xmlRoot(source, defaultXmlNamespace) {
    if (typeof DOMParser === 'undefined') return null;
    var wrapped = defaultXmlNamespace && !/^\s*<\?xml[\s?]/i.test(source);
    if (wrapped) {
      var uri = defaultXmlNamespace.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
      source = '<swoof-xml xmlns="' + uri + '">' + source + '</swoof-xml>';
    }
    var root = new DOMParser().parseFromString(source, 'application/xml').documentElement;
    if (!root || root.namespaceURI === 'http://www.mozilla.org/newlayout/xml/parsererror.xml') return null;
    if (!wrapped) return root;
    var nodes = Array.from(root.childNodes || []).filter(function (node) {
      return node.nodeType !== 3 || node.textContent.trim();
    });
    return nodes.length === 1 ? nodes[0] : null;
  }

  function XML(value, defaultXmlNamespace) {
    if (!(this instanceof XML)) return value instanceof XML ? value : new XML(value, defaultXmlNamespace);
    this._xmlSource = value == null ? '' : value instanceof XML ? value.toXMLString() : String(value);
    this._xmlNode = value instanceof XML && value._xmlNode ? value._xmlNode.cloneNode(true) : xmlRoot(this._xmlSource, defaultXmlNamespace);
  }
  function xmlValue(node) {
    var xml = Object.create(XML.prototype);
    xml._xmlNode = node;
    return xml;
  }
  XML.prototype.toString = function () {
    var node = this._xmlNode;
    if (!node) return this._xmlSource;
    if (node.nodeType === 2) return node.value;
    return Array.from(node.childNodes || []).some(function (child) { return child.nodeType === 1; })
      ? this.toXMLString() : node.textContent;
  };
  XML.prototype.toXMLString = function () {
    var node = this._xmlNode;
    if (!node) return this._xmlSource;
    if (node.nodeType === 2) {
      var entities = { '&': '&amp;', '<': '&lt;', '"': '&quot;', '\n': '&#xA;', '\r': '&#xD;', '\t': '&#x9;' };
      return node.value.replace(/[&<"\n\r\t]/g, function (char) { return entities[char]; });
    }
    return typeof XMLSerializer === 'undefined' ? this._xmlSource : new XMLSerializer().serializeToString(node);
  };

  function XMLList(value, defaultXmlNamespace) {
    if (!(this instanceof XMLList)) return value instanceof XMLList ? value : new XMLList(value, defaultXmlNamespace);
    var nodes = value instanceof XMLList ? value._xmlNodes.slice() :
      value instanceof XML ? (value._xmlNode ? [value._xmlNode] : []) : [];
    if (value != null && !(value instanceof XML || value instanceof XMLList)) {
      var root = xmlRoot('<xml-list>' + String(value) + '</xml-list>', defaultXmlNamespace);
      if (root) nodes = Array.from(root.childNodes);
    }
    setXmlListNodes(this, nodes);
  }
  function setXmlListNodes(list, nodes) {
    Object.defineProperty(list, '_xmlNodes', { value: nodes });
    for (var i = 0; i < nodes.length; i++) list[i] = xmlValue(nodes[i]);
  }
  XMLList.prototype._swoofSetXmlIndex = function (index, value) {
    if (!(value instanceof XML) || !value._xmlNode) {
      this[index] = value;
      return value;
    }
    var position = Math.min(index, this._xmlNodes.length);
    this._xmlNodes[position] = value._xmlNode;
    this[position] = value;
    return value;
  };
  XMLList.prototype.length = function () { return this._xmlNodes.length; };
  XMLList.prototype.toString = function () {
    if (this._xmlNodes.length > 1 && this._xmlNodes.some(function (node) { return node.nodeType === 1; })) return this.toXMLString();
    var list = this;
    return this._xmlNodes.map(function (_, i) { return String(list[i]); }).join('');
  };
  XMLList.prototype.toXMLString = function () {
    var list = this;
    return this._xmlNodes.map(function (_, i) { return list[i].toXMLString(); }).join('\n');
  };

  function xmlMatches(node, selector) {
    if (node.namespaceURI === 'http://www.w3.org/2000/xmlns/') return false;
    if (selector.name !== '*' && node.localName !== selector.name) return false;
    return selector.uris.includes(null) || selector.uris.includes(node.namespaceURI || '');
  }
  function xmlMatchesUnder(element, selector, descendants, result) {
    if (element.nodeType !== 1) return;
    var children = Array.from(element.childNodes || []);
    if (selector.attribute || !descendants) {
      var candidates = selector.attribute ? Array.from(element.attributes) : children;
      for (var node of candidates) if (xmlMatches(node, selector)) result.push(node);
    }
    if (descendants) {
      for (var child of children) {
        if (!selector.attribute && xmlMatches(child, selector)) result.push(child);
        if (child.nodeType === 1) xmlMatchesUnder(child, selector, true, result);
      }
    }
  }

  function xmlProperty(receiver, operation, selector, value) {
    var nodes = receiver instanceof XMLList ? receiver._xmlNodes : receiver._xmlNode ? [receiver._xmlNode] : [];
    if (operation === 'get' || operation === 'descendants') {
      var result = [];
      for (var node of nodes) xmlMatchesUnder(node, selector, operation === 'descendants', result);
      var list = Object.create(XMLList.prototype);
      setXmlListNodes(list, result);
      return list;
    }
    if (operation === 'set' && nodes.length > 1) throw new TypeError('Cannot assign a property on a multi-item XMLList');
    for (var element of nodes) {
      if (element.nodeType !== 1) continue;
      var matches = [];
      xmlMatchesUnder(element, selector, false, matches);
      if (operation === 'delete') {
        for (var match of matches) {
          if (selector.attribute) element.removeAttributeNode(match);
          else element.removeChild(match);
        }
      } else if (selector.attribute) {
        var text = value instanceof XMLList ? Array.from(value._xmlNodes, function (_, i) { return String(value[i]); }).join(' ') : String(value);
        if (matches.length) {
          matches[0].value = text;
          for (var i = 1; i < matches.length; i++) element.removeAttributeNode(matches[i]);
        } else if (selector.name !== '*') {
          var uri = selector.uris[0] || null;
          var prefix = selector.prefix || (uri && element.lookupPrefix(uri));
          element.setAttributeNS(uri, prefix ? prefix + ':' + selector.name : selector.name, text);
        } else throw new TypeError('Cannot create an unnamed XML attribute');
      } else {
        if (selector.name === '*' || value instanceof XML || value instanceof XMLList) {
          throw new TypeError('Wildcard and XML child replacement are unsupported');
        }
        var child = matches[0];
        if (!child) {
          var uri = selector.uris[0] || null;
          child = element.ownerDocument.createElementNS(uri, selector.name);
          element.appendChild(child);
        }
        child.textContent = String(value);
        for (var i = 1; i < matches.length; i++) element.removeChild(matches[i]);
      }
    }
    return operation === 'delete' ? true : value;
  }
  function xmlParent(node) {
    var parent = node?.ownerElement || node?.parentNode;
    return parent?.nodeType === 1 ? parent : null;
  }
  XML.prototype.parent = function () {
    var parent = xmlParent(this._xmlNode);
    return parent ? xmlValue(parent) : undefined;
  };
  XMLList.prototype.parent = function () {
    var parent = xmlParent(this._xmlNodes[0]);
    return parent && this._xmlNodes.every(function (node) { return xmlParent(node) === parent; })
      ? xmlValue(parent) : undefined;
  };
  XML.prototype.children = XMLList.prototype.children = function () {
    return xmlProperty(this, 'get', { name: '*', uris: [null], attribute: false });
  };
  XML.prototype.attribute = XMLList.prototype.attribute = function (name) {
    var qualified = name && typeof name === 'object' && 'localName' in name && 'uri' in name;
    return xmlProperty(this, 'get', { name: qualified ? name.localName : String(name), uris: [qualified ? name.uri : name === '*' ? null : ''], attribute: true });
  };
  XML.prototype._swoofXmlName = function () {
    return this._xmlNode?.localName ? [this._xmlNode.namespaceURI || '', this._xmlNode.localName] : null;
  };
  XMLList.prototype._swoofXmlName = function () {
    if (this._xmlNodes.length !== 1) throw new TypeError('XMLList.name requires exactly one item');
    return this[0]._swoofXmlName();
  };
  function* xmlNamespaceDeclarations(node) {
    for (var attribute of node?.attributes || []) {
      if (attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/') continue;
      yield [attribute.prefix === 'xmlns' ? attribute.localName : '', attribute.value];
    }
  }
  function* xmlScopedNamespaces(node) {
    var prefixes = new Set();
    for (var element = node?.nodeType === 1 ? node : xmlParent(node); element; element = xmlParent(element)) {
      for (var namespace of xmlNamespaceDeclarations(element)) {
        if (prefixes.has(namespace[0])) continue;
        prefixes.add(namespace[0]);
        yield namespace;
      }
    }
  }
  XML.prototype._swoofXmlNamespace = function (prefix) {
    var node = this._xmlNode;
    if (!arguments.length) {
      return node && (node.nodeType === 1 || node.nodeType === 2)
        ? [node.prefix || '', node.namespaceURI || ''] : null;
    }
    prefix = String(prefix);
    for (var namespace of xmlScopedNamespaces(node)) {
      if (namespace[0] === prefix) return namespace;
    }
    return undefined;
  };
  XMLList.prototype._swoofXmlNamespace = function (...args) {
    if (this._xmlNodes.length !== 1) throw new TypeError('XMLList.namespace requires exactly one item');
    return this[0]._swoofXmlNamespace(...args);
  };
  XML.prototype._swoofXmlNamespaces = function (declarationsOnly) {
    var node = this._xmlNode;
    if (!declarationsOnly) {
      var scope = Array.from(xmlScopedNamespaces(node));
      return scope.length ? scope : [['', '']];
    }
    var inherited = Array.from(xmlScopedNamespaces(xmlParent(node)));
    return Array.from(xmlNamespaceDeclarations(node)).filter(function ([prefix, uri]) {
      if (!prefix && !uri) return false;
      return !inherited.some(function ([parentPrefix, parentUri]) {
        return parentUri === uri && (!prefix || prefix === parentPrefix);
      });
    });
  };
  XMLList.prototype._swoofXmlNamespaces = function (declarationsOnly) {
    if (this._xmlNodes.length !== 1) throw new TypeError('XMLList namespace enumeration requires exactly one item');
    return this[0]._swoofXmlNamespaces(declarationsOnly);
  };
  function xmlNeedsNamespace(element, prefix, uri, local) {
    if (!local && Array.from(xmlNamespaceDeclarations(element)).some(function (entry) { return entry[0] === prefix; })) return false;
    if ((element.prefix || '') === prefix && (element.namespaceURI || '') === uri) return true;
    for (var attribute of element.attributes || []) {
      if (prefix && attribute.prefix === prefix && attribute.namespaceURI === uri) return true;
    }
    return Array.from(element.childNodes || []).some(function (child) {
      return child.nodeType === 1 && xmlNeedsNamespace(child, prefix, uri, false);
    });
  }
  function xmlRemoveNamespace(element, prefix, uri) {
    for (var attribute of Array.from(element.attributes || [])) {
      if (attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/' || attribute.value !== uri) continue;
      var declared = attribute.prefix === 'xmlns' ? attribute.localName : '';
      if (prefix !== undefined && declared !== prefix) continue;
      if (!xmlNeedsNamespace(element, declared, uri, true)) element.removeAttributeNode(attribute);
      break;
    }
    for (var child of element.childNodes || []) {
      if (child.nodeType === 1) xmlRemoveNamespace(child, prefix, uri);
    }
  }
  XML.prototype._swoofMutateXmlNamespace = function (add, prefix, uri) {
    var element = this._xmlNode;
    if (element?.nodeType !== 1) return this;
    if (!add) {
      xmlRemoveNamespace(element, prefix, uri);
    } else if (prefix !== undefined && (prefix || element.namespaceURI)) {
      var previous = this._swoofXmlNamespace(prefix)?.[1] ?? '';
      if (previous === uri || !xmlNeedsNamespace(element, prefix, previous, true)) {
        element.setAttributeNS('http://www.w3.org/2000/xmlns/', prefix ? 'xmlns:' + prefix : 'xmlns', uri);
      }
    }
    return this;
  };
  XMLList.prototype._swoofMutateXmlNamespace = function (...args) {
    if (this._xmlNodes.length !== 1) throw new TypeError('XMLList namespace mutation requires exactly one item');
    return this[0]._swoofMutateXmlNamespace(...args);
  };
  XML.prototype._swoofXmlProperty = XMLList.prototype._swoofXmlProperty = function (operation, selector, value) {
    return xmlProperty(this, operation, selector, value);
  };

  // Legacy XMLDocument retains its source-only serialization API.
  function XMLDocument(value) { this._xmlSource = value == null ? '' : String(value); }
  XMLDocument.prototype = Object.create(XML.prototype);
  XMLDocument.prototype.constructor = XMLDocument;

