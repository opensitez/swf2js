// AVM1 movies receive their own constructor so prototype changes stay in the movie.
export function createXMLNodeClass() {
  function XMLNode(type, value) {
    this.nodeType = type | 0;
    this.nodeName = this.nodeType === 1 && value != null ? String(value) : null;
    this.nodeValue = this.nodeType === 3 && value != null ? String(value) : null;
    this.childNodes = [];
    this.attributes = Object.create(null);
    this.parentNode = null;
  }
  function sibling(node, delta) {
    var siblings = node.parentNode?.childNodes;
    return siblings?.[siblings.indexOf(node) + delta] || null;
  }
  Object.defineProperties(XMLNode.prototype, {
    firstChild: { get: function () { return this.childNodes[0] || null; } },
    lastChild: { get: function () { return this.childNodes[this.childNodes.length - 1] || null; } },
    previousSibling: { get: function () { return sibling(this, -1); } },
    nextSibling: { get: function () { return sibling(this, 1); } },
  });
  XMLNode.prototype.appendChild = function (child) {
    if (!(child instanceof XMLNode) || this.nodeType !== 1) return;
    for (var ancestor = this; ancestor; ancestor = ancestor.parentNode) {
      if (ancestor === child) return;
    }
    child.removeNode();
    child.parentNode = this;
    this.childNodes.push(child);
  };
  XMLNode.prototype.removeNode = function () {
    var siblings = this.parentNode?.childNodes;
    var index = siblings ? siblings.indexOf(this) : -1;
    if (index >= 0) siblings.splice(index, 1);
    this.parentNode = null;
  };
  XMLNode.prototype.hasChildNodes = function () { return !!this.childNodes.length; };
  function escapeText(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  XMLNode.prototype.toString = function () {
    if (this.nodeType === 3) return escapeText(this.nodeValue);
    var content = this.childNodes.join('');
    if (!this.nodeName) return content;
    var start = '<' + this.nodeName;
    for (var name of Object.keys(this.attributes)) {
      start += ' ' + name + '="' + escapeText(this.attributes[name]).replace(/"/g, '&quot;') + '"';
    }
    return content ? start + '>' + content + '</' + this.nodeName + '>' : start + ' />';
  };
  return XMLNode;
}

export const XMLNode = createXMLNodeClass();
